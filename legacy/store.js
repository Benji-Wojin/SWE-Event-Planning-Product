/**
 * Shared UMD domain state engine (`globalThis.GatherStore`), loaded both in the browser
 * workspace iframe and on the server via `lib/workspace.ts`.
 *
 * Owns task lifecycle transitions, dependency DAG cycle validation, completion reporting &
 * verification, recovery requests, and deterministic state normalization.
 * See: docs/design/workspace-tasks-and-dependencies.md
 */
(function (root, factory) {
  const api = factory();
  if (root) root.GatherStore = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const KEY = "gather-workspace-v3";
  const STATUSES = ["todo", "progress", "blocked", "done"];
  const MEMBERS = [
    { id: "jack", name: "Jack Morgan", initials: "JM", role: "Lead organizer", color: "peach" },
    { id: "maya", name: "Maya Singh", initials: "MS", role: "Guests & catering", color: "lavender" },
    { id: "jules", name: "Jules Miller", initials: "JL", role: "Transport & logistics", color: "mint" },
    { id: "dev", name: "Dev Kim", initials: "DK", role: "Program & volunteers", color: "sand" },
  ];
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const validCompletionEmailId = id => typeof id==='string'&&/^[a-zA-Z0-9_-]{1,160}$/.test(id);
  const validCompletionEmailHistory = value => Array.isArray(value)&&value.length<=10&&new Set(value).size===value.length&&
    value.every(validCompletionEmailId);
  const clean = (value, max = 2000) => String(value == null ? "" : value).trim().slice(0, max);
  const normalize = (value) => clean(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const validDate = (value) => value === "" || (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value + "T12:00:00Z").toISOString().slice(0, 10) === value);
  const validZone = (value) => {
    if (typeof value !== 'string' || !value || value.length > 100 || /^[+-]/.test(value)) return false;
    try { new Intl.DateTimeFormat('en', {timeZone:value}); return true; } catch { return false; }
  };
  const validLocalTime = value => typeof value === 'string' && /^[1-9]\d{3}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) && validDate(value.slice(0,10));
  const validSchedule = value => value === null || !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => ['start','end','location'].includes(key)) && validLocalTime(value.start) &&
    typeof value.end === 'string' && (value.end === '' || validLocalTime(value.end) && value.end > value.start) &&
    typeof value.location === 'string' && value.location.length <= 240;
  const validScheduleReconfirmation = value => !!value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).length===3 && typeof value.owner==='string' && !!value.owner &&
    validSchedule(value.previous) && (value.previous ? validZone(value.timeZone) : value.timeZone===''||validZone(value.timeZone));
  function taskOutcome(value) {
    if(typeof value!=='string'||value.length>3000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))throw new Error('Describe the required outcome in 3,000 characters or fewer.');
    return value.trim();
  }

  function completionEvidence(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key=>!['note','links','fileIds'].includes(key))) throw new Error('Unsupported completion detail.');
    const note=value.note??'',links=value.links??[],fileIds=value.fileIds??[];
    if(typeof note!=='string'||note.length>3000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(note)||!Array.isArray(links)||links.length>5||!Array.isArray(fileIds)||fileIds.length>5)throw new Error('Use a note up to 3000 characters and at most 5 links and 5 shared files.');
    const safe=links.map(value=>{
      if(typeof value!=='string'||value.length>2048||/[\s\\\u0000-\u001f\u007f]/.test(value))throw new Error('Use a public HTTPS link without credentials.');
      let url;try{url=new URL(value);}catch{throw new Error('Use a valid HTTPS link.');}
      const host=url.hostname.toLowerCase().replace(/\.$/,'');
      if(url.protocol!=='https:'||url.username||url.password||url.port||!host.includes('.')||/^[\d.]+$/.test(host)||host.includes(':')||/(^|\.)(localhost|local|internal|lan|home|test|invalid|example)$/.test(host)||[...url.searchParams.keys()].some(key=>/token|secret|password|credential|authorization|session|confirmation|booking|api.?key/i.test(key)))throw new Error('Keep private booking codes and credential links in Private details, not shared submissions.');
      return url.href;
    });
    if(fileIds.some(id=>typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,160}$/.test(id)))throw new Error('Choose a shared file from this project.');
    return {note:note.trim(),links:[...new Set(safe)],fileIds:[...new Set(fileIds)]};
  }

  function createStore(options = {}) {
    const clock = typeof options.now === "function" ? options.now : () => options.now == null ? Date.now() : options.now;
    const timestamp = () => {
      const result = new Date(clock());
      if (Number.isNaN(result.getTime())) throw new Error("The workspace clock is invalid.");
      return result.toISOString();
    };
    let state;
    const day = (offset = 0) => globalThis.GatherCalendar.dayKey(timestamp(), state?.event.timeZone || 'UTC', offset);
    const ago = (days = 0, hours = 0) => new Date(new Date(timestamp()).getTime() - (days * 24 + hours) * 3600000).toISOString();
    let counter = 0;
    const id = (prefix) => `${prefix}-${new Date(timestamp()).getTime().toString(36)}-${(++counter).toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    let storage;
    try { storage = Object.prototype.hasOwnProperty.call(options, "storage") ? options.storage : rootStorage(); } catch { storage = null; }
    let persistence = storage ? "saved" : "unavailable";
    const subscribers = new Set();
    let lastSavedRaw = null;

    function seed() {
      const specs = [
        ["bus", "Confirm final bus count", "Transport", "jules", "blocked", 0, "Northstar needs our final passenger count before confirming the booking.", 3],
        ["dietary", "Collect dietary needs", "Food & drink", "maya", "progress", 1, "Fourteen guests still need to respond. Maya is following up.", 2],
        ["run-of-show", "Share activity schedule", "Program", "dev", "todo", 3, "Send the final run-of-show to activity leads and volunteers.", 3],
        ["venue", "Reserve Redwood Grove", "Venue", "jack", "done", -5, "Permit and deposit confirmed with the parks team.", 5],
        ["volunteers", "Confirm activity volunteers", "Program", "dev", "todo", 5, "Match six activity stations with named volunteers.", 1],
        ["catering", "Approve the catering menu", "Food & drink", "maya", "blocked", 1, "Waiting for the final dietary count before confirming the menu.", 4],
        ["wayfinding", "Confirm wayfinding signs", "Venue", "", "todo", 4, "Make parking, check-in, and restrooms easy to find.", 3],
        ["first-aid", "Book first-aid volunteer", "Guest care", "jack", "done", -3, "Coverage confirmed for the full event, 10 AM–4 PM.", 3],
        ["rsvp", "Build guest RSVP form", "Guest care", "maya", "done", -6, "RSVP form is ready and invitations have been shared.", 6],
        ["equipment", "Reserve game equipment", "Program", "dev", "done", -2, "Pickup arranged for October 2.", 2],
        ["photographer", "Brief the photographer", "Program", "jack", "progress", 7, "Share the shot list and guest photo-consent notes.", 4],
        ["briefing", "Schedule volunteer briefing", "Program", "dev", "todo", 9, "Set up a thirty-minute run-through with activity leads.", 1],
      ];
      const tasks = specs.map(([taskId, title, category, owner, status, due, note, age]) => ({
        id: taskId, title, category, owner, status, dueDate: day(due), note,
        updatedAt: ago(age), updatedBy: owner || "jack", noteUpdatedAt: ago(age), noteUpdatedBy: owner || "jack", noteCommentCount: 0, completedAt: status === "done" ? ago(age) : "",
        completedBy: status === "done" ? owner : "", completionReportedBy: "", completionReportSourceId: "", sourceMessageId: "", memoryId: "", suggestionId: "", comments: [],
      }));
      tasks.find((task) => task.id === "bus").comments.push({ id: "comment-bus-1", actor: "jules", text: "I am waiting for Northstar to confirm availability. I will keep the update here.", at: ago(3) });
      const messages = [
        { id: "email-bus", sender: "Jules Miller", subject: "Northstar update: bus decision needed", body: "Hi Jack, Northstar can hold two buses until tomorrow at noon, but they need a decision on the extra $350. I cannot confirm the booking until the budget is approved. Please keep the transport task blocked for now and move the decision deadline to tomorrow. — Jules", receivedAt: ago(0, 2), suggested: { mode: "update", taskId: "bus", title: "Confirm final bus count", owner: "jules", dueDate: day(1), status: "blocked", note: "Northstar is holding two buses until tomorrow at noon. Jack needs to approve an additional $350 before Jules can confirm." } },
        { id: "email-dietary", sender: "Maya Singh", subject: "Dietary follow-up complete", body: "Hi Jack, all fourteen remaining guests have replied. I have recorded every dietary requirement and shared the list with Green Table. The dietary follow-up is complete. We can move on to approving the menu. — Maya", receivedAt: ago(0, 1), suggested: { mode: "update", taskId: "dietary", title: "Collect dietary needs", owner: "maya", dueDate: day(1), status: "done", note: "Maya reports that all fourteen remaining guests responded and the dietary list was shared with Green Table." } },
        { id: "email-quiet", sender: "Redwood Grove events team", subject: "Quiet space signs for Field Day", body: "Hello Jack, we can reserve the shaded area by the east entrance as your quiet rest area. Could someone on your team prepare signs and mark it on the guest map? Please confirm the owner before we finalize the site layout.", receivedAt: ago(0, 3), suggested: { mode: "new", taskId: "", title: "Prepare quiet-area signs and guest map", owner: "", dueDate: day(4), status: "todo", note: "The venue can reserve the shaded area by the east entrance. Assign someone to make signs and update the guest map." } },
      ];
      messages.forEach(message=>Object.assign(message.suggested,{analysisVersion:4,signal:message.suggested.status==='done'?'completion-report':message.suggested.status==='blocked'?'blocker':'unclear'}));
      return {
        version: 3, event: { name: "Field Day 2026", date: "2026-10-03", location: "Redwood Grove" }, members: copy(MEMBERS), tasks, messages,
        activity: [
          { id: "activity-equipment", actor: "dev", text: "completed Reserve game equipment", taskId: "equipment", at: ago(2), type: "completed" },
          { id: "activity-first-aid", actor: "jack", text: "completed Book first-aid volunteer", taskId: "first-aid", at: ago(3), type: "completed" },
          { id: "activity-photographer", actor: "jack", text: "started Brief the photographer", taskId: "photographer", at: ago(4), type: "status" },
        ],
        memories: [{ id: "memory-quiet", change: "Create a calm space away from the activities and make it easy to find.", wentWell: "Guests appreciated having different activities to choose from.", category: "Guest care", rating: 4, at: "2025-10-06T12:00:00.000Z" }],
        drafts: [], dismissed: [],
      };
    }

    state = seed();
    try {
      const saved = storage && storage.getItem(KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (!validState(parsed)) throw new Error("Invalid saved workspace");
        state = parsed;
        state.tasks.forEach((task) => {
          task.completionReportedBy ??= "";
          task.completionReportSourceId ??= "";
          if(task.completionReportEmailHistory!==undefined&&!validCompletionEmailHistory(task.completionReportEmailHistory))
            delete task.completionReportEmailHistory;
          // Only snapshots predating structured provenance need note migration.
          // An explicit empty memoryId means this task is not linked to a lesson.
          const legacyMemory = task.memoryId === undefined && state.memories.find((memory) => task.note.includes(`Event memory ${memory.id}:`));
          task.memoryId ??= "";
          task.suggestionId ??= "";
          if (legacyMemory) {
            task.memoryId = legacyMemory.id;
            task.suggestionId ||= `lesson-${legacyMemory.id}`;
            task.note = task.note.replace(`Event memory ${legacyMemory.id}:`, "From event feedback:");
          }
        });
      } else if (storage) {
        const legacy = JSON.parse(storage.getItem("gather-event-memories") || "[]");
        if (Array.isArray(legacy)) legacy.filter((item) => item && typeof item.change === "string" && item.change.trim()).forEach((item) => state.memories.unshift({ id: id("memory"), change: clean(item.change), wentWell: clean(item.wentWell), category: "Guest care", rating: Number(item.rating) || 0, at: Number.isFinite(Number(item.savedAt)) ? new Date(Number(item.savedAt)).toISOString() : timestamp() }));
      }
    } catch { persistence = "unavailable"; }

    function validState(value) {
      const strings = (item, keys) => item && keys.every((key) => typeof item[key] === "string");
      const validTime = (at) => typeof at === "string" && !Number.isNaN(Date.parse(at));
      const validOwner = (owner) => owner === "" || value.members?.some((member) => member.id === owner);
      const list = (items, predicate) => Array.isArray(items) && items.every(predicate);
      const uniqueIds = (items) => new Set(items.map((item) => item.id)).size === items.length;
      const validEvidence = item => {
        if(item===undefined||item===null)return true;
        try { const normalized=completionEvidence({note:item.note,links:item.links,fileIds:item.fileIds});return Object.keys(item).every(key=>['note','links','fileIds','at','actor'].includes(key))&&validTime(item.at)&&validOwner(item.actor)&&JSON.stringify(normalized)===JSON.stringify({note:item.note,links:item.links,fileIds:item.fileIds}); }catch{return false;}
      };
      const validReview = item => item===undefined||item===null||!!item&&typeof item==='object'&&!Array.isArray(item)&&Object.keys(item).every(key=>['note','at','actor','reportedAt','reportedBy'].includes(key))&&strings(item,['note','at','actor','reportedAt','reportedBy'])&&!!item.note.trim()&&item.note.length<=3000&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(item.note)&&validTime(item.at)&&validTime(item.reportedAt)&&validOwner(item.actor);
      const validNoteAttribution = task => (task.noteUpdatedAt === undefined && task.noteUpdatedBy === undefined ||
        strings(task, ['noteUpdatedAt', 'noteUpdatedBy']) && (task.noteUpdatedAt === '' && task.noteUpdatedBy === '' || !!task.noteUpdatedBy && validOwner(task.noteUpdatedBy) && validTime(task.noteUpdatedAt))) &&
        (task.noteCommentCount == null || Number.isInteger(task.noteCommentCount) && task.noteCommentCount >= 0 && Array.isArray(task.comments) && task.noteCommentCount <= task.comments.length);
      return value && value.version === 3 && strings(value.event, ["name", "date", "location"]) && validDate(value.event.date) &&
        list(value.tasks,task=>validNoteAttribution(task)&&validReview(task.completionReview)&&validEvidence(task.completionEvidence)&&(task.completionEvidenceReviewAt===undefined||task.completionEvidenceReviewAt===''||validTime(task.completionEvidenceReviewAt))&&(task.completionEvidenceHistory===undefined||Array.isArray(task.completionEvidenceHistory)&&task.completionEvidenceHistory.length<=10&&task.completionEvidenceHistory.every(validEvidence))) &&
        (value.event.timeZone === undefined || value.event.timeZone === '' || validZone(value.event.timeZone)) &&
        list(value.tasks, task => task.schedule === undefined || validSchedule(task.schedule) && (!task.schedule || task.archivedAt || validZone(value.event.timeZone))) &&
        list(value.tasks, task => task.eventActivity === undefined || task.eventActivity === true) &&
        list(value.members, (member) => strings(member, ["id", "name", "initials", "role", "color"]) && member.id.length > 0) && uniqueIds(value.members) && value.members.some(member => member.id === 'jack') &&
        list(value.tasks, (task) => strings(task, ["id", "title", "category", "note", "owner", "updatedBy", "completedBy", "completedAt", "sourceMessageId"]) && ["completionReportedBy", "completionReportSourceId", "memoryId", "suggestionId"].every((field) => task[field] === undefined || typeof task[field] === "string") && STATUSES.includes(task.status) && validDate(task.dueDate) && validOwner(task.owner) && validOwner(task.updatedBy) && validTime(task.updatedAt) && (task.completedAt === "" || validTime(task.completedAt)) && list(task.comments, (comment) => strings(comment, ["id", "actor", "text"]) && validOwner(comment.actor) && validTime(comment.at))) && uniqueIds(value.tasks) &&
        list(value.messages, (message) => strings(message, ["id", "sender", "subject", "body"]) && validTime(message.receivedAt) && strings(message.suggested, ["mode", "taskId", "title", "owner", "dueDate", "status", "note"]) && ["new", "update"].includes(message.suggested.mode) && STATUSES.includes(message.suggested.status) && validOwner(message.suggested.owner) && validDate(message.suggested.dueDate)) && uniqueIds(value.messages) &&
        list(value.activity, (item) => strings(item, ["id", "actor", "text", "taskId", "type"]) && validTime(item.at)) &&
        list(value.memories, (memory) => strings(memory, ["id", "change", "wentWell", "category"]) && validTime(memory.at)) &&
        list(value.drafts, (draft) => strings(draft, ["id", "taskId", "text"]) && validTime(draft.at)) && list(value.dismissed, (dismissed) => typeof dismissed === "string");
    }
    function save(notify = true, maintainTasks = true) {
      if (maintainTasks) {
        for (const task of state.tasks) if (task.nextUpAt && !actionable(task)) { task.nextUpAt = ''; task.nextUpBy = ''; task.revision++; }
        if (notify) deliverDependencyResults();
      }
      try {
        if (!storage) throw new Error("Storage is unavailable");
        const serialized = JSON.stringify(state);
        storage.setItem(KEY, serialized);
        lastSavedRaw = serialized;
        persistence = "saved";
      } catch { persistence = "unavailable"; }
      if (notify) subscribers.forEach((subscriber) => { try { subscriber(getState()); } catch (error) { if (typeof console !== "undefined") console.error("Weft view could not refresh", error); } });
    }
    // Additive migration: preserve the existing browser workspace and source history.
    state.event = { outdoor: true, transportNeeded: true, guestCount: 120, dietaryOutstanding: 14, cateringDeadline: day(2), timeZone: '', ...state.event };
    state.event.membersCanCreateTasks = state.event.membersCanCreateTasks === true;
    const migrateDependencies = state.tasks.filter(task => !Array.isArray(task.dependencies));
    state.tasks.forEach((task) => {
      task.revision = Number.isInteger(task.revision) && task.revision > 0 ? task.revision : 1;
      task.schedule ??= null;
      // Last task edit is not proof of who recorded an older note. Do not infer
      // authorship from assignment, verification, or mutable display names.
      task.noteUpdatedAt ??= '';
      task.noteUpdatedBy ??= '';
      task.noteCommentCount ??= null;
      task.completionReview ??= null;
      for (const field of ['acceptedAt','acceptedBy','reportedAt','reportedBy','verifiedAt','verifiedBy','followupAfter']) task[field] = typeof task[field] === 'string' ? task[field] : '';
      if(!validScheduleReconfirmation(task.scheduleReconfirmation)||task.scheduleReconfirmation.owner!==task.owner||
        task.acceptedAt||task.reportedAt||task.verifiedAt||task.status==='done')delete task.scheduleReconfirmation;
      task.requiresVerification = Boolean(task.requiresVerification);
      task.priority = ['auto', 'high', 'low'].includes(task.priority) ? task.priority : 'auto';
      task.essential = task.essential === true;
      task.hardDeadline = task.hardDeadline === true;
      task.originalDueDate ??= task.dueDate;
      task.deadlineHistory = Array.isArray(task.deadlineHistory) ? task.deadlineHistory : [];
      task.recoveryRequests = Array.isArray(task.recoveryRequests) ? task.recoveryRequests : [];
      for (const field of ['nextUpAt','nextUpBy','planReviewAfter','followupSentAt','scope']) task[field] = typeof task[field] === 'string' ? task[field] : '';
      task.ownerRespondedAt ??= task.updatedBy === task.owner ? task.updatedAt : task.acceptedAt || '';
      task.dependencies = Array.isArray(task.dependencies) ? task.dependencies : [];
      task.handoffs = Array.isArray(task.handoffs) ? task.handoffs : [];
      task.blockerFingerprint = typeof task.blockerFingerprint === 'string' ? task.blockerFingerprint : '';
    });
    // Older plans get unambiguous links only. Loading never creates follow-up work.
    for (const task of migrateDependencies.filter(task => task.status === 'blocked')) {
      const specs = blockerSpecs(task);
      for (const spec of specs) {
        const matches = spec.match ? state.tasks.filter(other => other.id !== task.id && !other.archivedAt && spec.match.test(other.title) && !dependsOn(other.id, task.id)) : [];
        if (matches.length === 1) task.dependencies.push({ taskId: matches[0].id, reason: task.note, automatic: true, key: spec.key, createdAt: task.updatedAt, delivered: '' });
      }
      if (task.dependencies.length === specs.length) task.blockerFingerprint = normalize(task.note);
    }
    state.messages.forEach((message) => {
      message.threadId ||= `thread-${message.suggested.taskId || message.id}`;
      message.sourceType ||= 'sample';
      message.suggested.baseRevision ??= state.tasks.find(task => task.id === message.suggested.taskId)?.revision || 0;
    });
    state.memories.forEach((memory) => Object.assign(memory, { scope: 'always', context: '', outcome: 'untested', outcomeNote: '', active: true, ...memory }));
    // Invalid saved data is left untouched until the first user action.
    if (persistence === "saved") save(false);
    function getState() { return { ...copy(state), persistence }; }
    function actorId(actor) {
      assertFresh();
      if (!state.members.some((member) => member.id === actor && member.active !== false)) throw new Error("Choose a member of this planning team.");
      return actor;
    }
    function assertFresh() {
      if (storage && lastSavedRaw !== null && storage.getItem(KEY) !== lastSavedRaw) throw new Error('This workspace changed in another tab. Reload before making more changes.');
    }
    function taskById(taskId) {
      const task = state.tasks.find((item) => item.id === taskId);
      if (!task) throw new Error("That task could not be found.");
      return task;
    }
    function entry(actor, text, taskId, type) {
      state.activity.unshift({ id: id("activity"), actor, text, taskId: taskId || "", at: timestamp(), type });
    }
    const assignableMember = member => !!member && member.active !== false && (!options.realProject || !member.role.includes('· example'));
    function taskFields(data, previous = {}) {
      const result = { ...previous };
      ["title", "category", "note"].forEach((field) => { if (data[field] !== undefined) result[field] = clean(data[field], field === "title" ? 200 : field === "category" ? 80 : 5000); });
      if (!result.title) throw new Error("Give this task a name.");
      result.category ||= "Guest care";
      result.note ||= "";
      if (data.owner !== undefined) result.owner = clean(data.owner, 80);
      result.owner ??= "";
      if (result.owner) {
        const member = state.members.find(candidate => candidate.id === result.owner);
        if (!member) throw new Error('Choose a valid task owner.');
        if (result.owner !== previous.owner && !assignableMember(member)) {
          if (member.active === false) throw new Error('This teammate no longer has project access. Choose an active teammate.');
          throw new Error('Sample teammates can’t own work in a real project. Choose an active teammate or leave the task unassigned.');
        }
      }
      if (data.status !== undefined) result.status = data.status;
      if (result.status === undefined) result.status = "todo";
      if (!STATUSES.includes(result.status)) throw new Error("Choose a valid task status.");
      if (data.dueDate !== undefined) result.dueDate = clean(data.dueDate, 20);
      result.dueDate ??= "";
      if (result.hardDeadline&&!result.dueDate) throw new Error('Remove the fixed-deadline setting before clearing its date.');
      if (!validDate(result.dueDate)) throw new Error("Choose a valid due date.");
      if (data.requiresVerification !== undefined) result.requiresVerification = data.requiresVerification === true || data.requiresVerification === 'true' || data.requiresVerification === 'on';
      result.requiresVerification ??= false;
      return result;
    }
    function createTask(data, actor) {
      const fields = taskFields(data);
      const scope = data.scope===undefined?'':taskOutcome(data.scope);
      const at = timestamp();
      const task = { id: id("task"), ...fields, revision: 1, acceptedAt: '', acceptedBy: '', reportedAt: '', reportedBy: '', verifiedAt: '', verifiedBy: '', followupAfter: '', updatedAt: at, updatedBy: actor, noteUpdatedAt: fields.note ? at : '', noteUpdatedBy: fields.note ? actor : '', noteCommentCount: 0, completedAt: fields.status === "done" ? at : "", completedBy: fields.status === "done" ? actor : "", completionReportedBy: "", completionReportSourceId: "", sourceMessageId: "", memoryId: "", suggestionId: "", comments: [], dependencies: [], handoffs: [], blockerFingerprint: '' };
      state.tasks.unshift(task);
      task.priority = 'auto';
      task.schedule = null;
      Object.assign(task,{essential:false,hardDeadline:false,originalDueDate:task.dueDate,deadlineHistory:[],recoveryRequests:[],nextUpAt:'',nextUpBy:'',planReviewAfter:'',followupSentAt:'',ownerRespondedAt:'',scope,completionReview:null});
      if (task.status === 'done') captureCompletion(task, actor);
      return task;
    }
    function recordNoteAttribution(task, actor, at=timestamp()) {
      task.noteUpdatedAt = task.note ? at : '';
      task.noteUpdatedBy = task.note ? actor : '';
      task.noteCommentCount = task.comments.length;
    }
    function patchTask(task, patch, actor, confirmHardDeadline=false) {
      const next = taskFields(patch, task);
      if (next.status === 'done' && task.status !== 'done') requireResolvedDependencies(task);
      if (task.hardDeadline && next.dueDate !== task.dueDate && !confirmHardDeadline) throw new Error('Confirm the vendor or external deadline changed before moving this fixed date.');
      const changed = ["title", "category", "note", "owner", "status", "dueDate", "requiresVerification"].filter((field) => next[field] !== task[field]);
      if (!changed.length) return [];
      const previousStatus = task.status;
      if (next.status!==previousStatus && (next.status==='done'||previousStatus==='done')) {task.planReviewAfter='';task.followupAfter='';task.followupSentAt='';}
      if (changed.includes('dueDate')) task.deadlineHistory.push({from:task.dueDate,to:next.dueDate,at:timestamp(),actor});
      if (changed.includes('owner') || changed.includes('dueDate') || next.status === 'done') closeRecovery(task, 'superseded', actor);
      if(changed.includes('owner')||next.status==='done')delete task.scheduleReconfirmation;
      if (changed.includes('owner')) { task.nextUpAt=''; task.nextUpBy=''; task.ownerRespondedAt=''; task.followupSentAt=''; task.planReviewAfter=''; }
      if (changed.includes('note') && actor === next.owner) task.ownerRespondedAt = timestamp();
      changed.forEach((field) => { task[field] = next[field]; });
      if (changed.includes('note')) recordNoteAttribution(task, actor);
      if(task.status==='done')task.completionReview=null;
      task.revision += 1;
      if (changed.includes('owner')) { task.acceptedAt = ''; task.acceptedBy = ''; task.acceptedSourceId = ''; task.acceptedRecordedBy = ''; task.followupAfter = ''; if (task.status !== 'done') { task.reportedAt = ''; task.reportedBy = ''; } }
      if (changed.includes('status') && task.status !== 'done') { task.verifiedAt = ''; task.verifiedBy = ''; task.reportedAt = ''; task.reportedBy = ''; }
      // A pending report describes its exact note, not a later replacement.
      if (changed.includes('note') && previousStatus !== 'done' && task.reportedAt && !task.verifiedAt) { task.reportedAt = ''; task.reportedBy = ''; }
      if(task.status!=='done'&&!task.reportedAt&&task.completionEvidence){archiveEvidence(task);task.completionEvidence=null;}
      task.updatedAt = timestamp();
      task.updatedBy = actor;
      if (task.status === "done" && previousStatus !== "done") { task.completedAt = task.updatedAt; task.completedBy = actor; task.completionReportedBy = ""; task.completionReportSourceId = ""; }
      else if (task.status !== "done") {
        task.completedAt = ""; task.completedBy = ""; task.completionReportedBy = "";
        if(!task.reportedAt)task.completionReportSourceId = "";
      }
      if (task.status === 'done' && previousStatus !== 'done') captureCompletion(task, actor);
      else if (task.status !== 'done') task.completionResult = null;
      return changed;
    }
    function addTask(data, actor = "jack") {
      actorId(actor);
      if (actor !== 'jack') {
        if (state.event.membersCanCreateTasks !== true) throw new Error('Only the organizer can add tasks.');
        if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(key => !['title','category','note','scope','owner','dueDate','status','dependencies','lessonId','lessonEditedAt'].includes(key))) throw new Error('Teammates can add a task name, context, outcome, category, due date, owner and reviewed links.');
        if (data.owner && data.owner !== actor) throw new Error('Assign the new task to yourself or leave it unassigned.');
        if (data.status !== undefined && data.status !== 'todo') throw new Error('New teammate tasks start as To do. Report progress after creating the task.');
      }
      let memoryId = '';
      if (Object.hasOwn(data,'lessonId') || Object.hasOwn(data,'lessonEditedAt')) {
        if (!Object.hasOwn(data,'lessonId') || !Object.hasOwn(data,'lessonEditedAt') ||
          typeof data.lessonId !== 'string' || !data.lessonId.trim() || typeof data.lessonEditedAt !== 'string')
          throw new Error('Review the source lesson before saving this follow-up.');
        const matches = state.memories.filter(memory => memory.id === data.lessonId);
        const lesson = matches.length === 1 ? matches[0] : null;
        if (!lesson?.active || lesson.outcome === 'did-not-help' || !lesson.change.trim())
          throw new Error('This lesson is no longer available for a follow-up. Review the current lesson before saving.');
        if ((lesson.editedAt || '') !== data.lessonEditedAt)
          throw new Error('This lesson changed after you opened the draft. Review the current lesson before saving.');
        memoryId = lesson.id;
      }
      const links=data.dependencies===undefined?[]:data.dependencies;
      if(!Array.isArray(links)||links.length>8||new Set(links.map(link=>link?.taskId)).size!==links.length||links.some(link=>!link||typeof link!=='object'||Array.isArray(link)||Object.keys(link).some(key=>!['taskId','kind','reason'].includes(key))||typeof link.taskId!=='string'||!['dependency','related'].includes(link.kind)||typeof link.reason!=='string'||!link.reason.trim()||link.reason.length>2000))throw new Error('Review up to eight different linked tasks and explain each relationship.');
      for(const link of links)requireActiveLinkTarget(taskById(link.taskId));
      if(links.length&&data.status==='done')throw new Error('New work with reviewed links must start incomplete.');
      if(data.eventActivity!==undefined&&data.eventActivity!==true)throw new Error('Review the event activity setting.');
      const schedule = data.schedule === undefined ? null : scheduleFields(data.schedule, actor);
      const task = createTask(data, actor);
      // Check all links before recording any of them. A legacy unavailable link
      // must not let a coincident new ID introduce a cycle or partial creation.
      if(links.some(link=>link.kind!=='related'&&dependsOn(link.taskId,task.id))){state.tasks.shift();throw new Error('These tasks would depend on each other. Choose different linked work.');}
      task.schedule = schedule;
      task.memoryId = memoryId;
      if(data.eventActivity===true)task.eventActivity=true;
      for(const link of links)linkDependency(task,taskById(link.taskId),actor,false,'',link.kind,clean(link.reason,2000));
      entry(actor, `created ${task.title}`, task.id, "created");
      syncBlocker(task, actor);
      if(['progress','blocked'].includes(task.status)&&task.note)suggestHandoffs(task,task.note,actor,'note','');
      save();
      return copy(task);
    }
    function scheduleFields(data, actor, previous=null) {
      if (actor !== 'jack') throw new Error('Only the organizer can change the schedule.');
      if (!validSchedule(data)) throw new Error('Use a valid start time, a later end time (optional), and a location under 241 characters.');
      if (data && !validZone(state.event.timeZone)) throw new Error('Set the event time zone in Project settings first.');
      const calendar=globalThis.GatherCalendar, issue=calendar.scheduleTimeIssue(data,state.event.timeZone,previous);
      if(issue)throw new Error(calendar.scheduleTimeMessage(issue,state.event.timeZone));
      return data ? {start:data.start,end:data.end,location:data.location.trim()} : null;
    }
    function rememberAcceptedSchedule(task) {
      if(!task.owner||task.status==='done'||task.reportedAt||task.verifiedAt||!(task.acceptedAt||task.nextUpAt))return false;
      task.scheduleReconfirmation={owner:task.owner,previous:copy(task.schedule),timeZone:state.event.timeZone};
      return true;
    }
    function setTaskSchedule(taskId, data, actor = 'jack') {
      actorId(actor);
      const task = taskById(taskId);
      if(task.archivedAt)throw new Error('Archived tasks cannot be rescheduled.');
      const schedule = scheduleFields(data, actor, task.schedule);
      if (JSON.stringify(task.schedule) === JSON.stringify(schedule)) return copy(task);
      const hadSchedule=!!task.schedule;
      const reconfirm=rememberAcceptedSchedule(task);
      task.schedule = schedule;
      if(reconfirm){
        for(const key of ['acceptedAt','acceptedBy','acceptedSourceId','acceptedRecordedBy','nextUpAt','nextUpBy'])task[key]='';
        const change=schedule?(hadSchedule?'Activity time or location changed.':'Activity added to the schedule.'):'Activity removed from the schedule.';
        task.comments.push({id:id('comment'),actor,at:timestamp(),kind:'plan-decision',
          text:change+' Review the current plan and accept responsibility again. Progress is unchanged.'});
      }
      task.revision += 1;
      entry(actor, `${schedule ? 'scheduled' : 'removed from the schedule:'} ${task.title}${reconfirm?' · owner needs to reconfirm':''}`, task.id, 'schedule');
      // Changing the timetable is not progress, a completion report, or a dependency result.
      save(true, false);
      return copy(task);
    }
    function replaceTaskOutcome(task, scope, actor) {
      if(scope===task.scope)return false;
      const previous=task.scope,at=timestamp();
      task.scope=scope;
      task.completionReview=null;
      for(const key of ['acceptedAt','acceptedBy','acceptedSourceId','acceptedRecordedBy','nextUpAt','nextUpBy'])task[key]='';
      task.comments.push({id:id('comment'),actor,at,text:'Required outcome changed. Review it and accept responsibility again.\nPrevious outcome: '+(previous||'Not recorded')+'\nNew outcome: '+(scope||'Not recorded')});
      return true;
    }
    function setTaskOutcome(taskId, value, actor = 'jack') {
      actorId(actor);
      if(actor!=='jack')throw new Error('Only the organizer can change an existing task outcome.');
      const task=taskById(taskId),scope=taskOutcome(value);
      if(task.status==='done'||task.reportedAt)throw new Error('Review the completion report or reopen the task before changing its required outcome.');
      if(!replaceTaskOutcome(task,scope,actor))return copy(task);
      task.revision++;
      entry(actor,'clarified the required outcome for '+task.title,task.id,'task-outcome');
      // An outcome change is not progress, a completion report or an owner response.
      save(true,false);return copy(task);
    }
    function setTaskPriority(taskId, input, actor = 'jack') {
      actorId(actor);
      if (actor !== 'jack') throw new Error('Only the organizer can change task priority.');
      const data = typeof input === 'string' ? {priority:input} : input;
      if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(key=>!['priority','essential','hardDeadline'].includes(key))) throw new Error('Choose valid priority settings.');
      const priority=data.priority;
      if (!['auto', 'high', 'low'].includes(priority)) throw new Error('Choose Automatic, High, or Low priority.');
      const task = taskById(taskId);
      for (const key of ['essential','hardDeadline']) if (data[key] !== undefined && typeof data[key] !== 'boolean') throw new Error('Choose valid priority settings.');
      if (data.hardDeadline && !task.dueDate) throw new Error('Set a due date before marking a fixed deadline.');
      const next={priority,essential:data.essential??task.essential,hardDeadline:data.hardDeadline??task.hardDeadline};
      if (Object.entries(next).every(([key,value])=>task[key]===value)) return copy(task);
      Object.assign(task,next);
      task.revision += 1;
      // A planning change is not a progress update or completion report.
      entry(actor, priority === 'auto' ? `restored automatic priority for ${task.title}` : `set ${task.title} to ${priority} priority`, task.id, 'priority');
      save();
      return copy(task);
    }
    function closeRecovery(task, status, actor) {
      for (const request of task.recoveryRequests || []) if (request.status === 'pending') Object.assign(request,{status,resolvedAt:timestamp(),resolvedBy:actor});
    }
    function actionable(task) {
      return !task.archivedAt && task.status !== 'done' && task.status !== 'blocked' && !(task.reportedAt && task.requiresVerification && !task.verifiedAt) &&
        !(task.recoveryRequests || []).some(r=>r.status==='pending'&&r.kind==='help') &&
        !(task.dependencies || []).some(link=>link.kind!=='related'&&!dependencyResolved(state.tasks.find(other=>other.id===link.taskId)));
    }
    function setNextUp(taskId, data, actor='jack') {
      actorId(actor); const task=taskById(taskId);
      if (task.owner!==actor) throw new Error('Only the assigned owner can choose their next tasks.');
      if (!data || typeof data.enabled!=='boolean' || Object.keys(data).some(key=>!['enabled','replaceTaskId'].includes(key))) throw new Error('Choose whether to add or remove this task.');
      if (!data.enabled) {
        if (!task.nextUpAt) return copy(task);
        task.nextUpAt='';task.nextUpBy='';task.revision++;entry(actor,`removed ${task.title} from Next up`,task.id,'next-up');save();return copy(task);
      }
      if (!actionable(task)) throw new Error('Resolve this task’s blocker or pending completion before adding it to Next up.');
      if (task.nextUpAt) return copy(task);
      const active=state.tasks.filter(t=>t.owner===actor&&t.nextUpAt&&actionable(t));
      const replace=data.replaceTaskId?active.find(t=>t.id===data.replaceTaskId):null;
      if (data.replaceTaskId&&!replace) throw new Error('Choose one of your current next tasks to swap.');
      if (active.length>=3&&!replace) throw new Error('You already have three next tasks. Choose one to swap.');
      if (replace) {replace.nextUpAt='';replace.nextUpBy='';replace.revision++;}
      task.nextUpAt=timestamp();task.nextUpBy=actor;task.revision++;
      if (!task.acceptedAt) {task.acceptedAt=timestamp();task.acceptedBy=actor;task.acceptedSourceId='';task.acceptedRecordedBy='';delete task.scheduleReconfirmation;}
      entry(actor,`committed to ${task.title} next${replace?`; moved ${replace.title} back to other work`:''}`,task.id,'next-up');save();return copy(task);
    }
    function requestRecovery(taskId, data, actor='jack') {
      actorId(actor);const task=taskById(taskId);
      if (task.owner!==actor) throw new Error('Only the assigned owner can request a plan change.');
      if (task.status==='done'||task.reportedAt&&task.requiresVerification&&!task.verifiedAt) throw new Error('This task is complete or awaiting verification.');
      if (!data || !['date','help'].includes(data.kind) || Object.keys(data).some(key=>!['kind','note','proposedDate'].includes(key))) throw new Error('Choose a date proposal or help request.');
      const note=clean(data.note,3000),proposedDate=data.kind==='date'?clean(data.proposedDate,20):'';
      if (!note) throw new Error('Add a short explanation for the organizer.');
      if (data.kind==='date'&&(!proposedDate||!validDate(proposedDate)||proposedDate===task.dueDate)) throw new Error('Propose a different valid date.');
      const pending=task.recoveryRequests.find(r=>r.status==='pending');
      if (pending&&pending.kind===data.kind&&pending.note===note&&pending.proposedDate===proposedDate) return copy(task);
      closeRecovery(task,'superseded',actor);
      task.recoveryRequests.push({id:id('request'),kind:data.kind,note,proposedDate,originalDueDate:task.dueDate,originalOwner:task.owner,createdAt:timestamp(),createdBy:actor,status:'pending'});
      task.ownerRespondedAt=timestamp();task.revision++;
      entry(actor,data.kind==='date'?`proposed ${proposedDate} for ${task.title}`:`asked for help with ${task.title}`,task.id,'recovery-request');save();return copy(task);
    }
    function resolveRecovery(taskId, data, actor='jack') {
      actorId(actor);if(actor!=='jack')throw new Error('Only the organizer can decide a plan change.');
      const task=taskById(taskId);
      if (!data || !['date','reassign','scope','checkin'].includes(data.action) || Object.keys(data).some(key=>!['action','requestId','dueDate','owner','scope','note','reviewAfter','confirmHardDeadline'].includes(key))) throw new Error('Choose a valid next step.');
      const request=data.requestId?task.recoveryRequests.find(r=>r.id===data.requestId):null;
      if (data.requestId&&(!request||request.status!=='pending')) throw new Error('This request was already handled or replaced. Reload the task.');
      if (!data.requestId&&task.recoveryRequests.some(r=>r.status==='pending')) throw new Error('Review the current request before changing the plan.');
      if (task.status==='done'||task.reportedAt&&task.requiresVerification&&!task.verifiedAt) throw new Error('This task is complete or awaiting verification.');
      if (request&&(request.originalDueDate!==task.dueDate||request.originalOwner!==task.owner))throw new Error('The task changed after this request. Ask the owner to confirm it again.');
      const note=clean(data.note,3000),reviewAfter=clean(data.reviewAfter,20),scope=data.action==='scope'?taskOutcome(data.scope):clean(data.scope,3000);
      if (!note) throw new Error('Add a short decision for the owner.');
      if (!reviewAfter||!validDate(reviewAfter))throw new Error('Choose a valid next check-in date.');
      let patch=null;
      if (data.action==='date') {
        const dueDate=clean(data.dueDate,20);
        if (!dueDate||!validDate(dueDate)||dueDate===task.dueDate) throw new Error('Choose a different valid due date.');
        if (task.hardDeadline&&data.confirmHardDeadline!==true)throw new Error('Confirm the external deadline has changed before moving this fixed date.');
        patch={dueDate};
      }
      if (data.action==='reassign') {
        if (!data.owner||data.owner===task.owner||!state.members.some(m=>m.id===data.owner&&m.active!==false)) throw new Error('Choose a different active teammate.');
        patch={owner:data.owner};
      }
      if (data.action==='scope'&&!scope)throw new Error('Describe the smaller outcome that is still needed.');
      // Validate everything before changing the request or the task.
      if (patch) taskFields(patch,task);
      if (request)Object.assign(request,{status:'resolved',resolvedAt:timestamp(),resolvedBy:actor,decision:data.action,decisionNote:note});
      if (patch) {const progress={updatedAt:task.updatedAt,updatedBy:task.updatedBy};patchTask(task,patch,actor,data.confirmHardDeadline===true);Object.assign(task,progress);}
      if (data.action==='scope')replaceTaskOutcome(task,scope,actor);
      task.planReviewAfter=reviewAfter;task.followupAfter=reviewAfter;task.followupSentAt=timestamp();task.revision++;
      const text=`Plan agreed: ${data.action==='date'?'Due '+patch.dueDate:data.action==='reassign'?'Reassigned to '+state.members.find(m=>m.id===patch.owner).name:data.action==='scope'?'Required outcome: '+scope:'Keep the current plan'}. ${note}\nNext check-in: ${reviewAfter}.`;
      task.comments.push({id:id('comment'),actor,text,at:timestamp(),kind:'plan-decision'});
      entry(actor,text,task.id,'plan-decision');save();return copy(task);
    }
    function deleteTask(taskId, expectedRevision, actor = 'jack') {
      actorId(actor);
      if (actor !== 'jack') throw new Error('Only the organizer can delete tasks.');
      const task = taskById(taskId);
      if (expectedRevision !== task.revision) throw new Error('This task changed. Reopen it and review before deleting.');
      state.tasks = state.tasks.filter(item => item.id !== taskId);
      state.drafts = state.drafts.filter(draft => draft.taskId !== taskId);
      for (const remaining of state.tasks) {
        const dependencies = remaining.dependencies.filter(link => link.taskId !== taskId);
        let changed = false;
        if (dependencies.length !== remaining.dependencies.length) {
          remaining.dependencies = dependencies;
          dependencyComment(remaining, `Removed link to deleted task “${task.title}”. This task’s status is unchanged.`, actor, taskId, 'dependency-removed');
        }
        for (const handoff of remaining.handoffs) {
          if (handoff.status === 'superseded') continue;
          if (handoff.taskId === taskId || handoff.resolvedTaskId === taskId) {
            handoff.status = 'superseded';
            changed = true;
          } else if (handoff.matchIds?.includes(taskId)) {
            handoff.matchIds = handoff.matchIds.filter(id => id !== taskId);
            changed = true;
          }
        }
        if (changed) remaining.revision++;
      }
      // Keep incoming email and past decisions. Never reapply an old proposal
      // automatically or silently turn an update into a new task.
      entry(actor, `deleted ${task.title}`, '', 'deleted');
      save();
      return { id: task.id };
    }
    function requirePendingReportReassignmentConfirmation(task, owner, confirmed) {
      if (owner !== undefined && clean(owner,80) !== task.owner &&
          task.status !== 'done' && task.requiresVerification && task.reportedAt && !task.verifiedAt && confirmed !== true) {
        throw new Error('Changing the owner takes the pending completion report out of review. Review the report first or confirm the owner change.');
      }
    }
    function updateTask(taskId, patch, actor = "jack") {
      actorId(actor);
      const task = taskById(taskId);
      if (actor !== 'jack') {
        if (task.owner !== actor) throw new Error('Only the assigned owner can report progress on this task.');
        if (Object.keys(patch).some(field => !['status', 'note'].includes(field))) throw new Error('Only the organizer can edit task details.');
        if (task.status === 'done') throw new Error('This task is complete. Add a comment or ask the organizer to reopen it.');
        if (patch.status === 'done') throw new Error('Use Report complete to record your completion.');
        if (!['progress', 'blocked'].includes(patch.status) || !clean(patch.note)) throw new Error('Report progress or a blocker with a short note.');
      }
      if (task.requiresVerification && !task.verifiedAt && task.status !== 'done' && patch.status === 'done') throw new Error('This task requires a completion report and organizer verification. Open the task and use Verify completion.');
      requirePendingReportReassignmentConfirmation(task, patch.owner, patch.confirmPendingReportReassignment);
      if (task.status === 'done' && !task.verifiedAt && !task.requiresVerification && taskFields(patch,task).requiresVerification) throw new Error('Reopen this task before requiring organizer verification.');
      if (patch.requiresVerification !== undefined && taskFields(patch,task).requiresVerification !== task.requiresVerification && actor !== 'jack') throw new Error('Only the organizer can change verification requirements.');
      const previousStatus = task.status;
      const supersedesReport = task.owner === actor && task.reportedAt && Object.keys(patch).every(field => ['status', 'note'].includes(field)) && ['progress', 'blocked'].includes(patch.status) && clean(patch.note);
      const changed = patchTask(task, patch, actor,patch.confirmHardDeadline===true);
      const ownerReport=task.owner===actor&&Object.keys(patch).every(field=>['status','note'].includes(field))&&['progress','blocked'].includes(patch.status)&&clean(patch.note);
      if(ownerReport&&!changed.length&&!supersedesReport){task.ownerRespondedAt=timestamp();task.updatedAt=timestamp();task.updatedBy=actor;task.revision++;changed.push('note');}
      if (supersedesReport) {
        task.reportedAt = ''; task.reportedBy = ''; task.completionReportSourceId = '';
        archiveEvidence(task);task.completionEvidence=null;task.completionEvidenceReviewAt='';
        task.revision++; task.updatedAt = timestamp(); task.updatedBy = actor; if (!changed.length) changed.push('note');
      }
      if (ownerReport) recordNoteAttribution(task, actor, task.updatedAt);
      // Status/assignment edits must not turn an old context note into a blocker.
      const blockerReport = patch.note !== undefined && (changed.includes('note') ||
        patch.status === 'blocked' && Object.keys(patch).every(field => ['status','note'].includes(field)));
      const linked = blockerReport ? syncBlocker(task, actor) : false;
      if (changed.includes('note') && ['progress','blocked'].includes(task.status)) suggestHandoffs(task, task.note, actor, 'note', '');
      if (task.status !== 'blocked') task.blockerFingerprint = '';
      if (changed.length || linked) {
        let text = `updated ${task.title}`;
        let type = "updated";
        if (changed.includes("status")) {
          text = task.status === "done" ? `completed ${task.title}` : previousStatus === "done" ? `reopened ${task.title}` : `marked ${task.title} ${task.status === "progress" ? "in progress" : task.status === "blocked" ? "blocked" : "to do"}`;
          type = task.status === "done" ? "completed" : "status";
        } else if (changed.includes("owner")) {
          text = task.owner ? `assigned ${task.title} to ${state.members.find((person) => person.id === task.owner).name}` : `removed the owner from ${task.title}`;
          type = "assigned";
        }
        entry(actor, text, task.id, type);
        save();
      }
      return copy(task);
    }
    function addComment(taskId, text, actor = "jack") {
      actorId(actor);
      const task = taskById(taskId);
      const body = clean(text, 5000);
      if (!body) throw new Error("Write an update before posting.");
      const comment = { id: id("comment"), actor, text: body, at: timestamp() };
      task.comments.push(comment);
      if (task.status !== 'done') suggestHandoffs(task, body, actor, 'comment', comment.id);
      if (actor===task.owner) task.ownerRespondedAt=comment.at;
      task.updatedAt = comment.at;
      task.updatedBy = actor;
      entry(actor, `posted an update on ${task.title}`, task.id, "comment");
      save();
      return copy(comment);
    }
    function saveDraft(taskId, text, actor = "jack") {
      actorId(actor);
      const task = taskById(taskId);
      if (String(text ?? '').trim().length > 5000) throw new Error('Use 5,000 characters or fewer. Your draft has not been saved.');
      const body = clean(text, 5000);
      if (!body) throw new Error("Write a message before saving a draft.");
      let draft = state.drafts.find((item) => item.taskId === taskId);
      if (draft) { if(draft.text!==body)delete draft.manuallySentAt;Object.assign(draft, { text: body, at: timestamp() }); }
      else { draft = { id: id("draft"), taskId, text: body, at: timestamp() }; state.drafts.unshift(draft); }
      entry(actor, `saved follow-up draft for ${task.title}`, task.id, "draft");
      save();
      return copy(draft);
    }
    function proposeMessage(message, selectedTaskId) {
      // Only inspect the new text; quoted earlier messages must not reassert old claims.
      const fresh = message.body.split(/(?:^|\n)[ \t]*(?:On .+wrote:|From:|>)/i)[0];
      const body = fresh.toLowerCase().replace(/[’‘]/g,"'");
      const subject = message.subject.toLowerCase();
      const threadTasks = [...new Set(state.messages.filter(item => item.id !== message.id && item.threadId === message.threadId && (item.appliedTaskId||item.linkedTaskId)).map(item => item.appliedTaskId||item.linkedTaskId))];
      const topic = /bus|northstar|transport/.test(subject) ? "bus" : /diet|allergen/.test(subject) ? "dietary" : /cater|menu/.test(subject) ? "catering" : /volunteer|briefing/.test(subject) ? "briefing" : "";
      const existing = state.tasks.find(task => task.id === selectedTaskId) || (threadTasks.length === 1 ? state.tasks.find(task => task.id === threadTasks[0]) : null) || (threadTasks.length > 1 ? null : state.tasks.find(task => task.id === topic) || state.tasks.find(task => normalize(message.subject).includes(normalize(task.title))));
      const person = state.members.find((member) => assignableMember(member) && (normalize(message.sender).includes(normalize(member.name)) || normalize(message.sender).split(" ").includes(member.name.split(" ")[0].toLowerCase())));
      const blockerText=body.replace(/\b(?:no longer|not) (?:blocked|waiting|pending)\b/g,'');
      const isBlocked = /\b(blocked|waiting|pending|cannot|can't)\b|need.*approv|not (?:yet )?(?:complete|done|confirmed)|still need/.test(blockerText);
      const completionCaveat=/\b(?:not|never|isn't|aren't|wasn't|weren't|haven't|hasn't|can't|cannot|will|would|could|should|please|if|can|after|once|unless|until|might|may|except|but|however|still|remaining)\b|\?/;
      const unresolved=/\b(?:not|never|cannot|except|remaining|pending|waiting|blocked|still need|nobody|no one|none|cancelled|canceled|unconfirmed)\b|\b\w+n't\b/.test(blockerText);
      const partialClaim=sentence=>/\b(?:almost|nearly|partly|partially|mostly|halfway|tentatively)\b/.test(sentence)||[...sentence.matchAll(/\b(\d+(?:\.\d+)?)\s*%/g)].some(match=>Number(match[1])<100);
      const isDone = !unresolved && !partialClaim(body) && (body.match(/[^.!?\n]+[.!?]?/g)||[]).some(sentence => /\b(complete|completed|finished|done|confirmed)\b/.test(sentence) && !completionCaveat.test(sentence));
      const acceptanceCaveat=/\b(?:not|never|cannot|if|after|once|unless|until|might|may|would|could|except|but|however|maybe|possibly)\b|\b\w+n't\b|\?/;
      const accepted = !acceptanceCaveat.test(body)&&/\bi(?:'m| am) on it\b|\bi (?:accept|can take|will handle)\b/.test(body);
      const mentionedDates=[...new Set((body.match(/\b\d{4}-\d{2}-\d{2}\b|\btomorrow\b/g)||[]))];
      const deadlineSentence=(body.match(/[^.!?\n]+[.!?]?/g)||[]).find(sentence=>
        /\b(?:(?:due(?:\s+date)?|deadline)(?:\s+(?:is|on|by|for))?\s*:?\s*|(?:send|submit|finish|finished|complete|completed|deliver|confirm|respond|reply|ready|needed)\b[^.!?\n]{0,60}\bby\s+)(?:\d{4}-\d{2}-\d{2}|tomorrow)\b/.test(sentence)&&
        !/\b(?:no|not|never|old|previous|original|ignore|ignored|cancelled|canceled|obsolete|was|had|if|unless|might|may|could|would|tentative|possibly)\b|\b\w+n't\b|\?/.test(sentence));
      let proposedDate=existing?.dueDate||'';
      if(mentionedDates.length===1&&deadlineSentence){
        if(mentionedDates[0]==='tomorrow'){const tomorrow=new Date(message.receivedAt);tomorrow.setUTCDate(tomorrow.getUTCDate()+1);proposedDate=tomorrow.toISOString().slice(0,10);}
        else if(validDate(mentionedDates[0]))proposedDate=mentionedDates[0];
      }
      return { analysisVersion:4, mode: existing ? "update" : "new", taskId: existing?.id || "", title: existing?.title || clean(message.subject.replace(/^(?:(?:re|fw|fwd):\s*)+/gi, ""), 200), owner: existing?.owner || person?.id || "", dueDate: proposedDate, status: isBlocked ? "blocked" : isDone ? "done" : accepted ? 'progress' : existing?.status || "todo", note: fresh || existing?.note || '', baseRevision: existing?.revision || 0, signal: isBlocked ? 'blocker' : isDone ? 'completion-report' : accepted ? 'acceptance' : 'unclear', reason: threadTasks.length > 1 ? 'This conversation has been linked to multiple tasks. Choose the correct one.' : existing ? `${threadTasks.length ? 'Matched the existing conversation' : 'Matched the subject'}. ${isBlocked ? 'A condition or blocker is still unresolved.' : isDone ? 'The sender reports completion; this is not independent verification.' : accepted ? 'The sender appears to accept the work.' : 'No clear status change. Check the proposal.'}` : 'No reliable existing-task match. Choose a task or create one.' };
    }
    function addMessage(data, actor = "jack") {
      actorId(actor);
      if (data.externalId) { const duplicate = state.messages.find(item => item.externalId === clean(data.externalId, 300)); if (duplicate) return copy(duplicate); }
      const messageId = id('email');
      const receivedAt=data.receivedAt && !Number.isNaN(Date.parse(data.receivedAt)) ? new Date(data.receivedAt).toISOString() : timestamp();
      const message = { id: messageId, sender: clean(data.sender, 200) || "Pasted email", subject: clean(data.subject, 200), body: clean(data.body, 15000), receivedAt, threadId: clean(data.threadId,200) || `thread-${messageId}`, sourceType: data.externalId?.startsWith('review:')?'gmail-reviewed':'pasted', externalId: clean(data.externalId,300) };
      if (!message.subject || !message.body) throw new Error("Add an email subject and message.");
      if(data.taskId){taskById(data.taskId);message.linkedTaskId=data.taskId;}
      message.suggested = proposeMessage(message,data.taskId);
      state.messages.unshift(message);
      entry(actor, `added email for review: ${message.subject}`, "", "email-imported");
      save();
      return copy(message);
    }
    function refreshProposal(messageId, taskId) {
      assertFresh();
      const message = state.messages.find(item => item.id === messageId);
      if (!message || message.appliedTaskId || message.ignoredAt) throw new Error('Only pending messages can be reviewed.');
      if(taskId){taskById(taskId);message.linkedTaskId=taskId;}
      message.suggested = proposeMessage(message, taskId || message.linkedTaskId || message.suggested.taskId);
      save(); return copy(message);
    }
    function ignoreMessage(messageId, actor = 'jack') {
      actorId(actor);
      const message = state.messages.find(item => item.id === messageId);
      if (!message || message.appliedTaskId) throw new Error('This message has already been applied or is unavailable.');
      message.ignoredAt = timestamp(); message.ignoredBy = actor; save(); return copy(message);
    }
    function applyMessage(messageId, approved = {}, actor = "jack") {
      actorId(actor);
      const message = state.messages.find((item) => item.id === messageId);
      if (!message) throw new Error("That email could not be found.");
      if (message.appliedTaskId) return copy(taskById(message.appliedTaskId));
      if (message.ignoredAt) throw new Error('This message was set aside. It cannot change the plan.');
      if (message.suggested.analysisVersion !== 4) throw new Error('Refresh this suggestion before accepting. Its email analysis is out of date.');
      const proposed = Object.fromEntries(['mode','taskId','title','owner','status','dueDate','note','category'].map(field => [field,approved[field] ?? message.suggested[field]]).filter(([,value])=>value!==undefined));
      const completionReport = proposed.status === 'done' && (message.suggested.signal === 'completion-report' || (!message.suggested.signal && message.suggested.status === 'done') || (approved.status === 'done' && message.suggested.status !== 'done'));
      if (!["new", "update"].includes(proposed.mode)) throw new Error("Choose whether to create or update a task.");
      let task, before;
      if (proposed.mode === "update") {
        task = taskById(proposed.taskId);
        const expected = Number(approved.expectedRevision ?? (proposed.taskId === message.suggested.taskId ? message.suggested.baseRevision : task.revision));
        if (expected !== task.revision) throw new Error('The task changed after this proposal. Refresh the comparison and review it again.');
        const newer = state.messages.some(item => item.appliedTaskId === task.id && item.receivedAt > message.receivedAt);
        if (newer && approved.confirmConflict !== true && approved.confirmConflict !== 'on') throw new Error('A newer email is already in the plan. Confirm that you intend to apply this older message.');
        requirePendingReportReassignmentConfirmation(task, proposed.owner, approved.confirmPendingReportReassignment);
        if (proposed.status === 'done' && task.status !== 'done') requireResolvedDependencies(task);
        if (task.requiresVerification && proposed.status === 'done' && task.status !== 'done') proposed.status = 'progress';
        before = copy({title:task.title,owner:task.owner,status:task.status,dueDate:task.dueDate,note:task.note,category:task.category,revision:task.revision});
        patchTask(task, proposed, actor,approved.confirmHardDeadline===true);
      } else {
        task = createTask(proposed, actor);
      }
      task.sourceMessageId = message.id;
      task.updatedAt = timestamp();
      task.updatedBy = actor;
      const ownerMail=task.owner&&normalize(message.sender)===normalize(state.members.find(item=>item.id===task.owner)?.name);
      const received=Math.min(Date.parse(message.receivedAt),Date.parse(timestamp()));
      if(ownerMail&&received>Date.parse(task.ownerRespondedAt||'1970-01-01'))task.ownerRespondedAt=new Date(received).toISOString();
      if (before) message.before = before;
      if (completionReport && !task.verifiedAt) {
        if(before&&task.revision===before.revision)task.revision++;
        delete task.scheduleReconfirmation;
        closeRecovery(task,'superseded',actor);
        task.reportedAt = task.updatedAt; task.reportedBy = message.sender;
        task.completionReportSourceId = message.id;
        // Keep exact message IDs separately from evidence records. Earlier readers
        // can still read this task; they strictly validate the evidence shape.
        if(validCompletionEmailId(message.id))
          task.completionReportEmailHistory=[message.id,...(task.completionReportEmailHistory||[]).filter(id=>id!==message.id)].slice(0,10);
        archiveEvidence(task);
        // The organizer-approved note is the report. Earlier links and files
        // are kept in history, not silently attached to this email.
        task.completionEvidence = {...completionEvidence({note:completionExcerpt(task.note)}),at:task.reportedAt,actor};
        task.completionEvidenceReviewAt = '';
        task.completionReview=null;
        task.verifiedAt = ''; task.verifiedBy = '';
      }
      if (completionReport && task.status === "done" && !task.verifiedAt) {
        task.completedAt = task.updatedAt;
        task.completedBy = actor;
        task.completionReportedBy = message.sender;
      }
      if (completionReport && task.status === 'done' && !task.verifiedAt) captureCompletion(task, actor, message.sender);
      message.appliedTaskId = task.id;
      // An acceptance email does not confirm that the owner reviewed a revised slot.
      if (message.suggested.signal === 'acceptance' && ownerMail && !task.scheduleReconfirmation && received>Date.parse(task.acceptedAt||'1970-01-01')) { task.acceptedAt = new Date(received).toISOString(); task.acceptedBy = task.owner; task.acceptedSourceId = message.id; task.acceptedRecordedBy = actor; }
      message.appliedAt = timestamp();
      message.appliedBy = actor;
      message.approved = {...copy(proposed),...Object.fromEntries(['title','owner','status','dueDate','note','category'].map(field=>[field,task[field]]))};
      entry(actor, `applied ${message.sender}’s email to ${task.title}${task.status === "done" ? " and recorded it complete" : ""}`, task.id, "email-applied");
      syncBlocker(task, actor);
      if(['progress','blocked'].includes(task.status)&&(!before||before.note!==task.note))suggestHandoffs(task,task.note,actor,'note','');
      message.appliedRevision = task.revision;
      save();
      return copy(task);
    }
    function claimTask(taskId, actor = 'jack') {
      actorId(actor); const task = taskById(taskId);
      if (task.archivedAt) throw new Error('Archived tasks cannot be claimed.');
      if (task.owner) throw new Error('This task already has an owner. Refresh to see who claimed it.');
      if (task.status === 'done') throw new Error('Completed tasks cannot be claimed.');
      if (task.reportedAt || task.verifiedAt) throw new Error('Review the completion report before claiming this task.');
      patchTask(task, { owner: actor }, actor);
      task.acceptedAt = timestamp(); task.acceptedBy = actor;
      task.acceptedSourceId = ''; task.acceptedRecordedBy = '';
      entry(actor, `claimed ${task.title}`, task.id, 'claimed');
      save(); return copy(task);
    }
    function acceptTask(taskId, actor = 'jack') {
      actorId(actor); const task = taskById(taskId);
      if (task.owner !== actor) throw new Error('Only the assigned owner can accept this commitment.');
      if (task.archivedAt) throw new Error('Archived tasks cannot be accepted.');
      if (!task.acceptedAt) { task.acceptedAt = timestamp(); task.acceptedBy = actor; task.acceptedSourceId = ''; task.acceptedRecordedBy = ''; delete task.scheduleReconfirmation; task.revision++; entry(actor, `accepted responsibility for ${task.title}`, task.id, 'accepted'); save(); }
      return copy(task);
    }
    function assignTasks(input, actor = 'jack') {
      actorId(actor);
      if(actor!=='jack')throw new Error('Only the organizer can assign tasks.');
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['owner','tasks'].includes(key))||typeof input.owner!=='string'||!input.owner||!state.members.some(member=>member.id===input.owner&&member.active!==false))throw new Error('Choose an active teammate.');
      const selections=input.tasks;
      if(!Array.isArray(selections)||!selections.length||selections.length>100||selections.some(item=>!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(key=>!['id','revision'].includes(key))||typeof item.id!=='string'||!item.id||!Number.isSafeInteger(item.revision)||item.revision<1)||new Set(selections.map(item=>item.id)).size!==selections.length)throw new Error('Choose between 1 and 100 different tasks with their reviewed revisions.');
      const tasks=selections.map(item=>taskById(item.id));
      // Preflight the entire review before changing any task or history.
      for(const [index,task] of tasks.entries()){
        if(task.revision!==selections[index].revision)throw new Error('A selected task changed. Refresh and review the assignments again.');
        if(task.archivedAt)throw new Error('A selected task is archived. Refresh and review the assignments again.');
        if(task.status==='done'||task.reportedAt||task.verifiedAt)throw new Error('Completed or reported work must be reviewed separately, not reassigned in a batch.');
        taskFields({owner:input.owner},task);
      }
      const changed=tasks.filter(task=>task.owner!==input.owner),name=state.members.find(member=>member.id===input.owner).name;
      for(const task of changed){
        const progress={updatedAt:task.updatedAt,updatedBy:task.updatedBy};
        patchTask(task,{owner:input.owner},actor);Object.assign(task,progress);
        entry(actor,`assigned ${task.title} to ${name}; responsibility needs acceptance`,task.id,'assigned');
      }
      if(changed.length)save();
      return {changedTaskCount:changed.length,tasks:tasks.map(copy)};
    }
    function acceptTasks(selections, actor = 'jack') {
      actorId(actor);
      if(!Array.isArray(selections)||!selections.length||selections.length>100||selections.some(item=>!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(key=>!['id','revision'].includes(key))||typeof item.id!=='string'||!item.id||!Number.isSafeInteger(item.revision)||item.revision<1)||new Set(selections.map(item=>item.id)).size!==selections.length)throw new Error('Choose between 1 and 100 different tasks with their reviewed revisions.');
      const tasks=selections.map(item=>taskById(item.id));
      for(const [index,task] of tasks.entries()){
        if(task.owner!==actor)throw new Error('Only the assigned owner can accept these commitments.');
        if(task.revision!==selections[index].revision)throw new Error('A selected task changed. Refresh and review your assignments before accepting.');
        if(task.archivedAt)throw new Error('A selected task is archived. Refresh and review your open assignments.');
        if(task.status==='done'||task.reportedAt||task.verifiedAt)throw new Error('A selected task has a completion report. Refresh and review your open assignments.');
      }
      const pending=tasks.filter(task=>!task.acceptedAt);
      for(const task of pending){
        task.acceptedAt=timestamp();task.acceptedBy=actor;task.acceptedSourceId='';task.acceptedRecordedBy='';delete task.scheduleReconfirmation;task.revision++;
        entry(actor,`accepted responsibility for ${task.title}`,task.id,'accepted');
      }
      if(pending.length)save();
      return tasks.map(copy);
    }
    function completionExcerpt(note) {
      const marker=' [Excerpt of the reviewed task note.]';
      const text=note.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'\ufffd');
      return text.length>3000?text.slice(0,3000-marker.length)+marker:text;
    }
    function archiveEvidence(task) {
      if(task.completionEvidence)task.completionEvidenceHistory=[copy(task.completionEvidence),...(task.completionEvidenceHistory||[])].slice(0,10);
    }
    function requireCompletionTaskRevision(task,expectedRevision) {
      if(expectedRevision!==undefined&&(!Number.isSafeInteger(expectedRevision)||expectedRevision<1||
        task.revision!==expectedRevision||task.archivedAt))
        throw new Error('The completion task changed. Review it before submitting.');
    }
    function setCompletionEvidence(taskId, input, actor='jack',expectedRevision) {
      actorId(actor);const task=taskById(taskId),details=completionEvidence(input);
      requireCompletionTaskRevision(task,expectedRevision);
      if(actor!=='jack'&&task.owner!==actor)throw new Error('Only the assigned owner or organizer can edit this submission.');
      if(task.status!=='done'&&!task.reportedAt)throw new Error('Report completion before editing a submission.');
      archiveEvidence(task);task.completionEvidence={...details,at:timestamp(),actor};task.completionEvidenceReviewAt='';task.revision++;
      task.updatedAt=timestamp();task.updatedBy=actor;
      entry(actor,'updated the completion submission',task.id,'completion-evidence');save();return copy(task);
    }
    function reviewCompletionEvidence(taskId, expectedRevision, actor='jack') {
      actorId(actor);if(actor!=='jack')throw new Error('Only the organizer can acknowledge a completion amendment.');
      const task=taskById(taskId);
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1||task.revision!==expectedRevision)throw new Error('This task changed. Reopen it and review the current submission before acknowledging it.');
      if(task.status!=='done'||!task.verifiedAt||!task.completionEvidence)throw new Error('There is no verified completion submission to review.');
      if(task.completionEvidenceReviewAt===task.verifiedAt)return copy(task);
      const at=timestamp();
      // This field associates the current submission with the existing task
      // verification. The comment/activity record the later review time; this
      // acknowledgment never creates or changes verification of the work.
      task.completionEvidenceReviewAt=task.verifiedAt;task.revision++;
      task.comments.push({id:id('comment'),actor,at,kind:'completion-evidence-reviewed',text:'Reviewed the amended completion submission from task revision '+expectedRevision+' (recorded '+task.completionEvidence.at+'). Original task verification is unchanged.'});
      entry(actor,'reviewed the amended completion submission; original task verification unchanged',task.id,'completion-evidence-reviewed');
      save(true,false);return copy(task);
    }
    function reportCompletion(taskId, input, actor = 'jack',expectedRevision) {
      actorId(actor); const task = taskById(taskId);
      requireCompletionTaskRevision(task,expectedRevision);
      const details=typeof input==='string'?completionEvidence({note:input}):completionEvidence(input),note=details.note;
      if (task.owner !== actor) throw new Error('Only the assigned owner can report this commitment complete.');
      if (!clean(note)) throw new Error('Add a completion note so the organizer knows what happened.');
      if(expectedRevision!==undefined&&(task.status==='done'||task.verifiedAt||task.reportedAt))
        throw new Error('The completion task changed. Review it before submitting.');
      if (task.verifiedAt) return copy(task);
      requireResolvedDependencies(task);
      const priorRevision=task.revision;
      patchTask(task, { status: task.requiresVerification ? 'progress' : 'done', note }, actor);
      if(task.revision===priorRevision)task.revision++;
      delete task.scheduleReconfirmation;
      closeRecovery(task,'superseded',actor);task.ownerRespondedAt=timestamp();
      task.reportedAt = timestamp(); task.reportedBy = state.members.find(item => item.id === actor).name;
      task.completionReportSourceId = '';task.completionReportedBy = '';
      recordNoteAttribution(task, actor, task.reportedAt);
      task.completionReview=null;
      task.verifiedAt = ''; task.verifiedBy = '';
      task.blockerFingerprint = '';
      archiveEvidence(task);task.completionEvidence={...details,at:timestamp(),actor};task.completionEvidenceReviewAt='';
      if (task.status === 'done') captureCompletion(task, actor, task.reportedBy);
      entry(actor, `reported ${task.title} complete${task.requiresVerification ? '; awaiting organizer verification' : ''}`, task.id, 'reported'); save(); return copy(task);
    }
    function returnCompletion(taskId, note, actor = 'jack', expectedRevision) {
      actorId(actor);if(actor!=='jack')throw new Error('Only the organizer can return a completion report for changes.');
      const task=taskById(taskId),reason=completionEvidence({note}).note;
      if(expectedRevision!==undefined&&(!Number.isSafeInteger(expectedRevision)||expectedRevision<1||task.revision!==expectedRevision))
        throw new Error('The completion report changed. Review the current report before deciding.');
      if(!reason)throw new Error('Explain what needs changing before returning this completion report.');
      if(task.status==='done'||!task.requiresVerification||!task.reportedAt||task.verifiedAt||Number.isNaN(Date.parse(task.reportedAt)))throw new Error('There is no pending completion report to return.');
      const at=timestamp(),reportedAt=task.reportedAt,reportedBy=task.reportedBy;
      // Preserve older reports which predate structured completion evidence.
      if(!task.completionEvidence){
        const marker=' [Earlier report excerpt; full note retained in the task conversation.]';
        const displayNote=task.note.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'\ufffd');
        const archivedNote=displayNote.length>3000?displayNote.slice(0,3000-marker.length)+marker:displayNote;
        task.completionEvidence={...completionEvidence({note:archivedNote}),at:reportedAt,actor};
      }
      archiveEvidence(task);task.completionEvidence=null;task.completionEvidenceReviewAt='';
      task.completionReview={note:reason,at,actor,reportedAt,reportedBy};
      task.comments.push({id:id('comment'),actor,at,kind:'completion-returned',text:'Completion returned for changes.\n'+reason+'\nEarlier report by '+(reportedBy||'the task owner')+' at '+reportedAt+':\n'+task.note});
      task.reportedAt='';task.reportedBy='';task.completionReportSourceId='';task.completionResult=null;task.revision++;
      entry(actor,'requested changes to the completion of '+task.title,task.id,'completion-returned');
      // A review decision is not an owner progress update or a completion.
      save(true,false);return copy(task);
    }
    function verifyTask(taskId, actor = 'jack', expectedRevision) {
      actorId(actor); if (actor !== 'jack') throw new Error('Only the organizer can verify completion in this demo.');
      const task = taskById(taskId);
      if(expectedRevision!==undefined&&(!Number.isSafeInteger(expectedRevision)||expectedRevision<1||task.revision!==expectedRevision))
        throw new Error('The completion report changed. Review the current report before deciding.');
      if (!task.reportedAt) throw new Error('There is no completion report to verify.');
      if (task.verifiedAt) return copy(task);
      requireResolvedDependencies(task);
      const report = { reportedAt: task.reportedAt, reportedBy: task.reportedBy, completionReportSourceId:task.completionReportSourceId };
      patchTask(task, { status: 'done' }, actor); Object.assign(task, report);
      task.verifiedAt = timestamp(); task.verifiedBy = actor; task.revision++;
      task.completionReview=null;
      task.completionEvidenceReviewAt=task.completionEvidence?task.verifiedAt:'';
      captureCompletion(task, actor, task.reportedBy);
      entry(actor, `verified completion of ${task.title}`, task.id, 'verified'); save(); return copy(task);
    }
    function recordFollowup(taskId, afterDate, actor = 'jack') {
      actorId(actor); const task = taskById(taskId);
      if (!validDate(afterDate) || !afterDate) throw new Error('Choose the next follow-up date.');
      task.followupAfter = afterDate;task.planReviewAfter=afterDate;task.followupSentAt=timestamp();
      const draft = state.drafts.find(item => item.taskId === taskId);
      if (draft) draft.manuallySentAt = timestamp();
      entry(actor, `recorded a follow-up sent outside Weft for ${task.title}; next check ${afterDate}`, taskId, 'followup-recorded'); save();
    }
    function eventFields(data) {
      if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(key => !['name','date','location','guestCount','dietaryOutstanding','outdoor','transportNeeded','cateringDeadline','timeZone','confirmScheduleTimeZone','membersCanCreateTasks'].includes(key))) throw new Error('Use valid event details.');
      const next = {...state.event};
      if (data.membersCanCreateTasks !== undefined) {
        if (typeof data.membersCanCreateTasks !== 'boolean') throw new Error('Choose whether teammates can create tasks.');
        next.membersCanCreateTasks = data.membersCanCreateTasks;
      }
      if (data.confirmScheduleTimeZone !== undefined && typeof data.confirmScheduleTimeZone !== 'boolean') throw new Error('Confirm the time zone change.');
      if (data.timeZone !== undefined) {
        if (data.timeZone !== '' && !validZone(data.timeZone)) throw new Error('Choose a valid event time zone, such as America/Los_Angeles.');
        if (data.timeZone !== next.timeZone) {
          const scheduled=state.tasks.filter(task=>!task.archivedAt&&task.schedule);
          if (scheduled.length) {
            if (!data.timeZone) throw new Error('Scheduled activities need an event time zone.');
            if (!data.confirmScheduleTimeZone) throw new Error('Confirm the time zone change. Existing schedule times will stay the same in the new zone.');
            const calendar=globalThis.GatherCalendar;
            for(const task of scheduled){
              const issue=calendar.scheduleTimeIssue(task.schedule,data.timeZone);
              if(issue)throw new Error(`Can’t change the event time zone with the current schedule for “${task.title}”. ${calendar.scheduleTimeMessage(issue,data.timeZone)} Edit the activity before changing the time zone.`);
            }
          }
        }
        next.timeZone = data.timeZone;
      }
      for (const field of ['name','location']) if (data[field] !== undefined) {
        const max = field === 'name' ? 160 : 240;
        if (typeof data[field] !== 'string' || data[field].trim().length > max) throw new Error(`Keep the event ${field} under ${max + 1} characters.`);
        next[field] = data[field].trim();
        if (field === 'name' && !next.name) throw new Error('Give your event a name.');
      }
      if (data.date !== undefined) { if (typeof data.date !== 'string' || !validDate(data.date)) throw new Error('Choose a valid event date.'); next.date = data.date; }
      for (const field of ['guestCount','dietaryOutstanding']) {
        const input = data[field] === undefined ? next[field] : data[field];
        if (!['number','string'].includes(typeof input) || typeof input === 'string' && !input.trim()) throw new Error('Use a valid guest count.');
        const value = Number(input); if (!Number.isInteger(value) || value < 0 || value > 100000) throw new Error('Use a valid guest count.'); next[field] = value;
      }
      if (next.dietaryOutstanding > next.guestCount) throw new Error('Outstanding dietary responses cannot exceed the guest count.');
      for (const field of ['outdoor','transportNeeded']) if (data[field] !== undefined) {
        if (![true,false,'true','false'].includes(data[field])) throw new Error('Choose valid planning details.');
        next[field] = data[field] === true || data[field] === 'true';
      }
      if (data.cateringDeadline !== undefined) { if (!validDate(data.cateringDeadline)) throw new Error('Choose a valid catering deadline.'); next.cateringDeadline = data.cateringDeadline; }
      return next;
    }
    function completeSetup(data, actor = 'jack') {
      actorId(actor);
      if (actor !== 'jack') throw new Error('Only the organizer can set up the project.');
      const next = eventFields(data);
      if (!next.name.trim()) throw new Error('Give your event a name.');
      next.setupCompletedAt ||= timestamp();
      state.event = next;
      // Project setup edits metadata only; it must not advance task workflows.
      entry(actor, 'saved the project setup', '', 'project-setup'); save(true, false); return copy(next);
    }
    function updateEvent(data, actor = 'jack') {
      actorId(actor);
      if (actor !== 'jack') throw new Error('Only the organizer can change project settings.');
      const next = eventFields(data);
      state.event = next; entry(actor, 'updated the event context used by planning checks', '', 'event-context'); save(); return copy(next);
    }
    function rescheduleEvent(input, actor='jack') {
      actorId(actor);
      if(actor!=='jack')throw new Error('Only the organizer can move the event plan.');
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['fromDate','toDate','timeZone','tasks'].includes(key))||
        input.fromDate!==state.event.date||input.timeZone!==state.event.timeZone||!Array.isArray(input.tasks)||input.tasks.length>200||new Set(input.tasks.map(item=>item?.id)).size!==input.tasks.length)
        throw new Error('Reload and review the current event date and up to 200 different tasks.');
      const plan=globalThis.GatherReschedule.preview(state,input.toDate);
      // Validate the entire selection before changing any event or task data.
      const changes=input.tasks.map(item=>{
        if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(key=>!['id','revision','moveDue','moveSchedule'].includes(key))||
          typeof item.id!=='string'||!Number.isSafeInteger(item.revision)||typeof item.moveDue!=='boolean'||typeof item.moveSchedule!=='boolean'||(!item.moveDue&&!item.moveSchedule))throw new Error('Review which task dates should move.');
        const row=plan.rows.find(row=>row.id===item.id);
        if(!row||row.revision!==item.revision)throw new Error('A selected task changed. Reload and review the plan.');
        if(item.moveDue&&!row.due||item.moveSchedule&&!row.schedule)throw new Error('Completed, reported, fixed or invalid dates cannot be moved by this review.');
        return {task:taskById(item.id),row,item};
      });
      const at=timestamp();
      for(const {task,row,item} of changes){
        if(item.moveDue){task.deadlineHistory.push({from:task.dueDate,to:row.due,at,actor});task.dueDate=row.due;}
        if(item.moveSchedule){rememberAcceptedSchedule(task);task.schedule=copy(row.schedule);}
        closeRecovery(task,'superseded',actor);
        for(const key of ['acceptedAt','acceptedBy','acceptedSourceId','acceptedRecordedBy','nextUpAt','nextUpBy'])task[key]='';
        task.revision++;
        const text=`Event date moved ${plan.fromDate} → ${plan.toDate}. ${item.moveDue?'Preparation deadline: '+row.oldDue+' → '+row.due+'. ':''}${item.moveSchedule?'Activity: '+row.oldSchedule.start+' → '+row.schedule.start+'. ':''}Please review and reconfirm your responsibility. Progress is unchanged.`;
        task.comments.push({id:id('comment'),actor,text,at,kind:'plan-decision'});
        entry(actor,text,task.id,'event-reschedule');
      }
      state.event.date=plan.toDate;
      entry(actor,`moved the event date ${plan.fromDate} → ${plan.toDate}; reviewed date changes for ${changes.length} tasks`,'','event-reschedule');
      save(true,false);
      return {date:plan.toDate,changedTaskCount:changes.length};
    }
    function addMemory(data, actor = "jack") {
      actorId(actor);
      const change = clean(data.change, 3000);
      if (!change) throw new Error("Add one thing to remember for next time.");
      const rating = Number(data.rating) || 0;
      if (!Number.isInteger(rating) || rating < 0 || rating > 5) throw new Error("Choose a rating from 1 to 5.");
      const scope = data.scope || 'always';
      if (!['always','outdoor','transport','same-venue'].includes(scope)) throw new Error('Choose when this lesson applies.');
      const memory = { id: id("memory"), change, wentWell: clean(data.wentWell, 3000), category: clean(data.category, 80) || "Guest care", rating, at: timestamp(), scope, context: clean(data.context,2000), venue: state.event.location, sourceEvent: state.event.name, outcome: 'untested', outcomeNote: '', active: true };
      state.memories.unshift(memory);
      entry(actor, "saved a lesson for future events", "", "memory");
      save();
      return copy(memory);
    }
    function updateMemory(memoryId, data, actor = 'jack') {
      actorId(actor); const memory = state.memories.find(item => item.id === memoryId);
      if (!memory) throw new Error('This lesson could not be found.');
      const scope = data.scope || memory.scope;
      const outcome = data.outcome || memory.outcome;
      if (!['always','outdoor','transport','same-venue'].includes(scope) || !['untested','helped','did-not-help'].includes(outcome)) throw new Error('Choose valid lesson context and outcome.');
      const change = data.change === undefined ? memory.change : clean(data.change,3000);
      if (!change) throw new Error('Keep a useful lesson for the next event.');
      const now=timestamp(), previousEdit=Date.parse(memory.editedAt);
      // Consecutive edits must not share a review stamp, even on the same clock tick.
      const editedAt=Date.parse(now)<=previousEdit ? new Date(previousEdit+1).toISOString() : now;
      Object.assign(memory,{ change, scope, outcome, context: clean(data.context ?? memory.context,2000), outcomeNote: clean(data.outcomeNote ?? memory.outcomeNote,2000), active: data.active === undefined ? memory.active : data.active === true || data.active === 'true', editedAt });
      entry(actor,'updated a lesson’s applicability and outcome','','memory-updated'); save(); return copy(memory);
    }
    function memoryApplies(memory) { return memory.active && memory.outcome !== 'did-not-help' && (memory.scope === 'always' || memory.scope === 'outdoor' && state.event.outdoor || memory.scope === 'transport' && state.event.transportNeeded || memory.scope === 'same-venue' && memory.venue === state.event.location); }

    const requestKey = text => normalize(text).replace(/\b(?:also|still|please|again|the|a|an)\b/g, ' ').replace(/\s+/g,' ').trim();
    function matchingRequestTasks(task,title) {
      const key=requestKey(title);
      const topic=blockerSpecs({...task,note:title}).find(spec=>spec.match?.test(title)||spec.key.startsWith('budget:')&&/^approve\b/i.test(title));
      return state.tasks.filter(other=>other.id!==task.id&&!other.archivedAt&&other.status!=='done'&&!dependsOn(other.id,task.id)&&
        (requestKey(other.title)===key||topic&&(topic.match?topic.match.test(other.title):other.blockerOriginKey===topic.key)));
    }
    function requestClauses(text) {
      return clean(text,5000).split(/[.!?;\n]|,?\s+\b(?:but|however)\b\s+|,?\s+and\s+(?=(?:(?:i|we)\s+)?(?:need|require|can|could|would)\b|[\p{L}'’-]+(?:\s+[\p{L}'’-]+)?\s+(?:needs|has|please)\b)/iu).map(part=>part.trim()).filter(Boolean);
    }
    function inactiveRequest(text) {
      return /\b(?:no longer|do not|does not|did not|don't|doesn't|didn't|not needed|not required|already|resolved|completed|received|approved|cancelled|canceled|if|unless|maybe|perhaps|might)\b/i.test(text);
    }
    function activeBlockerClauses(text) {
      return text.toLowerCase().split(/[.;\n]|\b(?:and|but|however)\b/).filter(clause=>
        !/\b(?:no longer|not needed|not required|(?:do not|does not|don't|doesn't|never) (?:need|require)|if|unless|maybe|perhaps)\b/.test(clause)&&
        !/\b(?:not (?:blocked|waiting))\b/.test(clause)&&
        (!/\b(?:resolved|complete|completed|collected|received|confirmed|approved|done)\b/.test(clause)||/\b(?:not|pending|waiting|missing|still|need|lack|without|unconfirmed)\b/.test(clause)));
    }
    function handoffSpecs(task, text) {
      const specs = [];
      const verbs = 'review|print|send|share|collect|gather|confirm|approve|book|reserve|prepare|create|make|check|arrange|order|buy|bring|contact|call|email|update|finish|complete|provide|deliver|upload|design|finalize|finalise|obtain|pay|organize|organise|set up';
      const person = "([\\p{L}][\\p{L}'’.-]*(?:\\s+[\\p{L}][\\p{L}'’.-]*){0,2})";
      const action = '('+verbs+')\\b(.+)';
      const patterns = [
        new RegExp('\\b(?:need|needs|require|requires)\\s+'+person+'\\s+to\\s+'+action,'iu'),
        new RegExp('\\b'+person+'\\s+(?:needs|has)\\s+to\\s+'+action,'iu'),
        new RegExp('\\b'+person+',?\\s+please\\s+'+action,'iu'),
        new RegExp('\\b(?:can|could|would)\\s+'+person+'\\s+(?:please\\s+)?'+action,'iu'),
      ];
      for (const source of requestClauses(text)) {
        if (inactiveRequest(source) || /\b(?:not|never)\b|\b\w+n't\b/i.test(source)) continue;
        const association = /\b(?:related to|associated with|link .{0,40}to|depends on|waiting (?:on|for)|blocked by)\b/i.test(source);
        if (association) {
          const mentioned = state.tasks.filter(other=>other.id!==task.id && !other.archivedAt && other.status!=='done' && (' '+normalize(source)+' ').includes(' '+normalize(other.title)+' '));
          if (mentioned.length === 1) {
            const other=mentioned[0],kind=/\b(?:depends on|waiting|blocked by)\b/i.test(source)?'dependency':'related';
            if(kind==='related'||!dependsOn(other.id,task.id))specs.push({key:kind+':'+other.id,title:other.title,owner:'',taskId:other.id,kind,sourceText:source});
            continue;
          }
        }
        const match=patterns.map(pattern=>source.match(pattern)).find(Boolean);
        if (!match) continue;
        const who=normalize(match[1]).replace(/^(?:also|still|please) /,'');
        if (/^(?:i|we|me|myself|ourselves)$/.test(who)) continue;
        const people=state.members.filter(member=>assignableMember(member)&&[normalize(member.name),normalize(member.name.split(/\s+/)[0])].some(name=>who===name||who.endsWith(' '+name)));
        const title=clean((match[2]+match[3]).replace(/\s+(?:before (?:i|we) can|so (?:i|we) can)\b.*$/i,'').replace(/[,\s]+$/,''),200);
        if(title.length<5)continue;
        const key=requestKey(title), candidates=matchingRequestTasks(task,title);
        // A request for help is not proof of a completion gate. Only explicit
        // blocking language establishes a required dependency; otherwise relate it.
        const required = /\b(?:before (?:i|we) can|so (?:i|we) can|cannot|can't|blocked by|depends on|waiting (?:on|for))\b/i.test(source) || task.status === 'blocked';
        specs.push({key:'request:'+key,title:title[0].toUpperCase()+title.slice(1),owner:people.length===1?people[0].id:'',taskId:candidates.length===1?candidates[0].id:'',matchIds:candidates.map(other=>other.id),kind:required?'dependency':'related',sourceText:source});
      }
      return specs.filter((spec,index)=>specs.findIndex(other=>other.key===spec.key)===index);
    }
    function suggestHandoffs(task, text, actor, sourceKind, sourceId) {
      const specs=handoffSpecs(task,text);
      for(const clause of requestClauses(text)){
        const cancelled=clause.replace(/\bno longer (need|needs|require|requires)\b/gi,'$1').replace(/\b(?:does not|doesn't) (need|require)\b/gi,'$1s').replace(/\b(?:do not|don't) (need|require)\b/gi,'$1');
        if(cancelled!==clause)for(const spec of handoffSpecs(task,cancelled))for(const item of task.handoffs)if(item.key===spec.key&&item.status==='pending')item.status='superseded';
      }
      if(sourceKind==='note')for(const suggestion of task.handoffs)if(suggestion.status==='pending'&&suggestion.sourceKind==='note'&&!specs.some(spec=>spec.key===suggestion.key))suggestion.status='superseded';
      for(const spec of specs){
        spec.separate=/\b(?:also|another|additional|separate)\b/i.test(spec.sourceText)||task.status==='blocked'&&requestClauses(text).some(clause=>!specs.some(request=>request.sourceText===clause)&&/\b(?:waiting|blocked|missing|cannot|can't|need|pending|lack|without)\b/i.test(clause)&&!inactiveRequest(clause));
        const existing=[...task.handoffs].reverse().find(item=>item.key===spec.key&&item.status!=='superseded');
        if(existing&&!(existing.status==='accepted'&&state.tasks.some(other=>other.id===existing.resolvedTaskId&&other.status==='done'))){if(existing.status==='pending')Object.assign(existing,spec,{sourceKind,sourceId,actor});continue;}
        if(spec.taskId&&task.dependencies.some(link=>link.taskId===spec.taskId&&(link.kind!=='related'||spec.kind==='related')))continue;
        task.handoffs.push({...spec,id:id('handoff'),status:'pending',actor,sourceKind,sourceId,at:timestamp()});
      }
    }
    function resolveHandoff(taskId, suggestionId, data, actor='jack') {
      actorId(actor);
      const task=taskById(taskId);
      if(actor!=='jack'&&task.owner!==actor)throw new Error('Only this task’s owner or the organizer can review follow-up suggestions.');
      if(!data||typeof data!=='object'||Array.isArray(data)||!['create','link','dismiss'].includes(data.action))throw new Error('Choose Create task, Link existing, or Dismiss.');
      const allowed=data.action==='create'?['action','title','owner']:data.action==='link'?['action','taskId']:['action'];
      if(Object.keys(data).some(key=>!allowed.includes(key)))throw new Error('Unexpected follow-up field.');
      const suggestion=task.handoffs.find(item=>item.id===suggestionId);
      if(!suggestion)throw new Error('That suggestion is no longer available.');
      if(suggestion.status==='accepted')return copy(taskById(suggestion.resolvedTaskId));
      if(suggestion.status==='dismissed')return null;
      if(suggestion.status!=='pending')throw new Error('This update changed. Review the current suggestion.');
      if(data.action==='dismiss'){suggestion.status='dismissed';suggestion.reviewedBy=actor;task.revision++;save();return null;}
      if(task.status==='done')throw new Error('Reopen the source task before adding follow-up work.');
      let target,fields;
      if(data.action==='link'){
        target=requireActiveLinkTarget(taskById(data.taskId));
        if(target.id===task.id||target.status==='done')throw new Error('Choose a different open task.');
      }else{
        fields=taskFields({title:data.title,owner:data.owner??'',category:task.category,note:`Requested in “${task.title}”.\n${suggestion.sourceText}\n\nShare the result when reporting complete.`});
        if(actor!=='jack'&&fields.owner&&fields.owner!==actor)throw new Error('Only the organizer can assign another teammate. Create it unassigned or assign it to yourself.');
        const matches=matchingRequestTasks(task,fields.title);
        if(matches.length)throw new Error('A matching task already exists. Choose Link existing instead.');
      }
      if(target&&suggestion.kind!=='related'&&dependsOn(target.id,task.id))throw new Error('These tasks would depend on each other. Choose a different task.');
      const placeholder=suggestion.kind==='related'||suggestion.separate?null:unusedPlaceholder(task);
      if(target&&placeholder&&placeholder.task.id!==target.id)mergePlaceholder(task,placeholder,target,actor);
      if(!target&&placeholder){target=refinePlaceholder(task,placeholder,{title:fields.title,category:fields.category,key:'handoff:'+suggestion.key},actor,false);patchTask(target,fields,actor);}
      if(!target){target=createTask(fields,actor);entry(actor,`created ${target.title} from an update on ${task.title}`,target.id,'handoff-created');}
      linkDependency(task,target,actor,false,'handoff:'+suggestion.key,suggestion.kind,suggestion.sourceText);
      Object.assign(suggestion,{status:'accepted',resolvedTaskId:target.id,reviewedBy:actor,reviewedAt:timestamp()});
      task.revision++;save();return copy(target);
    }

    // Dependencies are explicit task links. Detection uses only shared blocker notes,
    // never private mail or booking details, and does not assume a follow-up owner.
    function blockerSpecs(task) {
      const rules = [
        { key: 'dietary', test: /dietary|allerg|food restrictions/, title: 'Collect dietary restrictions', category: 'Food & drink', match: /(?:collect|gather|confirm|resolve|finali[sz]e|obtain|follow.?up).*?(?:dietary|allerg|food restrictions)/i },
        { key: 'passengers', test: /passenger count|rider count|transport numbers/, title: 'Confirm passenger count', category: 'Transport', match: /(?:collect|confirm|finali[sz]e|gather).*?(?:passenger|rider|transport numbers)/i },
        { key: 'budget:' + task.id, test: /budget|approv.*(?:cost|extra|fund|payment|deposit)|(?:cost|extra|fund|payment|deposit).*approv/, title: clean('Approve budget: ' + task.title, 200), category: task.category, match: null },
      ];
      const clauses = activeBlockerClauses(task.note);
      const matches = rules.filter(rule => clauses.some(clause => rule.test.test(clause)));
      return matches.length ? matches : [{ key: 'custom:' + task.id, title: clean('Resolve blocker: ' + task.title, 200), category: task.category, match: null }];
    }
    function dependsOn(taskId, targetId, visited = new Set()) {
      if (taskId === targetId) return true;
      if (visited.has(taskId)) return false;
      visited.add(taskId);
      return (state.tasks.find(t => t.id === taskId)?.dependencies || []).some(link => link.kind!=='related'&&dependsOn(link.taskId, targetId, visited));
    }
    function dependencyComment(task, text, actor, sourceTaskId, kind) {
      const comment = { id: id('comment'), actor, text, at: timestamp(), sourceTaskId, kind };
      task.comments.push(comment);
      task.revision++;
      entry(actor, text, task.id, kind);
    }
    function requireActiveLinkTarget(task) {
      if(task.archivedAt)throw new Error('Choose an active task. Archived tasks cannot be linked again.');
      return task;
    }
    function linkDependency(task, prerequisite, actor, automatic, key = '', kind = 'dependency', reason = task.note) {
      if (task.id===prerequisite.id || kind!=='related'&&dependsOn(prerequisite.id, task.id)) throw new Error('These tasks would depend on each other. Choose a different task.');
      const existing = task.dependencies.find(link => link.taskId === prerequisite.id);
      if (existing) {
        if(existing.kind==='related'&&kind!=='related'){Object.assign(existing,{kind,reason,automatic,key});dependencyComment(task,`Now waiting on “${prerequisite.title}”.`,actor,prerequisite.id,'dependency-linked');}
        return existing;
      }
      const link = { taskId: prerequisite.id, reason, automatic, key, kind, createdAt: timestamp(), delivered: '' };
      task.dependencies.push(link);
      dependencyComment(task, `${kind==='related'?'Related to':'Linked follow-up'} “${prerequisite.title}”.`, actor, prerequisite.id, 'dependency-linked');
      return link;
    }
    function genericLink(task, link) {
      return link.automatic && (link.key === 'custom:' + task.id || link.key?.startsWith('custom:' + task.id + ':'));
    }
    function unusedPlaceholder(task) {
      const candidates = task.dependencies.filter(link => genericLink(task, link) && !link.independent).map(link => ({link, task: state.tasks.find(t => t.id === link.taskId)})).filter(({task: child}) =>
        child && !child.archivedAt && child.blockerOriginKey?.startsWith('custom:') && child.title.startsWith('Resolve blocker: ') &&
        child.status === 'todo' && !child.owner && child.revision === (child.blockerAutoRevision || 1) &&
        !child.comments.length && !child.dependencies.length && !child.acceptedAt && !child.reportedAt && !child.completedAt && !child.completionResult &&
        !child.requiresVerification && !child.followupAfter && !child.sourceMessageId && !child.memoryId && !child.suggestionId &&
        !state.drafts.some(draft => draft.taskId === child.id) &&
        !state.messages.some(message => [message.linkedTaskId,message.appliedTaskId,message.suggested?.taskId].includes(child.id)) &&
        state.tasks.filter(parent => parent.dependencies.some(link => link.taskId === child.id)).length === 1);
      return candidates.length === 1 ? candidates[0] : null;
    }
    function refinePlaceholder(parent, placeholder, spec, actor, automatic = true) {
      const child = placeholder.task, link = placeholder.link, previousTitle = child.title;
      const previousReason = link.reason;
      patchTask(child, { title: spec.title, category: spec.category || parent.category,
        note: `Needed for “${parent.title}”.\n${parent.note}\n\nAdd the result when reporting complete. It will be shared with linked tasks.` }, actor);
      child.blockerOriginKey = spec.key;
      child.blockerAutoRevision = child.revision;
      Object.assign(link, {key: spec.key, reason: parent.note, automatic});
      dependencyComment(parent, `Updated follow-up “${previousTitle}” to “${child.title}”.${previousReason !== parent.note ? '\nPrevious blocker: ' + previousReason : ''}`, actor, child.id, 'dependency-refined');
      return child;
    }
    function mergePlaceholder(parent, placeholder, target, actor) {
      // Keep the entire unused placeholder in the export/audit history. Never
      // discard a claimed, edited, shared or otherwise used task.
      state.retiredBlockerTasks ||= [];
      state.retiredBlockerTasks.push({...copy(placeholder.task), mergedInto: target.id, retiredAt: timestamp(), retiredBy: actor});
      state.tasks = state.tasks.filter(task => task.id !== placeholder.task.id);
      parent.dependencies = parent.dependencies.filter(link => link !== placeholder.link);
      dependencyComment(parent, `Merged unused follow-up “${placeholder.task.title}” into “${target.title}”. Original retained in the plan export.`, actor, target.id, 'dependency-merged');
    }
    function syncBlocker(task, actor) {
      if (task.status !== 'blocked') { task.blockerFingerprint = ''; return false; }
      const fingerprint = normalize(task.note);
      if (!fingerprint || task.blockerFingerprint === fingerprint) return false;
      const additional = /\b(?:also|another|additional|separate)\b/i.test(task.note);
      if (additional) task.dependencies.filter(link => genericLink(task,link)).forEach(link => { link.independent = true; });
      let placeholder = additional ? null : unusedPlaceholder(task);
      const requests=handoffSpecs(task,task.note);
      const automaticNote=requests.length?activeBlockerClauses(requestClauses(task.note).filter(clause=>!requests.some(request=>request.sourceText===clause)).join('. ')).join('. '):task.note;
      const specs=requests.length&&!/\b(?:waiting|blocked|missing|cannot|can't|need|pending|lack|without)\b/i.test(automaticNote)?[]:blockerSpecs({...task,note:automaticNote});
      // A generic follow-up is one placeholder, not a new task for every wording.
      for (const spec of specs) {
        const generic = spec.key.startsWith('custom:');
        const blockerKey=text=>requestKey(text).replace(/\b(?:i|we|am|are|need|needs|waiting|for|another|additional|separate)\b/g,' ').replace(/\s+/g,' ').trim();
        if(generic&&additional&&task.dependencies.some(link=>genericLink(task,link)&&blockerKey(link.reason)===blockerKey(task.note)&&state.tasks.some(child=>child.id===link.taskId&&!child.archivedAt&&child.status!=='done')))continue;
        if (generic && additional) spec.key += ':' + blockerKey(task.note);
        const current = task.dependencies.find(link => link.kind!=='related' && (link.key === spec.key || generic && !additional && !link.independent && (genericLink(task,link) || !link.automatic&&!link.key?.startsWith('handoff:'))) && state.tasks.some(t => t.id === link.taskId && !t.archivedAt && t.status !== 'done'));
        if (current && placeholder && current === placeholder.link && generic) {
          refinePlaceholder(task, placeholder, spec, actor);
          placeholder = null;
        } else if (current && placeholder && !generic) {
          mergePlaceholder(task, placeholder, taskById(current.taskId), actor);
          placeholder = null;
        }
        if (!current) {
          const matches = state.tasks.filter(t => t.id !== task.id && !t.archivedAt && t.status !== 'done' && !dependsOn(t.id, task.id) &&
            !t.blockerOriginKey?.startsWith('custom:') &&
            (spec.match ? spec.match.test(t.title) : t.blockerOriginKey === spec.key));
          let prerequisite = matches.length === 1 ? matches[0] : null;
          if (prerequisite && placeholder) {
            mergePlaceholder(task, placeholder, prerequisite, actor);
            placeholder = null;
          } else if (!prerequisite && placeholder) {
            prerequisite = refinePlaceholder(task, placeholder, spec, actor);
            placeholder = null;
          } else if (!prerequisite) {
            prerequisite = createTask({ title: spec.title, category: spec.category, owner: '', dueDate: task.dueDate,
              note: `Needed for “${task.title}”.\n${task.note}\n\nAdd the result when reporting complete. It will be shared with linked tasks.` }, actor);
            prerequisite.blockerOriginKey = spec.key;
            entry(actor, `created ${prerequisite.title} from a blocker on ${task.title}`, prerequisite.id, 'blocker-task-created');
          }
          const link = linkDependency(task, prerequisite, actor, true, spec.key);
          if (generic && additional) link.independent = true;
        }
      }
      task.blockerFingerprint = fingerprint;
      return true;
    }
    function canManageDependencies(task, actor) {
      actorId(actor);
      if (actor !== 'jack' && task.owner !== actor) throw new Error('Only this task’s owner or the organizer can change its blockers.');
      if (task.status === 'done') throw new Error('Reopen this task before changing its linked work.');
    }
    function addLinkedTask(taskId, data, actor = 'jack') {
      const task=taskById(taskId);canManageDependencies(task,actor);
      if(actor!=='jack'&&state.event.membersCanCreateTasks!==true)throw new Error('Only the organizer can create linked tasks.');
      if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(key=>!['title','note','scope','owner','kind','reason'].includes(key))||
        typeof data.title!=='string'||!data.title.trim()||data.title.length>180||typeof data.note!=='string'||data.note.length>3000||
        typeof data.owner!=='string'||!['related','dependency'].includes(data.kind)||typeof data.reason!=='string'||!data.reason.trim()||data.reason.length>2000)
        throw new Error('Name the linked task, choose a relationship and explain why it is useful.');
      if(actor!=='jack'&&data.owner&&data.owner!==actor)throw new Error('Only the organizer can assign another teammate.');
      const scope=data.scope===undefined?'':taskOutcome(data.scope);
      const fields=taskFields({title:data.title,note:data.note,owner:data.owner,category:task.category,status:'todo',dueDate:''});
      const titleKey=value=>value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ');
      if(state.tasks.some(other=>task.dependencies.some(link=>link.taskId===other.id)&&titleKey(other.title)===titleKey(fields.title)&&other.status!=='done'))
        throw new Error('An open task with this name is already linked. Review that task instead.');
      // Validate everything before creating either record. The new task cannot
      // have links or form a cycle; persist task and relationship together once.
      const child=createTask({...fields,scope},actor);
      linkDependency(task,child,actor,false,'',data.kind,clean(data.reason,2000));
      entry(actor,`created and linked ${child.title}`,child.id,'linked-task-created');
      save();return copy(child);
    }
    function addRelatedTasks(taskId, data, actor = 'jack') {
      actorId(actor);
      if(actor!=='jack')throw new Error('Only the organizer can add a batch of related tasks.');
      const parent=taskById(taskId);canManageDependencies(parent,actor);
      if(parent.reportedAt&&parent.requiresVerification&&!parent.verifiedAt)throw new Error('Review the pending completion before adding linked work.');
      if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(key=>!['revision','items'].includes(key))||
        !Array.isArray(data.items)||!data.items.length||data.items.length>8)throw new Error('Choose between 1 and 8 related tasks to add.');
      if(data.revision!==parent.revision)throw new Error('The original task changed. Reopen it before adding linked work.');
      const key=value=>value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ');
      const existing=new Set(state.tasks.filter(task=>task.status!=='done'||task.id===taskId).map(task=>key(task.title)));
      // Validate every selected row against the live plan before creating any.
      const approved=data.items.map(item=>{
        if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(field=>!['title','scope'].includes(field))||
          typeof item.title!=='string'||!item.title.trim()||item.title.length>180||/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(item.title))
          throw new Error('Each selected task needs a plain, single-line name of up to 180 characters.');
        if(item.scope!==undefined&&(typeof item.scope!=='string'||item.scope.length>500))throw new Error('Keep each Done when result to 500 characters or fewer.');
        const title=item.title.trim(), normalized=key(title);
        if(existing.has(normalized))throw new Error('A selected title already exists in this batch or in open project work. Rename it or link the existing task.');
        existing.add(normalized);
        return {title,scope:taskOutcome(item.scope===undefined?'':item.scope),category:parent.category};
      });
      const children=approved.map(fields=>{
        const child=createTask(fields,actor);
        linkDependency(parent,child,actor,false,'','related','Smaller step from a reviewed task breakdown; does not gate completion.');
        entry(actor,'created and linked '+child.title,child.id,'linked-task-created');
        return child;
      });
      save(true,false);return copy(children);
    }
    function addDependency(taskId, data, actor = 'jack') {
      const task = taskById(taskId); canManageDependencies(task, actor);
      if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(key => !['taskId','title','additional','kind','reason'].includes(key)) || data.additional !== undefined && typeof data.additional !== 'boolean' || data.kind !== undefined && !['dependency','related'].includes(data.kind) || data.reason !== undefined && (typeof data.reason !== 'string' || data.reason.length > 2000)) throw new Error('Choose an existing task or enter a follow-up title and valid relationship.');
      const kind = data.kind || 'dependency';
      if (kind === 'related') {
        if (!data.taskId || data.title) throw new Error('Choose an existing task to relate.');
        const other = requireActiveLinkTarget(taskById(data.taskId));
        linkDependency(task,other,actor,false,'',kind,clean(data.reason,2000) || 'Related work; does not prevent completion.');
        save(); return copy(other);
      }
      const placeholder = data.additional ? null : unusedPlaceholder(task);
      let prerequisite;
      if (data.taskId) {
        if (data.title) throw new Error('Choose a task or create one, not both.');
        prerequisite = requireActiveLinkTarget(taskById(data.taskId));
        if (dependsOn(prerequisite.id, task.id)) throw new Error('These tasks would depend on each other. Choose a different task.');
        if (placeholder && placeholder.task.id !== prerequisite.id) mergePlaceholder(task, placeholder, prerequisite, actor);
      } else {
        if (!clean(data.title)) throw new Error('Name the follow-up task.');
        prerequisite = state.tasks.find(child => !child.archivedAt && task.dependencies.some(link => link.taskId === child.id) && normalize(child.title) === normalize(data.title) && child.status !== 'done');
        if (prerequisite && placeholder && placeholder.task.id !== prerequisite.id && !data.additional) mergePlaceholder(task, placeholder, prerequisite, actor);
        if (!prerequisite && placeholder) prerequisite = refinePlaceholder(task, placeholder, {title: data.title, key: blockerSpecs({...task,note:clean(data.title)})[0].key}, actor, false);
        if (!prerequisite) {
          prerequisite = createTask({ title: data.title, category: task.category, dueDate: task.dueDate, note: `Needed for “${task.title}”.\n${task.note}\n\nShare the result when reporting complete.` }, actor);
          entry(actor, `created ${prerequisite.title} from a blocker on ${task.title}`, prerequisite.id, 'blocker-task-created');
        }
      }
      linkDependency(task, prerequisite, actor, false, blockerSpecs({...task,note:prerequisite.title})[0].key,kind,clean(data.reason,2000) || task.note || 'Required output from this task.');
      if (data.additional) {
        for (const link of task.dependencies.filter(link => genericLink(task,link) && !link.independent)) {
          link.independent = true;
          task.revision++;
        }
      }
      task.blockerFingerprint = normalize(task.note);
      save(); return copy(prerequisite);
    }
    function setDependencyKind(taskId, data, actor = 'jack') {
      const task = taskById(taskId); canManageDependencies(task, actor);
      if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(key=>!['taskId','kind','reason'].includes(key)) || !['dependency','related'].includes(data.kind) || typeof data.reason !== 'string' || !data.reason.trim() || data.reason.length>2000) throw new Error('Choose a relationship and explain why it is needed.');
      const link=task.dependencies.find(item=>item.taskId===data.taskId);
      if (!link) throw new Error('That task is no longer linked.');
      const other=requireActiveLinkTarget(taskById(data.taskId));
      if (data.kind==='dependency' && dependsOn(other.id,task.id)) throw new Error('These tasks would depend on each other. Choose a different task.');
      Object.assign(link,{kind:data.kind,reason:clean(data.reason,2000),automatic:false});
      dependencyComment(task,`Relationship to “${other.title}”: ${data.kind==='related'?'related work, not a prerequisite':'required before completion'}. ${link.reason}`,actor,other.id,'dependency-reviewed');
      task.blockerFingerprint=normalize(task.note);
      save(); return copy(task);
    }
    function removeDependency(taskId, prerequisiteId, actor = 'jack') {
      const task = taskById(taskId); canManageDependencies(task, actor);
      const link = task.dependencies.find(item => item.taskId === prerequisiteId);
      if (!link) throw new Error('That task is no longer linked.');
      const title = state.tasks.find(item => item.id === prerequisiteId)?.title || 'Unavailable task';
      task.dependencies = task.dependencies.filter(item => item !== link);
      task.blockerFingerprint = normalize(task.note);
      dependencyComment(task, `Removed link to “${title}”. The other task is unchanged.`, actor, prerequisiteId, 'dependency-removed');
      save(); return copy(task);
    }
    function dependencyResolved(task) { return task && !task.archivedAt && task.status === 'done' && (!task.requiresVerification || Boolean(task.verifiedAt)); }
    function requireResolvedDependencies(task) {
      const open = task.dependencies.filter(link => link.kind !== 'related')
        .map(link => state.tasks.find(item => item.id === link.taskId)).filter(item => !dependencyResolved(item));
      if (open.length) throw new Error('Finish or verify required work before completing this task: ' +
        open.slice(0, 3).map(item => '“' + (item?.title || 'Unavailable task') + '”' + (item?.archivedAt ? ' (archived)' : '')).join(', ') +
        (open.length > 3 ? ` and ${open.length - 3} more` : '') + '. Review Linked work to remove an obsolete link.');
    }
    function captureCompletion(task, actor, reporter = '') {
      task.completionResult = { text: task.note, at: timestamp(), actor, reporter, verifiedBy: task.verifiedBy || '' };
    }
    function deliverDependencyResults() {
      for (const task of state.tasks) for (const link of task.dependencies) {
        const prerequisite = state.tasks.find(t => t.id === link.taskId);
        // Unavailable targets do not deliver a new result. Previously
        // recorded result comments remain in the task history.
        if (!prerequisite||prerequisite.archivedAt) continue;
        const actor = dependencyResolved(prerequisite) ? prerequisite.completionResult?.actor || prerequisite.completedBy || 'jack' : prerequisite.updatedBy || 'jack';
        if (!dependencyResolved(prerequisite)) {
          if (link.delivered && link.delivered !== 'open') dependencyComment(task, `“${prerequisite.title}” is no longer resolved. Review this dependency.`, actor, prerequisite.id, 'dependency-reopened');
          link.delivered = 'open';
          continue;
        }
        if (!prerequisite.completionResult) captureCompletion(prerequisite, actor, prerequisite.reportedBy || '');
        const result = prerequisite.completionResult;
        const token = JSON.stringify(result);
        if (link.delivered === token) continue;
        link.delivered = token;
        dependencyComment(task, `“${prerequisite.title}” is complete.\n${result.text || 'No result was provided. Ask for details before resuming.'}\n${task.status === 'blocked' ? 'Review the result and resume when all blockers are resolved.' : 'Result shared with this task.'}`, actor, prerequisite.id, 'dependency-result');
      }
    }
    function resumeTask(taskId, actor = 'jack') {
      const task = taskById(taskId); canManageDependencies(task, actor);
      if (task.archivedAt) throw new Error('This task is archived.');
      if(task.status!=='blocked')throw new Error('This task is not blocked.');
      if (task.requiresVerification && task.reportedAt && !task.verifiedAt) throw new Error('This task is awaiting verification.');
      const required=task.dependencies.filter(link=>link.kind!=='related');
      if (!required.length || required.some(link => {
        const prerequisite = state.tasks.find(item => item.id === link.taskId);
        return !dependencyResolved(prerequisite);
      })) throw new Error('Some linked work is unavailable, still open, or awaiting verification.');
      // Resuming is a status change, not a new progress update or result.
      task.status = 'progress';
      task.blockerFingerprint = '';
      task.revision++;
      task.updatedAt = timestamp();
      task.updatedBy = actor;
      entry(actor, `reviewed the results and resumed ${task.title}`, task.id, 'dependency-resumed');
      save(true, false); return copy(task);
    }
    function suggestionCandidates(activeTasks = state.tasks.filter(task => !task.archivedAt)) {
      const rules = [
        { id: "rain", title: "Add a rain plan", body: "The venue is outdoors. Choose a backup location, an owner, and a weather decision deadline.", source: "Outdoor venue · no rain plan in tasks", category: "Venue", reason: "missing-weather-plan", match: /\brain\b|weather|wet.weather/, task: { title: "Create a rain plan and decision deadline", category: "Venue", owner: "jack", dueDate: day(7), note: "Confirm a backup location, choose when to make the weather call, and prepare a guest update." } },
        { id: "accessibility", title: "Check transport accessibility", body: "Transport is being booked. Check lift access, drop-off distance, and who guests can contact if they need help.", source: "Transport tasks · no accessibility check", category: "Transport", reason: "missing-accessibility-check", match: /accessib|mobility|lift access|wheelchair/, task: { title: "Confirm accessible buses and drop-off", category: "Transport", owner: "jules", dueDate: day(3), note: "Ask about lift access, the route from drop-off to the venue, and a named contact for guests who need assistance." } },
        { id: "quiet", title: "Add a quiet rest area", body: "Last year’s feedback asked for a calm space. Make sure it appears in both the venue layout and guest directions.", source: "Event feedback · quiet space", category: "Guest care", reason: "missing-quiet-space", match: /quiet|calm space|rest area/, task: { title: "Set up a quiet rest area", category: "Guest care", owner: "", dueDate: day(7), note: "Choose a shaded location away from activities. Add signs and include it on the guest map." } },
      ];
      const candidates = rules.filter(rule => (rule.id !== 'rain' || state.event.outdoor) && (rule.id !== 'accessibility' || state.event.transportNeeded) && (rule.id !== 'quiet' || state.memories.some(memory => memory.id === 'memory-quiet' && memoryApplies(memory))) && !activeTasks.some(task => rule.match.test(task.title))).map(({ match, ...rule }) => rule);
      if (state.event.dietaryOutstanding > 0 && state.event.cateringDeadline && state.event.cateringDeadline <= day(2) && !activeTasks.some(task => task.suggestionId === 'dietary-cutoff' && task.status !== 'done')) candidates.unshift({ id: 'dietary-cutoff', title: `${state.event.dietaryOutstanding} dietary responses before the catering cutoff`, body: `The catering cutoff is ${state.event.cateringDeadline}. Your event context still records ${state.event.dietaryOutstanding} missing responses. Confirm the count and contact those guests before approving food.`, source: 'Event context · recorded count, not live RSVP data', task: {title: 'Resolve outstanding dietary responses before catering cutoff',owner:'maya',category:'Food & drink',dueDate:state.event.cateringDeadline,note:'Check the outstanding dietary count, contact missing guests, and update the event context.'} });
      state.memories.forEach((memory) => {
        if (memory.id === "memory-quiet") return;
        if (!memoryApplies(memory)) return;
        const title = `Apply lesson: ${clean(memory.change, 150)}`;
        if (activeTasks.some((task) => task.memoryId === memory.id || task.suggestionId === `lesson-${memory.id}` || normalize(task.title) === normalize(title))) return;
        candidates.push({ id: `lesson-${memory.id}`, title: "Event feedback", body: memory.change, source: `Event feedback · ${memory.scope === 'outdoor' ? 'outdoor event' : memory.scope === 'transport' ? 'transport planned' : memory.scope === 'same-venue' ? 'same venue' : 'all events'}${memory.outcome === 'helped' ? ' · previously helped' : ''}`, category: memory.category || "Guest care", reason: "team-feedback", task: { title, category: memory.category || "Guest care", owner: "", dueDate: "", note: `From event feedback: ${memory.change}${memory.context ? `\nApplies when: ${memory.context}` : ''}${memory.wentWell ? `\nKeep what worked: ${memory.wentWell}` : ""}` } });
      });
      return candidates.map(suggestion => ({...suggestion, task: {...suggestion.task, owner: state.members.some(member => member.id === suggestion.task.owner && assignableMember(member)) ? suggestion.task.owner : ''}}));
    }
    function getSuggestions() { return copy(suggestionCandidates().filter((suggestion) => !state.dismissed.includes(suggestion.id))); }
    function acceptSuggestion(suggestionId, actor = "jack") {
      actorId(actor);
      const activeTasks = state.tasks.filter(task => !task.archivedAt);
      const suggestion = suggestionCandidates(activeTasks).find((item) => item.id === suggestionId);
      if (!suggestion) {
        const known = { rain: /\brain\b|weather/, accessibility: /accessib|mobility|lift access|wheelchair/, quiet: /quiet|calm space|rest area/ };
        const task = activeTasks.find((item) => known[suggestionId]?.test(`${item.title} ${item.note}`) || item.suggestionId === suggestionId || (suggestionId.startsWith("lesson-") && item.memoryId === suggestionId.slice(7)));
        return task ? copy(task) : null;
      }
      const existing = activeTasks.find((task) => normalize(task.title) === normalize(suggestion.task.title));
      if (existing) return copy(existing);
      const task = createTask(suggestion.task, actor);
      task.suggestionId = suggestionId;
      if (suggestionId.startsWith("lesson-")) task.memoryId = suggestionId.slice(7);
      entry(actor, `added planning suggestion: ${task.title}`, task.id, "suggestion");
      state.dismissed = state.dismissed.filter((item) => item !== suggestionId);
      save();
      return copy(task);
    }
    function dismissSuggestion(suggestionId) {
      assertFresh();
      if (!suggestionCandidates().some((item) => item.id === suggestionId)) return false;
      if (!state.dismissed.includes(suggestionId)) { state.dismissed.push(suggestionId); save(); }
      return true;
    }
    return { rescheduleEvent, getState, taskCompletionStates: () => new Map(state.tasks.map(task => [task.id, task.status==='done'&&(!task.requiresVerification||!!task.verifiedAt)])), getTimeZone: () => state.event.timeZone || 'UTC', subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); }, completeSetup, setNextUp, requestRecovery, resolveRecovery, setTaskPriority, setTaskSchedule, setTaskOutcome, addTask, deleteTask, updateTask, addComment, resolveHandoff, saveDraft, addMessage, applyMessage, refreshProposal, ignoreMessage, claimTask, acceptTask, acceptTasks, assignTasks, reportCompletion, returnCompletion, setCompletionEvidence, reviewCompletionEvidence, verifyTask, recordFollowup, updateEvent, addMemory, updateMemory, acceptSuggestion, dismissSuggestion, getSuggestions, addLinkedTask, addRelatedTasks, addDependency, setDependencyKind, removeDependency, resumeTask, exportState() { return JSON.stringify(state, null, 2); } };
  }
  function rootStorage() { return typeof localStorage !== "undefined" ? localStorage : null; }
  return { createStore, normalizeCompletionEvidence:completionEvidence, STORAGE_KEY: KEY, STATUSES: [...STATUSES] };
});

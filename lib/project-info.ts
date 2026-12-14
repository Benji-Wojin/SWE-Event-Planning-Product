/**
 * Encrypted project-scoped Event Info, Budget ledger, Guests/Date Poll, and Blob files.
 *
 * Stores project info payloads sealed at rest (`project_info` with integer CAS revision)
 * and encrypts uploaded files with AES-256-GCM before writing to Vercel Private Blob
 * (`MAX_FILE = 4 MB`, `MAX_STORAGE = 50 MB` per account tracked in `project_uploads`).
 *
 * See: docs/design/timeline-budget-info-and-wrapup.md
 */
import { env } from '@/lib/runtime';
import '@/legacy/guests.js';
import '@/legacy/budget.js';
import {
  administrator,
  principal,
  HttpError,
  seal,
  unseal,
  sealFile,
  unsealFile,
} from './security';
import { demoPersona, loadDemo } from './demo';
import { projectUser, assertProjectAccess, projectWriteAccess, accessArgs, type ProjectUser } from './project-access';
import { loadWorkspace } from './workspace';
import { datePollProposal, datePollAnswers, type DatePoll } from './date-availability';

const guests = (globalThis as any).GatherGuests;
const budgetModel = (globalThis as any).GatherBudget;
// Leave room for multipart overhead within Vercel's 4.5 MB function limit.
const MAX_FILE = 4 * 1024 * 1024,
  MAX_STORAGE = 50 * 1024 * 1024;
type Context = {
  scope: string;
  userId: string;
  actor: string;
  name: string;
  admin: boolean;
  demoId: string;
  generation: string;
  authorization?: ProjectUser;
  budgetWorkspaceRevision?: number;
  organizerWrite?: boolean;
};
type EventDetailsNotes = {
  venueNotes: string;
  parkingAccess: string;
  dressCode: string;
  generalNotes: string;
  updatedAt: string;
  updatedBy: string;
  updatedName: string;
};
type Info = {
  guests: any[];
  files: any[];
  receipts: any[];
  budget?: any;
  datePolls?: DatePoll[];
  details?: EventDetailsNotes;
};
function emptyDetails(): EventDetailsNotes {
  return {
    venueNotes: '',
    parkingAccess: '',
    dressCode: '',
    generalNotes: '',
    updatedAt: '',
    updatedBy: '',
    updatedName: '',
  };
}
export async function infoContext(request: Request): Promise<Context> {
  const params = new URL(request.url).searchParams;
  if (params.get('demo') === '1') {
    const user = await administrator(),
      actor = demoPersona(params.get('as')),
      { id, store } = await loadDemo(user),
      state = store.getState();
    return {
      scope: id + ':' + state.demoGeneration,
      userId: user.userId,
      actor,
      name: state.members.find((m: any) => m.id === actor).name,
      admin: actor === 'jack',
      demoId: id,
      generation: state.demoGeneration,
    };
  }
  const user = await projectUser(await principal(),request);
  return {
    scope: user.projectId,
    authorization: user,
    userId: user.userId,
    actor: user.actorId,
    name: user.displayName,
    admin: user.role === 'admin',
    demoId: '',
    generation: '',
  };
}
function initial(context: Context): Info {
  return {
    guests: context.demoId
      ? [
          {
            id: crypto.randomUUID(),
            ...guests.normalize({
              name: 'Avery Chen',
              email: 'avery@example.com',
              group: 'Design team',
              attendance: 'attending',
            }),
            createdBy: 'jack',
            updatedBy: 'jack',
            updatedName: 'Jack Morgan',
            updatedAt: new Date().toISOString(),
            archivedAt: '',
          },
          {
            id: crypto.randomUUID(),
            ...guests.normalize({
              name: 'Morgan Rivera',
              email: 'morgan@example.com',
              type: 'speaker',
              attendance: 'tentative',
            }),
            createdBy: 'maya',
            updatedBy: 'maya',
            updatedName: 'Maya Singh',
            updatedAt: new Date().toISOString(),
            archivedAt: '',
          },
        ]
      : [],
    files: [],
    receipts: [],
  };
}
async function load(context: Context) {
  await assertProjectAccess(context.authorization);
  let row = await env.DB.prepare(
    'SELECT payload,revision FROM project_info WHERE scope=?',
  )
    .bind(context.scope)
    .first<any>();
  if (!row) {
    await env.DB.prepare(
      'INSERT OR IGNORE INTO project_info (scope,payload,revision) VALUES (?,?,1)',
    )
      .bind(
        context.scope,
        await seal(initial(context), 'info:' + context.scope),
      )
      .run();
    row = await env.DB.prepare(
      'SELECT payload,revision FROM project_info WHERE scope=?',
    )
      .bind(context.scope)
      .first<any>();
  }
  return {
    state: (await unseal(row.payload, 'info:' + context.scope)) as Info,
    revision: row.revision as number,
  };
}
export function infoSnapshot(context: Context, state: Info, revision: number) {
  return {
    revision,
    identity: {
      actor: context.actor,
      name: context.name,
      admin: context.admin,
    },
    guests: state.guests,
    files: state.files.map(({ key, ...file }) => ({
      ...file,
      canArchive: context.admin || file.createdBy === context.actor,
    })),
    uploadsAvailable: !!env.BUCKET,
    budget: state.budget || budgetModel.initial(),
    datePolls: state.datePolls || [],
    details: state.details || emptyDetails(),
  };
}
export async function readInfo(context: Context) {
  const { state, revision } = await load(context);
  await assertProjectAccess(context.authorization);
  return infoSnapshot(context, state, revision);
}
function keys(value: any, allowed: string[]) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    throw new HttpError(400, 'Unsupported event info field.');
}
function text(value: unknown, max: number) {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    /[\u0000-\u001f\u007f]/.test(value)
  )
    throw new HttpError(400, 'Invalid text field.');
  return value.trim();
}
function multilineText(value: unknown, max: number) {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
  )
    throw new HttpError(400, 'Invalid notes field.');
  return value.replace(/\r\n?/g, '\n').trim();
}
async function digest(value: BufferSource) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', value)),
  )
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}
async function fingerprint(input: unknown) {
  return digest(new TextEncoder().encode(JSON.stringify(input)));
}
function requestId(value: unknown) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(value))
    throw new HttpError(400, 'Reload the form and try again.');
  return value;
}
function retried(state: Info, id: string, actor: string, hash: string) {
  const receipt = state.receipts.find((r) => r.id === id && r.actor === actor);
  if (receipt && receipt.hash !== hash)
    throw new HttpError(
      409,
      'This request already saved different information. Reload the form.',
    );
  return !!receipt;
}
function checkRevision(expected: unknown, current: number) {
  if (!Number.isInteger(expected) || expected !== current)
    throw new HttpError(
      409,
      'Event info changed in another tab. Reload it and review your changes before saving.',
    );
}
async function save(
  context: Context,
  state: Info,
  revision: number,
  id: string,
  hash: string,
  fileId?: string,
) {
  state.receipts.push({ id, hash, actor: context.actor, ...(fileId ? {fileId} : {}) });
  state.receipts = state.receipts.slice(-100);
  if (new TextEncoder().encode(JSON.stringify(state)).length > 850000)
    throw new HttpError(
      413,
      'This event’s information is full. Shorten the notes before adding more.',
    );
  const result =
    await env.DB.prepare(`UPDATE project_info SET payload=?,revision=revision+1 WHERE scope=? AND revision=?
    AND (?='' OR EXISTS (SELECT 1 FROM workspaces WHERE id=? AND json_extract(data,'$.demoGeneration')=?))
    AND ${context.authorization ? projectWriteAccess : '1'}
    AND (?=-1 OR EXISTS (SELECT 1 FROM workspaces WHERE id=? AND revision=?))
    AND ${context.organizerWrite && context.authorization ? "((?='main' AND EXISTS (SELECT 1 FROM members WHERE user_id=? AND actor_id='jack' AND role='admin')) OR EXISTS (SELECT 1 FROM projects WHERE id=? AND owner_id=?))" : '1'}`)
      .bind(
        await seal(state, 'info:' + context.scope),
        context.scope,
        revision,
        context.demoId,
        context.demoId,
        context.generation,
        ...(context.authorization ? accessArgs(context.authorization) : []),
        context.budgetWorkspaceRevision ?? -1,
        context.demoId || context.scope,
        context.budgetWorkspaceRevision ?? -1,
        ...(context.organizerWrite && context.authorization ? [context.scope, context.userId, context.scope, context.userId] : []),
      )
      .run();
  if (result.meta.changes !== 1)
    throw new HttpError(
      409,
      'The project changed or the demo restarted. Reload event info before saving.',
    );
  return infoSnapshot(context, state, revision + 1);
}
function normalizeGuest(value: unknown) {
  try {
    return guests.normalize(value);
  } catch (error) {
    throw new HttpError(400, (error as Error).message);
  }
}
function preview(csv: unknown, state: Info) {
  try {
    return guests.preview(csv, state.guests);
  } catch (error) {
    throw new HttpError(400, (error as Error).message);
  }
}
export async function mutateInfo(context: Context, input: any) {
  context = { ...context, budgetWorkspaceRevision: undefined, organizerWrite: false };
  const allowed: Record<string, string[]> = {
    add: ['guest'],
    edit: ['id', 'guest'],
    archiveGuest: ['id', 'archived'],
    arrival: ['id', 'arrived'],
    archiveFile: ['id', 'archived'],
    preview: ['csv'],
    import: ['csv', 'filename'],
    budgetSettings: ['settings'],
    budgetItem: ['id', 'item'],
    budgetArchive: ['id', 'archived'],
    createDatePoll: ['poll'],
    respondDatePoll: ['id', 'answers'],
    closeDatePoll: ['id', 'closed'],
    eventNotes: ['notes'],
  };
  if (!Object.hasOwn(allowed, input.action))
    throw new HttpError(400, 'Choose a valid event info action.');
  keys(input, ['action', 'revision', 'requestId', ...allowed[input.action]]);
  const budgetAction = input.action.startsWith('budget');
  if (budgetAction && !context.admin)
    throw new HttpError(403, 'Only the organizer can edit the event budget.');
  const pollAdmin = input.action === 'createDatePoll' || input.action === 'closeDatePoll';
  if (pollAdmin && !context.admin) throw new HttpError(403, 'Only the organizer can create or close date polls.');
  if (input.action === 'eventNotes' && !context.admin)
    throw new HttpError(403, 'Only the organizer can edit shared event and venue notes.');
  const { state, revision } = await load(context);
  if (input.action === 'preview') {
    checkRevision(input.revision, revision);
    await assertProjectAccess(context.authorization);
    return { ...preview(input.csv, state), revision };
  }
  const id = requestId(input.requestId),
    hash = await fingerprint(input);
  if (retried(state, id, context.actor, hash)) {
    // Replays skip the write-time access guard, but still return private data.
    await assertProjectAccess(context.authorization);
    return infoSnapshot(context, state, revision);
  }
  checkRevision(input.revision, revision);
  const at = new Date().toISOString(),
    audit = {
      updatedAt: at,
      updatedBy: context.actor,
      updatedName: context.name,
    };
  if (budgetAction) {
    const budget = state.budget ||= budgetModel.initial();
    const before = input.action === 'budgetSettings'
      ? { enabled: budget.enabled, currency: budget.currency, target: budget.target }
      : structuredClone(budget.items.find((row: any) => row.id === input.id) || null);
    let after;
    try {
      if (input.action === 'budgetSettings') {
        after = budgetModel.settings(input.settings);
        if (after.currency !== budget.currency && budget.items.length)
          throw new Error('Currency cannot change after adding costs, including archived costs. No amounts are converted.');
        Object.assign(budget, after);
      } else {
        if (!budget.enabled) throw new Error('Enable the budget tracker before editing costs.');
        if (typeof input.id !== 'string' || input.id.length > 100) throw new Error('Invalid budget item.');
        const existing = budget.items.find((row: any) => row.id === input.id);
        if (input.action === 'budgetArchive') {
          if (!existing || typeof input.archived !== 'boolean') throw new Error('Choose an existing cost to archive or restore.');
          Object.assign(existing, { archivedAt: input.archived ? at : '', ...audit });
          after = structuredClone(existing);
        } else {
          if (input.id && (!existing || existing.archivedAt)) throw new Error('Cost not found in the active budget.');
          if (!existing && budget.items.length >= 500) throw new Error('This budget supports 500 costs, including archived costs.');
          const normalized = budgetModel.item(input.item, budget.currency);
          // New links must point to this project's current task/roster. An
          // unchanged link can remain as history on this cost only.
          const workspace = context.demoId
            ? await loadDemo(await administrator())
            : await loadWorkspace(context.authorization!, context.scope);
          if (context.demoId && context.demoId + ':' + workspace.store.getState().demoGeneration !== context.scope)
            throw new HttpError(409, 'The demo restarted. Reload the budget.');
          const current = workspace.store.getState();
          if (normalized.taskId && normalized.taskId !== existing?.taskId &&
              budgetModel.taskAvailability(current.tasks.find((task: any) => task.id === normalized.taskId)) !== 'current')
            throw new HttpError(400, 'That task is not available for new Budget links. Choose a non-archived task or leave the link blank.', 'budget_link_unavailable');
          if (normalized.owner && normalized.owner !== existing?.owner &&
              budgetModel.ownerAvailability(current.members.find((member: any) => member.id === normalized.owner), !context.demoId) !== 'current')
            throw new HttpError(400, 'That owner is not available for new Budget links. Choose a current teammate or leave the owner blank.', 'budget_link_unavailable');
          context.budgetWorkspaceRevision = workspace.row.revision;
          if (existing) Object.assign(existing, normalized, audit);
          else budget.items.push({ id: crypto.randomUUID(), ...normalized, ...audit, archivedAt: '' });
          after = structuredClone(existing || budget.items.at(-1));
        }
      }
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, (error as Error).message);
    }
    budget.history.push({ id, action: input.action, at, actor: context.actor, name: context.name, before, after });
    budget.history = budget.history.slice(-100);
    context.organizerWrite = true;
  }
  if (input.action.endsWith('DatePoll')) {
    const polls = state.datePolls ||= [];
    const poll = polls.find(row => row.id === input.id);
    try {
      if (input.action === 'createDatePoll') {
        if (polls.length >= 8) throw new Error('This project supports eight date polls, including closed polls. Reopen an existing poll if needed.');
        polls.push({ id:crypto.randomUUID(), ...datePollProposal(input.poll), createdAt:at, createdBy:context.actor, createdName:context.name, closedAt:'', responses:[] });
      } else {
        if (!poll) throw new HttpError(404, 'Date poll not found in this project.');
        if (input.action === 'closeDatePoll') {
          if (typeof input.closed !== 'boolean') throw new Error('Choose whether to close or reopen the poll.');
          poll.closedAt = input.closed ? poll.closedAt || at : '';
        } else {
          if (poll.closedAt) throw new HttpError(409, 'This poll is closed. Reload to review the saved responses.');
          const answers = datePollAnswers(poll, input.answers);
          if (answers.length && !poll.responses.some(row => row.actor === context.actor) && poll.responses.length >= 200)
            throw new Error('This poll supports 200 recorded responses.');
          poll.responses = poll.responses.filter(row => row.actor !== context.actor);
          // Identity and timestamp come only from the authenticated context.
          if (answers.length) poll.responses.push({ actor:context.actor, name:context.name, at, answers });
        }
      }
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, (error as Error).message);
    }
    context.organizerWrite = pollAdmin;
  }
  if (input.action === 'eventNotes') {
    keys(input.notes, ['venueNotes', 'parkingAccess', 'dressCode', 'generalNotes']);
    state.details = {
      venueNotes: multilineText(input.notes.venueNotes ?? '', 3000),
      parkingAccess: multilineText(input.notes.parkingAccess ?? '', 1500),
      dressCode: multilineText(input.notes.dressCode ?? '', 400),
      generalNotes: multilineText(input.notes.generalNotes ?? '', 3000),
      ...audit,
    };
    context.organizerWrite = true;
  }
  if (input.action === 'add' || input.action === 'edit') {
    const guest = normalizeGuest(input.guest),
      existing =
        input.action === 'edit'
          ? state.guests.find((g) => g.id === input.id)
          : null;
    if (input.action === 'edit' && (!existing || existing.archivedAt))
      throw new HttpError(404, 'Guest not found in the active list.');
    if (
      guest.email &&
      state.guests.some((g) => g.id !== existing?.id && g.email === guest.email)
    )
      throw new HttpError(
        409,
        'This email is already in the guest list, including archived records. Edit or restore that guest instead.',
      );
    if (existing) Object.assign(existing, guest, audit);
    else {
      if (state.guests.length >= 500)
        throw new HttpError(
          409,
          'This event supports 500 guest records, including archived guests.',
        );
      state.guests.push({
        id: crypto.randomUUID(),
        ...guest,
        ...audit,
        createdBy: context.actor,
        archivedAt: '',
      });
    }
  }
  if (input.action === 'arrival') {
    if (typeof input.id !== 'string' || typeof input.arrived !== 'boolean')
      throw new HttpError(400, 'Choose a guest and whether to record or clear their arrival.');
    const guest = state.guests.find((g) => g.id === input.id && !g.archivedAt);
    if (!guest) throw new HttpError(404, 'Guest not found in the active list.');
    // Repeated desired-state requests preserve the original arrival attribution.
    // The normal receipt, revision and commit-time access guards still apply.
    if (!!guest.arrival?.at !== input.arrived) {
      guest.arrival = input.arrived ? { at, actor: context.actor, name: context.name } : null;
      Object.assign(guest, audit);
    }
  }
  if (input.action === 'import') {
    const result = preview(input.csv, state),
      filename = text(input.filename, 120);
    if (result.invalid)
      throw new HttpError(
        400,
        'Fix the invalid rows before importing. No guests were added.',
      );
    if (state.guests.length + result.added > 500)
      throw new HttpError(409, 'This import would exceed 500 guest records.');
    for (const row of result.rows.filter((r: any) => r.status === 'new'))
      state.guests.push({
        id: crypto.randomUUID(),
        ...row.guest,
        ...audit,
        createdBy: context.actor,
        archivedAt: '',
        source: filename,
      });
  }
  if (input.action === 'archiveGuest' || input.action === 'archiveFile') {
    if (typeof input.archived !== 'boolean')
      throw new HttpError(400, 'Choose archive or restore.');
    const record = (
      input.action === 'archiveGuest' ? state.guests : state.files
    ).find((r) => r.id === input.id);
    if (!record) throw new HttpError(404, 'Record not found.');
    if (
      !context.admin &&
      (input.action === 'archiveGuest' || record.createdBy !== context.actor)
    )
      throw new HttpError(
        403,
        'Only the organizer can archive guests or another person’s file.',
      );
    record.archivedAt = input.archived ? at : '';
    Object.assign(record, audit);
  }
  return save(context, state, revision, id, hash);
}

export async function readUpload(request: Request) {
  if (!request.headers.get('content-type')?.startsWith('multipart/form-data'))
    throw new HttpError(400, 'Choose a file to upload.');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'Choose a file to upload.');
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > MAX_FILE + 16384) {
        await reader.cancel();
        throw new HttpError(413, 'Files must be 4 MB or smaller.');
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  let form: FormData;
  try {
    form = await new Response(bytes, {
      headers: { 'Content-Type': request.headers.get('content-type')! },
    }).formData();
  } catch {
    throw new HttpError(
      400,
      'The upload could not be read. Choose the file again.',
    );
  }
  if (
    [...form.keys()].some(
      (key) => !['file', 'revision', 'requestId'].includes(key),
    ) ||
    ['file', 'revision', 'requestId'].some(
      (key) => form.getAll(key).length !== 1,
    )
  )
    throw new HttpError(400, 'Invalid upload fields.');
  const file = form.get('file');
  if (!file || typeof file === 'string' || !file.size || file.size > MAX_FILE)
    throw new HttpError(400, 'Choose a non-empty file up to 4 MB.');
  const name = file.name
    .replace(/[\\/\u0000-\u001f\u007f]/g, '_')
    .slice(0, 120);
  if (!/\.(pdf|txt|csv|png|jpe?g|docx|xlsx)$/i.test(name))
    throw new HttpError(400, 'Use PDF, TXT, CSV, PNG, JPG, DOCX or XLSX.');
  return {
    bytes: await file.arrayBuffer(),
    name,
    revision: Number(form.get('revision')),
    requestId: requestId(form.get('requestId')),
  };
}
export async function uploadInfo(
  context: Context,
  upload: Awaited<ReturnType<typeof readUpload>>,
) {
  const bucket = env.BUCKET;
  if (!bucket)
    throw new HttpError(503, 'File uploads are not available yet.');
  const { state, revision } = await load(context),
    hash = await fingerprint({
      name: upload.name,
      size: upload.bytes.byteLength,
      hash: await digest(upload.bytes),
    });
  if (retried(state, upload.requestId, context.actor, hash)) {
    await assertProjectAccess(context.authorization);
    const receipt=state.receipts.find(row=>row.id===upload.requestId&&row.actor===context.actor);
    return {...infoSnapshot(context, state, revision), uploadedFileId:receipt?.fileId || null};
  }
  checkRevision(upload.revision, revision);
  const id = crypto.randomUUID(),
    key = 'project-files/' + id;
  const reserved =
    await env.DB.prepare(`INSERT INTO project_uploads (id,account_id,size) SELECT ?,?,? WHERE
    COALESCE((SELECT SUM(size) FROM project_uploads WHERE account_id=?),0)+?<=? AND (SELECT COUNT(*) FROM project_uploads WHERE account_id=?)<200
    AND ${context.authorization ? projectWriteAccess : '1'}`)
      .bind(
        id,
        context.userId,
        upload.bytes.byteLength,
        context.userId,
        upload.bytes.byteLength,
        MAX_STORAGE,
        context.userId,
        ...(context.authorization ? accessArgs(context.authorization) : []),
      )
      .run();
  if (reserved.meta.changes !== 1)
    throw new HttpError(
      409,
      'The 50 MB / 200-file account limit is reached. Archived and demo files also count.',
    );
  let saving = false;
  try {
    await bucket.put(
      key,
      await sealFile(upload.bytes, context.scope + ':' + id),
      { httpMetadata: { contentType: 'application/octet-stream' } },
    );
    const at = new Date().toISOString();
    state.files.push({
      id,
      key,
      name: upload.name,
      size: upload.bytes.byteLength,
      createdBy: context.actor,
      updatedBy: context.actor,
      updatedName: context.name,
      updatedAt: at,
      archivedAt: '',
    });
    saving = true;
    return {...await save(context, state, revision, upload.requestId, hash, id), uploadedFileId:id};
  } catch (error) {
    // A database error can occur after commit. Never delete possibly committed bytes.
    let current: Awaited<ReturnType<typeof load>> | undefined;
    if (saving) {
      try {
        // Internal reconciliation must still determine whether bytes committed after access was revoked.
        current = await load({...context,authorization:undefined});
      } catch {
        console.error(
          'Upload outcome unknown; bytes and reservation retained.',
        );
        throw error;
      }
    }
    await assertProjectAccess(context.authorization).catch(async error => {
      if (!current?.state.files.some((file) => file.id === id)) {
        await bucket.delete(key);
        await env.DB.prepare('DELETE FROM project_uploads WHERE id=?').bind(id).run();
      }
      throw error;
    });
    if (current?.state.files.some((file) => file.id === id))
      return {...infoSnapshot(context, current.state, current.revision), uploadedFileId:id};
    if (!saving || error instanceof HttpError) {
      try {
        await bucket.delete(key);
        await env.DB.prepare('DELETE FROM project_uploads WHERE id=?')
          .bind(id)
          .run();
      } catch {
        console.error('Project upload cleanup failed; reservation retained.');
      }
    }
    if (
      current &&
      retried(current.state, upload.requestId, context.actor, hash)
    )
      return {...infoSnapshot(context, current.state, current.revision), uploadedFileId:current.state.receipts.find(row=>row.id===upload.requestId&&row.actor===context.actor)?.fileId || null};
    throw error;
  }
}
export async function downloadInfo(context: Context, id: string) {
  const { state } = await load(context),
    file = state.files.find((item) => item.id === id && !item.archivedAt);
  if (!file) throw new HttpError(404, 'File not found in this project.');
  if (!env.BUCKET)
    throw new HttpError(503, 'Files are temporarily unavailable.');
  const object = await env.BUCKET.get(file.key);
  if (!object) throw new HttpError(404, 'File is unavailable.');
  const data = await unsealFile(
    await object.arrayBuffer(),
    context.scope + ':' + file.id,
  );
  const fallback = file.name.replace(/[^a-zA-Z0-9._ -]/g, '_');
  await assertProjectAccess(context.authorization);
  return new Response(data, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      'Cache-Control': 'no-store, private',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      Vary: 'Cookie',
    },
  });
}

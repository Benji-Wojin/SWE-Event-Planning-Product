/**
 * Server-side workspace persistence, roster hydration, and command-based CAS mutations.
 *
 * Persistence model:
 * - Each project's state lives in `workspaces(id, data, revision)` and is replayed through
 *   the shared `GatherStore` domain engine (`legacy/store.js` + `legacy/calendar.js` + `legacy/reschedule.js`).
 * - Mutations (`mutateWorkspace`) validate action name + arity, enforce project-scoped RBAC,
 *   and commit atomically with optimistic concurrency (`WHERE id = ? AND revision = ? AND <projectWriteAccess>`).
 * - Successful task saves atomically increment `product_activity_daily`, `onboarding_first_tasks`,
 *   and `guided_tutorial_events` (`task_created`) inside the same DB batch.
 *
 * See: docs/design/workspace-tasks-and-dependencies.md
 */
import { env } from '@/lib/runtime';
import '@/legacy/calendar.js';
import '@/legacy/reschedule.js';
import '@/legacy/store.js';
import { HttpError, principal } from './security';
import { accessArgs, projectWriteAccess, projectUser } from './project-access';
import {completionFiles} from './completion-files';
import { firstTaskAfterSave } from './onboarding-milestones';
import { taskActivityAfterSave } from './product-activity';
import { tutorialCheckpointAfterTask } from './guided-tutorial-store';
import { notifyTaskAssignments, snapshotTaskOwners } from './task-assignment-email';
const api = (globalThis as any).GatherStore;
/** Instantiates an in-memory `GatherStore` backed by a raw JSON workspace snapshot string. */
export function model(data?: string, { realProject = false } = {}) {
  let raw = data || null;
  const store = api.createStore({
    realProject,
    storage: {
      getItem: (key: string) => (key === api.STORAGE_KEY ? raw : null),
      setItem: (_key: string, value: string) => {
        raw = value;
      },
    },
  });
  if (data && store.getState().persistence !== 'saved')
    throw new HttpError(503, 'The saved project could not be loaded. Your data has not been replaced.');
  return store;
}
/** Builds an empty version-3 workspace seeded with only the project organizer. */
export function freshWorkspace(user: Awaited<ReturnType<typeof principal>>) {
  return model(JSON.stringify({
    version: 3,
    event: { name: '', date: '', location: '', outdoor: false, transportNeeded: false,
      guestCount: 0, dietaryOutstanding: 0, cateringDeadline: '', setupCompletedAt: '' },
    members: [{ id: user.actorId, name: user.displayName, initials: '', role: 'Organizer', color: 'peach' }],
    tasks: [], messages: [], activity: [], memories: [], drafts: [], dismissed: [],
  }));
}
/**
 * Loads a project's `workspaces` row, reconciles active/revoked `project_members` into the
 * in-memory roster, and marks unbacked legacy sample teammates with `· example`.
 */
export async function loadWorkspace(
  user: Awaited<ReturnType<typeof principal>>,
  projectId = 'main',
) {
  let row = await env.DB.prepare('SELECT * FROM workspaces WHERE id=?')
    .bind(projectId)
    .first<any>();
  if (!row) {
    if (projectId !== 'main') throw new HttpError(404, 'Project not found.');
    const seed = freshWorkspace(user);
    await env.DB.prepare(
      'INSERT OR IGNORE INTO workspaces (id,data,revision) VALUES (?,?,1)',
    )
      .bind(projectId, seed.exportState())
      .run();
    row = await env.DB.prepare('SELECT * FROM workspaces WHERE id=?')
      .bind(projectId)
      .first<any>();
  }
  const state = JSON.parse(row.data);
  const owner = state.members.find((m: any) => m.id === user.actorId);
  if (owner) {
    owner.name = user.displayName;
    owner.initials = user.displayName
      .split(/\s+/)
      .map((x) => x[0])
      .slice(0, 2)
      .join('')
      .toUpperCase();
    owner.role = user.role === 'admin' ? 'Organizer' : 'Teammate';
  }
  const roster = await env.DB.prepare(`SELECT m.actor_id,m.revoked_at,a.name FROM project_members m
    JOIN members a ON a.user_id=m.user_id WHERE m.project_id=?`).bind(projectId).all<any>();
  for (const row of roster.results) {
    let member = state.members.find((m:any) => m.id === row.actor_id);
    if (!member) { member={id:row.actor_id,color:'mint'};state.members.push(member); }
    Object.assign(member,{name:row.actor_id===user.actorId?user.displayName:row.name,role:row.revoked_at?'Former teammate':'Teammate',active:!row.revoked_at});
    member.initials=member.name.split(/\s+/).map((part:string)=>part[0]).slice(0,2).join('').toUpperCase();
  }
  for (const member of state.members) if (member.id !== 'jack' && !roster.results.some((r:any)=>r.actor_id===member.id) && !member.role.includes('example')) member.role += ' · example';
  return { row, store: model(JSON.stringify(state), { realProject: true }) };
}
/** Produces the client-ready workspace payload (state, suggestions, revision, and caller identity). */
export function snapshot(
  store: any,
  revision: number,
  user: Awaited<ReturnType<typeof principal>>,
  result?: unknown,
) {
  const state = store.getState();
  state.persistence = 'saved';
  return {
    state,
    exportState: JSON.parse(store.exportState()),
    suggestions: store.getSuggestions(),
    setupRequired: state.event.setupCompletedAt === '',
    revision,
    identity: {
      actorId: user.actorId,
      name: user.displayName,
      role: user.role,
    },
    result,
  };
}
const arity: Record<string, number> = {
  completeSetup: 1,
  rescheduleEvent: 1,
  setNextUp: 2,
  requestRecovery: 2,
  resolveRecovery: 2,
  setTaskPriority: 2,
  setTaskSchedule: 2,
  setTaskOutcome: 2,
  resolveHandoff: 3,
  addDependency: 2,
  addLinkedTask: 2,
  addRelatedTasks: 2,
  setDependencyKind: 2,
  removeDependency: 2,
  resumeTask: 1,
  claimTask: 1,
  addTask: 1,
  deleteTask: 2,
  updateTask: 2,
  addComment: 2,
  saveDraft: 2,
  addMessage: 1,
  applyMessage: 2,
  refreshProposal: 2,
  ignoreMessage: 1,
  acceptTask: 1,
  acceptTasks: 1,
  assignTasks: 1,
  reportCompletion: 2,
  returnCompletion: 2,
  setCompletionEvidence: 2,
  reviewCompletionEvidence: 2,
  verifyTask: 1,
  recordFollowup: 2,
  updateEvent: 1,
  addMemory: 1,
  updateMemory: 2,
  acceptSuggestion: 1,
  dismissSuggestion: 1,
};
export function applyWorkspaceAction(store: any, user: { actorId: string; role: string }, input: any) {
  const method = input.method;
  if (
    typeof method !== 'string' ||
    !Object.hasOwn(arity, method) ||
    !Array.isArray(input.args) ||
    (input.args.length !== arity[method] &&
      !(['verifyTask','returnCompletion','reportCompletion','setCompletionEvidence'].includes(method) && input.args.length === arity[method] + 1))
  )
    throw new HttpError(400, 'Unsupported workspace action.');
  const memberTaskCreation = ['addTask','addLinkedTask'].includes(method) && store.getState().event.membersCanCreateTasks === true;
  if (user.role !== 'admin' && !memberTaskCreation && !['setNextUp', 'requestRecovery', 'claimTask', 'acceptTask', 'acceptTasks', 'reportCompletion', 'setCompletionEvidence', 'updateTask', 'addComment', 'addDependency', 'setDependencyKind', 'removeDependency', 'resumeTask', 'resolveHandoff'].includes(method))
    throw new HttpError(
      403,
      'Only the organizer can make this change.',
    );
  const [a, b, c] = input.args;
  if (['verifyTask','returnCompletion'].includes(method) && input.args.length === arity[method] + 1) {
    const expected = method === 'verifyTask' ? b : c;
    if (!Number.isSafeInteger(expected) || expected < 1) throw new HttpError(400, 'Review the completion report before deciding.');
    if (!store.getState().tasks.some((task: any) => task.id === a && task.revision === expected))
      throw new HttpError(400, 'The completion report changed. Review the current report before deciding.');
  }
  if (method === 'acceptTasks') {
    if (!Array.isArray(a) || !a.length || a.length > 100 || a.some(item => !item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(key => !['id', 'revision'].includes(key)) || typeof item.id !== 'string' || !item.id || !Number.isSafeInteger(item.revision) || item.revision < 1) || new Set(a.map(item => item.id)).size !== a.length)
      throw new HttpError(400, 'Choose between 1 and 100 different tasks with their reviewed revisions.');
    const owned = new Set(store.getState().tasks.filter((task: any) => task.owner === user.actorId).map((task: any) => task.id));
    if (a.some(item => !owned.has(item.id))) throw new HttpError(403, 'Only the assigned owner can accept these commitments.');
  }
  if (user.role !== 'admin' && ['setNextUp', 'requestRecovery', 'acceptTask', 'reportCompletion', 'setCompletionEvidence', 'updateTask', 'addDependency', 'addLinkedTask', 'setDependencyKind', 'removeDependency', 'resumeTask', 'resolveHandoff'].includes(method)) {
    const task = store.getState().tasks.find((task: any) => task.id === a);
    if (!task || task.owner !== user.actorId) throw new HttpError(403, 'Only the assigned owner can report on this task.');
    if (method === 'resolveHandoff' && c?.action === 'create' && c.owner && c.owner !== user.actorId)
      throw new HttpError(403, 'Only the organizer can assign another teammate.');
    if (method === 'updateTask' && (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some(key => !['status', 'note'].includes(key))))
      throw new HttpError(403, 'Only the organizer can edit task details.');
    if (method === 'updateTask' && (task.status === 'done' || !['progress', 'blocked'].includes(b.status) || !String(b.note || '').trim()))
      throw new HttpError(400, 'Report progress or a blocker on an open task with a short note.');
  }
  let result;
  try {
    switch (method) {
      case 'completeSetup':
        result = store.completeSetup(a, user.actorId);
        break;
      case 'rescheduleEvent':
        result = store.rescheduleEvent(a, user.actorId);
        break;
      case 'setNextUp':
        result = store.setNextUp(a, b, user.actorId);
        break;
      case 'requestRecovery':
        result = store.requestRecovery(a, b, user.actorId);
        break;
      case 'resolveRecovery':
        result = store.resolveRecovery(a, b, user.actorId);
        break;
      case 'setTaskPriority':
        result = store.setTaskPriority(a, b, user.actorId);
        break;
      case 'setTaskSchedule':
        result = store.setTaskSchedule(a, b, user.actorId);
        break;
      case 'setTaskOutcome':
        result = store.setTaskOutcome(a, b, user.actorId);
        break;
      case 'resolveHandoff':
        result = store.resolveHandoff(a, b, c, user.actorId);
        break;
      case 'addDependency':
        result = store.addDependency(a, b, user.actorId);
        break;
      case 'addLinkedTask':
        result = store.addLinkedTask(a, b, user.actorId);
        break;
      case 'addRelatedTasks':
        result = store.addRelatedTasks(a, b, user.actorId);
        break;
      case 'setDependencyKind':
        result = store.setDependencyKind(a, b, user.actorId);
        break;
      case 'removeDependency':
        result = store.removeDependency(a, b, user.actorId);
        break;
      case 'resumeTask':
        result = store.resumeTask(a, user.actorId);
        break;
      case 'claimTask':
        result = store.claimTask(a, user.actorId);
        break;
      case 'addTask':
        result = store.addTask(a, user.actorId);
        break;
      case 'deleteTask':
        result = store.deleteTask(a, b, user.actorId);
        break;
      case 'updateTask':
        result = store.updateTask(a, b, user.actorId);
        break;
      case 'addComment':
        result = store.addComment(a, b, user.actorId);
        break;
      case 'saveDraft':
        result = store.saveDraft(a, b, user.actorId);
        break;
      case 'addMessage':
        result = store.addMessage(a, user.actorId);
        break;
      case 'applyMessage':
        result = store.applyMessage(a, b, user.actorId);
        break;
      case 'refreshProposal':
        result = store.refreshProposal(a, b);
        break;
      case 'ignoreMessage':
        result = store.ignoreMessage(a, user.actorId);
        break;
      case 'acceptTask':
        result = store.acceptTask(a, user.actorId);
        break;
      case 'acceptTasks':
        result = store.acceptTasks(a, user.actorId);
        break;
      case 'assignTasks':
        result = store.assignTasks(a, user.actorId);
        break;
      case 'reportCompletion':
        result = store.reportCompletion(a, b, user.actorId, input.args.length > arity[method] ? c ?? null : undefined);
        break;
      case 'returnCompletion':
        result = store.returnCompletion(a, b, user.actorId, c);
        break;
      case 'setCompletionEvidence':
        result = store.setCompletionEvidence(a, b, user.actorId, input.args.length > arity[method] ? c ?? null : undefined);
        break;
      case 'verifyTask':
        result = store.verifyTask(a, user.actorId, b);
        break;
      case 'reviewCompletionEvidence':
        result = store.reviewCompletionEvidence(a, b, user.actorId);
        break;
      case 'recordFollowup':
        result = store.recordFollowup(a, b, user.actorId);
        break;
      case 'updateEvent':
        result = store.updateEvent(a, user.actorId);
        break;
      case 'addMemory':
        result = store.addMemory(a, user.actorId);
        break;
      case 'updateMemory':
        result = store.updateMemory(a, b, user.actorId);
        break;
      case 'acceptSuggestion':
        result = store.acceptSuggestion(a, user.actorId);
        break;
      case 'dismissSuggestion':
        result = store.dismissSuggestion(a);
        break;
    }
  } catch (e) {
    throw new HttpError(
      400,
      e instanceof Error ? e.message : 'Check this update.',
    );
  }
  return result;
}
export async function mutateWorkspace(
  user: Awaited<ReturnType<typeof principal>>,
  input: any,
  projectId = 'main',
) {
  const authorized = await projectUser(user,projectId);
  user = authorized;
  const { row, store } = await loadWorkspace(user, projectId);
  if (Object.keys(input).some(key => !['method', 'args', 'revision'].includes(key)))
    throw new HttpError(400, 'Unsupported workspace request field.');
  if (input.revision !== row.revision)
    throw new HttpError(409, 'The plan changed in another tab. Reload this page, review the latest plan, and retry.');
  const files=await completionFiles(projectId,input,authorized);
  // Count user-directed creation, not automatically generated blocker tasks
  // that can be a side effect of editing or reporting on existing work.
  const createsTask = ['addTask', 'addLinkedTask', 'addRelatedTasks', 'addDependency', 'acceptSuggestion', 'applyMessage'].includes(input.method) ||
    input.method === 'resolveHandoff' && input.args?.[2]?.action === 'create';
  const completesTask = ['updateTask', 'reportCompletion', 'verifyTask', 'applyMessage'].includes(input.method);
  const priorTasks: Map<string, boolean> | null = createsTask || completesTask ? store.taskCompletionStates() : null;
  const beforeAssignmentOwners = snapshotTaskOwners(store.getState());
  const result = applyWorkspaceAction(store, user, input);
  // Count only tasks explicitly returned by the action, not side-effect tasks.
  const addedCount = createsTask ? (input.method==='addRelatedTasks' ? result : [result])
    .filter((task:any) => typeof task?.id==='string' && !priorTasks?.has(task.id)).length : 0;
  const completedTask = completesTask && result?.status === 'done' &&
    (!result.requiresVerification || !!result.verifiedAt) && priorTasks?.get(result.id) === false;
  // The destination must still be a real active project member at commit,
  // not a legacy example or a removed/reinvited membership generation.
  let assignment: { actor: string; revision: number } | undefined;
  const destinationOwner=input.method==='assignTasks'?input.args[0].owner:input.method==='addLinkedTask'?input.args[1].owner:'';
  if (destinationOwner && destinationOwner !== 'jack') {
    const actor = destinationOwner;
    const membership = await env.DB.prepare("SELECT revision FROM project_members WHERE project_id=? AND actor_id=? AND revoked_at=''")
      .bind(projectId, actor).first<{ revision: number }>();
    if (!membership) throw new HttpError(400, 'Choose an active project teammate.');
    assignment = { actor, revision: membership.revision };
  }
  const organizerOnly = ['rescheduleEvent', 'assignTasks', 'deleteTask', 'setTaskSchedule', 'setTaskOutcome', 'verifyTask', 'returnCompletion', 'reviewCompletionEvidence', 'addRelatedTasks'].includes(input.method) ||
    input.method==='resolveRecovery' && input.args[1]?.action==='scope' ||
    input.method==='addLinkedTask' && authorized.role==='admin' ||
    input.method==='setCompletionEvidence' && authorized.role==='admin' && result?.owner!==user.actorId;
  const serialized = store.exportState();
  if (new TextEncoder().encode(serialized).length > 1500000)
    throw new HttpError(
      413,
      'This pilot workspace is full. Export your plan before adding more content.',
    );
  const save = env.DB.prepare(
    `UPDATE workspaces SET data=?,revision=revision+1 WHERE id=? AND revision=? AND ${projectWriteAccess}${organizerOnly?" AND ((?='main' AND EXISTS (SELECT 1 FROM members WHERE user_id=? AND actor_id='jack' AND role='admin')) OR EXISTS (SELECT 1 FROM projects WHERE id=? AND owner_id=?))":''}${assignment?" AND EXISTS (SELECT 1 FROM project_members WHERE project_id=? AND actor_id=? AND revision=? AND revoked_at='')":''}${files?' AND EXISTS (SELECT 1 FROM project_info WHERE scope=? AND revision=?)':''}`,
  )
    .bind(serialized, projectId, row.revision,...accessArgs(authorized),...(organizerOnly?[projectId,user.userId,projectId,user.userId]:[]),...(assignment?[projectId,assignment.actor,assignment.revision]:[]),...(files?[files.scope,files.revision]:[]));
  const write = addedCount || completedTask
    ? (await env.DB.batch([save, taskActivityAfterSave(user.userId, addedCount, Number(completedTask)),
        ...(addedCount ? [firstTaskAfterSave(user.userId)] : []),
        ...(addedCount && input.method === 'addTask' && authorized.role === 'admin' && projectId !== 'main'
          ? [tutorialCheckpointAfterTask(user.userId, projectId, result.id, row.revision + 1)] : [])]))[0]
    : await save.run();
  if (write.meta.changes !== 1)
    throw new HttpError(
      409,
      'Another tab saved first. Reload and review your update.',
    );
  const afterState = store.getState();
  await notifyTaskAssignments({
    projectId,
    revision: row.revision + 1,
    eventName: afterState.event?.name || '',
    actor: user,
    beforeTasks: beforeAssignmentOwners,
    afterTasks: snapshotTaskOwners(afterState),
  });
  return snapshot(store, row.revision + 1, user, result);
}

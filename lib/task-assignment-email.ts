/**
 * Transactional Resend email notifications for newly assigned tasks.
 *
 * Security & reliability invariants:
 * - Fires ONLY after an authoritative workspace CAS write succeeds (`changes === 1`).
 * - Exits with zero DB writes and zero network calls when `RESEND_API_KEY` / `RESEND_EMAIL_DOMAIN`
 *   are unconfigured or when no active teammate was newly assigned.
 * - Never emails the acting user, legacy example actors, revoked project members, or demo projects.
 * - Never exposes `private_records`, budgets, completion files, or other teammates' emails.
 * - Sanitizes all dynamic text against CR/LF header injection, batches bulk assignments into one
 *   email per recipient per commit, passes a deterministic `Idempotency-Key`, enforces per-user
 *   (25/day) and global (250/day) quotas in `resource_usage`, and honors per-user opt-out in `settings`.
 * - Failures or timeouts (4s) are swallowed so Resend issues never break workspace saves.
 *
 * See: docs/rfcs/001-transactional-email-notifications.md
 */
import { env } from '@/lib/runtime';

export type TaskAssignmentSnapshot = {
  id: string;
  title: string;
  owner: string;
  status: string;
  dueDate: string;
  archivedAt: string;
};

export type AssignedTaskSummary = {
  id: string;
  title: string;
  dueDate: string;
};

type AssignmentEmailConfig = {
  fromEmail: string;
  apiKey: string;
  origin: string;
};

type RecipientRow = {
  user_id: string;
  email: string;
  name: string;
};

const DOMAIN_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const MAILBOX_PATTERN =
  /^[a-zA-Z0-9.!#$%&'*+\-/=?^_`{|}~]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,}$/;
const PROJECT_ID_PATTERN =
  /^p_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

const DAILY_USER_LIMIT = 25;
const DAILY_GLOBAL_LIMIT = 250;
const MAX_LISTED_TASKS = 15;

const emailPrefKey = (userId: string) => 'email-prefs:' + userId;

function isSingleMailbox(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && MAILBOX_PATTERN.test(value);
}

/** Strips CR/LF and control characters so user-controlled fields can never inject headers. */
export function sanitizeEmailText(value: unknown, maxLength: number): string {
  return String(value ?? '')
    .replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

/** Returns Resend configuration for task assignment emails, or `null` when unavailable. */
export function taskAssignmentEmailConfiguration(): AssignmentEmailConfig | null {
  const apiKey = env.RESEND_API_KEY?.trim();
  const domain = env.RESEND_EMAIL_DOMAIN?.trim().toLowerCase();
  const originRaw = env.GATHER_ORIGIN?.trim();
  if (!apiKey || !domain || !DOMAIN_PATTERN.test(domain) || !originRaw) return null;
  let origin: string;
  try {
    const parsed = new URL(originRaw);
    if (!['https:', 'http:'].includes(parsed.protocol)) return null;
    origin = parsed.origin;
  } catch {
    return null;
  }
  return { fromEmail: 'notifications@' + domain, apiKey, origin };
}

/** Captures minimal fields needed to detect newly assigned tasks across a workspace mutation. */
export function snapshotTaskOwners(state: { tasks?: any[] }): TaskAssignmentSnapshot[] {
  return (Array.isArray(state?.tasks) ? state.tasks : []).map(task => ({
    id: typeof task?.id === 'string' ? task.id : '',
    title: typeof task?.title === 'string' ? task.title : '',
    owner: typeof task?.owner === 'string' ? task.owner : '',
    status: typeof task?.status === 'string' ? task.status : '',
    dueDate: typeof task?.dueDate === 'string' ? task.dueDate : '',
    archivedAt: typeof task?.archivedAt === 'string' ? task.archivedAt : '',
  }));
}

/**
 * Pure diff helper returning newly assigned active tasks grouped by recipient `actorId`.
 * Excludes self-assignments, completed/archived tasks, and tasks whose owner did not change.
 */
export function detectNewTaskAssignments(
  beforeTasks: readonly TaskAssignmentSnapshot[],
  afterTasks: readonly TaskAssignmentSnapshot[],
  actorId: string,
): Map<string, AssignedTaskSummary[]> {
  const beforeOwnerById = new Map<string, string>();
  for (const task of beforeTasks) {
    if (task.id) beforeOwnerById.set(task.id, task.owner || '');
  }
  const byRecipient = new Map<string, AssignedTaskSummary[]>();
  for (const task of afterTasks) {
    if (!task.id || task.archivedAt || task.status === 'done') continue;
    const owner = task.owner.trim();
    if (!owner || owner === actorId) continue;
    if (beforeOwnerById.get(task.id) === owner) continue;
    const summary: AssignedTaskSummary = {
      id: task.id,
      title: sanitizeEmailText(task.title, 140) || 'Untitled task',
      dueDate: /^\d{4}-\d{2}-\d{2}$/.test(task.dueDate) ? task.dueDate : '',
    };
    const list = byRecipient.get(owner);
    if (list) list.push(summary);
    else byRecipient.set(owner, [summary]);
  }
  return byRecipient;
}

/** Reads whether a user wants task assignment emails (defaults to `true` when unset). */
export async function readTaskAssignmentEmailPreference(userId: string): Promise<boolean> {
  if (!userId) return true;
  const row = await env.DB.prepare('SELECT payload FROM settings WHERE id=?')
    .bind(emailPrefKey(userId))
    .first<{ payload: string }>();
  if (!row) return true;
  try {
    const parsed = JSON.parse(row.payload) as { taskAssignments?: unknown };
    return parsed.taskAssignments !== false;
  } catch {
    return true;
  }
}

/** Persists a user's opt-in / opt-out preference for task assignment emails. */
export async function writeTaskAssignmentEmailPreference(
  userId: string,
  enabled: boolean,
): Promise<boolean> {
  const payload = JSON.stringify({ taskAssignments: enabled });
  await env.DB.prepare(
    'INSERT INTO settings (id,payload) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload',
  )
    .bind(emailPrefKey(userId), payload)
    .run();
  return enabled;
}

/** Resolves an active project member (or project owner for `'jack'`) to their verified email. */
async function resolveActiveRecipient(
  projectId: string,
  actorId: string,
  assignerUserId: string,
): Promise<{ userId: string; email: string } | null> {
  if (projectId !== 'main' && !PROJECT_ID_PATTERN.test(projectId)) return null;
  let row: RecipientRow | null = null;
  if (actorId === 'jack') {
    row =
      projectId === 'main'
        ? await env.DB.prepare(
            "SELECT user_id,email,name FROM members WHERE actor_id='jack' AND role='admin'",
          ).first<RecipientRow>()
        : await env.DB.prepare(
            'SELECT m.user_id,m.email,m.name FROM projects p JOIN members m ON m.user_id=p.owner_id WHERE p.id=?',
          )
            .bind(projectId)
            .first<RecipientRow>();
  } else {
    row = await env.DB.prepare(
      "SELECT m.user_id,m.email,m.name FROM project_members pm JOIN members m ON m.user_id=pm.user_id WHERE pm.project_id=? AND pm.actor_id=? AND pm.revoked_at=''",
    )
      .bind(projectId, actorId)
      .first<RecipientRow>();
  }
  if (!row || row.user_id === assignerUserId || !isSingleMailbox(row.email)) return null;
  return { userId: row.user_id, email: row.email.trim().toLowerCase() };
}

/** Builds a clean, plain-text, header-injection-safe Resend email payload. */
export function buildTaskAssignmentEmail({
  origin,
  projectId,
  eventName,
  assignerName,
  tasks,
}: {
  origin: string;
  projectId: string;
  eventName: string;
  assignerName: string;
  tasks: readonly AssignedTaskSummary[];
}): { subject: string; text: string } {
  const safeEvent = sanitizeEmailText(eventName, 100) || 'your event';
  const safeAssigner = sanitizeEmailText(assignerName, 100) || 'A teammate';
  const accountUrl = new URL('/account', origin).href;

  if (tasks.length === 1) {
    const task = tasks[0];
    const safeTitle = sanitizeEmailText(task.title, 140) || 'Untitled task';
    const taskUrl = new URL(
      `/project?project=${encodeURIComponent(projectId)}&task=${encodeURIComponent(task.id)}`,
      origin,
    ).href;
    const subject = sanitizeEmailText(`New task in ${safeEvent}: ${safeTitle}`, 140);
    const lines = [
      `${safeAssigner} assigned you a task in ${safeEvent} on Weft.`,
      '',
      `Task: ${safeTitle}`,
      ...(task.dueDate ? [`Due: ${task.dueDate}`] : []),
      '',
      'Open task in Weft:',
      taskUrl,
      '',
      '---',
      'Turn off task assignment emails anytime in your account settings:',
      accountUrl,
    ];
    return { subject, text: lines.join('\n') };
  }

  const projectUrl = new URL(
    `/project?project=${encodeURIComponent(projectId)}#tasks`,
    origin,
  ).href;
  const subject = sanitizeEmailText(
    `${tasks.length} new tasks assigned in ${safeEvent}`,
    140,
  );
  const shown = tasks.slice(0, MAX_LISTED_TASKS);
  const taskLines = shown.map(task => {
    const safeTitle = sanitizeEmailText(task.title, 140) || 'Untitled task';
    return task.dueDate ? `- ${safeTitle} (due ${task.dueDate})` : `- ${safeTitle}`;
  });
  if (tasks.length > MAX_LISTED_TASKS) {
    taskLines.push(`- ...and ${tasks.length - MAX_LISTED_TASKS} more`);
  }
  const lines = [
    `${safeAssigner} assigned you ${tasks.length} tasks in ${safeEvent} on Weft:`,
    '',
    ...taskLines,
    '',
    'Open your tasks in Weft:',
    projectUrl,
    '',
    '---',
    'Turn off task assignment emails anytime in your account settings:',
    accountUrl,
  ];
  return { subject, text: lines.join('\n') };
}

/** Atomically claims 1 unit against per-recipient and global daily quotas in `resource_usage`. */
async function claimAssignmentEmailQuota(recipientUserId: string): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10);
  const userKey = `task-email-user:${recipientUserId}:${day}`;
  const globalKey = `task-email-global:${day}`;
  const batch = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO resource_usage (id,count)
       SELECT ?,1
       WHERE COALESCE((SELECT count FROM resource_usage WHERE id=?),0)<?
         AND COALESCE((SELECT count FROM resource_usage WHERE id=?),0)<?
       ON CONFLICT(id) DO UPDATE SET count=count+1
       WHERE resource_usage.count<?
         AND COALESCE((SELECT count FROM resource_usage WHERE id=?),0)<?`,
    ).bind(
      userKey,
      userKey,
      DAILY_USER_LIMIT,
      globalKey,
      DAILY_GLOBAL_LIMIT,
      DAILY_USER_LIMIT,
      globalKey,
      DAILY_GLOBAL_LIMIT,
    ),
    env.DB.prepare(
      `INSERT INTO resource_usage (id,count)
       SELECT ?,1 WHERE changes()=1
       ON CONFLICT(id) DO UPDATE SET count=count+1`,
    ).bind(globalKey),
  ]);
  return batch[0].meta.changes === 1;
}

/**
 * Dispatches batched Resend notifications for tasks newly assigned during a committed save.
 * Safe to invoke after any real workspace commit; never throws back into user mutations.
 */
export async function notifyTaskAssignments({
  projectId,
  revision,
  eventName,
  actor,
  beforeTasks,
  afterTasks,
}: {
  projectId: string;
  revision: number;
  eventName: string;
  actor: { userId: string; actorId: string; displayName: string };
  beforeTasks: readonly TaskAssignmentSnapshot[];
  afterTasks: readonly TaskAssignmentSnapshot[];
}): Promise<void> {
  const config = taskAssignmentEmailConfiguration();
  if (!config) return;
  const assignments = detectNewTaskAssignments(beforeTasks, afterTasks, actor.actorId);
  if (assignments.size === 0) return;

  await Promise.all(
    [...assignments.entries()].map(async ([recipientActorId, tasks]) => {
      try {
        const recipient = await resolveActiveRecipient(
          projectId,
          recipientActorId,
          actor.userId,
        );
        if (!recipient) return;
        const enabled = await readTaskAssignmentEmailPreference(recipient.userId);
        if (!enabled) return;
        const allowedByQuota = await claimAssignmentEmailQuota(recipient.userId);
        if (!allowedByQuota) return;

        const { subject, text } = buildTaskAssignmentEmail({
          origin: config.origin,
          projectId,
          eventName,
          assignerName: actor.displayName,
          tasks,
        });

        await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + config.apiKey,
            'Content-Type': 'application/json',
            'Idempotency-Key': `weft-assign/${projectId}/${revision}/${recipient.userId}`,
          },
          body: JSON.stringify({
            from: `Weft <${config.fromEmail}>`,
            to: [recipient.email],
            reply_to: 'support@weftplan.com',
            subject,
            text,
          }),
          signal: AbortSignal.timeout(4000),
        });
      } catch {
        // Notification delivery must never fail or block an already-committed workspace save.
      }
    }),
  );
}

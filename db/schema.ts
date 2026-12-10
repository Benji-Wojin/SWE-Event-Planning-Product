/**
 * Canonical Drizzle SQLite/Turso schema for Weft (23 tables).
 *
 * Table domains:
 * 1. Core workspaces & projects (`workspaces`, `projects`, `project_info`, `project_uploads`)
 * 2. Accounts, RBAC & invitations (`members`, `project_members`, `project_invites`, `invitation_deliveries`, `invitation_send_attempts`)
 * 3. FTUE & retention analytics (`guided_tutorial_events`, `onboarding_first_tasks`, `product_activity_daily`, `beta_reports`)
 * 4. Encrypted organizer secrets & settings (`private_records`, `settings`)
 * 5. AI planning & resource quotas (`plan_drafts`, `task_resources`, `resource_usage`)
 * 6. Gated Gmail integration tables (`gmail_*`, `oauth_states`, `sender_oauth_states`, `mail_messages`)
 *
 * Sensitive payload columns are sealed at rest with AES-256-GCM via `lib/security.ts`.
 * See: docs/design/architecture-overview.md
 */
import {
  sqliteTable,
  text,
  integer,
  index,
  uniqueIndex,
  primaryKey,
} from 'drizzle-orm/sqlite-core';
export const betaReports = sqliteTable('beta_reports', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  payload: text('payload').notNull(),
  createdAt: text('created_at').notNull(),
}, table => [index('beta_reports_user_date').on(table.userId, table.createdAt)]);
// ── Core workspaces, projects, and accounts ───────────────────────────────────
/** Whole-project JSON snapshots persisted with integer compare-and-swap (`revision`). */
export const workspaces = sqliteTable('workspaces', {
  id: text('id').primaryKey(),
  data: text('data').notNull(),
  revision: integer('revision').notNull().default(1),
});
export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  requestPayload: text('request_payload').notNull(),
  createdAt: text('created_at').notNull(),
}, table => [index('projects_owner').on(table.ownerId)]);
export const members = sqliteTable('members', {
  userId: text('user_id').primaryKey(),
  actorId: text('actor_id').notNull().unique(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  role: text('role').notNull(),
});
// ── Onboarding FTUE funnel & daily retention counters ─────────────────────────
export const onboardingFirstTasks = sqliteTable('onboarding_first_tasks', {
  userId: text('user_id').primaryKey().references(() => members.userId, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
});
export const guidedTutorialEvents = sqliteTable('guided_tutorial_events', {
  userId: text('user_id').notNull().references(() => members.userId, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  checkpoint: text('checkpoint').notNull(),
  occurredAt: text('occurred_at').notNull(),
  // Only the project-created checkpoint carries the internal project binding.
  projectId: text('project_id'),
  // Only new, verified task commits have a receipt for the guided walkthrough.
  taskId: text('task_id'),
}, table => [
  primaryKey({ columns: [table.userId, table.version, table.checkpoint] }),
  index('guided_tutorial_funnel').on(table.version, table.checkpoint, table.occurredAt),
]);
export const productActivityDaily = sqliteTable('product_activity_daily', {
  userId: text('user_id').notNull().references(() => members.userId, { onDelete: 'cascade' }),
  day: text('day').notNull(),
  appOpens: integer('app_opens').notNull().default(0),
  lastOpenSlot: integer('last_open_slot').notNull().default(-1),
  tasksCreated: integer('tasks_created').notNull().default(0),
  tasksCompleted: integer('tasks_completed').notNull().default(0),
}, table => [
  primaryKey({ columns: [table.userId, table.day] }),
  index('product_activity_day').on(table.day),
]);
// ── Project membership, revocable invitations & encrypted event info ──────────
export const projectMembers = sqliteTable('project_members', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  userId: text('user_id').notNull(),
  actorId: text('actor_id').notNull(),
  inviteId: text('invite_id').notNull(),
  joinedAt: text('joined_at').notNull(),
  revokedAt: text('revoked_at').notNull().default(''),
  revision: integer('revision').notNull().default(1),
}, t => [uniqueIndex('project_member_user').on(t.projectId,t.userId),uniqueIndex('project_member_actor').on(t.projectId,t.actorId),index('project_members_user').on(t.userId,t.revokedAt)]);
export const projectInvites = sqliteTable('project_invites', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  email: text('email').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  payload: text('payload').notNull(),
  createdBy: text('created_by').notNull(),
  createdAt: text('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  acceptedBy: text('accepted_by').notNull().default(''),
  revokedAt: text('revoked_at').notNull().default(''),
}, t => [index('project_invites_project').on(t.projectId,t.createdAt)]);
export const projectInfo = sqliteTable('project_info', {
  scope: text('scope').primaryKey(),
  payload: text('payload').notNull(),
  revision: integer('revision').notNull().default(1),
});
export const projectUploads = sqliteTable('project_uploads', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  size: integer('size').notNull(),
}, table => [index('project_uploads_account').on(table.accountId)]);
// ── Organizer-only encrypted vault, app settings & AI planning drafts ─────────
export const privateRecords = sqliteTable('private_records', {
  id: text('id').primaryKey(),
  payload: text('payload').notNull(),
  updatedAt: text('updated_at').notNull(),
  scope: text('scope').notNull().default('main'),
});
export const settings = sqliteTable('settings', {
  id: text('id').primaryKey(),
  payload: text('payload').notNull(),
});
export const taskResources = sqliteTable('task_resources', {
  id: text('id').primaryKey(),
  contextHash: text('context_hash').notNull(),
  location: text('location').notNull().default(''),
  payload: text('payload').notNull().default('{}'),
  status: text('status').notNull(),
  lease: text('lease').notNull(),
  startedAt: integer('started_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
});
export const resourceUsage = sqliteTable('resource_usage', {
  id: text('id').primaryKey(),
  count: integer('count').notNull().default(0),
});
export const planDrafts = sqliteTable('plan_drafts', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  workspaceId: text('workspace_id').notNull(),
  requestId: text('request_id').notNull().default(''),
  requestHash: text('request_hash').notNull().default(''),
  draftGeneration: text('draft_generation').notNull().default(''),
  revision: integer('revision').notNull().default(1),
  status: text('status').notNull().default('empty'),
  issue: text('issue').notNull().default(''),
  lease: text('lease').notNull().default(''),
  leaseUntil: integer('lease_until').notNull().default(0),
  startedAt: integer('started_at').notNull().default(0),
  payload: text('payload').notNull(),
});
// ── Gmail briefing & sender tables (hard-disabled when GMAIL_ENABLED = false) ─
export const gmailConnections = sqliteTable('gmail_connections', {
  userId: text('user_id').primaryKey(),
  payload: text('payload').notNull(),
  generation: text('generation').notNull().default('initial'),
});
export const gmailAutomation = sqliteTable('gmail_automation', {
  userId: text('user_id').primaryKey(),
  generation: text('generation').notNull(),
  connectionGeneration: text('connection_generation').notNull(),
  enabled: integer('enabled').notNull().default(0),
  payload: text('payload').notNull(),
  lease: text('lease').notNull().default(''),
  leaseUntil: integer('lease_until').notNull().default(0),
  nextRun: integer('next_run').notNull().default(0),
  lastSuccess: text('last_success').notNull().default(''),
  issue: text('issue').notNull().default(''),
}, t => [index('gmail_automation_due').on(t.enabled, t.nextRun)]);
export const gmailReceipts = sqliteTable('gmail_receipts', {
  id: text('id').primaryKey(),
  createdAt: integer('created_at').notNull(),
}, t => [index('gmail_receipts_date').on(t.createdAt)]);
export const oauthStates = sqliteTable('oauth_states', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  payload: text('payload').notNull(),
  expires: integer('expires').notNull(),
});
export const gmailSenders = sqliteTable('gmail_senders', {
  userId: text('user_id').primaryKey(),
  payload: text('payload').notNull(),
  generation: text('generation').notNull(),
});
export const senderOauthStates = sqliteTable('sender_oauth_states', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  payload: text('payload').notNull(),
  expires: integer('expires').notNull(),
});
export const invitationDeliveries = sqliteTable('invitation_deliveries', {
  inviteId: text('invite_id').primaryKey(),
  status: text('status').notNull().default('unsent'),
  lease: text('lease').notNull().default(''),
  attempts: integer('attempts').notNull().default(0),
  attemptedAt: integer('attempted_at').notNull().default(0),
  sentAt: integer('sent_at').notNull().default(0),
  sender: text('sender').notNull().default(''),
  providerId: text('provider_id').notNull().default(''),
  issue: text('issue').notNull().default(''),
});
export const invitationSendAttempts = sqliteTable('invitation_send_attempts', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  inviteId: text('invite_id').notNull(),
  startedAt: integer('started_at').notNull(),
}, t => [index('invitation_attempts_user_date').on(t.userId, t.startedAt)]);
export const mailMessages = sqliteTable(
  'mail_messages',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    providerId: text('provider_id').notNull(),
    payload: text('payload').notNull(),
    receivedAt: text('received_at').notNull(),
    projectId: text('project_id').notNull().default(''),
  },
  (t) => [
    index('mail_user_date').on(t.userId, t.receivedAt),
    index('mail_user_project_date').on(t.userId, t.projectId, t.receivedAt),
    uniqueIndex('mail_provider_user').on(t.userId, t.providerId),
  ],
);

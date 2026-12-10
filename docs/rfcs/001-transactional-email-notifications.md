# RFC 001: Transactional Email Notifications & Digest Loops

- **Status:** Partially Implemented — **Task Assignment Emails (`lib/task-assignment-email.ts`) + `/account` opt-out toggle are implemented**; daily digests, verification/recovery alerts, coalescing queue, quiet hours, and RFC 8058 one-click unsubscribe remain proposed.
- **Author:** Weft Engineering
- **Related Subsystems:** [Workspace, Tasks & Dependencies](../design/workspace-tasks-and-dependencies.md), [FTUE, Onboarding & Metrics](../design/ftue-onboarding-and-metrics.md), [Auth, Security & Privacy](../design/auth-security-and-privacy.md)
- **Related Files:** `lib/invitation-delivery.ts`, `lib/invitation-email.ts`, `lib/notification-scope.ts`, `db/schema.ts`, `lib/runtime.ts`

---

## 1. Problem Statement & Motivation

Today, Weft only triggers outbound email for **project invitations** (`lib/invitation-delivery.ts` via Resend). All task-level notifications — new assignments, upcoming due dates, dependency unlocks, help/date requests, and organizer verification requests — exist solely as **in-app browser reminders** scoped locally to the open browser (`lib/notification-scope.ts`) or as on-screen banners when a user manually visits the app.

This creates a major retention gap:
- **Teammates do not know when they are assigned a task or unblocked** unless the organizer manually pastes a link into group chat.
- **Organizers do not know when a teammate reports a task done** or files a help/date-change request until they remember to reopen Weft.
- **Returning-user triggers rely on memory** rather than event-driven re-engagement loops, which directly depresses D7/D30 retention and slows progress toward 100 DAU.

---

## 2. Goals & Non-Goals

### Goals
1. Deliver **opt-in, low-noise transactional emails** via Resend (`RESEND_API_KEY` / `RESEND_EMAIL_DOMAIN`, already wired in `lib/runtime.ts`) for high-signal planning events.
2. Support **four initial notification triggers**:
   - **Task Assigned** (instant, batched over a 5-minute coalescing window).
   - **Completion Pending Verification** (instant to project organizer when a teammate marks a task ready for review).
   - **Recovery Request Filed / Resolved** (help or date-change request raised by a teammate, or organizer response).
   - **Daily / Upcoming Deadline Digest** (1 daily digest per user at a user-selected local hour, listing tasks due in the next 48 hours and overdue items).
3. Provide **one-click unsubscribe** (RFC 8058 `List-Unsubscribe-Post`) and per-project mute controls without requiring the user to sign in just to opt out.
4. Guarantee **at-most-once delivery** per event via atomic lease claiming, matching the safety pattern already proven in `invitation_deliveries`.
5. Keep **Private Details** strictly excluded from every outbound email body and subject line.

### Non-Goals
- Real-time chat notifications or comment threads (Weft is intentionally not a chat replacement).
- Push notifications for iOS/Android native apps or Web Push (Service Worker push can be a follow-on RFC once email loops are validated).
- Marketing or promotional newsletters.

---

## 3. Proposed Architecture

```mermaid
flowchart LR
  Mut["Workspace Mutation\n(POST /api/workspace)"] --> Diff["Server Notification Diff\n(lib/notifications/diff.ts)"]
  Cron["Vercel Cron\n(Daily Digest Sweep)"] --> Queue["notification_events\n(Turso / SQLite)"]
  Diff --> Queue
  Queue --> Worker["Notification Dispatcher\n(POST /api/internal/notifications/dispatch)"]
  Worker --> Lease["Atomic Lease + Dedupe Key\n(notification_deliveries)"]
  Lease --> Prefs["Check notification_preferences\n& Quiet Hours"]
  Prefs --> Resend["Resend Email API\n(RESEND_API_KEY)"]
  Resend --> Audit["Delivery Receipt\n(provider_id, sent_at)"]
```

### 3.1 Event Detection (Server-Side Diffing)
When `lib/workspace.ts` commits a new workspace revision via Compare-And-Swap (`WHERE id = ? AND revision = ?`), it already has both `previousWorkspace` and `nextWorkspace` in memory on the server:
- Run a pure, deterministic diff helper `detectNotificationEvents(prev, next, actor, projectId)` **after** the CAS write succeeds (never emit events on `409 Conflict` or failed writes).
- Detect:
  - `task_assigned`: `nextTask.owner` changed to a non-empty actor who is **not** the mutating `actor.actorId`, and that actor resolves to an active `project_members` user with an email address.
  - `completion_submitted`: `nextTask.completionReport.status === 'pending'` and `prevTask?.completionReport?.status !== 'pending'`. Recipient: project organizer (`projectOwner(projectId)`).
  - `recovery_requested`: a new unresolved `helpRequest` or `dateRequest` appeared on `nextTask`. Recipient: project organizer.
  - `recovery_resolved`: organizer responded to an open `helpRequest` or `dateRequest`. Recipient: the task owner.
  - `dependency_unblocked`: a task transitioned from blocked (at least one incomplete required prerequisite) to ready (all required prerequisites done) and has an assigned teammate.
- Self-actions are **never** emailed (if Benji assigns a task to himself, zero events are enqueued).

### 3.2 Coalescing & Quiet Hours
Organizers frequently assign 4–6 tasks in a row during a planning session. Sending 6 separate emails in 2 minutes feels spammy.
- Enqueue instant events with `available_at = now + 5 minutes` and `group_key = "${userId}:${projectId}:${eventType}"`.
- When the dispatcher claims due events for a `(userId, projectId)` group, it collapses multiple `task_assigned` rows into a single email: *"Benji assigned you 4 tasks in Spring Formal"* with deep links (`/?project=<id>#task=<taskId>`).
- Respect user-configurable quiet hours (default `22:00–08:00` in user's preferred timezone; if unset, default to the project's `event.timezone`). Instant events scheduled inside quiet hours roll forward to the next `08:00` local window unless marked `urgent` (e.g., event-day timeline changes within 24h of `event.date`).

---

## 4. Proposed Database Schema (`db/schema.ts`)

Three new tables following existing Turso/SQLite conventions:

```sql
CREATE TABLE notification_preferences (
  user_id TEXT NOT NULL REFERENCES members(user_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL DEFAULT '*', -- '*' = global default; specific ID overrides per-project
  email_enabled INTEGER NOT NULL DEFAULT 1,
  instant_assignments INTEGER NOT NULL DEFAULT 1,
  instant_reviews INTEGER NOT NULL DEFAULT 1,
  daily_digest INTEGER NOT NULL DEFAULT 1,
  digest_hour_local INTEGER NOT NULL DEFAULT 9,
  timezone TEXT NOT NULL DEFAULT 'America/Los_Angeles',
  quiet_start_hour INTEGER NOT NULL DEFAULT 22,
  quiet_end_hour INTEGER NOT NULL DEFAULT 8,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, project_id)
);

CREATE TABLE notification_events (
  id TEXT PRIMARY KEY,
  dedupe_key TEXT NOT NULL UNIQUE, -- prevents duplicate enqueue on retries
  user_id TEXT NOT NULL REFERENCES members(user_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  event_type TEXT NOT NULL, -- task_assigned | completion_submitted | recovery_requested | daily_digest
  payload TEXT NOT NULL,    -- AES-256-GCM sealed JSON via lib/security.ts (AAD = 'notif:' + id)
  available_at INTEGER NOT NULL,
  claimed_lease TEXT NOT NULL DEFAULT '',
  claimed_at INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | sending | sent | suppressed | failed
  attempts INTEGER NOT NULL DEFAULT 0,
  provider_id TEXT NOT NULL DEFAULT '',
  issue TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX notification_events_due
  ON notification_events(status, available_at);
CREATE INDEX notification_events_user_project
  ON notification_events(user_id, project_id, created_at);
```

### Encryption & Privacy Rules
- `notification_events.payload` is sealed at rest using `seal(payload, 'notif:' + id)` from `lib/security.ts` so task titles and event names are never stored in plaintext in the queue table.
- Email bodies MUST include only:
  - Event name, task title, due date (if set), organizer/teammate display name, and a direct link back to Weft.
  - **Never** include `private_records` content, completion proof file contents, budget totals, or invite tokens.
- Unsubscribe links carry a signed HMAC token (`unsubscribe:<userId>:<projectId>:<exp>`) verified in constant time, allowing one-click opt-out at `POST /api/notifications/unsubscribe` (for RFC 8058 mail clients) and `GET /notifications/unsubscribe` (browser confirmation screen).

---

## 5. Failure Modes, Quotas & Abuse Guardrails

| Failure / Abuse Scenario | Mitigation |
| --- | --- |
| Resend API timeout after request leaves Vercel | Follow `invitation_deliveries` pattern: if `status = 'sending'` and `claimed_at < now - 60_000`, mark `unknown` instead of blindly retrying and double-emailing the recipient. |
| Runaway loop / rapid workspace edits | Per-user daily cap (`max 15 emails / user / 24h`) and per-project hourly cap (`max 40 emails / project / hour`), enforced via indexed count query before dispatch. |
| Revoked teammate still in pending queue | Dispatcher re-checks `project_members` (`revoked_at = ''`) right before sending; revoked users' queued rows transition to `suppressed`. |
| Email header injection via task/event name | Fixed subject templates with stripped CR/LF + Resend JSON API (never raw concatenated headers). |
| Missing `RESEND_API_KEY` in local dev | Log structured preview to console / dev endpoint and mark `suppressed` with `issue = 'email_provider_unconfigured'`. |

---

## 6. UI/UX Touchpoints

- **Account Settings (`/account`):** Add a *Notification Preferences* card with toggles for Instant Assignment Alerts, Verification/Help Requests, Daily Deadline Digest, local digest hour, and quiet hours.
- **Workspace Sidebar Footer (`Notifications` button):** Keep browser reminders and add a link to *"Email notification settings"* + per-project mute toggle (*"Mute emails for this event"*).
- **Onboarding FTUE:** Opt users into *Daily Digest + Assignments* by default upon joining a project (with explicit disclosure on `/join` and `/account`), while never emailing users who haven't joined or created a project.

---

## 7. Rollout & Verification Plan

1. **Phase 1 (Shadow Mode — 1 week):** Run `detectNotificationEvents` on production workspace saves, persist rows with `status = 'suppressed'`, and measure volume per project/user on `/admin/onboarding` before enabling actual delivery.
2. **Phase 2 (Owner & Internal Beta):** Enable real Resend dispatch for `WEFT_BETA_EMAILS` and verify deliverability, SPF/DKIM alignment on `RESEND_EMAIL_DOMAIN`, and Gmail/Apple Mail unsubscribe buttons.
3. **Phase 3 (General Availability):** Enable for all users and track **D7 return rate** and **time-to-task-completion** on `/admin/onboarding/funnel` before vs. after rollout.
4. **Automated Tests:** Unit tests for `detectNotificationEvents` (including self-action suppression and CAS retry idempotency), adversarial tests for header injection and revoked-member suppression, and mocked Resend timeout (`unknown` state) tests.

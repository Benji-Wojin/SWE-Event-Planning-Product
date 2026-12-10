# FTUE, Onboarding Analytics & Built-In Metrics Server

> **Primary Code:** `lib/guided-tutorial.ts`, `lib/guided-tutorial-store.ts`, `lib/guided-tutorial-client.ts`, `lib/tutorial-funnel.ts`, `lib/onboarding-milestones.ts`, `lib/product-activity.ts`, `lib/admin-test-runner.ts`, `app/api/tutorial/route.ts`, `app/api/activity/route.ts`, `app/api/admin/tests/route.ts`, `app/guide/guide-client.tsx`, `app/projects-client.tsx`, `components/projects/FirstProjectIntro.tsx`, `components/projects/InvitedCreatorIntro.tsx`, `app/admin/onboarding/page.tsx`, `app/admin/onboarding/funnel/page.tsx`, `app/admin/tests/page.tsx`
> **Primary Tests:** `tests/guided-tutorial.test.mjs`, `tests/tutorial-presentation.test.mjs`, `tests/guide-task-entry.test.mjs`, `tests/onboarding-milestones.test.mjs`, `tests/simplified-workspace-ux.test.mjs`, `tests/admin-test-runner.test.mjs`, `tests/test-methodology-suite.test.mjs`

---

## 1. Dual-Entry-Point FTUE Architecture

Weft separates onboarding into **two distinct entry points** so invited teammates are never forced through project creation before helping on the event they were invited to, while still smoothly converting into new organizers later:

### Entry Point A — Direct / Word-of-Mouth Organizer (`TUTORIAL_VERSION = 1`)
- Runs a persisted, resumable 5-step guided walkthrough backed by `guided_tutorial_events` (`PRIMARY KEY (user_id, version, checkpoint)`):
  1. **Set up your event** (`/guide` → `/setup?guide=1` → `project_created`)
  2. **Add a real task & practice core controls** (`/project?project=<id>&guide=1` → `task_created` → `#guideTaskReceipt` 4-card interactive strip: *Change task status*, *Set a due date*, *Mark complete*, *Link tasks / Link map* + optional `/plan?guide=1` AI draft)
  3. **Explore Budget** (`budget_clicked` → `budget_viewed`)
  4. **Review Event info** (`event_details_clicked` → `event_details_viewed`)
  5. **Invite a teammate** (`invite_clicked` → `invite_form_viewed` → `invite_created` or `invite_skipped`)

### Strict Evidence Separation (`lib/guided-tutorial.ts`)
`shouldRecordTutorialCheckpoint(progress, id, evidence, projectId)` enforces an immutable contract across all **14 versioned checkpoints**:
- **Client-observable events (`interaction`, `view`):** Recorded via `POST /api/tutorial`. Dropping a telemetry click never blocks a user from advancing a milestone.
- **Server-only commits (`project_commit`, `task_commit`, `invite_commit`):** Rejected (`HTTP 400`) if sent to `POST /api/tutorial`; written **only** inside the same atomic SQL batch that commits the real project, first task, or invitation.
- **Immutable History:** Checkpoint labels and IDs are versioned (`TUTORIAL_VERSION = 1`). Changing the meaning of a checkpoint requires incrementing `TUTORIAL_VERSION` rather than reinterpreting historical rows.

### Entry Point B — Invited Teammate → Viral Creator Conversion
1. **Invitation Acceptance:** `/join?invite=<token>` writes `project_members` and redirects to `/project?project=<id>&welcome=1`.
2. **Teammate Welcome Handoff + Auto-Triggered 6-Step Quick Tour:** `#workspaceHandoff` highlights assigned/unassigned tasks; `legacy/planning-ui.js`'s 6-step Quick Tour auto-triggers **only** for invited teammates (`isLiveTeammate() && joinWelcome`), never for direct organizers.
3. **First-Visit `All projects` Creator FTUE (`InvitedCreatorIntro`):** `GET /api/projects` computes `invitedCreatorFtue: projects.length > 0 && projects.every(p => !p.isOwner)` with zero extra DB migrations. On their first visit to `/`, invited teammates see a 2-step card (*Make your own project and invite your team*) above their invited projects. Dismissing stores a scoped key in `localStorage` (`notificationScope(userId, 'invited-creator-ftue')`); clicking **Create my own project ↗** records `started` → `create_project_clicked` and transitions directly into Entry Point A (`/setup?guide=1`).

---

## 2. Built-In Metrics Server & PII-Free Analytics

Weft runs its own owner-gated SQLite/Turso analytics dashboards (zero third-party tracker scripts, zero user PII exposed):

| Route | Data Source | Metrics Displayed |
| :--- | :--- | :--- |
| **`/admin/onboarding`** | `lib/onboarding-milestones.ts`, `lib/product-activity.ts` (`product_activity_daily`, `members`, `projects`, `onboarding_first_tasks`) | **DAU** (Active today), **WAU** (Active in 7 days), **App opens today** (deduplicated per 30-min UTC slot via `last_open_slot`), **Tasks created today**, **Tasks completed today**, **14-day UTC daily breakdown**, plus cohort counts (*Registered accounts*, *Created a project*, *Created a task*, *Completed both*) and paginated anonymous `actor_id` rows. |
| **`/admin/onboarding/funnel`** | `lib/tutorial-funnel.ts` (`guided_tutorial_events`, `project_invites`, `project_members`, `onboarding_first_tasks`, `projects`) | **Entry Point A:** All 14 Organizer FTUE checkpoints, `% of starts`, milestone drop-offs, and expandable per-account UTC timelines.<br>**Entry Point B:** 5 invited-teammate & viral conversion milestones (*Invitations created*, *Teammates joined*, *Saved a task*, *Started Creator FTUE*, *Created own project*). |
| **`/admin/tests`** & **`/api/admin/tests`** | `lib/admin-test-runner.ts` | Owner-only live test runner executing **18 isolated in-RAM checks across all 6 testing categories** (Unit, Black-Box, White-Box, Adversarial, Subsystem, Integration) without touching production data. |

### Privacy & Security Guarantees on Admin Dashboards
- Every route and API enforces `isAppOwner(viewer)`; non-owners receive `404` on pages and `403` on APIs.
- All queries exclude `viewer.userId` (the app owner) and `'jack'` demo traffic so owner QA never skews product numbers.
- Pagination cursors match `/^[a-zA-Z0-9_-]{1,80}$/` to eliminate SQL injection vectors, and zero emails, names, project titles, or task titles are selected or rendered.

---

## 3. Current vs. Intended Behavior

- **Task Practice Telemetry (Current vs. Target):** Today, `#guideTaskReceipt` teaches status changes, due dates, completion, and task linking live on the user's first task, while `TUTORIAL_VERSION = 1` records only the original 14 checkpoints (`task_created` + `tasks_completed` in `product_activity_daily`). **Intended target:** In a future `TUTORIAL_VERSION = 2`, optionally log sub-checkpoint views/actions for task status change, due-date edit, and link creation without altering v1 history.
- **Cohort Retention Curves (Current vs. Target):** Today `/admin/onboarding` reports DAU, WAU, and 14-day daily totals. **Intended target:** Add automated D1/D7/D30 cohort retention tables grouped by signup week directly on `/admin/onboarding`.

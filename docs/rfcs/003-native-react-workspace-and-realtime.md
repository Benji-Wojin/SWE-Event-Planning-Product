# RFC 003: Native React Workspace Migration & Real-Time Collaboration

- **Status:** Proposed (Not Built)
- **Author:** Weft Engineering
- **Related Subsystems:** [Architecture Overview](../design/architecture-overview.md), [Workspace, Tasks & Dependencies](../design/workspace-tasks-and-dependencies.md), [Design System & Layout](../ui-ux/design-system-and-layout.md)
- **Related Files:** `app/project/page.tsx`, `scripts/prepare.mjs`, `legacy/app.js`, `legacy/index.html`, `legacy/lovable-ui.css`, `lib/workspace.ts`, `db/schema.ts`

---

## 1. Problem Statement

Today, Weft uses a **hybrid shell architecture**:
- Next.js App Router renders `/`, `/projects`, `/plan`, `/join`, `/account`, `/privacy`, and `/admin/*` using React 19 + TypeScript + Tailwind CSS (`app/globals.css`).
- Opening a project (`/project?project=<id>`) mounts an isolated `<iframe>` serving `public/gather-assets/workspace.html`, assembled at build time by `scripts/prepare.mjs` from `legacy/index.html`, `legacy/app.js` (~4,500+ lines of vanilla JavaScript), and `legacy/lovable-ui.css`.
- Workspace persistence saves the **entire event JSON blob** into `workspaces.data` using whole-document Compare-And-Swap (`revision` integer).

This hybrid architecture let the team ship rapidly and keep `1,700` automated tests green, but it introduces four compounding technical constraints:
1. **Whole-document save conflicts (`409 Conflict`):** If Teammate A edits the budget while Teammate B checks off a task at the exact same second, one save collides on `workspaces.revision` and requires a reload/merge.
2. **No live presence or real-time updates:** Teammates only see another person's edits after reloading or polling, which slows down live planning meetings and event-day run-sheet execution.
3. **Dual styling & component systems:** Every design-system tweak must be maintained twice — once in `app/globals.css` / React components and once in `legacy/lovable-ui.css` / vanilla DOM string templates.
4. **Testing friction & iframe UX limits:** Native Next.js routing, deep-linked modals, shared React state, and mobile viewport keyboard handling are harder inside a full-bleed iframe.

---

## 2. Goals & Non-Goals

### Goals
1. Migrate the interactive workspace out of `legacy/app.js` + `<iframe>` into **native Next.js App Router React components** incrementally (Strangler-Fig pattern) with **zero feature regressions** and **zero downtime**.
2. Transition storage from a single `workspaces.data` JSON blob to **normalized, entity-level tables** (or field-level patch operations) so concurrent edits to different tasks/budget lines never collide.
3. Deliver **sub-second live collaboration** (task status updates, completion checks, timeline edits, and lightweight presence indicators) via Server-Sent Events (SSE) or managed WebSockets.
4. Unify CSS tokens into a single design-token source shared across marketing, projects hub, and workspace views.

### Non-Goals
- Full CRDT rich-text co-editing (like Google Docs) inside task descriptions — entity-level optimistic concurrency + last-write-wins per field is far simpler and fits event checklists cleanly.
- Big-bang rewrite that freezes feature development for months.

---

## 3. Proposed Architecture

```mermaid
flowchart TB
  subgraph Client["Native React Workspace (/project/[id])"]
    Nav["Shared App Shell & Sidebar"]
    Store["Workspace Query Cache + Optimistic Patch Queue"]
    SSE["EventSource / Realtime Channel"]
  end

  subgraph API["Next.js App Router API"]
    Patch["PATCH /api/projects/[id]/tasks/[taskId]\nPATCH /api/projects/[id]/budget/[itemId]\nPATCH /api/projects/[id]/timeline/[slotId]"]
    Stream["GET /api/projects/[id]/stream (SSE)\nor Managed Pub/Sub (Ably / Pusher / Upstash)"]
  end

  subgraph Data["Turso / SQLite"]
    Tasks["workspace_tasks (row-level revision)"]
    Deps["workspace_task_deps"]
    Timeline["workspace_timeline_items"]
    Budget["workspace_budget_items"]
    Log["workspace_change_log (seq monotonic)"]
  end

  Nav --> Store
  Store -->|Optimistic PATCH + If-Match rev| Patch
  Patch -->|Transactional write + seq++| Tasks
  Patch --> Log
  Log --> Stream
  Stream -->|Delta events since lastSeq| SSE
  SSE --> Store
```

### 3.1 Normalized Data Model (Replacing Whole-Blob CAS)
Keep `workspaces` for project-level metadata (`event.name`, `event.date`, `event.timezone`, `event.location`, `settings`), and gradually extract high-churn collections into row-level tables:
- `workspace_tasks(id, project_id, payload_sealed, status, owner_actor_id, due_date, revision, updated_at)`
- `workspace_task_deps(project_id, task_id, prerequisite_task_id, kind)` — enforces referential integrity and fast server-side cycle detection.
- `workspace_timeline_items(id, project_id, start_minute, end_minute, payload_sealed, revision)`
- `workspace_budget_items(id, project_id, payload_sealed, revision)`
- `workspace_change_log(seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id, entity_type, entity_id, actor_id, op, revision, created_at)`

**Why `workspace_change_log` matters:** Even on serverless Vercel Functions (where long-lived stateful WebSockets are constrained), clients can connect to a short-lived SSE stream or reconnect with `?since=<lastSeq>` and catch up on **every missed delta** deterministically without refetching the entire project.

### 3.2 Real-Time Transport Strategy on Vercel
Because Vercel Functions have execution duration limits and do not share in-memory sockets across instances:
- **Option A (Recommended MVP — Upstash Redis Pub/Sub + Edge/Fluid SSE):** Publish compact `{ projectId, seq, entityType, entityId }` invalidation signals on commit; subscribed SSE clients fetch deltas or receive non-sensitive entity patches. Zero plaintext secrets in Redis (only opaque IDs + sequence numbers; actual sealed data is fetched over authenticated HTTPS).
- **Option B (Short-term fallback without new vendor):** Adaptive polling on `GET /api/projects/[id]/changes?since=<seq>` (every 4s while tab is visible, paused on `document.hidden`), which is cheap on Turso and eliminates stale screens immediately while Option A is provisioned.

---

## 4. Strangler-Fig Migration Plan (Zero Big-Bang Rewrite)

Instead of rewriting 4,500 lines at once, migrate **view by view** behind a per-view route/component switch:

1. **Step 1 — Shared Design Tokens & Shell:** Extract `legacy/lovable-ui.css` custom properties (`--bg`, `--surface`, `--accent`, etc.) into `styles/tokens.css`, imported by both `app/globals.css` and `scripts/prepare.mjs`.
2. **Step 2 — Granular Mutation API + Dual-Write Adapter:** Introduce `PATCH /api/projects/[id]/tasks/[taskId]` backed initially by server-side CAS merge on `workspaces.data` (retry up to 3x on server), eliminating client-side `409` collisions before even changing the DB schema.
3. **Step 3 — Port Views One Tab at a Time:**
   - Start with leaf tabs that have clean data boundaries: **Wrap up** → **Budget** → **Event Info** → **Event-Day Timeline**.
   - Port **Tasks + Link Map** and **Today / Organizer Home** last, preserving every FTUE checkpoint ID (`guided_tutorial_events`) and accessibility rule (`docs/ui-ux/design-system-and-layout.md`).
4. **Step 4 — Backfill Normalized Tables & Retire `scripts/prepare.mjs`:** Run an idempotent backfill script migrating `workspaces.data` rows into normalized tables, switch reads/writes over, and remove `legacy/app.js` + `public/gather-assets/workspace.html`.

---

## 5. Risks & Testing Strategy

| Risk | Mitigation |
| --- | --- |
| Breaking the 14 FTUE checkpoints or Teammate Quick Tour | Keep `lib/guided-tutorial.ts` and `guided_tutorial_events` server-authoritative; run the existing `tests/tutorial-*.test.mjs` behavioral specs against the new React components via React Testing Library + Playwright. |
| Breaking client-side `GatherCalendar` timezone edge cases (DST, leap days) | Extract `legacy/calendar.js` into a shared ES module (`lib/calendar.ts`) imported by both legacy and React code so date arithmetic never diverges during migration. |
| Security regression on role-based field guards | Move all task/completion/recovery permission checks into shared server validators in `lib/workspace.ts` before opening row-level `PATCH` endpoints, and reuse existing adversarial RBAC tests. |
| Offline / spotty venue Wi-Fi on event day | Queue optimistic `PATCH` operations in IndexedDB with idempotency keys (`X-Idempotency-Key`) and show a clear *"Offline — 2 changes queued"* status pill in the top bar. |

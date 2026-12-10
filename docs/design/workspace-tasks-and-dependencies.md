# Workspace, Tasks, Dependencies & Verification Subsystem

> **Primary Code:** `lib/workspace.ts`, `app/api/workspace/route.ts`, `legacy/store.js`, `legacy/hosted-store.js`, `legacy/priorities.js`, `legacy/planning-ui.js`, `legacy/recovery-ui.js`, `legacy/completion-ui.js`, `legacy/app.js`
> **Primary Tests:** `tests/dependencies.test.mjs`, `tests/completion-prerequisites.test.mjs`, `tests/collaboration-commit.test.mjs`, `tests/simplified-workspace-ux.test.mjs`, `tests/test-methodology-suite.test.mjs`

---

## 1. Snapshot Persistence & Optimistic Concurrency (CAS)

Rather than normalizing every task, comment, link, and activity entry into separate SQL joins, each project's shared planning state is stored as a single versioned JSON document (`version: 3`) in the `workspaces` table alongside a monotonic integer `revision`.

```mermaid
sequenceDiagram
    participant C as Client (hosted-store.js)
    participant API as POST /api/workspace
    participant Store as lib/workspace.ts (GatherStore)
    participant DB as Turso (workspaces)

    C->>API: { method, args, revision: 14 }
    API->>API: guard() CSRF + projectUser() RBAC + accessArgs()
    API->>DB: SELECT data, revision FROM workspaces WHERE id = ?
    DB-->>API: { data, revision: 14 }
    alt revision mismatch
        API-->>C: HTTP 409 Conflict (never silently overwrites)
    else revision matches
        API->>Store: Load model(data), apply method(...args)
        Store->>Store: Enforce invariants (permissions, DAG cycles, prereqs, verification)
        API->>DB: Batch atomic commit:<br/>UPDATE workspaces SET data=?, revision=15 WHERE id=? AND revision=14<br/>+ product_activity_daily + onboarding_first_tasks + tutorial checkpoint
        DB-->>API: changes === 1
        API-->>C: HTTP 200 { state, revision: 15, result, suggestions }
    end
```

### Why Snapshot CAS Matters
- **All-or-Nothing Domain Invariants:** Multi-task operations (batch task assignment up to 100 tasks, batch acceptance, event date shifting, dependency cycle checks) execute atomically inside one transactional revision bump.
- **No Silent Data Loss:** If two tabs edit the same project concurrently, the second write receives HTTP `409` and surfaces a non-destructive refresh banner instead of silently overwriting the first user's changes.
- **Fail-Closed Corruption Guard:** `model(data, { realProject: true })` validates loaded JSON; malformed stored data throws HTTP `503` instead of resetting a real project to sample data.

---

## 2. Task Lifecycle & Completion Verification State Machine

Tasks distinguish **responsibility acceptance**, **work progress**, **reported completion**, and **organizer-verified completion**:

```mermaid
stateDiagram-v2
    [*] --> Todo: addTask()
    Todo --> InProgress: Status update / progress note
    InProgress --> Blocked: Blocker or open prerequisite
    Blocked --> InProgress: Unblocked / resumed
    Todo --> Done: Organizer marks Done\n(if no open required prereqs\n& requiresVerification = false)
    InProgress --> Done: Organizer marks Done\n(same guards)
    InProgress --> AwaitingVerification: Owner calls reportCompletion()\n(when requiresVerification = true)
    AwaitingVerification --> Done: Organizer calls verifyTask()\n(only if required prereqs resolved)
    AwaitingVerification --> InProgress: Organizer calls returnCompletion()\n("Changes requested" — preserves history)
    Done --> InProgress: Organizer reopens task
```

### Core Task Invariants Enforced in `legacy/store.js`
1. **Acceptance ≠ Completion:** Accepting an assigned task records `acceptedAt` (ownership commitment) without changing `status`. Reassigning an open task or changing its `Done when` outcome clears prior acceptance and `Next up` commitment so the new/current owner must reconfirm.
2. **Inline Status Guardrails (`legacy/app.js`):** Organizers can change status inline right from the task table (`To do`, `In progress`, `Blocked`, `Done`). However:
   - `Done` is omitted from the inline `<select>` whenever a task has `requiresVerification: true` or unfinished `required` prerequisites.
   - `awaiting-verification`, archived tasks, non-organizers, and access-lost states render a static badge instead of a `<select>`.
   - Concurrent `ui.pendingSave` or save failures immediately roll back `el.value = prevStatus` and release `saveLock`.
3. **Completion Evidence & Amendments:** Teammates submitting `reportCompletion()` can attach a note and optional shared file (uploaded via `/api/resources`, 4 MB limit). Returned reports retain up to 10 bounded evidence history entries. Amending evidence after verification flags `Amended` for organizer review without silently reopening the task.
4. **Authorship Preservation:** Progress notes retain separate `noteAuthor` / `noteAt` attribution so verification, comments, or metadata edits never steal authorship of an existing progress note.

---

## 3. Dependency Graph (Link Map) & Priority Engine

### Required vs. Related Links (`legacy/store.js` & `legacy/planning-ui.js`)
- **`kind: 'dependency'` (Required prerequisite — solid arrow in Link map):**
  - Strictly gates completion: neither the organizer nor a teammate can mark or verify a task `done` while any required prerequisite is incomplete, unverified, missing, or archived.
  - Cycle-checked on write: adding `A -> B -> A` throws an error and leaves the graph unchanged.
  - Archived/missing prerequisites are explicitly flagged (`Required work unavailable`) and never satisfy a gate even if historically marked complete.
- **`kind: 'related'` (Parallel work — dashed line in Link map):**
  - Informational grouping only; never blocks completion and allows parallel execution.

### Rule-Based Priority & Attention Queue (`legacy/priorities.js`)
- Computes a deterministic score for every open task using event-local calendar days (`GatherCalendar.dayKey`), manual priority (`high` / `auto` / `low`), hard deadlines, overdue age, pending help/date requests, and **upstream urgency propagation**: an undated prerequisite blocking an urgent downstream task inherits the downstream task's urgency so planners unblock root causes first.
- **Overview Deduplication (`legacy/app.js`):** Populated Overviews put the signed-in planner's personal **Your next steps** (up to 3 committed `Next up` slots + actionable suggestions) first, and deduplicate only tasks visibly rendered there from **Needs attention** (never hiding collapsed disclosures, handed-off tasks, or organizer verification reviews).

---

## 4. Recovery & Collaboration Flows (`legacy/recovery-ui.js`)

When a teammate hits trouble, they submit structured **Recovery Requests** (`help` or `date` proposal) directly on the task without mutating the agreed deadline:
- Appears in the organizer's **Waiting for your review** queue on Overview and Timeline.
- Organizer resolves with an explicit decision (`keep`, `reschedule`, `reassign`, `checkin`, `clarify`) and decision note.
- Replies link back to the teammate via **My tasks → Review organizer response**.

---

## 5. Current vs. Intended Behavior

| Topic | Current Implementation | Intended Target Behavior |
| :--- | :--- | :--- |
| **Multi-Tab / Multi-User Edits** | Whole-workspace optimistic CAS (`revision`). Concurrent edits to two completely different tasks still cause a `409` on the second tab, requiring a reload/refresh. | Per-task CRDT/revision merging + live SSE push updates so two teammates editing different tasks never collide ([RFC 003](../rfcs/003-native-react-workspace-and-realtime.md)). |
| **Client-Server State Mirroring** | `legacy/store.js` is imported on both server (`lib/workspace.ts`) and browser (`hosted-store.js`), keeping validation identical, but client refreshes poll every 20 seconds when idle. | Event-driven real-time sync with instant presence indicators and zero idle polling. |
| **Task Search & Filtering** | Runs client-side over the full project snapshot (fast for typical events up to several hundred tasks). | Server-indexed pagination/search if enterprise projects exceed ~1,000 tasks. |

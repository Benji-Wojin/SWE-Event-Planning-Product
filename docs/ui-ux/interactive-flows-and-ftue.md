# UI/UX Specification — Interactive Elements, Views & FTUE Flows

> **Primary Code:** `legacy/app.js`, `legacy/planning-ui.js`, `components/projects/ProjectsHome.tsx`, `components/projects/FirstProjectIntro.tsx`, `components/projects/InvitedCreatorIntro.tsx`, `app/guide/guide-client.tsx`, `app/join/join-client.tsx`
> **Related Docs:** [Design System & Layout](design-system-and-layout.md) · [Workspace & Tasks Design](../design/workspace-tasks-and-dependencies.md) · [FTUE & Metrics Design](../design/ftue-onboarding-and-metrics.md)

---

## 1. Interactive Control Specifications

Every primary interactive element in Weft follows explicit state transitions (idle → hover/focus → pending/locked → confirmed or rolled back on error):

### A. 1-Line Quick Add Task Bar (`#overviewQuickTaskForm`, `#tasksQuickTaskForm`)
- **Visibility:** Rendered on both **Overview** and **Shared tasks** strictly when `canCreateTasks()` is true (organizers, or teammates when `membersCanCreateTasks` is enabled) and hidden immediately on access loss.
- **Interaction:** Single text input (*"Add a task… press Enter"*) + **Add** submit button.
- **Response on Submit:**
  - Trims title; ignores blank submissions without error noise.
  - Locks against double-submit (`ui.pendingSave`).
  - If this is the organizer's first guided task (`guideExpectsTask()`), immediately binds `guideTaskId`, updates `#workspaceGuide`, transitions to `Shared tasks → All tasks`, and reveals the 4-card `#guideTaskReceipt` practice strip above their highlighted row.
  - Otherwise saves as `To do` (unassigned for organizers; self-owned for teammates), clears input, refocuses input for rapid multi-task entry, and displays toast `"Task added."`.

### B. Inline Status Dropdown (`select[data-inline-status]`)
- **Visibility & Guard Matrix:**
  - **Organizer on active, non-archived, non-awaiting-verification task:** Renders styled `<select class="status-select status-<status>">` with `To do`, `In progress`, `Blocked`, and `Done`.
  - **Verification-required OR open required-prerequisite task:** Omits `Done` from `<select>` options so completion gates can never be bypassed inline.
  - **Awaiting verification, archived task, non-organizer teammate, or access-lost:** Renders a non-interactive static status badge instead of a `<select>`.
- **Response on Change:**
  - If `ui.pendingSave` is active, immediately reverts `el.value = prevStatus` without mutating state.
  - Acquires `saveLock(el)`, calls `await store.updateTask(id, { status: nextStatus }, ui.actor)`.
  - On success: re-renders row, updates badge styling (`status-todo` / `status-progress` / `status-blocked` / `status-done`), restores focus to the exact `<select>`, and triggers toast.
  - On failure (e.g., `409` conflict or validation error): catches, restores `el.value = prevStatus`, releases `saveLock` in `finally`, and surfaces error toast.

### C. Completion Checkbox (`.task-cell-completion button`)
- **Behavior by State:**
  - **Ready organizer task:** Clicking toggles `todo`/`progress` ↔ `done`, playing a crisp completion confirmation (`.completion-feedback`) and updating Overview progress counters.
  - **Task with `requiresVerification: true` or unfinished `required` prerequisites:** Renders an inspect icon (`data-action="task"`) instead of a direct checkmark; clicking opens the Task Detail Modal directly to the review/prerequisites section rather than silently failing or bypassing the gate.
  - **Teammate:** Opens the Task Detail Modal where the owner uses **Report complete** instead of unilaterally marking verified tasks Done.

### D. Task Detail Slide-Over Modal (`taskDialog(id)`)
- **Desktop:** Right-side slide-over sheet (`data-dialog-kind="task"`) preserving context of the list behind it; traps focus cleanly and closes on `Escape` or backdrop click (after unsaved-draft check).
- **Sections (Role-Aware):**
  1. **Header & Status Summary:** Title, status badge, owner chip, due date, and `Done when` outcome.
  2. **Organizer Verification Panel** *(when awaiting verification)*: **Verify completion** primary button (disabled with explanation if required prerequisites reopened) + collapsible **Request changes** form.
  3. **Recovery Requests:** Displays active help/date proposals and organizer decisions.
  4. **Task Relationships (`dependencyMarkup`):** Lists **Required** prerequisites and **Related** parallel tasks; expandable disclosures to link existing tasks or create a new linked task in one save.
  5. **Teammate Response / Progress Form:** Allows the assigned owner to post progress, propose a date, ask for help, or report completion with optional file attachment (4 MB limit).
  6. **Comments Thread:** Chronological team discussion with attributed timestamps.
  7. **Organizer-Only `Edit task details` Disclosure (`<details class="task-organizer">`):** Collapsed by default to reduce clutter; expands to edit Title, Owner, Status, Due date (`input[name="dueDate"]`), Category, Latest update, Verification toggle, Follow-up draft, and Delete task.

### E. Link Map View (`Shared tasks → Link map`)
- **Toggle:** Segmented switch (`.task-view-switch`: **List** | **Link map**).
- **Visual Grammar:** Left-to-right directed graph (*Prerequisite work → Work it unlocks*). **Solid arrows** represent `Required` completion gates; **dashed connectors** represent `Related` parallel work. Clicking any task card focuses its connected neighborhood and opens inspection details; cycle warnings display an explicit banner if any loop exists.

---

## 2. Dual-Entry-Point FTUE Interaction Specs

### Entry Point A — Direct / Word-of-Mouth Organizer

| Step | Surface | Interactive Behavior |
| :--- | :--- | :--- |
| **Empty Projects Home (`/`)** | `FirstProjectIntro` | Displays 3 numbered cards explaining projects, task controls (status/due dates/completion/Link map), and team collaboration. Primary CTA **Guide me through my first project** routes to `/guide`; secondary CTA **Create my first project ↗** routes straight to `/setup`. |
| **Roadmap (`/guide`)** | `GuideClient` | Shows 5-step progress roadmap. Clicking **Start guide** persists `started`; clicking **Create a project** persists `create_project_clicked` and routes to `/setup?guide=1`. |
| **Workspace Guide Banner (`#workspaceGuide`)** | Top of `/project?guide=1` | Displays step tracker (`Project ✓ · Task · Budget · Event info · Invite`), concise action tip, primary action button, **Review your first task** shortcut (when navigated away from Tasks), and **Finish later** exit link. |
| **4-Card Task Practice Strip (`#guideTaskReceipt`)** | Above highlighted `.guide-first-task-row` in `Shared tasks` | Appears immediately after saving the first task (`task_created`). Renders a 2×2 grid (1-col on mobile) with live status pills that update immediately as the user experiments:<br>1. **Change task status** → **Highlight status menu** focuses & pulses (`.guide-control-highlight`) the row's inline `<select>`.<br>2. **Set a due date** → **Set/Change due date** opens `taskDialog(id)`, auto-expands `Edit task details`, and focuses `input[name="dueDate"]`.<br>3. **Mark complete** → **Find the completion control** focuses & pulses the row's left completion checkbox.<br>4. **Link tasks** → **Show task relationships** opens `taskDialog(id)` straight to the expanded relationships disclosure. |

### Entry Point B — Invited Teammate

| Step | Surface | Interactive Behavior |
| :--- | :--- | :--- |
| **Invitation Card (`/join?invite=<token>`)** | `JoinClient` | Shows event name, verified email, and plain-English teammate permissions. Clicking **Join project** disables button (`Joining…`), commits membership, and routes to `/project?project=<id>&welcome=1`. |
| **Teammate Welcome Handoff (`#workspaceHandoff`)** | Top of Overview on `?welcome=1` | Contextual primary CTA adapts automatically: **Review assignments** (if pending) → **Open My tasks** (if assigned) → **Find unassigned tasks** (if claimable work exists). Dismissible via **Dismiss welcome**. |
| **Auto-Triggered 6-Step Quick Tour** | Floating `.quick-tour` spotlight popover | Launches automatically **only** for invited teammates (`isLiveTeammate() && joinWelcome`), never for direct organizers. Highlights target elements with `.tour-highlight` across 6 steps (*Overview → Find & update tasks → Link tasks & Link map → Timeline → Event info & Budget → People, More tools & All projects*). **Skip tour** or **Done** persists completion in `localStorage`; reopenable anytime from **More → Quick tour**. |
| **First-Visit Creator FTUE (`InvitedCreatorIntro`)** | Top of `/` (`All projects`) | Automatically appears the first time a teammate who owns `0` projects clicks **All projects**. Presents a clean 2-step card (*Create your own project → Add tasks & invite your team*) above their invited projects list. **Create my own project ↗** records `started` → `create_project_clicked` and opens `/setup?guide=1`; **Not now** dismisses persistently for that account. |

---

## 3. Current vs. Intended UX Differences

- **Inline Due-Date Editing:** Currently, changing a task's status is inline in the table row, while setting/changing a due date opens `Edit task details` inside the Task Detail Modal (assisted by one-click auto-expand during the FTUE). **Intended target:** Add an optional inline date popover directly on the `DUE` column in `Shared tasks` while preserving organizer-only permissions and stale-revision checks.
- **Drag-and-Drop on Timeline & Link Map:** Currently, scheduling times and linking prerequisites use accessible modal forms and buttons (prioritizing keyboard/screen-reader accessibility and zero accidental drags). **Intended target:** Layer optional drag-to-reschedule on Timeline and drag-to-link on Link map while retaining keyboard-first form equivalents.
- **Real-Time Presence Indicators:** Currently, open tabs poll every 20 seconds and show a manual sync banner on revision conflicts. **Intended target:** Show live collaborator avatars and automatic non-destructive list updates via SSE ([RFC 003](../rfcs/003-native-react-workspace-and-realtime.md)).

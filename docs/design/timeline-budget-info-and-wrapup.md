# Timeline, Calendar, Budget, Event Info & Wrap-Up Subsystem

> **Primary Code:** `legacy/calendar.js`, `legacy/reschedule.js`, `legacy/schedule-ui.js`, `legacy/budget.js`, `legacy/budget-ui.js`, `legacy/guests.js`, `legacy/info-ui.js`, `lib/project-info.ts`, `legacy/wrap-up.js`
> **Primary Tests:** `tests/calendar.test.mjs`, `tests/schedule*.test.mjs`, `tests/run-sheet*.test.mjs`, `tests/budget*.test.mjs`, `tests/guests.test.mjs`, `tests/wrap-up*.test.mjs`

---

## 1. Event-Local Calendar Engine (`legacy/calendar.js`)

Event planning teams often collaborate across time zones (e.g., an organizer in New York planning a summit in Los Angeles). Weft's foundational invariant is that **every deadline, countdown, and event-day schedule time uses the event's configured IANA time zone**, never the viewer's browser time zone or UTC.

- **`GatherCalendar.dayKey(instant, timeZone, offsetDays)`:** Converts any UTC instant to `YYYY-MM-DD` in the event's IANA time zone and applies calendar-day offsets safely across DST spring-forward (23-hour days), fall-back (25-hour days), leap days (`2028-02-29`), and year boundaries—never by naively adding `86,400,000 ms`.
- **`GatherCalendar.localTimeState(localDateTime, timeZone)`:** Classifies user-entered event-day clock times into four exact states:
  - `'unique'` — unambiguous valid local timestamp.
  - `'missing'` — falls inside a DST spring-forward gap (e.g., `2026-03-08T02:30` in `America/Los_Angeles` or `2011-12-30` in `Pacific/Apia`).
  - `'repeated'` — occurs twice during a DST fall-back fold (e.g., `2026-11-01T01:30` in `America/Los_Angeles`).
  - `'invalid'` — malformed date (`2026-02-29` in a non-leap year) or unknown IANA time zone.
- **Performance Invariant:** `dateKey()` reads `store.getTimeZone()` rather than cloning `store.getState()`, keeping per-row date rendering allocation-free.

---

## 2. Timeline, Run Sheet & Event Reschedule (`schedule-ui.js`, `reschedule.js`)

Weft keeps **preparation deadlines** and the **event-day run-of-show** powered by the **same underlying tasks** (no duplicate checklists to fall out of sync):

| Timeline Mode / Tool | What It Does | Core Safety Invariants |
| :--- | :--- | :--- |
| **Event-Day Schedule** (`schedule` mode) | Groups scheduled activities by event-local date/time, including cross-midnight carryovers, with `All activities` vs. `My activities` scope and live focus cues (`Scheduled now`, `Next`, `Check progress`, `Completion awaiting verification`). | **Clock time alone never marks a task Done.** Past-end-time unfinished activities surface in `Check progress` for human confirmation. |
| **Preparation Deadlines** (`deadlines` mode) | Chronological view of task `dueDate` milestones separate from event-day clock schedules. | Archived tasks stay out of live schedules. |
| **Overlap Warnings** | Flags owner double-bookings (same owner assigned to overlapping time ranges) and shared-location overlaps. | Live comparison dialog lets organizers inspect both overlapping activities without leaving scope. |
| **Before the Event Review** | Pre-flight checklist aggregating open prep, pending verifications, blocked work, unassigned owners, overdue items, unfinished prerequisites, owner overlaps, and missing times/locations. | Zero findings is explicitly labeled as a saved-plan review, never a legal/safety readiness certification. |
| **Move Event Plan** (`reschedule.js`) | Batch shifts the event date plus explicitly selected task due dates and activity days by the same calendar-day delta in one atomic save. | Nothing is selected by default; fixed external deadlines and completed/reported tasks are excluded; moved tasks clear prior owner acceptance for reconfirmation. |
| **Run Sheet & Guest Agenda** | Read-only team snapshot (printable or `.txt` download / copy) with repeated print headers and freshness check (`Check for updates`). | Excludes private bookings, task notes, completion evidence, and guest PII; never auto-sends external messages. |

---

## 3. Manual Budget Tracker (`legacy/budget.js`, `legacy/budget-ui.js`)

Budget tracking is **optional and strictly manual** (Weft moves zero money and connects no bank accounts/payment processors):
- Tracks **Estimates**, **Committed costs**, and **Recorded payments** as separate line-item columns so unpaid commitments never look settled.
- Organizers can toggle budget tracking on/off and edit line items; teammates have read-only visibility into the shared budget summary (private booking credentials stay strictly in `Private details`).
- Concurrent budget edits detect stale revisions and launch a side-by-side conflict review (`budget-conflict-review`) without discarding unsaved input.

---

## 4. Event Info, Guest List & Shared Files (`lib/project-info.ts`, `legacy/guests.js`, `legacy/info-ui.js`)

Stored per-project in `project_info` (revision-checked JSON) with binary attachments stored in private **Vercel Blob** (`lib/platform/blob.ts`, accounted in `project_uploads`):
- **Shared Guest List:** Manual attendance tracking, dietary flags, and day-of arrival check-in (`guests.js`). No RSVP emails or external guest invitations are sent automatically.
- **Shared Project Files:** Authenticated upload/download proxy (`/api/resources`, `/api/info`) enforcing a **4 MB per-file limit**, safe content-type allowlists, and per-account storage quotas. Teammates can contribute shared files/guest updates; removed teammates immediately lose download authorization.

---

## 5. Wrap Up & Reusable Checklists (`legacy/wrap-up.js`)

Post-event closeout combines:
1. **Task Close-Out Audit:** Partitions every non-archived task exactly once into **Open**, **Awaiting verification**, and **Completed** (respecting `All tasks` vs. `My tasks` scope).
2. **Team Lessons Learned:** Shared post-mortem notes (*What to repeat or improve*, applicability, optional un-preselected rating). Supports **Draft follow-up task**, which links a new task back to its source lesson without overwriting or auto-copying text.
3. **Reusable Checklist Export:** Copies selected task titles in source order as plain text for reuse on future events—never copying private notes, guest names, or historical completion states.

---

## 6. Current vs. Intended Behavior

| Feature | Current Implementation | Intended Target Behavior |
| :--- | :--- | :--- |
| **Calendar Sync** | Schedules live only inside Weft Timeline and printable/text Run Sheets. | Subscribable `.ics` calendar feeds (Google / Apple / Outlook Calendar) for both prep deadlines and Event-Day Timeline ([RFC 004](../rfcs/004-guest-rsvps-and-calendar-sync.md)). |
| **Guest RSVPs** | Organizers manually type or import guest rows and update RSVP/dietary status by hand. | Optional shareable guest RSVP link with dietary/arrival self-reporting feeding cleanly into `project_info` ([RFC 004](../rfcs/004-guest-rsvps-and-calendar-sync.md)). |
| **Event Templates** | Reusable checklists export plain-text titles copied to clipboard. | One-click "Duplicate as new event template" directly inside `All projects` (`/`), shifting dates relative to the new event date. |

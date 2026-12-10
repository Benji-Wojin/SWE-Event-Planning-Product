# RFC 004: Account-Free Guest RSVPs, Calendar Feeds & Reusable Event Templates

- **Status:** Proposed (Not Built)
- **Author:** Weft Engineering
- **Related Subsystems:** [Timeline, Budget, Info & Wrap-Up](../design/timeline-budget-info-and-wrapup.md), [Auth, Security & Privacy](../design/auth-security-and-privacy.md), [FTUE, Onboarding & Metrics](../design/ftue-onboarding-and-metrics.md)
- **Related Files:** `lib/project-info.ts`, `legacy/calendar.js`, `lib/starter-checklists.ts`, `db/schema.ts`

---

## 1. Problem Statement & Product Opportunity

Weft already manages **Event Info** (manual guest/attendee count & notes in `project_info`), **Event-Day Timeline & prep deadlines** (`GatherCalendar` timezone-aware dates), and **Wrap up** (lessons learned and reusable checklists). However, three common real-world event workflows still force organizers out of Weft into external spreadsheets, Google Forms, or manual calendar invites:

1. **Collecting RSVPs & dietary/logistics info:** Today organizers track guest counts manually in Event Info after collecting responses in a separate Google Form or Partiful page.
2. **Putting deadlines and Event-Day runs onto Google/Apple Calendar:** Today teammates must manually transcribe task due dates and event-day time slots into their personal calendar apps.
3. **Repeating an annual or recurring event:** Today `Wrap up` saves lessons and checklists inside a single finished event, but creating next semester's or next year's event from a past event's structure still requires manual copying.

Each of these features also strengthens Weft's **organic growth and retention loop**: guest RSVP pages expose attendees to Weft naturally, calendar subscriptions keep deadlines visible every day, and reusable templates bring organizers back for Event #2 and Event #3.

---

## 2. Feature 1: Account-Free Scoped Guest RSVP Links

### 2.1 User Experience
- From **Event Info → Guests**, the organizer clicks **Create RSVP link** (disabled by default; strictly opt-in).
- Weft generates a clean public URL (`/rsvp/<slug-or-token>`) showing **only** the public-safe fields the organizer opts to expose:
  - Event title, date, time, location name/address, dress code/notes, and RSVP cutoff date.
  - Configurable fields: Name, Email (optional), Status (`Going` / `Maybe` / `Can't make it`), Plus-ones (`0–2`), Dietary notes.
- Guests submit without creating a Weft account.
- Confirmed headcounts automatically roll up into **Event Info** (`Going`, `Maybe`, `Declined`, dietary summary) and can optionally link to Budget per-head estimates (*"42 confirmed × \$25 catering = \$1,050"*).

### 2.2 Security & Privacy Architecture
- **Strict data boundary:** The public `/rsvp/[token]` endpoint NEVER reads `workspaces.data` directly or exposes tasks, teammates, budget figures, or `private_records`. It reads **only** from a dedicated `public_rsvp_pages` table populated explicitly when the organizer publishes or updates the RSVP page.
- **Opaque, revocable tokens:** Store `SHA-256(token)` in `public_rsvp_pages.token_hash`; organizers can pause, close, or rotate the RSVP link at any time.
- **Encrypted guest PII:** Guest responses (`guest_rsvps.payload`) are sealed at rest with AES-256-GCM (`seal(data, 'rsvp:' + id)`), readable only by active members of that project (`projectUser`).
- **Spam & abuse protection:** Per-IP sliding-window rate limiting on `POST /api/rsvp/[token]`, honeypot field, max response cap (e.g., 500 guests/event during beta), and organizer ability to delete individual responses.

```mermaid
flowchart LR
  Org["Organizer (Event Info)"] -->|Publish public subset| Page["public_rsvp_pages\n(whitelist fields only)"]
  Guest["Guest (No Account)"] -->|GET /rsvp/token| Page
  Guest -->|POST /api/rsvp/token| Rate["Rate Limit + Validation"]
  Rate --> Resp["guest_rsvps\n(AES-256-GCM sealed)"]
  Resp -->|Headcount rollup| Info["Event Info & Budget"]
```

---

## 3. Feature 2: Subscribable `.ics` Calendar Feeds

### 3.1 User Experience
- In **Event-Day Timeline** and **My Tasks**, every authenticated member gets two options:
  1. **Download `.ics` snapshot** (one-time export for Event Day or assigned deadlines).
  2. **Subscribe to live calendar feed** (`webcal://www.weftplan.com/api/calendar/<feedToken>.ics`) compatible with Google Calendar, Apple Calendar, and Outlook.
- Two feed scopes:
  - **My Tasks & Deadlines** (all-day `VALUE=DATE` events for assigned tasks with a `dueDate`, deep-linking back to the task in Weft).
  - **Event-Day Timeline** (timed `DTSTART;TZID=...` / `DTEND;TZID=...` events generated using the exact same `GatherCalendar` IANA timezone logic used in the UI so DST transitions match 100%).

### 3.2 Security & Revocation Design
Because calendar clients (Apple/Google Calendar) cannot send session cookies when polling a `.ics` URL:
- Issue a **per-user, per-project opaque 256-bit feed token** stored hashed (`calendar_feeds.token_hash`) with `user_id`, `project_id`, `scope`, and `revoked_at`.
- **Automatic revocation:** If a teammate is removed from the project (`project_members.revoked_at != ''`), `GET /api/calendar/[token].ics` immediately returns `404` (never leaking project status).
- **Minimal payload:** Calendar descriptions include only the task/slot title, status, and deep link — never `private_records`, budgets, or other teammates' private notes.
- **One-click Rotate Link:** Members can revoke and regenerate their feed URL from `/account` or the project timeline modal.

---

## 4. Feature 3: One-Click Reusable Event Templates from Wrap Up

### 4.1 User Experience
- At the end of an event, the organizer opens **Wrap up** and clicks **Save as reusable template** (or **Duplicate for next event**).
- Weft strips single-use execution artifacts and preserves the reusable skeleton:
  - **Kept:** Task titles, categories, relative due offsets (`T-30 days`, `T-7 days`, `Event Day`), required/related dependency edges, Event-Day Timeline structure (relative offsets from start time), budget category lines (optional budgeted amounts, \$0 actuals), and Wrap-up lessons/gotchas pinned as header callouts.
  - **Stripped by default:** Assignees, completion statuses, completion proof files, actual spend receipts, guest lists, recovery requests, and all `private_records`.
- When creating a new project from a template, the organizer enters only the **new event name, date, and timezone** — Weft re-projects every task deadline (`dueDate`) relative to the new event date using `GatherCalendar` (clamping past dates to today and warning on weekend/holiday shifts).

### 4.2 Proposed Database Tables

```sql
CREATE TABLE public_rsvp_pages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'open', -- open | closed | revoked
  public_payload TEXT NOT NULL,        -- JSON of organizer-approved public fields only
  max_responses INTEGER NOT NULL DEFAULT 500,
  updated_at TEXT NOT NULL
);

CREATE TABLE guest_rsvps (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  rsvp_page_id TEXT NOT NULL REFERENCES public_rsvp_pages(id) ON DELETE CASCADE,
  status TEXT NOT NULL,                -- going | maybe | declined
  party_size INTEGER NOT NULL DEFAULT 1,
  payload TEXT NOT NULL,               -- AES-256-GCM sealed guest name, email, dietary notes
  created_at TEXT NOT NULL
);

CREATE TABLE calendar_feeds (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES members(user_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  scope TEXT NOT NULL,                 -- my_tasks | event_day
  token_hash TEXT NOT NULL UNIQUE,
  revoked_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE event_templates (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES members(user_id) ON DELETE CASCADE,
  source_project_id TEXT,
  name TEXT NOT NULL,
  payload TEXT NOT NULL,               -- AES-256-GCM sealed relative-offset template JSON
  created_at TEXT NOT NULL
);
```

---

## 5. Rollout Order & Success Metrics

1. **First — Reusable Templates (lowest risk, purely authenticated):** Ship directly inside `Wrap up` + `/projects` *"Create from template"*. Track **Repeat Event Creation Rate** (% of organizers who start a 2nd project within 90 days).
2. **Second — `.ics` Calendar Export & Subscribable Feeds:** Start with one-click `.ics` download (zero persistent tokens), then add subscribable `calendar_feeds`. Track **weekly feed polls** and **on-time task completion rate**.
3. **Third — Account-Free Guest RSVP Links:** Launch with strict per-IP rate limiting and explicit preview of what guests will see before publishing. Track **RSVP pages published per active project** and **organic signups originating from the subtle "Planned with Weft" RSVP footer**.

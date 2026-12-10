# System Architecture Overview

> **Audience:** New engineers joining Weft, reviewers, and contributors.
> **Related Docs:** [Auth, Security & Privacy](auth-security-and-privacy.md) · [Workspace, Tasks & Dependencies](workspace-tasks-and-dependencies.md) · [UI/UX Design System](../ui-ux/design-system-and-layout.md) · [RFC 003: Native React Workspace](../rfcs/003-native-react-workspace-and-realtime.md)

---

## 1. High-Level Architecture

Weft is a **hybrid Next.js 16 (App Router) + prepared vanilla-JS workspace** deployed on Vercel with Turso/libSQL for relational & document persistence and Vercel Blob for private uploaded files.

```mermaid
flowchart TB
    Browser["Browser (Desktop & Mobile)"]

    subgraph Vercel["Next.js 16 App Router (Vercel Serverless)"]
        Pages["React Server & Client Pages\n(/, /sign-in, /signup, /setup, /guide,\n/plan, /team, /join, /account, /admin/*)"]
        IframeHost["/project Host Wrapper\n(app/project/page.tsx)"]
        API["Authenticated JSON APIs\n(/api/projects, /api/workspace, /api/team,\n/api/join, /api/plan, /api/tutorial,\n/api/activity, /api/info, /api/admin/tests)"]
        Static["Prepared Static Workspace\n(public/workspace.html +\ncontent-hashed /gather-assets/versioned/*)"]
    end

    subgraph Storage["External Services & Persistence"]
        Turso[("Turso / libSQL (SQLite)\n23 Drizzle-defined tables\n13 SQL migrations")]
        Blob[("Vercel Blob\nPrivate project attachments")]
        Google["Google OAuth 2.0\n(NextAuth v4)"]
        Resend["Resend Email API\n(invites@domain)"]
        Groq["Groq Responses API\n(Human-reviewed AI drafts)"]
    end

    Browser --> Pages
    Browser --> IframeHost
    IframeHost -- "Full-bleed <iframe>" --> Static
    Static -- "Same-origin fetch + X-Gather-Request" --> API
    Pages -- "accountRequest()" --> API
    API --> Turso
    API --> Blob
    Pages --> Google
    API --> Resend
    API --> Groq
```

---

## 2. How the Two Rendering Shells Fit Together

Weft intentionally separates **account/navigation chrome** from the **dense planning workspace**:

| Layer | Where It Lives | Stack | Responsibility |
| :--- | :--- | :--- | :--- |
| **Account, Projects & Admin Shell** | `app/` + `components/` | Next.js 16 App Router, React 19, Tailwind CSS v4, shadcn primitives | Landing page (`/`), Google Sign-In (`/sign-in`), Profile Setup (`/signup`), Projects Home (`/`), Project Setup (`/setup`), Guided Walkthrough (`/guide`), AI Plan Builder (`/plan`), Team & Invites (`/team`, `/join`), Account & Settings (`/account`, `/settings`), Feedback (`/feedback`), and Owner Admin Dashboards (`/admin/onboarding`, `/admin/onboarding/funnel`, `/admin/tests`). |
| **Core Event Workspace** | `legacy/` → compiled via `scripts/prepare.mjs` into `public/workspace.html` & `public/gather-assets/versioned/*` | Vanilla ES2022 JS (`app.js`, `store.js`, `calendar.js`, `priorities.js`, `planning-ui.js`, `budget-ui.js`, `info-ui.js`, `schedule-ui.js`, `wrap-up.js`) + `styles.css` + `lovable-ui.css` | Mounted inside a fullscreen `<iframe>` by `app/project/page.tsx`. Renders Overview, Shared tasks (List & Link map), Timeline, Event info, Budget, People, and collapsible `More tools` (Team updates, Private details, Suggestions, Wrap up, Email briefing). |

### The `scripts/prepare.mjs` Build Pipeline
Every `npm run dev` and `npm run build` executes `node scripts/prepare.mjs` first:
1. Reads source files exclusively from `legacy/` (never edit generated files under `public/gather-assets/` or `public/workspace.html`).
2. Transforms `legacy/app.js` for hosted multi-user mode: swaps the synchronous demo `store.*` calls to `await store.*` (backed by `hosted-store.js` talking to `/api/workspace`), injects `/account`, `All projects`, `Project settings`, and `Feedback` links, neutralizes local-demo wording, and inserts the neutral `#workspaceBoot` loading screen.
3. Computes 20-char SHA-256 content hashes for every JS/CSS asset and writes immutable URLs under `public/gather-assets/versioned/<hash>-<name>` so deployments never serve stale cached code.

---

## 3. Data Persistence Layer (`db/schema.ts` & `drizzle/*.sql`)

Weft accesses Turso/libSQL through a D1-compatible thin adapter (`lib/platform/database.ts`) exposed as `env.DB` (`lib/runtime.ts`), enabling identical SQL execution in production Turso and in-memory `@libsql/client` / `node:sqlite` tests.

| Table Group | Tables (`23` total) | Purpose |
| :--- | :--- | :--- |
| **Core Accounts & Workspaces** | `members`, `projects`, `workspaces` | User accounts (`google:<sub>` → anonymous `actor_id`), project registry (`p_<uuidv4>`), and JSON workspace snapshots guarded by optimistic `revision` CAS. |
| **Access & Invitations** | `project_members`, `project_invites`, `invitation_deliveries`, `invitation_send_attempts` | Per-project teammate membership (`revoked_at`, `revision`), hashed single-use expiring invite tokens + encrypted link copies, durable send leases, and rate-limit logs. |
| **Shared Context & Private Vault** | `project_info`, `project_uploads`, `private_records`, `settings` | Shared guest lists/files metadata, upload quota accounting (Vercel Blob), AES-256-GCM encrypted organizer-only bookings (`private_records`), and app settings. |
| **AI Planning & Resources** | `plan_drafts`, `task_resources`, `resource_usage` | Private organizer AI/starter drafts with lease & revision locks, 7-day cached helpful links, and daily quota counters. |
| **Onboarding & Metrics Server** | `onboarding_first_tasks`, `guided_tutorial_events`, `product_activity_daily`, `beta_reports` | PII-free cohort onboarding milestones, versioned 14-checkpoint FTUE funnel (`TUTORIAL_VERSION = 1`), 30-minute UTC deduplicated DAU/WAU counters, and beta feedback submissions. |
| **Gated Gmail Subsystem** | `gmail_connections`, `gmail_automation`, `gmail_receipts`, `oauth_states`, `gmail_senders`, `sender_oauth_states`, `mail_messages` | Retained in schema for the email-reading branch while `GMAIL_ENABLED = false` in public launch (`lib/release-policy.ts`). |

---

## 4. Environment & Lazy Provider Initialization (`lib/runtime.ts`)

All environment variables are accessed through lazy getters on `env` in `lib/runtime.ts` so Next.js can import server modules during `next build` without requiring production secrets at build time. Every missing critical credential fails closed at request time rather than falling back to insecure defaults.

---

## 5. How It Works Today vs. How It Is Supposed to Work

| Area | Current Implementation (Today) | Intended Target Architecture | Tracking RFC / Doc |
| :--- | :--- | :--- | :--- |
| **Workspace Shell** | Hosted inside `/project` via a fullscreen `<iframe>` running `legacy/app.js` prepared by `scripts/prepare.mjs`. Client polls every 20 seconds or on tab focus; concurrent edits return HTTP `409` requiring reload. | Native React workspace sharing Next.js routing, design tokens, and state directly, with Server-Sent Events (SSE) live sync and field-level merge so collaborators never lose edits on `409`. | [RFC 003](../rfcs/003-native-react-workspace-and-realtime.md) |
| **Notifications & Return Triggers** | Only project invitations send transactional email (via Resend `invites@<domain>`). Task assignments, due dates, help requests, and verification alerts live strictly in the browser's in-app `Notifications` drawer. | Opt-in transactional email digests and instant nudges for task assignments, due-soon deadlines, help/date requests, and pending organizer verifications. | [RFC 001](../rfcs/001-transactional-email-notifications.md) |
| **AI Assistant & Gmail Briefing** | Hard-disabled in `lib/release-policy.ts` (`GMAIL_ENABLED = false`, `ASK_WEFT_ENABLED = false`). UI shows disabled/coming-soon states; all routes fail closed before provider/mailbox access. | Enabled behind Google OAuth verification (Limited Use compliant) with explicit per-project consent, human-reviewed approval receipts, and Ask Weft task-scoped copilot. | [RFC 002](../rfcs/002-ask-weft-and-gmail-briefing-launch.md) |
| **Guest List & Event Schedule Sharing** | Guest list attendance is tracked manually; run sheets and guest agendas export as `.txt`/print only. No public RSVP links or calendar sync. | Optional shareable guest RSVP pages (account-free with scoped tokens) and live `.ics` calendar feeds for deadlines and Event-Day Timeline. | [RFC 004](../rfcs/004-guest-rsvps-and-calendar-sync.md) |
| **Unused UI Primitives** | `components/ui/` contains 60 scaffolded shadcn primitives; only 13 are currently imported by active routes (`47` unused). | Prune unused primitives once workspace migration to React stabilizes to tighten bundle hygiene and coverage metrics. | [Coverage Audit](../../README.md#testing--quality) |

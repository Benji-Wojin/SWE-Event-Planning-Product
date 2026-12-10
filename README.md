# Weft

**Weft** ([weftplan.com](https://www.weftplan.com)) is a collaborative event-planning workspace that keeps tasks, dependencies, event-day timelines, manual budget tracking, shared event details, and team invitations in one place — without turning into noisy group chat or letting AI silently change your plan.

> **Core engineering principles**
> 1. **Human-reviewed changes only** — AI drafts plans and breakdowns into review queues; nothing touches a shared project without explicit human approval.
> 2. **Strict project & privacy boundaries** — Project access is enforced inside every SQL write (`projectWriteAccess`), and sensitive records/files are encrypted at rest with AES-256-GCM + context-bound AAD.
> 3. **Event-local time, not viewer clock** — Every prep deadline and Event-Day Timeline slot runs on the event's IANA time zone (`GatherCalendar`), handling DST gaps and leap days deterministically.
> 4. **Fast, focused UX** — Clean 6-view workspace, guided First-Time User Experiences (FTUE) for both organizers and invited teammates, and zero unrequested clutter.

---

## Documentation Map

Weft's documentation is organized into four layers: this root README, inline JSDoc/invariant comments across source modules, UI/UX specifications, and subsystem & planned-feature design docs.

### Subsystem Design Docs (`docs/design/`)
How each major subsystem works today, how its pieces connect, and where current implementation diverges from intended design:

| Document | Covers |
| --- | --- |
| [Architecture Overview](docs/design/architecture-overview.md) | Next.js App Router + prepared iframe shell (`scripts/prepare.mjs`), 23 Turso/SQLite tables, Vercel Private Blob, system diagram, and current vs. intended architecture |
| [Auth, Security & Privacy](docs/design/auth-security-and-privacy.md) | NextAuth Google OAuth, private beta gate, CSRF `guard()`, project-scoped RBAC & membership revisions, AES-256-GCM `seal`/`unseal` + AAD, Private Details vault, and email-bound invitations |
| [Workspace, Tasks & Dependencies](docs/design/workspace-tasks-and-dependencies.md) | Whole-snapshot CAS persistence (`workspaces.revision`), `GatherStore` shared engine, task lifecycle & inline status guards, organizer verification, required/related dependency DAG & cycle checks, priority scoring, and recovery requests |
| [Timeline, Budget, Info & Wrap-Up](docs/design/timeline-budget-info-and-wrapup.md) | `GatherCalendar` event-local timezones & DST handling, Event-Day Timeline vs. prep deadlines, Run Sheet, Move Event Plan, manual Budget ledger, Event Info / Guests / Blob files, and Wrap-up lessons |
| [FTUE, Onboarding & Metrics](docs/design/ftue-onboarding-and-metrics.md) | Entry Point A 14-checkpoint Organizer FTUE (`TUTORIAL_VERSION = 1`), Entry Point B Quick Tour & `All projects` Creator FTUE, `product_activity_daily` DAU/WAU, and owner-only `/admin/onboarding`, `/admin/onboarding/funnel`, and `/admin/tests` |
| [AI Planning & Release Policies](docs/design/ai-planning-and-release-policies.md) | Human-reviewed Groq AI Plan Builder (`/plan`), starter checklists, task breakdowns, privacy rules, and compile-time release gates (`GMAIL_ENABLED = false`, `ASK_WEFT_ENABLED = false`) |

### UI / UX Specifications (`docs/ui-ux/`)
Visual system, responsive layout contracts, accessibility rules, and element-by-element interaction specs:

| Document | Covers |
| --- | --- |
| [Design System & Layout](docs/ui-ux/design-system-and-layout.md) | Light/dark tokens (`legacy/lovable-ui.css` & `app/globals.css`), Inter typography & `tabular-nums`, desktop 236px sidebar + `More tools`, responsive breakpoints (`1440px` → `600px`), keyboard skip-link `:focus-visible` contract, focus preservation, and unsaved-draft protection |
| [Interactive Flows & FTUE](docs/ui-ux/interactive-flows-and-ftue.md) | State transitions & guard matrices for Quick Add Task, Inline Status Dropdown, Completion Checkbox, Task Detail Slide-Over, Link Map, Organizer 4-card Task Practice Strip, Teammate Welcome Handoff + 6-Step Quick Tour, and `All projects` Creator FTUE |

### Planned Feature Design Docs / RFCs (`docs/rfcs/`)
Architectural proposals for major capabilities not yet built or currently gated in production:

| RFC | Status | Summary |
| --- | --- | --- |
| [RFC 001: Transactional Email Notifications & Digest Loops](docs/rfcs/001-transactional-email-notifications.md) | Partially Built | Task assignment emails + `/account` opt-out are built (`lib/task-assignment-email.ts`); daily digests, verification/recovery alerts, quiet hours, and RFC 8058 one-click unsubscribe remain proposed |
| [RFC 002: Productionizing Ask Weft & Gmail Email Briefing](docs/rfcs/002-ask-weft-and-gmail-briefing-launch.md) | Gated / Proposed | Exit criteria, Google Restricted Scope / CASA Tier 2 compliance, ZDR AI guarantees, prompt-injection defenses, and phased rollout for `ASK_WEFT_ENABLED` and `GMAIL_ENABLED` |
| [RFC 003: Native React Workspace Migration & Real-Time Collaboration](docs/rfcs/003-native-react-workspace-and-realtime.md) | Proposed | Incremental Strangler-Fig migration from `legacy/app.js` iframe to native React components, row-level optimistic concurrency, and SSE/Pub-Sub live updates |
| [RFC 004: Account-Free Guest RSVPs, Calendar Feeds & Event Templates](docs/rfcs/004-guest-rsvps-and-calendar-sync.md) | Proposed | Opt-in scoped public `/rsvp/<token>` links, revocable `.ics` calendar feeds (`webcal://`), and one-click reusable templates from Wrap up |

### Operations, Process & Historical Reference (`docs/`)
- [Vercel & Turso Deployment Guide](docs/vercel-deployment.md) — Production environment setup, Turso migrations, Vercel Blob, and DNS.
- [Engineering Loop](docs/engineering-loop.md) — Day-to-day development workflow and verification habits.
- [Release Variants](docs/release-variants.md) — Public no-mailbox branch vs. email-reading review branch policy.
- [Lovable UI Migration Notes](docs/lovable-ui.md) — Visual design system styling layer notes.
- [Detailed Behavioral Reference](docs/detailed-behavior-reference.md) — Complete legacy feature-by-feature specification archive.

---

## Architecture at a Glance

```mermaid
flowchart TB
  Browser["Browser Client"] --> NextApp["Next.js 16 App Router\n(/, /projects, /plan, /join, /account, /admin/*)"]
  Browser --> Iframe["Workspace Host (/project)\n<iframe src='/workspace.html'>"]
  Iframe --> Prepared["Prepared Assets\n(public/gather-assets/* built from legacy/)"]
  Prepared -->|JSON + X-Gather-Request: 1| API["Next.js API Routes\n(/api/workspace, /api/projects, /api/team, /api/plan, /api/admin/*)"]
  NextApp --> API
  API --> Auth["NextAuth Google OAuth\n+ Beta Gate + Project RBAC"]
  API --> Engine["Shared Domain Engines\n(legacy/store.js, calendar.js, priorities.js, reschedule.js)"]
  API --> Crypto["AES-256-GCM Seal / Unseal\n(lib/security.ts)"]
  API --> DB["Turso / libSQL (23 tables)\nvia Drizzle + D1-compat adapter"]
  API --> Blob["Vercel Private Blob\n(Encrypted Uploads <= 4 MB)"]
  API --> Resend["Resend Email API\n(Project Invitations)"]
  API --> Groq["Groq LLM API\n(Human-Reviewed /plan Drafts)"]
```

### Repository Structure

```text
├── app/                     # Next.js App Router pages & REST API route handlers (/api/*)
├── auth.ts                  # NextAuth Google OAuth config, JWT session & redirect hardening
├── components/              # React 19 UI components (Projects hub, Admin dashboards, shadcn/Base UI)
├── db/                      # Drizzle ORM schema (23 SQLite/Turso tables) & lazy DB factory
├── docs/
│   ├── design/              # 6 subsystem architecture & behavior design docs
│   ├── ui-ux/               # Design system, responsive layout, and interactive flow specs
│   └── rfcs/                # 4 design docs for unbuilt / gated features
├── legacy/                  # Workspace client UI (index.html, app.js, lovable-ui.css) & shared UMD domain engines (store.js, calendar.js, priorities.js, reschedule.js)
├── lib/                     # Server domain logic (security, project-access, workspace, team, FTUE/analytics, AI planning, admin-test-runner)
├── public/gather-assets/    # Generated by `scripts/prepare.mjs` — NEVER hand-edit! Edit `legacy/` instead
├── scripts/                 # Build asset assembler (`prepare.mjs`) and Turso migration runner (`migrate-vercel.mjs`)
└── tests/                   # 171 Node built-in test files (1,700 automated tests across 6 methodologies)
```

---

## Current vs. Intended Behavior Summary

Where the live app today intentionally differs from the target product architecture:

| Area | How It Works Today | Intended / Target Behavior | Spec / RFC |
| --- | --- | --- | --- |
| **Workspace Shell & Concurrency** | `/project` mounts a prepared vanilla-JS iframe (`legacy/app.js`); mutations rewrite the full project JSON blob with whole-workspace CAS (`workspaces.revision`), so simultaneous edits return `409 Conflict` and teammates reload to see changes. | Native Next.js React workspace with row-level optimistic concurrency and live SSE/Pub-Sub updates. | [Architecture Overview](docs/design/architecture-overview.md) · [RFC 003](docs/rfcs/003-native-react-workspace-and-realtime.md) |
| **Outbound Notifications** | Project invitations and newly assigned tasks send transactional Resend emails (`lib/task-assignment-email.ts`, with per-user opt-out on `/account`); deadline digests and verification/recovery alerts are still in-app only. | Full notification suite including daily deadline digests, organizer verification/recovery alerts, quiet hours, and RFC 8058 one-click unsubscribe. | [RFC 001](docs/rfcs/001-transactional-email-notifications.md) |
| **Ask Weft & Gmail Briefing** | Backend tables/scaffolding exist, but both features are compile-time disabled in `lib/release-policy.ts` (`GMAIL_ENABLED = false`, `ASK_WEFT_ENABLED = false`). | Launch Ask Weft behind token quotas & human-approval hashes first; launch Gmail Briefing after Google Restricted Scope / CASA Tier 2 verification. | [AI & Release Policies](docs/design/ai-planning-and-release-policies.md) · [RFC 002](docs/rfcs/002-ask-weft-and-gmail-briefing-launch.md) |
| **Guests, Calendar & Templates** | Guest counts are tracked manually in Event Info; deadlines aren't subscribable in Google/Apple Calendar; Wrap-up lessons don't clone into a new project automatically. | Scoped account-free `/rsvp/<token>` pages, revocable `.ics` feeds (`webcal://`), and one-click reusable templates from Wrap up. | [Timeline, Budget & Info](docs/design/timeline-budget-info-and-wrapup.md) · [RFC 004](docs/rfcs/004-guest-rsvps-and-calendar-sync.md) |
| **FTUE Practice Step Telemetry** | Organizer FTUE tracks 14 server-verified checkpoints (`TUTORIAL_VERSION = 1`); the 4-card Task Practice Strip (status, due date, complete, link) guides hands-on edits interactively inside Step 2 without yet adding separate DB checkpoints. | Bump to `TUTORIAL_VERSION = 2` if/when per-card practice completion needs cohort-level funnel attribution. | [FTUE & Metrics](docs/design/ftue-onboarding-and-metrics.md) · [Interactive Flows](docs/ui-ux/interactive-flows-and-ftue.md) |

---

## New Engineer Quickstart

### 1. Prerequisites
- **Node.js** `>= 22.13.0` (required for built-in `node:test`, Web Crypto, and Next.js 16)
- **npm** (bundled with Node 22)
- A Google OAuth Client ID/Secret (for local sign-in) and a local SQLite or Turso database URL

### 2. Install Dependencies
```bash
git clone https://github.com/Benji-Wojin/SWE-Event-Planning-Product.git
cd SWE-Event-Planning-Product
npm install
```

### 3. Configure `.env.local`
Create `.env.local` in the repository root. All server environment access is centralized lazily in `lib/runtime.ts` and `auth.ts`:

| Variable | Required? | Purpose |
| --- | --- | --- |
| `NEXTAUTH_URL` | Required | Canonical origin (e.g. `http://localhost:3000` locally; `https://www.weftplan.com` in prod) |
| `NEXTAUTH_SECRET` | Required | Random secret (`>= 32` chars) used to sign NextAuth JWT sessions |
| `GATHER_ORIGIN` | Required | Canonical origin checked by CSRF `guard()` (must match `NEXTAUTH_URL`) |
| `GATHER_ENCRYPTION_KEY` | Required | Base64-encoded 32-byte key for AES-256-GCM `seal()` / `unseal()` (`openssl rand -base64 32`) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Required | Google OAuth credentials (`openid email profile` scope) |
| `GATHER_OWNER_EMAIL` | Recommended | Email auto-provisioned as global app owner (`actorId: 'jack'`, unlocks `/admin/onboarding` & `/admin/tests`) |
| `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` | Required in prod | Turso libSQL connection string & auth token (omit locally to use local SQLite) |
| `WEFT_PRIVATE_BETA` / `WEFT_BETA_EMAILS` | Optional | Set `WEFT_PRIVATE_BETA=true` to show the Private Beta landing wall and restrict access to owner + allowlist + owner invites |
| `WEFT_ALLOWED_DOMAINS` | Optional | Comma-separated email domains (e.g. `nuevaschool.org`) granted self-service signup while keeping non-matching external accounts blocked unless invited or already registered |
| `RESEND_API_KEY` / `RESEND_EMAIL_DOMAIN` | Optional | Enables outbound Resend email delivery for project invitations |
| `BLOB_READ_WRITE_TOKEN` (or `BLOB_STORE_ID`) | Optional | Enables encrypted file uploads (<= 4 MB/file, 50 MB/account) via Vercel Private Blob |
| `GROQ_API_KEY` | Optional | Enables AI draft generation in `/plan` (and `GROQ_WEB_SEARCH_ENABLED` for research drafts) |
| `CRON_SECRET` | Optional | Authenticates scheduled background cron endpoints |

### 4. Apply Database Migrations & Run Dev Server
```bash
npm run db:migrate      # Creates/updates all 23 SQLite/Turso tables
npm run dev             # Runs `node scripts/prepare.mjs` then starts Next.js dev server on http://localhost:3000
```

> **Important workflow note:** Whenever you edit any file inside `legacy/`, run `node scripts/prepare.mjs` (or restart `npm run dev`) so `public/gather-assets/` and `public/workspace.html` regenerate cleanly. Never edit files inside `public/gather-assets/` directly — they are overwritten at build time.

### 5. Verification, Testing & Code Quality
Weft uses Node's built-in test runner (`node:test`) with **171 test files / 1,700 automated tests** covering unit, black-box, white-box, adversarial, subsystem, and integration testing (~83.4% application code coverage; ~94.6% across `lib/`):

```bash
npm run typecheck                                   # TypeScript strict check (`tsc --noEmit`)
npm run lint                                        # Oxlint static analysis
npm test                                            # Full 1,700-test automated suite
node --test tests/test-methodology-suite.test.mjs   # 6-category test methodology showcase
npm run build                                       # Prepare assets + production Next.js webpack build
```

When signed in as the app owner (`GATHER_OWNER_EMAIL`), you can also inspect and execute live in-process verification checks in the browser at `/admin/tests` (linked from `/account`), and view live cohort onboarding & retention analytics at `/admin/onboarding` and `/admin/onboarding/funnel`.

### 6. Key Engineering Guardrails for Contributors
- **Never bypass `guard()` / `body()`** on mutating routes (`POST`/`PUT`/`PATCH`/`DELETE`), and always enforce `projectWriteAccess` inside SQL writes rather than checking access only before the query.
- **Never flip `GMAIL_ENABLED` or `ASK_WEFT_ENABLED`** into client- or environment-controlled flags — `tests/dependency-security.test.mjs` asserts both remain hard-coded `false` on the public release branch.
- **Do not upgrade `next` blindly** without reviewing `tests/dependency-security.test.mjs` and re-testing the full suite.
- **Keep `TUTORIAL_VERSION = 1` checkpoints immutable** — changing the meaning of any existing checkpoint requires bumping `TUTORIAL_VERSION`, never mutating historical semantics.

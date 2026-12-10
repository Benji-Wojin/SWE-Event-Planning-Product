# Auth, Security & Privacy Subsystem

> **Primary Code:** `auth.ts`, `app/chatgpt-auth.ts`, `lib/security.ts`, `lib/beta-access.ts`, `lib/project-access.ts`, `lib/team.ts`, `lib/bookings.ts`
> **Primary Tests:** `tests/auth.test.mjs`, `tests/server.test.mjs`, `tests/privacy.test.mjs`, `tests/test-methodology-suite.test.mjs`

---

## 1. Threat Model & Core Security Principles

Weft coordinates multi-person events where organizers store sensitive details (venue contracts, flight/hotel references, budgets) alongside shared checklists accessible to invited volunteers/teammates. Every security boundary is designed to **fail closed**:

1. **Authentication ≠ Authorization:** Signing in with Google establishes identity (`google:<sub>`) only; it never grants access to any project or admin panel.
2. **Zero Trust in Client Headers or Actor Params:** Browser-supplied identity headers (legacy `oai-authenticated-*`), actor dropdown values, and client-supplied project roles are ignored or explicitly rejected on the server.
3. **Anti-Enumeration on Private Resources:** Unauthorized lookups against another user's project ID return `404 Not Found` (not `403`) so outsiders cannot probe valid project UUIDs. Non-owner hits on `/admin/*` pages call `notFound()` (`404`).
4. **Defense-in-Depth CSRF Protection:** All state-changing `POST` endpoints enforce strict same-origin checking (`Origin === env.GATHER_ORIGIN`), custom header (`X-Gather-Request: 1`), and JSON content-type (`application/json`) via `guard(request)` in `lib/security.ts`.

---

## 2. Authentication & Private Beta Gate

```mermaid
sequenceDiagram
    participant U as User Browser
    participant NA as NextAuth (/api/auth/*)
    participant G as Google OAuth
    participant CA as app/chatgpt-auth.ts
    participant DB as Turso (members / project_invites)

    U->>NA: Click "Continue with Google"
    NA->>G: Request openid email profile (no Gmail scopes)
    G-->>NA: ID token (sub, email, email_verified)
    NA->>NA: Verify provider === 'google', email_verified === true, non-empty sub
    NA-->>U: Signed HTTP-only JWT session (weftUser: google:<sub>)
    U->>CA: Request protected page (/project, /, /join)
    CA->>CA: Check isAuthConfigured() (fails closed if NEXTAUTH_SECRET weak/missing)
    alt WEFT_PRIVATE_BETA=true or WEFT_ALLOWED_DOMAINS set
        CA->>DB: Check GATHER_OWNER_EMAIL, existing member, exact WEFT_ALLOWED_DOMAINS, WEFT_BETA_EMAILS, or active project_invites
        DB-->>CA: Not approved -> redirect /beta
    end
    CA-->>U: Verified identity passed to principal()
```

### Key Implementation Rules
- **Strict OAuth Validation (`auth.ts`):** Rejects unverified Google emails (`email_verified !== true`), non-boolean `'true'` strings, empty `sub`, or invalid email syntax. Also requires `NEXTAUTH_URL` to be a canonical HTTPS origin with no credentials, paths, query strings, or hash fragments (`authOrigin()`).
- **Stable Account Creation (`lib/security.ts`):** First-time visitors complete `/signup`, which creates a `members` row binding `user_id = google:<sub>` to an immutable, non-PII `actor_id` (the app owner matching `GATHER_OWNER_EMAIL` receives `actor_id = 'jack'`, `role = 'admin'`).
- **Access Gate (`lib/beta-access.ts`):** Supports two restriction modes:
  - **Closed Private Beta (`WEFT_PRIVATE_BETA=true`):** Shows the Private Beta landing gate and requires matching `GATHER_OWNER_EMAIL`, `WEFT_BETA_EMAILS`, an existing `members` row, or a live invitation created by the app owner.
  - **Domain-Scoped Access (`WEFT_ALLOWED_DOMAINS=nuevaschool.org`, `WEFT_PRIVATE_BETA=false`):** Displays the standard landing and sign-up flow (no Private Beta banner), admits any verified account whose exact email domain matches `WEFT_ALLOWED_DOMAINS` (never suffix or subdomain lookalikes), keeps existing `members` admitted, and allows external teammates invited by any active project organizer to accept `/join?invite=...` while rejecting uninvited external accounts (`403` / `/beta`).

---

## 3. Project-Scoped Authorization (RBAC)

`lib/project-access.ts` resolves every API request into a scoped `ProjectUser`:

| Role | Resolution Rule | Allowed Actions | Denied Actions |
| :--- | :--- | :--- | :--- |
| **Organizer (`admin`)** | `projectOwner(projectId) === user.userId` (owner of `p_<uuidv4>`, or site owner for legacy `'main'`) | Full workspace mutations, project setup/reschedule, task assignment/deletion, completion verification, Budget edits, Team invites/revocation, Private Details vault, AI Plan Builder. | Cannot access other users' projects or app-wide `/admin/*` unless also `isAppOwner()`. |
| **Teammate (`member`)** | Active row in `project_members` (`revoked_at = ''`) | View shared workspace, accept assigned tasks, claim unassigned tasks, update own progress/comments, submit help/date requests, report completion, view read-only Budget, contribute Event info/files, optionally create self/unassigned tasks if organizer enabled `membersCanCreateTasks`. | Cannot edit project setup, change task metadata/owners, verify completions, edit Budget, view Private Details, manage invites, or run AI drafts. |
| **App Owner (`isAppOwner`)** | Global `principal()` matches `GATHER_OWNER_EMAIL` (`actorId === 'jack' && role === 'admin'`) | All Organizer actions on own projects + `/admin/onboarding`, `/admin/onboarding/funnel`, `/admin/tests`, `/api/admin/tests`. | Cannot read other users' private project contents—admin metrics expose only aggregate counts and anonymous `actor_id` codes. |

### Commit-Time Membership & Revocation Safety
- `project_members` carries both `revoked_at` and an incrementing `revision` column.
- Every teammate mutation re-checks active membership and `membershipRevision` **at SQL commit time**, so revoking and later re-inviting a teammate can never resurrect an in-flight stale request from their previous session.

---

## 4. Cryptography & Private Details Vault (`lib/security.ts`, `lib/bookings.ts`)

Weft uses **Web Crypto AES-256-GCM** (`seal(payload, purpose)` / `unseal(token, purpose)`) backed by a 32-byte server-only key (`GATHER_ENCRYPTION_KEY`):
- **Random 96-bit IV per write:** Every encryption call generates a fresh 12-byte IV via `crypto.getRandomValues`.
- **Authenticated Context Binding (AAD):** The `purpose` string (e.g., `'booking:<id>'`, `'invite:<id>'`, `'gmail:<userId>'`) is passed as `additionalData` into AES-GCM. Moving ciphertext from one record or subsystem to another fails authentication immediately.
- **Private Details Vault (`/api/private/[action]`):** Flight/hotel/venue booking references live in `private_records` as encrypted ciphertext, excluded from shared workspace JSON, shared exports, browser `localStorage`, and all AI prompts. The workspace UI automatically hides unlocked Private Details after **15 minutes** or when the tab loses visibility (`document.hidden`).

---

## 5. Invitations & Token Lifecycle (`lib/team.ts`, `lib/invitation-delivery.ts`)

1. **Token Generation:** Creating an invite generates a random cryptographic token (`nonce(32)`), stores only its **SHA-256 `token_hash`** for lookup plus an AES-GCM `seal()` copy (for organizer link copying), and binds it to the exact lowercase recipient email (`expires_at = +7 days`).
2. **Email Dispatch (`lib/invitation-email.ts`):** Uses Resend (`RESEND_API_KEY`, `RESEND_EMAIL_DOMAIN`, sender `invites@<domain>`). A durable SQL lease in `invitation_deliveries` prevents double-sends on concurrent clicks; rate caps enforce max 3 attempts/invite, 50/organizer/24h, 90/app/24h, and 2,900/app/30d.
3. **Acceptance (`/join?invite=<token>`):** Verifies signed-in Google email matches the invite email, marks `accepted_by`, inserts `project_members` atomically, and increments workspace `revision`.

---

## 6. Current vs. Intended Behavior

- **Private Key Rotation (Current vs. Target):** Today, rotating `GATHER_ENCRYPTION_KEY` requires an offline ciphertext re-encryption migration because `seal()` does not prefix a key version ID (`kid`). **Intended target:** Prefix sealed payloads with `v<kid>:` to support zero-downtime dual-key rotation.
- **Account Deletion & Data Export UI (Current vs. Target):** Today, privacy deletion requests are handled manually via `support@weftplan.com` (documented on `/privacy`). **Intended target:** Self-serve account deletion & JSON export under `/account`.
- **Rate Limiting on Auth/API Endpoints (Current vs. Target):** Invitation sends and AI/resource calls have SQL-backed rolling quotas, while general workspace API routes rely on Vercel edge protection and request size caps (`50 KB`). **Intended target:** Per-user sliding-window rate limits across all write endpoints.

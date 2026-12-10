# RFC 002: Productionizing Ask Weft Copilot & Gmail Email Briefing

- **Status:** Partially Implemented / Hard-Gated (Not Launched in Public Release)
- **Author:** Weft Engineering
- **Related Subsystems:** [AI Planning & Release Policies](../design/ai-planning-and-release-policies.md), [Auth, Security & Privacy](../design/auth-security-and-privacy.md), [Release Variants](../release-variants.md)
- **Related Files:** `lib/release-policy.ts`, `lib/gmail-policy.ts`, `lib/ask-weft-policy.ts`, `lib/gmail.ts`, `lib/gmail-automatic.ts`, `lib/mail-classifier.ts`, `lib/task-assistant.ts`, `lib/weft-research.ts`, `app/privacy/page.tsx`

---

## 1. Current State vs. Intended State

The codebase already contains substantial backend scaffolding, database tables (`gmail_connections`, `gmail_automation`, `gmail_receipts`, `gmail_senders`, `mail_messages`, `task_resources`, `resource_usage`), and unit tests for **two major capabilities** that are intentionally **hard-disabled in the public release** via compile-time constants in `lib/release-policy.ts`:

```ts
export const GMAIL_ENABLED = false;
export const ASK_WEFT_ENABLED = false;
```

- **Why they are gated today:**
  1. **Gmail Email Briefing** requires Google OAuth **Restricted Scope** (`gmail.readonly` / `gmail.send`) verification and a CASA Tier 2 security assessment. Launching it on the public domain before Google's review completes triggers Google's unverified-app warning screen and risks OAuth revocation.
  2. **Ask Weft** (in-workspace AI task copilot & web-assisted vendor research) needs stricter prompt-injection defenses, explicit per-request human approval receipts, predictable cost caps on Groq token usage, and UX refinement so AI suggestions never feel noisy or silently overwrite team edits.
- **Intended state:** Launch both features cleanly behind reviewed code releases once their security, compliance, cost, and UX exit criteria below are met — while preserving Weft's core rule that **nothing changes in a shared plan without explicit human approval**.

---

## 2. Subsystem A: Gmail Email Briefing

### 2.1 User Experience & Workflow
Organizers negotiate with venues, caterers, DJs, and printers over email. Instead of copying quotes and contract deadlines into Weft by hand:
1. An organizer explicitly connects their Gmail account from **Workspace → Email Briefing** using an **incremental OAuth flow** (separate from base sign-in; `oauth_states` table with short TTL and PKCE/state verification).
2. Weft scans only **user-selected search scope / recent vendor threads** via `lib/mail-classifier.ts` to extract candidate updates:
   - Quote totals / deposit due dates → suggested Budget or Task deadline updates.
   - Confirmation emails → suggested completion proof notes.
   - Follow-up action items → suggested new tasks.
3. Every extracted item lands in a **Review Inbox** with a source email snippet and link; clicking **Approve** writes the change through the standard workspace CAS mutation (`POST /api/workspace`). Clicking **Dismiss** writes a dedupe record to `gmail_receipts` so the message is never re-proposed.

```mermaid
sequenceDiagram
  participant Org as Organizer
  participant App as Weft Server
  participant Google as Gmail API
  participant DB as Turso DB

  Org->>App: Connect Gmail (incremental OAuth)
  App->>DB: Seal refresh token (AES-256-GCM + generation)
  App->>Google: Bounded fetch (gmail.readonly, recent vendor queries)
  Google-->>App: Message metadata & snippets
  App->>App: Classify & extract structured suggestions
  App->>DB: Store sealed summary in mail_messages (project-scoped)
  Org->>App: Review suggestion -> Approve or Dismiss
  App->>DB: Apply approved workspace CAS edit / record gmail_receipts
```

### 2.2 Exit Criteria Before Setting `GMAIL_ENABLED = true`
1. **Google OAuth App Verification & CASA Tier 2:** Complete Google Cloud Console verification for restricted Gmail scopes, pass annual CASA Tier 2 scan, and publish the exact Google API Services User Data Policy Limited Use disclosure on `/privacy` (`app/privacy/page.tsx` already enforces automated disclosure assertions in `tests/privacy.test.mjs`).
2. **Zero AI Model Training Guarantee:** Confirm zero-data-retention (ZDR) contractual/API configuration with Groq (or move email classification to a deterministic rules + ZDR endpoint) before any Gmail text is passed to an LLM.
3. **Token Revocation & Disconnect Completeness:** Disconnecting Gmail must atomically:
   - Revoke the OAuth token at `https://oauth2.googleapis.com/revoke`,
   - Increment `connection_generation` / delete `gmail_connections` & `gmail_automation` rows, and
   - Purge cached `mail_messages` rows for that user within the same transaction.
4. **Polling vs. Push Budget:** Replace open-ended polling with bounded cron sweeps (`CRON_SECRET`, `gmail_automation.lease` + `next_run`) capped at ≤ 50 messages/sync and exponential backoff on Google `429`/`403` quota responses. Future phase: Gmail `users.watch` + Cloud Pub/Sub webhook for near-instant inbox updates.
5. **Cross-Tenant Isolation:** Raw email bodies and `mail_messages` remain strictly visible **only to the mailbox owner** (`user_id = session.userId`). Teammates only see workspace edits the organizer explicitly approves.

---

## 3. Subsystem B: Ask Weft In-Workspace Copilot

### 3.1 User Experience & Workflow
Today, AI assistance exists on `/plan` (generating a draft plan) and via starter checklists/task breakdowns (`lib/breakdown-generation.ts`), while `lib/task-assistant.ts` and `lib/weft-research.ts` are blocked behind `requireAskWeftEnabled()` (`503 Ask Weft is coming soon.`).

When launched, **Ask Weft** will live inside the **Task Detail Modal** and an optional collapsible drawer, supporting three focused jobs:
1. **Unblock this task:** Propose 3–5 concrete subtasks or a short vendor outreach email draft based on the task title, event context, and dependencies.
2. **Local vendor / logistics research** (`GROQ_WEB_SEARCH_ENABLED`): Find real venue/rental/permit checklists or local options with verified citations (never hallucinated prices or booking confirmations).
3. **Plan health check:** Detect missing prerequisites, tight Event-Day Timeline buffers, or unassigned tasks due within 7 days, returning one-click structured patch previews.

### 3.2 Safety, Prompt Injection & Cost Controls
| Risk | Proposed Mitigation |
| --- | --- |
| **Prompt injection from untrusted vendor emails or pasted checklists** | Treat all user/email text as untrusted data inside delimited blocks; validate LLM outputs against strict Zod/JSON schemas (`lib/task-conversation.ts`) so the model can only propose typed patch drafts, never execute arbitrary tools or direct DB writes. |
| **Private Details leakage to LLM** | Never load `private_records` into any Ask Weft context builder; add a regression unit test asserting `privateRecords` is unreachable from `lib/task-assistant.ts`. |
| **Silent workspace mutations** | Every proposed action uses a cryptographic approval hash (mirroring `lib/plan-approval-hash.ts`) verified on `POST /api/workspace` so the exact previewed diff is what gets committed. |
| **Groq token / cost runaway** | Enforce daily per-user and per-project quotas in `resource_usage` (already in `db/schema.ts`), cache identical research queries in `task_resources` by `context_hash` with TTL leases, and enforce strict 12s request timeouts. |

---

## 4. Phased Rollout Plan

1. **Stage 1 — Ask Weft (Internal Flag → Public Beta):**
   - Keep `GMAIL_ENABLED = false` on the main public branch.
   - Ship Ask Weft with `resource_usage` quotas and human-approval diffs first, because it does not require Google Restricted Scope verification.
   - Measure: *% of Ask Weft drafts approved vs. dismissed*, *median latency*, *cost per active project*.
2. **Stage 2 — Gmail Briefing (Verification Branch → Public Release):**
   - Complete Google verification on the dedicated email-reading release variant (`docs/release-variants.md`).
   - Enable `GMAIL_ENABLED = true` only via a reviewed PR updating `lib/release-policy.ts`, `app/privacy/page.tsx`, and `tests/dependency-security.test.mjs`.
   - Maintain an instant rollback procedure: toggling `GMAIL_ENABLED = false` and redeploying immediately returns `403` on all Gmail endpoints without dropping user workspace data.

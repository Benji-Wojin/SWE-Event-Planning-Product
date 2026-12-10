# AI Planning, Helpful Links & Release Policy Gates

> **Primary Code:** `lib/release-policy.ts`, `lib/plan-generation.ts`, `lib/event-plan.ts`, `lib/plan-selection.ts`, `lib/plan-approval-hash.ts`, `lib/plan-prerequisites.ts`, `lib/plan-receipt.ts`, `lib/task-breakdown.ts`, `lib/breakdown-generation.ts`, `lib/starter-checklists.ts`, `lib/groq.ts`, `lib/task-resources.ts`, `lib/ask-weft-policy.ts`, `lib/gmail-policy.ts`, `app/plan/*`, `app/api/plan/route.ts`
> **Primary Tests:** `tests/launch-policy.test.mjs`, `tests/ask-weft-coming-soon.test.mjs`, `tests/plan-*.test.mjs`, `tests/breakdown-*.test.mjs`, `tests/starter-checklists.test.mjs`

---

## 1. Human-in-the-Loop AI Philosophy

Weft enforces a strict **human-reviewed AI contract**:
1. **Zero Autonomous Writes:** AI never creates, modifies, assigns, or completes shared tasks, never edits dates/budgets, and never sends external emails.
2. **Explicit Pre-Send Disclosure:** Before any request leaves Weft for Groq (`GROQ_API_KEY`, Groq Responses API with strict structured JSON output), the UI explicitly discloses which fields are sent.
3. **Private-Data Isolation:** Private booking references (`private_records`), guest PII, uploaded files, and task comments are **never** included in AI prompts.
4. **No-AI Graceful Fallback:** Every AI-assisted surface has an offline deterministic fallback (curated starter checklists in `lib/starter-checklists.ts`, pasted manual breakdown checklist in `lib/pasted-checklist.ts`, and rule-based suggestions in `legacy/store.js`).

---

## 2. Active AI Surfaces (Enabled Today)

### A. Project Plan Builder (`/plan?project=<id>`)
- **Storage:** Private per-project draft row in `plan_drafts` with `revision`, `draft_generation`, and `lease` / `lease_until` locks so concurrent clicks cannot race or double-apply.
- **Flow:**
  1. Organizer writes a brief (event kind, description, optional dates/times) or selects a no-AI starter checklist.
  2. Clicking **Generate draft** sends only the brief (and existing task titles to avoid duplicates) to Groq (`lib/plan-generation.ts`), returning a private editable draft of tasks, optional scheduled activities, and prerequisites.
  3. Organizer edits titles, toggles items (`lib/plan-selection.ts`), reviews an approval hash (`lib/plan-approval-hash.ts`) proving the workspace hasn't drifted, and explicitly clicks **Add selected items** → commits atomically into `workspaces` with a receipt (`lib/plan-receipt.ts`).

### B. Task Breakdown Drafts (`lib/breakdown-generation.ts`)
- Inside an open task, organizers can manually paste up to 8 subtasks (**Break down task**) OR invoke **Draft smaller steps with AI**.
- Sends **only the single task title** to Groq (no event notes, owners, dates, or context). Returns up to 5 unchecked private suggestions bound to the source task's revision; nothing is saved until reviewed and confirmed.

---

## 3. Hard-Gated / Disabled Subsystems (`lib/release-policy.ts`)

Two major subsystems exist in code and remain covered by regression tests, but are **hard-disabled at compile/source level** in `lib/release-policy.ts` (environment variables cannot accidentally re-enable them):

| Feature | Policy Constant | Current Behavior | Why Disabled Today | Target Launch Path |
| :--- | :--- | :--- | :--- | :--- |
| **Gmail Mailbox Reading & Auto-Detection** | `GMAIL_ENABLED = false` | `/api/gmail/*` and `/api/gmail/automatic-run` fail closed before OAuth/mailbox access (only local token disconnect remains permitted). Google sign-in requests only `openid email profile`. | Pending Google OAuth Restricted Scope verification & Zero Data Retention verification on Groq. | [RFC 002](../rfcs/002-ask-weft-and-gmail-briefing-launch.md) |
| **Ask Weft Conversational Assistant & Research Chat** | `ASK_WEFT_ENABLED = false` | `/api/research` and assistant endpoints reject before auth/body/provider work; workspace trigger renders natively disabled ("Ask Weft is coming soon"). | Copilot UX, tool-call guardrails, and hallucination boundaries are still in design review. | [RFC 002](../rfcs/002-ask-weft-and-gmail-briefing-launch.md) |
| **Helpful Links Web Search** | `GROQ_WEB_SEARCH_ENABLED` unset | New web searches are disabled unless explicitly set to `'verified'`; existing 7-day cached links in `task_resources` stay readable. | Requires verified free-tier `browser_search` citation metadata compatible with Weft's fail-closed URL parser (never trusts model-written URLs). | Enable after smoke test confirms provider-origin citations. |

/**
 * Account admission gate supporting closed private beta (`WEFT_PRIVATE_BETA=true`)
 * and/or domain-scoped access (`WEFT_ALLOWED_DOMAINS=nuevaschool.org`).
 *
 * Admission order when restricted:
 * 1. Open to everyone if neither `WEFT_PRIVATE_BETA=true` nor `WEFT_ALLOWED_DOMAINS` is set.
 * 2. App owner (`GATHER_OWNER_EMAIL`).
 * 3. Existing registered `members` row (retains access even if invites/rules later change).
 * 4. Exact verified email domain match against `WEFT_ALLOWED_DOMAINS`.
 * 5. Explicit allowlisted email in `WEFT_BETA_EMAILS`.
 * 6. Live, unexpired, unrevoked `project_invites` row addressed to the verified session email
 *    (app-owner invites only during closed private beta; any active project owner's invite
 *    when closed beta is off and domain-scoped access is active).
 *
 * See: docs/design/auth-security-and-privacy.md
 */
import { env } from '@/lib/runtime';

const DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export const privateBetaEnabled = () => env.WEFT_PRIVATE_BETA === 'true';

/** Returns validated, lowercase allowed email domains (e.g. `['nuevaschool.org']`). */
export function allowedDomains(): string[] {
  return [...new Set(
    (env.WEFT_ALLOWED_DOMAINS || '')
      .split(/[\s,;]+/)
      .map(value => value.trim().toLowerCase().replace(/^@+/, ''))
      .filter(value => DOMAIN_PATTERN.test(value)),
  )];
}

export const accessRestricted = () => privateBetaEnabled() || allowedDomains().length > 0;

/** Strict exact domain comparison after a single `@`; never matches suffix or subdomain lookalikes. */
export function matchesAllowedDomain(email: string, domains: readonly string[]): boolean {
  const normalized = email.trim().toLowerCase();
  const at = normalized.lastIndexOf('@');
  if (at <= 0 || at !== normalized.indexOf('@')) return false;
  const domain = normalized.slice(at + 1);
  return domains.includes(domain);
}

/** Call only with the verified server session, never an email from a form. */
export async function hasBetaAccess(user: { userId: string; email: string }): Promise<boolean> {
  const beta = privateBetaEnabled();
  const domains = allowedDomains();
  if (!beta && domains.length === 0) return true;
  const email = user.email.trim().toLowerCase();
  if (!email || !user.userId) return false;
  if (email === env.GATHER_OWNER_EMAIL.trim().toLowerCase()) return true;
  // Existing accounts retain access even if their original invitation is later revoked.
  if (await env.DB.prepare('SELECT 1 FROM members WHERE user_id=?')
    .bind(user.userId).first()) return true;
  if (domains.length > 0 && matchesAllowedDomain(email, domains)) return true;
  const allowed = (env.WEFT_BETA_EMAILS || '').split(/[\s,;]+/)
    .map(value => value.trim().toLowerCase()).filter(Boolean);
  if (allowed.includes(email)) return true;
  if (beta) {
    const ownerEmail = env.GATHER_OWNER_EMAIL.trim().toLowerCase();
    if (!ownerEmail) return false;
    // Closed beta: only a live invitation from the app owner grants admission, not
    // invitations from other project organizers. Match the recipient's verified session email;
    // a forwarded link or a caller-supplied sender must never grant access.
    return !!await env.DB.prepare(`SELECT 1 FROM project_invites i
      JOIN members m ON m.user_id=i.created_by
      JOIN workspaces w ON w.id=i.project_id
      WHERE i.email=? AND i.accepted_by='' AND i.revoked_at='' AND i.expires_at>?
      AND lower(m.email)=? AND m.actor_id='jack' AND m.role='admin'
      AND (i.project_id='main' OR EXISTS (
        SELECT 1 FROM projects p WHERE p.id=i.project_id AND p.owner_id=i.created_by
      )) LIMIT 1`).bind(email, Date.now(), ownerEmail).first();
  }
  // Domain-scoped access (closed beta off): allow external teammates invited by the
  // active owner of an existing project, strictly matched to their verified session email.
  return !!await env.DB.prepare(`SELECT 1 FROM project_invites i
    JOIN members m ON m.user_id=i.created_by
    JOIN workspaces w ON w.id=i.project_id
    WHERE i.email=? AND i.accepted_by='' AND i.revoked_at='' AND i.expires_at>?
    AND ((i.project_id='main' AND m.actor_id='jack' AND m.role='admin')
      OR EXISTS (
        SELECT 1 FROM projects p WHERE p.id=i.project_id AND p.owner_id=i.created_by
      )) LIMIT 1`).bind(email, Date.now()).first();
}

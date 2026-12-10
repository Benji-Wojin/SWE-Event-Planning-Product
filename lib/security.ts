/**
 * Core HTTP security, CSRF verification, AES-256-GCM encryption, and principal resolution.
 *
 * Every mutating JSON API route passes through `safe()` + `body()` (which invokes `guard()`
 * to verify same-origin `Origin`, custom `X-Gather-Request: 1` header, and `application/json`).
 * Sensitive DB rows and uploaded files are sealed with AES-256-GCM + context-bound AAD so
 * ciphertext cannot be transplanted across records, projects, or accounts.
 *
 * See: docs/design/auth-security-and-privacy.md
 */
import { env } from '@/lib/runtime';
import { getChatGPTUser } from '@/app/chatgpt-auth';
import { allowedDomains, hasBetaAccess, privateBetaEnabled } from './beta-access';
export async function requireBetaAccess(user: { userId: string; email: string }) {
  if (!await hasBetaAccess(user)) {
    const domains = allowedDomains();
    const message = !privateBetaEnabled() && domains.length > 0
      ? `Access is currently open to ${domains.map(d => '@' + d).join(', ')} accounts and invited teammates. Contact support@weftplan.com to request access.`
      : 'Weft is in private beta. Contact support@weftplan.com to request access.';
    throw new HttpError(403, message);
  }
}
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}
/** Returns a private, non-cacheable JSON response scoped by session cookie. */
export function json(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: {
      'Cache-Control': 'no-store, private',
      'X-Content-Type-Options': 'nosniff',
      Vary: 'Cookie',
    },
  });
}
/** Wraps an API handler so known `HttpError` messages surface cleanly while unexpected errors stay generic. */
export async function safe(fn: () => Promise<Response>) {
  try {
    return await fn();
  } catch (e) {
    return json(
      {
        error:
          e instanceof HttpError
            ? e.message
            : 'The request could not be completed. Please retry.',
        ...(e instanceof HttpError && e.code ? { code: e.code } : {}),
      },
      e instanceof HttpError ? e.status : 500,
    );
  }
}
/** Enforces CSRF protection for mutating JSON requests (canonical origin + custom header + JSON content type). */
export function guard(request: Request) {
  if (
    request.headers.get('origin') !== env.GATHER_ORIGIN ||
    request.headers.get('x-gather-request') !== '1' ||
    !request.headers.get('content-type')?.startsWith('application/json')
  )
    throw new HttpError(
      403,
      'Request verification failed. Reload Weft and try again.',
    );
}
/** Runs `guard()`, enforces payload byte cap, and parses a strict JSON object body (rejecting arrays/primitives). */
export async function body(request: Request, limit = 50000) {
  guard(request);
  const raw = await request.text();
  if (raw.length > limit) throw new HttpError(413, 'This update is too large.');
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error();
    return value;
  } catch {
    throw new HttpError(400, 'Invalid request.');
  }
}
export function nonce(length = 32) {
  return base64(crypto.getRandomValues(new Uint8Array(length)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
}
function base64(value: Uint8Array) {
  let text='';
  for(let i=0;i<value.length;i+=16384)text+=String.fromCharCode(...value.subarray(i,i+16384));
  return btoa(text);
}
function bytes(value: string) {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}
async function key() {
  if (!env.GATHER_ENCRYPTION_KEY)
    throw new HttpError(503, 'Private storage is not configured.');
  return crypto.subtle.importKey(
    'raw',
    bytes(env.GATHER_ENCRYPTION_KEY),
    'AES-GCM',
    false,
    ['encrypt', 'decrypt'],
  );
}
/** Encrypts JSON-serializable data using AES-256-GCM with AAD `context` (`<base64_iv>.<base64_ciphertext>`). */
export async function seal(value: unknown, context: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(context) },
    await key(),
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return base64(iv) + '.' + base64(new Uint8Array(data));
}
/** Decrypts and parses ciphertext produced by `seal()`; fails if tampered or bound to a different AAD `context`. */
export async function unseal(value: string, context: string): Promise<any> {
  const [iv, data] = value.split('.');
  return JSON.parse(
    new TextDecoder().decode(
      await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: bytes(iv),
          additionalData: new TextEncoder().encode(context),
        },
        await key(),
        bytes(data),
      ),
    ),
  );
}
export async function sealFile(value: ArrayBuffer, context: string) {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(context)},await key(),value);
  const result=new Uint8Array(12+encrypted.byteLength);result.set(iv);result.set(new Uint8Array(encrypted),12);return result;
}
export async function unsealFile(value: ArrayBuffer, context: string) {
  return crypto.subtle.decrypt({name:'AES-GCM',iv:value.slice(0,12),additionalData:new TextEncoder().encode(context)},await key(),value.slice(12));
}
/**
 * Resolves the authenticated, beta-admitted Weft member from the verified session.
 * Auto-provisions only the configured `GATHER_OWNER_EMAIL` as global `admin` (`actorId: 'jack'`);
 * all other users must sign up or accept a project invitation first.
 */
export async function principal() {
  const user = await getChatGPTUser();
  if (!user) throw new HttpError(401, 'Sign in to Weft to continue.');
  await requireBetaAccess(user);
  let member = await env.DB.prepare('SELECT * FROM members WHERE user_id=?')
    .bind(user.userId)
    .first<any>();
  if (!member) {
    const owner =
      !!env.GATHER_OWNER_EMAIL &&
      user.email.toLowerCase() === env.GATHER_OWNER_EMAIL.toLowerCase();
    // Verified OAuth establishes identity; app roles never come from a request body.
    if (!owner)
      throw new HttpError(
        403,
        'Create your Weft account at /signup, or open a project invitation.',
      );
    await env.DB.prepare(
      'INSERT OR IGNORE INTO members (user_id,actor_id,email,name,role) VALUES (?,?,?,?,?)',
    )
      .bind(user.userId, 'jack', user.email, user.displayName, 'admin')
      .run();
    member = await env.DB.prepare('SELECT * FROM members WHERE user_id=?')
      .bind(user.userId)
      .first<any>();
    if (!member)
      throw new HttpError(
        403,
        'This account is not a member of this workspace.',
      );
  }
  return { ...user, actorId: member.actor_id, role: member.role };
}
export async function administrator() {
  const user = await principal();
  if (user.role !== 'admin')
    throw new HttpError(
      403,
      'Only the organizer can access private details or email connections.',
    );
  return user;
}
// Registration grants an account, never access to another person's project or
// app-wide administration. Only the verified session supplies identity.
export async function registerAccount() {
  const user = await getChatGPTUser();
  if (!user) throw new HttpError(401, 'Sign in to create your Weft account.');
  await requireBetaAccess(user);
  const owner = !!env.GATHER_OWNER_EMAIL &&
    user.email.toLowerCase() === env.GATHER_OWNER_EMAIL.toLowerCase();
  await env.DB.prepare(
    'INSERT OR IGNORE INTO members (user_id,actor_id,email,name,role) VALUES (?,?,?,?,?)',
  ).bind(user.userId, owner ? 'jack' : 'u_' + crypto.randomUUID(),
    user.email.toLowerCase(), user.displayName, owner ? 'admin' : 'member').run();
  return principal();
}

// Account integrations belong to the current user, but require that they
// organize at least one project. This does not upgrade their global role.
export async function organizerAccount() {
  const user = await principal();
  if (user.role !== 'admin' && !(await env.DB.prepare(
    'SELECT 1 FROM projects WHERE owner_id=? LIMIT 1',
  ).bind(user.userId).first())) throw new HttpError(403, 'Create a project before connecting organizer integrations.');
  return user;
}
// Use the global principal, never a project-scoped owner role, for app-wide settings.
export function isAppOwner(user: Awaited<ReturnType<typeof principal>>) {
  return user.role === 'admin' && user.actorId === 'jack' &&
    !!env.GATHER_OWNER_EMAIL && user.email.toLowerCase() === env.GATHER_OWNER_EMAIL.toLowerCase();
}

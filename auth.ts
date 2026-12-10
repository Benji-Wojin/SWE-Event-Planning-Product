/**
 * NextAuth authentication configuration and server-side session verification.
 *
 * Security invariants:
 * - Identity comes exclusively from verified Google OAuth profiles (`email_verified === true`).
 * - Signing in establishes identity only; project/app roles are resolved from Turso (`members`, `project_members`).
 * - OAuth redirects and post-login return paths are strictly canonicalized to `NEXTAUTH_URL` to prevent open redirects.
 *
 * See: docs/design/auth-security-and-privacy.md
 */
import { getServerSession, type NextAuthOptions } from 'next-auth';
import GoogleProvider from 'next-auth/providers/google';
import { SIGN_IN_PATH } from '@/lib/auth-paths';

export type WeftUser = {
  userId: string;
  displayName: string;
  email: string;
  fullName: string | null;
};

declare module 'next-auth' {
  interface Session {
    weftUser?: WeftUser;
  }
}

declare module 'next-auth/jwt' {
  interface JWT {
    weftUser?: WeftUser;
  }
}

/** Only a configured canonical origin may receive OAuth redirects. */
export function authOrigin(): string | null {
  try {
    const url = new URL(process.env.NEXTAUTH_URL || '');
    const local = process.env.NODE_ENV !== 'production' &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Returns true only when canonical origin, >=32-char secret, and Google OAuth credentials are configured. */
export function isAuthConfigured(): boolean {
  return Boolean(
    authOrigin() && process.env.NEXTAUTH_SECRET?.trim().length &&
    process.env.NEXTAUTH_SECRET.trim().length >= 32 &&
    process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim(),
  );
}

/**
 * Validates and normalizes an internal return path after sign-in/sign-out.
 * Rejects protocol-relative URLs, control characters, backslashes, and auth loop endpoints.
 */
export function safeRelativeReturnPath(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048 ||
    !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(value)) return '/';
  try {
    const url = new URL(value, 'https://app.local');
    const decodedPath = decodeURIComponent(url.pathname).replace(/\/+$/, '');
    if (url.origin !== 'https://app.local' ||
      [SIGN_IN_PATH, '/signin-with-chatgpt', '/signout-with-chatgpt', '/callback'].includes(decodedPath) ||
      decodedPath === '/api/auth' || decodedPath.startsWith('/api/auth/')) return '/';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/';
  }
}

/** Coerces a NextAuth redirect target back onto the configured canonical origin. */
export function safeAuthRedirect(value: string): string {
  const origin = authOrigin();
  if (!origin) return '/';
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin) return origin + '/';
    return origin + safeRelativeReturnPath(`${url.pathname}${url.search}${url.hash}`);
  } catch {
    return origin + '/';
  }
}

function googleIdentity(profile: unknown): WeftUser | null {
  if (!profile || typeof profile !== 'object') return null;
  const p = profile as Record<string, unknown>;
  if (p.email_verified !== true || typeof p.sub !== 'string' || !/^[A-Za-z0-9_-]{1,255}$/.test(p.sub) ||
    typeof p.email !== 'string' || p.email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) return null;
  const email = p.email.toLowerCase();
  const fullName = typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 200) : null;
  return { userId: `google:${p.sub}`, email, fullName, displayName: fullName || email };
}

/** App membership remains in the database; signing in alone never grants a role. */
export function getAuthOptions(): NextAuthOptions {
  return {
    secret: process.env.NEXTAUTH_SECRET,
    providers: [GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID || '',
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
      authorization: { params: { scope: 'openid email profile', prompt: 'select_account' } },
      checks: ['pkce', 'state'],
    })],
    session: { strategy: 'jwt', maxAge: 7 * 24 * 60 * 60 },
    pages: { signIn: SIGN_IN_PATH, error: SIGN_IN_PATH },
    callbacks: {
      async signIn({ account, profile }) {
        return account?.provider === 'google' && Boolean(googleIdentity(profile));
      },
      async jwt({ token, account, profile }) {
        // Only the OAuth callback can establish identity. Ignore session-update input.
        if (account) {
          const identity = account.provider === 'google' ? googleIdentity(profile) : null;
          if (!identity) throw new Error('Verified Google identity required');
          token.weftUser = identity;
        }
        return token;
      },
      async session({ session, token }) {
        // Do not expose provider access tokens or trust the default email as identity.
        return { expires: session.expires, weftUser: token.weftUser };
      },
      async redirect({ url }) {
        return safeAuthRedirect(url);
      },
    },
    logger: {
      // Log only the opaque NextAuth error code; never log provider tokens or request metadata.
      error(code) {
        const safeCode = typeof code === 'string' ? code.replace(/[^A-Za-z0-9_:-]/g, '').slice(0, 60) : 'unknown';
        console.error('Weft authentication failed:', safeCode || 'unknown');
      },
      warn() { console.warn('Weft authentication configuration warning.'); },
      debug() {},
    },
  };
}

/** Reads the verified NextAuth JWT session and validates the stored Google identity shape. */
export async function getAuthenticatedUser(): Promise<WeftUser | null> {
  if (!isAuthConfigured()) return null;
  try {
    const session = await getServerSession(getAuthOptions());
    const user = session?.weftUser;
    if (!user || typeof user.userId !== 'string' || !/^google:[A-Za-z0-9_-]{1,255}$/.test(user.userId) ||
      typeof user.email !== 'string' || !user.email || typeof user.displayName !== 'string' ||
      (user.fullName !== null && typeof user.fullName !== 'string')) return null;
    return user;
  } catch {
    // A broken/expired session must never fall back to caller-supplied identity headers.
    return null;
  }
}

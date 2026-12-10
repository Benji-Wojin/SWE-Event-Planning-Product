/**
 * Account settings page (`/account`).
 *
 * Displays Google identity, sign-out controls, and either:
 * - For the app owner (`isAppOwner`): private links to `/admin/onboarding` and `/admin/tests`.
 * - For all other members: their pseudonymous `actorId` support code for onboarding troubleshooting.
 */
import { requireChatGPTUser } from '@/app/chatgpt-auth';
import { AccountLayout } from '@/components/account-layout';
import { AccountClient } from './account-client';
import { HttpError, isAppOwner, principal } from '@/lib/security';
import Link from 'next/link';
export const dynamic = 'force-dynamic';
export default async function Account() {
  const identity = await requireChatGPTUser('/account');
  const member = await principal().catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 403) return null;
    throw error;
  });
  return (
    <AccountLayout title="Account">
      <AccountClient name={identity.displayName} email={identity.email} />
      {member && (
        <section aria-label="Onboarding" className="mt-5 rounded-xl border bg-card p-5 text-sm">
          {isAppOwner(member) ? (
            <div className="flex flex-wrap gap-4">
              <Link prefetch={false} className="underline" href="/admin/onboarding">Usage analytics</Link>
              <Link prefetch={false} className="underline" href="/admin/tests">Test suite</Link>
            </div>
          ) : (
            <>
              <p className="font-medium">Your Weft account code</p>
              <p className="mt-1 break-all font-mono">{member.actorId}</p>
              <p className="mt-1 text-muted-foreground">Share this code with Weft support if you need help with onboarding.</p>
            </>
          )}
        </section>
      )}
    </AccountLayout>
  );
}

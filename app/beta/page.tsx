import { redirect } from 'next/navigation';
import { getAuthenticatedUser } from '@/auth';
import { accessRestricted, allowedDomains, hasBetaAccess, privateBetaEnabled } from '@/lib/beta-access';
import { PrivateBeta } from '@/components/private-beta';

export const dynamic = 'force-dynamic';
export default async function BetaPage() {
  if (!accessRestricted()) redirect('/');
  const user = await getAuthenticatedUser();
  if (user && await hasBetaAccess(user)) redirect('/');
  const beta = privateBetaEnabled();
  if (!user && !beta) redirect('/');
  return <PrivateBeta signedIn={!!user} email={user?.email} domains={beta ? [] : allowedDomains()} />;
}

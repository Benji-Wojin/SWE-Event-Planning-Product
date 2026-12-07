import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { chatGPTSignInPath } from '@/app/chatgpt-auth';
import { AccountLayout } from '@/components/account-layout';
import { AdminTestDashboard } from '@/components/admin-test-dashboard';
import {
  requireOwnerForTests,
  TEST_SUITE_CATALOG,
  TEST_SUITE_STATS,
} from '@/lib/admin-test-runner';
import { HttpError } from '@/lib/security';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Test suite — Weft',
  robots: { index: false, follow: false },
};

export default async function AdminTestsPage() {
  try {
    await requireOwnerForTests();
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) {
      redirect(chatGPTSignInPath('/admin/tests'));
    }
    if (error instanceof HttpError && error.status === 403) {
      notFound();
    }
    throw error;
  }

  return (
    <AccountLayout title="Test suite">
      <AdminTestDashboard catalog={TEST_SUITE_CATALOG} stats={TEST_SUITE_STATS} />
    </AccountLayout>
  );
}

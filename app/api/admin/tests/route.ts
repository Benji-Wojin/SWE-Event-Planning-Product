import { body, json, safe } from '@/lib/security';
import {
  parseTestCategory,
  requireOwnerForTests,
  runAdminTestSuite,
  TEST_SUITE_CATALOG,
  TEST_SUITE_STATS,
} from '@/lib/admin-test-runner';

export const dynamic = 'force-dynamic';

export async function GET() {
  return safe(async () => {
    await requireOwnerForTests();
    return json({ catalog: TEST_SUITE_CATALOG, stats: TEST_SUITE_STATS });
  });
}

export async function POST(request: Request) {
  return safe(async () => {
    await requireOwnerForTests();
    const input = await body(request, 1024);
    const category = parseTestCategory((input as { category?: unknown }).category);
    return json(await runAdminTestSuite(category));
  });
}

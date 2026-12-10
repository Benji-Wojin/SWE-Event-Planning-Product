/**
 * Core workspace state & mutation API (`/api/workspace?project=<id>`).
 *
 * - `GET`: loads and hydrates the project snapshot + `reminderScope`, re-checking project access.
 * - `POST`: validates CSRF + JSON body via `body()` and commits a CAS workspace command via `mutateWorkspace()`.
 *
 * See: docs/design/workspace-tasks-and-dependencies.md
 */
import { body, json, principal, safe } from '@/lib/security';
import { loadWorkspace, mutateWorkspace, snapshot } from '@/lib/workspace';
import { projectUser, assertProjectAccess } from '@/lib/project-access';
import { notificationScope } from '@/lib/notification-scope';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  return safe(async () => {
    const user = await projectUser(await principal(),request);
    const projectId = user.projectId;
    const { row, store } = await loadWorkspace(user, projectId);
    await assertProjectAccess(user);
    return json({ ...snapshot(store, row.revision, user), projectId, reminderScope: notificationScope(user.userId, projectId) });
  });
}
export async function POST(request: Request) {
  return safe(async () => {
    const user = await projectUser(await principal(),request);
    const projectId = user.projectId;
    return json({ ...await mutateWorkspace(user, await body(request), projectId), projectId, reminderScope: notificationScope(user.userId, projectId) });
  });
}

/**
 * Account profile & notification preference API (`/api/account`).
 *
 * - `GET`: returns signed-in identity summary, organizer status, and `taskAssignmentEmails` preference.
 * - `POST`: CSRF-protected update for `taskAssignmentEmails` persisted in `settings`.
 */
import { getChatGPTUser } from '@/app/chatgpt-auth';
import { body, HttpError, json, organizerAccount, requireBetaAccess, safe } from '@/lib/security';
import {
  readTaskAssignmentEmailPreference,
  writeTaskAssignmentEmailPreference,
} from '@/lib/task-assignment-email';
export const dynamic = 'force-dynamic';
export async function GET() {
  return safe(async () => {
    const identity = await getChatGPTUser();
    if (!identity) throw new HttpError(401, 'Sign in to Weft.');
    await requireBetaAccess(identity);
    let organizer = false;
    try {
      await organizerAccount(); organizer = true;
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 403) throw error;
    }
    const taskAssignmentEmails = await readTaskAssignmentEmailPreference(identity.userId);
    return json({
      name: identity.displayName,
      email: identity.email,
      organizer,
      taskAssignmentEmails,
    });
  });
}
export async function POST(request: Request) {
  return safe(async () => {
    const identity = await getChatGPTUser();
    if (!identity) throw new HttpError(401, 'Sign in to Weft.');
    await requireBetaAccess(identity);
    const input = await body(request, 2048);
    if (
      Object.keys(input).some(key => key !== 'taskAssignmentEmails') ||
      typeof input.taskAssignmentEmails !== 'boolean'
    ) {
      throw new HttpError(400, 'Choose an email notification setting.');
    }
    const taskAssignmentEmails = await writeTaskAssignmentEmailPreference(
      identity.userId,
      input.taskAssignmentEmails,
    );
    return json({ taskAssignmentEmails });
  });
}

'use client';
/* Full navigations keep platform sign-in/out outside client routing. */
/* oxlint-disable next/no-html-link-for-pages */
import { useEffect, useState } from 'react';
import { accountRequest } from '@/lib/account-request';
import { PrivacyLinks } from '@/components/privacy-links';
export function AccountClient({name,email}:{name:string;email:string}) {
  const [account, setAccount] = useState<{
      organizer: boolean;
      taskAssignmentEmails?: boolean;
    } | null>(null),
    [savingPref, setSavingPref] = useState(false),
    [prefNotice, setPrefNotice] = useState(''),
    [error, setError] = useState('');
  useEffect(() => {
    accountRequest<NonNullable<typeof account>>('/api/account')
      .then(setAccount)
      .catch((e) => setError(e.message));
  }, []);
  async function toggleAssignmentEmails(nextValue: boolean) {
    if (savingPref) return;
    setSavingPref(true);
    setPrefNotice('');
    setError('');
    try {
      const updated = await accountRequest<{ taskAssignmentEmails: boolean }>('/api/account', {
        taskAssignmentEmails: nextValue,
      });
      setAccount((prev) => ({
        organizer: prev?.organizer ?? false,
        taskAssignmentEmails: updated.taskAssignmentEmails,
      }));
      setPrefNotice(
        updated.taskAssignmentEmails
          ? 'Task assignment emails are on.'
          : 'Task assignment emails are off.',
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save notification preference.');
    } finally {
      setSavingPref(false);
    }
  }
  return (
    <section className="space-y-5 rounded-xl border bg-card p-5">
      <div>
        <p className="break-words text-lg font-medium">{name}</p>
        <dl className="mt-3 text-sm">
          <dt className="font-medium">Connected Google email</dt>
          <dd className="mt-1 break-all text-muted-foreground">{email}</dd>
        </dl>
      </div>
      <p className="text-sm text-muted-foreground">
        This is the address you use to sign in. Project access is managed by each organizer.
      </p>
      {account && (
        <div className="rounded-lg border border-border/80 bg-secondary/40 p-4 text-sm">
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 accent-primary"
              checked={account.taskAssignmentEmails !== false}
              disabled={savingPref}
              onChange={(event) => toggleAssignmentEmails(event.target.checked)}
            />
            <span>
              <span className="block font-medium">Task assignment emails</span>
              <span className="mt-0.5 block text-muted-foreground">
                Email me when an organizer assigns me a new task in a shared project.
              </span>
            </span>
          </label>
          {prefNotice && (
            <p role="status" className="mt-2 text-xs text-muted-foreground">
              {prefNotice}
            </p>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {account?.organizer && (
        <div><a className="underline" href="/settings">Account settings</a></div>
      )}
      <div>
        <a href="/signout-with-chatgpt?return_to=%2F" className="underline">
          Sign out
        </a>
      </div>
      <PrivacyLinks />
    </section>
  );
}

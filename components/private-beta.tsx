import { ThemeToggle } from './theme-toggle';
import { PrivacyLinks } from './privacy-links';
import { Welcome } from './welcome';

export function PrivateBeta({
  signedIn = false,
  email = '',
  domains = [],
}: {
  signedIn?: boolean;
  email?: string;
  domains?: readonly string[];
}) {
  if (!signedIn) return <Welcome beta />;
  const domainRestricted = domains.length > 0;
  const domainList = domains.map(d => '@' + d).join(', ');
  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center gap-7 px-6 py-10">
      <header className="flex items-center justify-between gap-3">
        <a href="/" className="inline-flex items-center gap-2.5 text-xl font-semibold tracking-tight text-foreground">
          <svg width="20" height="20" viewBox="0 0 28 28" fill="none" aria-hidden="true">
            <rect x="4" y="4" width="7" height="20" rx="3.5" transform="rotate(-10 4 4)" fill="#7AD6A3"/>
            <circle cx="17.5" cy="9.5" r="3.6" fill="#7AD6A3"/>
            <circle cx="19.5" cy="18.5" r="3.8" fill="#F29B7E"/>
          </svg>
          weft
        </a>
        <ThemeToggle />
      </header>
      <section className="rounded-[14px] border border-border bg-card p-1">
        <div className="space-y-5 rounded-[10px] bg-secondary/55 p-7">
          <h1 className="text-3xl font-medium tracking-[-0.035em]">
            {domainRestricted ? 'Access restricted' : 'Private beta'}
          </h1>
          {email && (
            <p className="break-all rounded-md border border-border/80 bg-background/70 px-3 py-2 text-sm">
              Signed in as <span className="font-medium">{email}</span>
            </p>
          )}
          <p className="text-muted-foreground">
            {domainRestricted
              ? `This account does not have access yet. Sign in with a ${domainList} account, or open an invitation from a project organizer.`
              : signedIn
                ? 'This account does not have beta access yet.'
                : 'Weft is currently available to approved testers.'}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            {domainRestricted && (
              <a
                className="inline-flex rounded-lg bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground transition-transform duration-150 active:scale-[0.96] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none motion-reduce:active:scale-100"
                href="/sign-in?switch=1&return_to=%2F"
              >
                Switch Google account
              </a>
            )}
            <a
              className={
                domainRestricted
                  ? 'inline-flex rounded-lg border border-border bg-background px-4 py-2.5 text-sm font-medium text-foreground transition-transform duration-150 active:scale-[0.96] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none motion-reduce:active:scale-100'
                  : 'inline-flex rounded-lg bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground transition-transform duration-150 active:scale-[0.96] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none motion-reduce:active:scale-100'
              }
              href={
                signedIn
                  ? domainRestricted
                    ? '/signout-with-chatgpt?return_to=%2F'
                    : '/signout-with-chatgpt?return_to=%2Fbeta'
                  : '/sign-in?return_to=%2F'
              }
            >
              {signedIn ? (domainRestricted ? 'Sign out' : 'Use another account') : 'Tester sign in'}
            </a>
          </div>
          <p className="text-sm text-muted-foreground">
            {domainRestricted ? 'Need access with another email? Email ' : 'To request access, email '}
            <a
              className="break-all underline underline-offset-4"
              href={
                domainRestricted
                  ? 'mailto:support@weftplan.com?subject=Weft%20access%20request'
                  : 'mailto:support@weftplan.com?subject=Weft%20beta%20access'
              }
            >
              support@weftplan.com
            </a>
            .
          </p>
        </div>
      </section>
      <PrivacyLinks />
    </main>
  );
}

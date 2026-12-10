/**
 * Simplified two-step Creator FTUE card rendered on `/projects` for invited teammates
 * (Entry Point B) who have not yet created their own project.
 *
 * See: docs/ui-ux/interactive-flows-and-ftue.md
 */
import { Button, buttonVariants } from '@/components/ui/button';

const creatorSteps = [
  {
    title: 'Create your own project',
    copy: 'Give your event a name and optional date or location. It stays private and separate from projects you were invited to.',
  },
  {
    title: 'Add tasks & invite your team',
    copy: 'Drop in your first task, then invite teammates from People with the email they sign in with so everyone shares one plan.',
  },
];

export function InvitedCreatorIntro({
  onStart,
  onDismiss,
  guideHref,
  busy = false,
  error = '',
}: {
  onStart: () => void;
  onDismiss?: () => void;
  guideHref?: string;
  busy?: boolean;
  error?: string;
}) {
  return (
    <section
      className="invited-creator-intro"
      aria-labelledby="invited-creator-title"
    >
      <div className="invited-creator-head">
        <div>
          <span className="first-project-kicker">Start your own event</span>
          <h2 id="invited-creator-title">
            Make your own project and invite your team
          </h2>
          <p>
            You already know how Weft works as a teammate. Spin up your own
            workspace in two quick steps—your invited projects stay right below.
          </p>
        </div>
        {onDismiss && (
          <button
            type="button"
            className="invited-creator-dismiss"
            onClick={onDismiss}
          >
            Not now
          </button>
        )}
      </div>
      <ol className="invited-creator-steps">
        {creatorSteps.map((step, index) => (
          <li key={step.title}>
            <span aria-hidden="true">0{index + 1}</span>
            <div>
              <h3>{step.title}</h3>
              <p>{step.copy}</p>
            </div>
          </li>
        ))}
      </ol>
      {error && (
        <p role="alert" className="invited-creator-error">
          {error}
        </p>
      )}
      <div className="invited-creator-actions">
        <Button
          type="button"
          disabled={busy}
          className="h-auto min-h-11 max-w-full whitespace-normal px-5 py-2"
          onClick={onStart}
        >
          {busy ? 'Starting…' : <>Create my own project <span aria-hidden="true">↗</span></>}
        </Button>
        {guideHref && (
          <a
            className={buttonVariants({
              variant: 'outline',
              className: 'h-auto min-h-11 max-w-full whitespace-normal px-4 py-2',
            })}
            href={guideHref}
          >
            See full 5-step guide
          </a>
        )}
        <p className="invited-creator-note">
          Nothing is sent or added by AI automatically.
        </p>
      </div>
    </section>
  );
}

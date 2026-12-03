import { Button, buttonVariants } from '@/components/ui/button';

const firstSteps = [
  {
    title: 'Create your project',
    copy: 'Name your event and set optional dates or location—everything starts private until you invite your team.',
  },
  {
    title: 'Add your first task',
    copy: 'Add tasks, change statuses (To do, In progress, Blocked, Done), set due dates, mark work complete, and link dependencies in Link map.',
  },
  {
    title: 'Explore and invite a teammate',
    copy: 'Track estimates in Budget, keep guest lists and files in Event info, and invite teammates when you’re ready.',
  },
];

export function FirstProjectIntro({ onCreate, guideHref }: { onCreate: () => void; guideHref?: string }) {
  return (
    <section
      className="first-project-intro"
      aria-labelledby="first-project-title"
    >
      <div className="first-project-heading">
        <span className="first-project-kicker">Why teams plan in Weft</span>
        <h2 id="first-project-title">
          Replace scattered chats and spreadsheets with one shared event plan.
        </h2>
        <p>
          Weft keeps tasks, owners, dependencies, your event-day schedule,
          manual budget, and guest details in one workspace—so everyone knows
          what’s next without constant chasing.
        </p>
      </div>
      <ol className="first-project-steps">
        {firstSteps.map((step, index) => (
          <li key={step.title}>
            <span aria-hidden="true">0{index + 1}</span>
            <h3>{step.title}</h3>
            <p>{step.copy}</p>
          </li>
        ))}
      </ol>
      <div className="first-project-action">
        {guideHref && <a className={buttonVariants({className:'h-auto min-h-11 px-5 py-2'})} href={guideHref}>Guide me through my first project</a>}
        <Button
          variant={guideHref ? 'outline' : 'default'}
          className="h-auto min-h-11 max-w-full whitespace-normal px-5 py-2"
          onClick={onCreate}
        >
          Create my first project <span aria-hidden="true">↗</span>
        </Button>
        <p>
          No perfect plan required. Nothing is sent or added by AI
          automatically.
        </p>
      </div>
      <details className="first-project-details">
        <summary>What else can I keep in Weft?</summary>
        <p>
          Preparation deadlines, an event-day timeline, a manually maintained
          guest list, shared files and an optional manual budget. Your team sees
          the shared plan; private booking details stay in their separate
          organizer-only area.
        </p>
      </details>
    </section>
  );
}

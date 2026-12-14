'use client';
import { observeTutorial } from '@/lib/guided-tutorial-client';
import { useEffect, useRef, useState } from 'react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { DatePicker } from '@/components/ui/date-picker';
import { Card, CardContent } from '@/components/ui/card';
import { GuideStage } from '@/components/guide-stage';
import { readReminderPreference, writeReminderPreference } from '@/legacy/notifications.cjs';
import { planTaskHref, workspaceTaskId } from '@/lib/workspace-task-link';
import {
  buildTimeZoneOptions,
  detectLocalTimeZone,
  filterTimeZoneOptions,
  friendlyTimeZoneName,
} from '@/lib/time-zones';

type Details = {
  name: string; date: string; location: string; timeZone: string; guestCount: string;
  dietaryOutstanding: string; cateringDeadline: string; outdoor: boolean; transportNeeded: boolean; membersCanCreateTasks: boolean;
  taskReminders: boolean;
};
const values = (event: any, taskReminders = false): Details => ({
  name: event.name, date: event.date, location: event.location, timeZone: event.timeZone || '',
  guestCount: String(event.guestCount), dietaryOutstanding: String(event.dietaryOutstanding),
  cateringDeadline: event.cateringDeadline, outdoor: Boolean(event.outdoor), transportNeeded: Boolean(event.transportNeeded),
  membersCanCreateTasks: event.membersCanCreateTasks === true,
  taskReminders,
});
async function workspaceRequest(projectId: string, body?: unknown) {
  const response = await fetch('/api/workspace?project=' + encodeURIComponent(projectId), {
    method: body ? 'POST' : 'GET', cache: 'no-store', credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json', 'X-Gather-Request': '1' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const result: any = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(result?.error || 'Could not load the project. Please try again.'), { status: response.status });
  if (!result?.state?.event) throw new Error('Could not load the project. Please try again.');
  return result;
}
function untimedScheduleTask(project: any, hint: string): {title: string} | undefined {
  const id = workspaceTaskId(hint);
  if (!id || project?.identity?.role !== 'admin' || typeof project.identity.actorId !== 'string' ||
    !project.identity.actorId || !Array.isArray(project.state?.tasks)) return;
  return project.state.tasks.find((task: any) => task?.id === id && typeof task.title === 'string' &&
    task.eventActivity === true && !task.archivedAt && !task.schedule &&
    !(task.status === 'done' && (!task.requiresVerification || task.verifiedAt)));
}
export function ProjectSetup({ projectId, guided = false, scheduleTask = '', resumeGuide = false }: {
  projectId?: string; guided?: boolean; scheduleTask?: string; resumeGuide?: boolean;
}) {
  const isNew = projectId === undefined;
  const backUrl = isNew ? '/' : '/project?project=' + encodeURIComponent(projectId);
  const requestId = useRef('');
  const [project, setProject] = useState<any>(null), [form, setForm] = useState<Details | null>(null);
  const [initial, setInitial] = useState(''), [error, setError] = useState('');
  const [conflict, setConflict] = useState(false), [busy, setBusy] = useState(false);
  const [createdId, setCreatedId] = useState('');
  const [reminderNotice, setReminderNotice] = useState('');
  const [zoneSearchOpen, setZoneSearchOpen] = useState(false);
  const [zoneQuery, setZoneQuery] = useState('');
  const createdHeading = useRef<HTMLHeadingElement>(null);
  const timeZoneInput = useRef<HTMLSelectElement>(null);
  const pending = useRef(false), leaving = useRef(false), errorBox = useRef<HTMLParagraphElement>(null);
  const dirty = Boolean(form && JSON.stringify(form) !== initial);
  const activity = isNew ? undefined : untimedScheduleTask(project, scheduleTask);
  const awaitingZone = Boolean(activity && !project?.state?.event.timeZone);
  async function load() {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(''); setReminderNotice('');
    try {
      if (isNew) {
        const next = values({name:'',date:'',location:'',timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,guestCount:0,dietaryOutstanding:0,cateringDeadline:'',outdoor:false,transportNeeded:false});
        setProject({setupRequired:true}); setForm(next); setInitial(JSON.stringify(next)); return;
      }
      const result = await workspaceRequest(projectId!);
      if (result.identity.role !== 'admin') throw new Error('Only the organizer can change project setup.');
      if (scheduleTask && result.projectId !== projectId) throw new Error('Could not confirm which project was loaded. Please try again.');
      const next = values(result.state.event, readReminderPreference(result.reminderScope));
      setProject(result); setForm(next); setInitial(JSON.stringify(next)); setConflict(false);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load the project. Please try again.'); }
    finally { pending.current = false; setBusy(false); }
  }
  useEffect(() => { void load(); }, []);
  const loaded = form !== null;
  useEffect(() => {
    if (guided && loaded) void observeTutorial('setup_viewed').catch(() => {});
  }, [guided, loaded]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { if (!leaving.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => { if (error) errorBox.current?.focus(); }, [error]);
  useEffect(() => { if (createdId) createdHeading.current?.focus(); }, [createdId]);
  useEffect(() => {
    if (awaitingZone && document.activeElement === document.body) timeZoneInput.current?.focus();
  }, [awaitingZone]);
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form || !project || pending.current) return;
    const changingScheduleZone = Boolean(project.state?.tasks.some((task: any) => !task.archivedAt && task.schedule) && form.timeZone !== project.state.event.timeZone);
    if (changingScheduleZone && !window.confirm('Change the event time zone? Existing activity dates and clock times will stay the same in the new zone.')) return;
    pending.current = true; setBusy(true); setError(''); setReminderNotice(''); setConflict(false);
    try {
      let destination = backUrl;
      const { taskReminders, ...eventDetails } = form;
      const details = { ...eventDetails,
        guestCount: Number(form.guestCount || 0), dietaryOutstanding: Number(form.dietaryOutstanding || 0),
        ...(changingScheduleZone ? {confirmScheduleTimeZone:true} : {}),
      };
      if (isNew) {
        requestId.current ||= crypto.randomUUID();
        const response = await fetch('/api/projects', {method:'POST', credentials:'same-origin',headers:{'Content-Type':'application/json','X-Gather-Request':'1'},body:JSON.stringify({requestId:requestId.current,event:details,...(guided ? { guidedTutorial: true } : {})})});
        const result: any = await response.json();
        if (!response.ok) throw new Error(result.error || 'Could not create the project. Your details are still here.');
        if (typeof result.id !== 'string' || !result.id) throw new Error('Could not confirm the new project. Retry to check the same save.');
        if (taskReminders && !writeReminderPreference(result.reminderScope, true))
          setReminderNotice('Project created. This browser did not save your reminder preference.');
        leaving.current = true;
        setInitial(JSON.stringify(form));
        setCreatedId(result.id);
        return;
      } else {
        const { taskReminders: originalReminders, ...originalEventDetails }: Details = JSON.parse(initial);
        const changedReminders = taskReminders !== originalReminders;
        const onlyReminderChange = changedReminders && !project.setupRequired &&
          JSON.stringify(eventDetails) === JSON.stringify(originalEventDetails);
        const updated = onlyReminderChange ? project : await workspaceRequest(projectId!, { method:'completeSetup', args:[details], revision:project.revision });
        if (activity) {
          if (updated.projectId !== projectId || updated.identity?.role !== 'admin' || updated.identity.actorId !== project.identity.actorId ||
            !details.timeZone || updated.state.event.timeZone !== details.timeZone ||
            (!onlyReminderChange && (!Number.isSafeInteger(project.revision) || !Number.isSafeInteger(updated.revision) || updated.revision <= project.revision)))
            throw new Error('Could not confirm the event time zone. Your edits are still here.');
          if (untimedScheduleTask(updated, scheduleTask))
            destination = planTaskHref(new URLSearchParams({ project: projectId! }), scheduleTask, resumeGuide, 'schedule', true) || backUrl;
        }
        if (changedReminders && !writeReminderPreference(updated.reminderScope, taskReminders)) {
          setProject(updated);
          setInitial(JSON.stringify({ ...form, taskReminders: readReminderPreference(updated.reminderScope) }));
          setReminderNotice((onlyReminderChange ? '' : 'Project settings saved. ') + 'This browser did not save your reminder preference.');
          pending.current = false; setBusy(false);
          return;
        }
      }
      leaving.current = true;
      window.location.assign(destination);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save. Your details are still here.');
      setConflict((e as { status?: number }).status === 409);
      pending.current = false; setBusy(false);
    }
  }
  const update = <K extends keyof Details>(key: K, value: Details[K]) => setForm(current => current ? { ...current, [key]: value } : current);
  const errorMessage = error && <p ref={errorBox} tabIndex={-1} role="alert" className="mb-4 rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">{error}</p>;
  if (createdId) {
    const query = '?project=' + encodeURIComponent(createdId);
    return <Card><CardContent className="space-y-4 px-5 sm:px-7">
      {guided ? <GuideStage step={2} /> : <p className="text-sm font-medium text-primary">Project created · Next step</p>}
      <h2 ref={createdHeading} tabIndex={-1} className="text-2xl font-semibold">{guided ? 'Add your first task' : 'Bring someone into the plan'}</h2>
      <p className="text-muted-foreground">{guided ? 'Your project is ready. Add one real thing that needs doing to start your shared plan.' : `Invite a teammate to ${form?.name.trim()}. Once they have access to Weft, they can join and help you keep track of what needs doing.`}</p>
      {(reminderNotice || form?.taskReminders) && <p role="status" className="text-sm text-muted-foreground">{reminderNotice || 'Task reminders are on for this browser. Find them under Notifications in your project.'}</p>}
      <div className="weft-guide-actions">
        {guided ? <a className={buttonVariants()} href={'/project' + query + '&guide=1'}>Continue to your project</a> : <a className={buttonVariants()} href={'/team' + query + '&start=1'}>Invite a teammate</a>}
        <a className={buttonVariants({ variant: 'outline' })} href={'/project' + query}>{guided ? 'Finish later' : 'Open project'}</a>
        {!guided && <a className={buttonVariants({ variant: 'ghost' })} href={'/plan' + query}>Explore starter plans</a>}
      </div>
      <p className="text-sm text-muted-foreground">{guided ? 'You can also come back and resume from Getting started.' : 'Working solo? You can invite people later from your project.'}</p>
    </CardContent></Card>;
  }
  if (!form || !project) return <section aria-busy={busy}>
    {errorMessage || <p role="status" className="text-muted-foreground">Loading project…</p>}
    {error && <Button onClick={load} disabled={busy} variant="outline">Try again</Button>}
    <a href="/" className="mt-6 block text-sm text-primary underline">All projects</a>
  </section>;
  const textField = (name: 'name' | 'date' | 'location' | 'guestCount' | 'dietaryOutstanding' | 'cateringDeadline', label: string, type = 'text', maxLength?: number) => <div className="space-y-2">
    <Label htmlFor={'setup-' + name}>{label}</Label>
    {type === 'date' ? (
      <DatePicker
        id={'setup-' + name}
        name={name}
        value={form[name]}
        onChange={value => update(name, value)}
        placeholder={name === 'date' ? 'Pick an event date' : 'Pick a cutoff date'}
        disabled={busy}
      />
    ) : (
      <Input id={'setup-' + name} name={name} type={type} value={form[name]} onChange={e => update(name, e.target.value)}
        required={name === 'name'} maxLength={maxLength} min={type === 'number' ? 0 : undefined} max={type === 'number' ? 100000 : undefined}
        placeholder={guided && name === 'name' ? 'e.g. Spring dance or team off-site' : undefined}
        step={type === 'number' ? 1 : undefined} className="h-11 text-base md:text-base" />
    )}
  </div>;
  const eventOptions = <>
    <div className="grid gap-6 sm:grid-cols-2">
      {textField('date', 'Event date (optional)', 'date')}
      {textField('guestCount', 'Expected guests', 'number')}
    </div>
    {textField('location', 'Location (optional)', 'text', 240)}
    <div className="space-y-5 border-t pt-6">
      <div className="flex items-center justify-between gap-4"><Label htmlFor="setup-outdoor">Outdoor event</Label><Switch id="setup-outdoor" checked={form.outdoor} onCheckedChange={checked => update('outdoor', checked)} /></div>
      <div className="flex items-center justify-between gap-4"><Label htmlFor="setup-transportNeeded">Organized transport needed</Label><Switch id="setup-transportNeeded" checked={form.transportNeeded} onCheckedChange={checked => update('transportNeeded', checked)} /></div>
    </div>
  </>;
  const localZone = detectLocalTimeZone();
  const timeZoneReference = /^\d{4}-\d{2}-\d{2}$/.test(form.date) ? new Date(form.date + 'T12:00:00Z') : new Date();
  const timeZoneOptions = buildTimeZoneOptions(form.timeZone, timeZoneReference);
  const matchingZones = zoneQuery.trim() ? filterTimeZoneOptions(timeZoneOptions, zoneQuery).slice(0, 8) : [];
  const groupedZones = (['US & Canada', 'International', 'All time zones'] as const).map(group => ({
    group,
    items: timeZoneOptions.filter(option => option.group === group),
  })).filter(section => section.items.length > 0);
  return <>
    <form onSubmit={save} aria-busy={busy}>
      {errorMessage}
      {reminderNotice && <p role="status" className="mb-4 rounded-lg border p-4 text-sm">{reminderNotice}</p>}
      {conflict && <Button type="button" variant="outline" className="mb-5 h-auto min-h-10 whitespace-normal" disabled={busy} onClick={() => {
        if (!dirty || window.confirm('Discard these unsaved details and load the current project setup?')) void load();
      }}>Reload saved details</Button>}
      <Card className="py-6 sm:py-7"><CardContent className="px-5 sm:px-7">
        {guided && <div className="mb-6"><GuideStage step={1} /><h2 className="mb-2 text-2xl font-semibold">Give your event a home</h2><p className="text-sm text-muted-foreground">Start with a name and confirm your time zone. You can fill in the date, location, and other details later.</p></div>}
        {activity && <p id="setup-schedule-return" className="mb-6 wrap-anywhere rounded-lg border bg-muted/35 p-4 text-sm">
          {awaitingZone ? 'Set the event time zone to continue scheduling ' : 'After saving settings, return to '}<strong>{activity.title}</strong>. Saving here won’t set a start time.
        </p>}
        <fieldset disabled={busy} className="space-y-6">
          <legend className="sr-only">Event details</legend>
          {textField('name', 'Event name', 'text', 160)}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="setup-timeZone">Event time zone</Label>
              {localZone && form.timeZone !== localZone && (
                <button
                  type="button"
                  onClick={() => { update('timeZone', localZone); setZoneQuery(''); setZoneSearchOpen(false); }}
                  className="text-xs font-medium text-primary underline underline-offset-4 hover:opacity-80"
                >
                  Use my time zone ({friendlyTimeZoneName(localZone)})
                </button>
              )}
            </div>
            <select
              ref={timeZoneInput}
              id="setup-timeZone"
              name="timeZone"
              required
              aria-describedby={activity ? 'setup-time-zone-help setup-schedule-return' : 'setup-time-zone-help'}
              value={form.timeZone}
              onChange={e => update('timeZone', e.target.value)}
              className="flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {!form.timeZone && <option value="" disabled>Choose a time zone…</option>}
              {groupedZones.map(section => (
                <optgroup key={section.group} label={section.group}>
                  {section.items.map(option => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            <div className="space-y-2 pt-0.5">
              <button
                type="button"
                aria-expanded={zoneSearchOpen}
                onClick={() => { setZoneSearchOpen(open => !open); setZoneQuery(''); }}
                className="text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                {zoneSearchOpen ? 'Hide city search' : 'Search by city or abbreviation (e.g. PST, EST, London)'}
              </button>
              {zoneSearchOpen && (
                <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
                  <Input
                    type="search"
                    value={zoneQuery}
                    onChange={e => setZoneQuery(e.target.value)}
                    placeholder="Type a city, country, or code (e.g. San Francisco, EST, Tokyo)…"
                    aria-label="Search time zones"
                    className="h-10 bg-background text-sm"
                  />
                  {zoneQuery.trim() && (
                    matchingZones.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5" role="list" aria-label="Matching time zones">
                        {matchingZones.map(option => (
                          <button
                            key={option.value}
                            type="button"
                            onClick={() => { update('timeZone', option.value); setZoneQuery(''); setZoneSearchOpen(false); }}
                            className={`rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors ${
                              form.timeZone === option.value
                                ? 'border-primary bg-primary text-primary-foreground'
                                : 'border-border bg-background text-foreground hover:bg-accent'
                            }`}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">No matching time zones. Try a nearby major city or UTC offset.</p>
                    )
                  )}
                </div>
              )}
            </div>
            <p id="setup-time-zone-help" className="text-sm text-muted-foreground">Schedule times use this zone for everyone. Changing the event date does not move scheduled activities.</p>
          </div>
          {guided ? <details className="border-t pt-4"><summary className="cursor-pointer py-2 text-sm font-medium">Add optional event details</summary><div className="mt-4 space-y-5">{eventOptions}</div></details> : eventOptions}
          <details className="border-t pt-6" open={!isNew || undefined}>
            <summary className="cursor-pointer text-sm font-medium">More event and team settings</summary>
            <div className="mt-5 space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-2">
                <Label htmlFor="setup-membersCanCreateTasks">Let teammates create tasks</Label>
                <p id="task-creation-help" className="text-sm text-muted-foreground">Invited project members can add tasks for themselves or leave them unassigned. Only you can assign other people, change project settings or add AI-generated plans. Off by default.</p>
              </div>
              <Switch id="setup-membersCanCreateTasks" aria-describedby="task-creation-help" checked={form.membersCanCreateTasks} onCheckedChange={checked => update('membersCanCreateTasks', checked)} />
            </div>
            <div className="grid gap-6 sm:grid-cols-2">
              {textField('dietaryOutstanding', 'Dietary responses outstanding', 'number')}
              {textField('cateringDeadline', 'Catering cutoff', 'date')}
            </div>
            </div>
          </details>
          <div className="flex items-start justify-between gap-4 rounded-lg border bg-muted/35 p-4">
            <div className="space-y-2">
              <Label htmlFor="setup-taskReminders">In-app task reminders <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <p id="setup-reminders-help" className="text-sm text-muted-foreground">See returned completion reports, schedule changes, linked results to review, and due tasks in Notifications. Only for you, on this browser. No email or push.</p>
            </div>
            <Switch id="setup-taskReminders" aria-describedby="setup-reminders-help" checked={form.taskReminders} onCheckedChange={checked => update('taskReminders', checked)} />
          </div>
          <div className="border-t pt-5">
            <p className="mb-5 text-sm text-muted-foreground">{guided ? 'Up next: add one real task to your project. Nothing is sent to anyone.' : isNew ? 'Next: invite a teammate, or open your project and add the first task.' : 'Changes only this project’s settings.'}</p>
            <Button type="submit" disabled={busy || !form.name.trim()} className="h-auto min-h-11 w-full whitespace-normal px-5 py-2 sm:w-auto">{busy ? 'Saving…' : isNew ? 'Create project' : activity ? 'Save & return to activity' : 'Save & open project'}</Button>
          </div>
        </fieldset>
      </CardContent></Card>
    </form>
    <p className="mt-5 text-sm text-muted-foreground">Manage team invitations in People.</p>
    <nav aria-label="Setup navigation" className="mt-5 flex flex-wrap gap-x-6 gap-y-3 text-sm text-primary underline">
      <a href={backUrl}>{isNew ? 'Cancel' : 'Back to project'}</a>
    </nav>
  </>;
}

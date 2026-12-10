'use client';
/**
 * Client container for the `/projects` hub.
 *
 * Fetches owned & invited projects from `GET /api/projects`, tracks pending invitations,
 * resumes an incomplete Entry Point A Guided Tutorial (`resumeGuide`), and presents the
 * simplified Entry Point B Creator FTUE (`InvitedCreatorIntro`) on an invited teammate's
 * first visit to All Projects (with per-account hashed localStorage dismissal).
 *
 * See: docs/ui-ux/interactive-flows-and-ftue.md
 */
import { useEffect, useRef, useState } from 'react';
import { ProjectsHome, type GatherProject } from '@/components/projects/ProjectsHome';
import type { TutorialResume } from '@/lib/guided-tutorial';
import { observeTutorial } from '@/lib/guided-tutorial-client';

type ProjectsResponse = {
  projects: (Omit<GatherProject, 'eventDate'> & { date?: string })[];
  canCreateProjects?: boolean;
  canUseDemo?: boolean;
  resumeGuide?: TutorialResume | null;
  invitedCreatorFtue?: boolean;
  invitedCreatorFtueScope?: string;
  error?: string;
};

const INVITED_FTUE_PREFIX = 'weft-invited-creator-ftue-v1:';

function readDismissed(scope: string): boolean {
  if (!scope || !/^[a-f0-9]{64}$/.test(scope)) return false;
  try {
    return window.localStorage.getItem(INVITED_FTUE_PREFIX + scope) === 'dismissed';
  } catch {
    return false;
  }
}

export function ProjectsClient() {
  const [projects, setProjects] = useState<GatherProject[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState('');
  const generation = useRef(0);
  const startingCreatorGuide = useRef(false);
  const dismissedInSession = useRef(false);
  const [canCreate, setCanCreate] = useState(false);
  const [canUseDemo, setCanUseDemo] = useState(false);
  const [resumeGuide, setResumeGuide] = useState<TutorialResume | null>(null);
  const [invitedFtueEligible, setInvitedFtueEligible] = useState(false);
  const [invitedFtueScope, setInvitedFtueScope] = useState('');
  const [invitedFtueDismissed, setInvitedFtueDismissed] = useState(false);
  const [creatorGuideBusy, setCreatorGuideBusy] = useState(false);
  const [creatorGuideError, setCreatorGuideError] = useState('');

  async function load(background = false) {
    const ticket = ++generation.current;
    if (!background) { setLoading(true); setError(''); }
    try {
      const response = await fetch('/api/projects', { credentials: 'same-origin', cache: 'no-store' });
      const data: ProjectsResponse = await response.json();
      if (!response.ok) throw new Error(data.error || 'Please try again.');
      if (generation.current === ticket) {
        setError('');
        setProjects(data.projects.map(({ date, ...project }) => ({ ...project, eventDate: date })));
        setCanCreate(data.canCreateProjects === true);
        setCanUseDemo(data.canUseDemo === true);
        setResumeGuide(data.resumeGuide ?? null);
        const scope = typeof data.invitedCreatorFtueScope === 'string' ? data.invitedCreatorFtueScope : '';
        const eligible = data.invitedCreatorFtue === true;
        setInvitedFtueEligible(eligible);
        setInvitedFtueScope(scope);
        setInvitedFtueDismissed(eligible ? (dismissedInSession.current || readDismissed(scope)) : false);
      }
    } catch (error) { if (generation.current === ticket) setError(error instanceof Error ? error.message : 'Please try again.'); }
    finally { if (generation.current === ticket) setLoading(false); }
  }

  function dismissInvitedCreatorFtue() {
    dismissedInSession.current = true;
    setInvitedFtueDismissed(true);
    if (invitedFtueScope && /^[a-f0-9]{64}$/.test(invitedFtueScope)) {
      try { window.localStorage.setItem(INVITED_FTUE_PREFIX + invitedFtueScope, 'dismissed'); } catch {}
    }
  }

  async function startInvitedCreatorFtue() {
    if (startingCreatorGuide.current) return;
    startingCreatorGuide.current = true;
    setCreatorGuideBusy(true);
    setCreatorGuideError('');
    try {
      const started = await observeTutorial('started');
      if (started.projectId) {
        window.location.assign('/project?project=' + encodeURIComponent(started.projectId) + '&guide=1');
        return;
      }
      const updated = await observeTutorial('create_project_clicked');
      if (updated.projectId) {
        window.location.assign('/project?project=' + encodeURIComponent(updated.projectId) + '&guide=1');
      } else {
        window.location.assign('/setup?guide=1');
      }
    } catch {
      setCreatorGuideError('We couldn’t start the walkthrough right now. You can still create a project with New project above.');
      startingCreatorGuide.current = false;
      setCreatorGuideBusy(false);
    }
  }

  useEffect(() => {
    void load();
    const refresh = () => {
      if (document.hidden) return;
      startingCreatorGuide.current = false;
      setCreatorGuideBusy(false);
      void load(true);
    };
    window.addEventListener('pageshow', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      generation.current++;
      window.removeEventListener('pageshow', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  return (
    <ProjectsHome
      projects={projects}
      canCreate={canCreate}
      canUseDemo={canUseDemo}
      isLoading={loading}
      error={error}
      onRetry={() => void load()}
      guideHref="/guide"
      resumeGuide={resumeGuide}
      showInvitedCreatorFtue={invitedFtueEligible && !invitedFtueDismissed}
      onStartInvitedCreatorFtue={() => void startInvitedCreatorFtue()}
      onDismissInvitedCreatorFtue={dismissInvitedCreatorFtue}
      invitedCreatorFtueBusy={creatorGuideBusy}
      invitedCreatorFtueError={creatorGuideError}
      onCreate={() => window.location.assign('/setup')}
      onOpen={project => window.location.assign('/project?project=' + encodeURIComponent(project.id))}
    />
  );
}

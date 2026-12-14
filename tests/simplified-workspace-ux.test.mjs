import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import vm from 'node:vm';
import '../legacy/calendar.js';
import '../legacy/priorities.js';
import '../legacy/recovery-ui.js';

const app = readFileSync('legacy/app.js', 'utf8');
const preparedApp = readFileSync('public/gather-assets/app.js', 'utf8');
const legacyHtml = readFileSync('legacy/index.html', 'utf8');
const preparedHtml = readFileSync('public/workspace.html', 'utf8');
const tutorialSource = readFileSync('lib/guided-tutorial.ts', 'utf8');

const esc = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

let GuideClient, FirstProjectIntro, ProjectsHome, InvitedCreatorIntro;
before(async () => {
  const directory = mkdtempSync(join(process.cwd(), 'work/simplified-ux-test-'));
  await build({
    stdin: {
      contents: "export {GuideClient} from './app/guide/guide-client';export {FirstProjectIntro} from './components/projects/FirstProjectIntro';export {ProjectsHome} from './components/projects/ProjectsHome';export {InvitedCreatorIntro} from './components/projects/InvitedCreatorIntro';",
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    outfile: join(directory, 'ui.mjs'),
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    packages: 'external',
    loader: { '.css': 'empty' },
  });
  ({ GuideClient, FirstProjectIntro, ProjectsHome, InvitedCreatorIntro } = await import(pathToFileURL(join(directory, 'ui.mjs'))));
});

test('sidebar collapses to 6 primary views plus a More tools disclosure with All projects and Project settings in prepared HTML', () => {
  for (const html of [legacyHtml, preparedHtml]) {
    const primaryMatch = html.match(/<nav class="nav-list nav-primary" id="mainNav"[^>]*>([\s\S]*?)<\/nav>/);
    assert.ok(primaryMatch, 'Expected primary nav #mainNav');
    const primaryViews = [...primaryMatch[1].matchAll(/data-view="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(primaryViews, ['overview', 'tasks', 'timeline', 'info', 'budget', 'team']);

    const moreMatch = html.match(/<details class="nav-more" id="navMore">([\s\S]*?)<\/details>/);
    assert.ok(moreMatch, 'Expected secondary disclosure #navMore');
    assert.match(moreMatch[1], /<summary>More tools<\/summary>/);
    const secondaryViews = [...moreMatch[1].matchAll(/data-view="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(secondaryViews, ['updates', 'details', 'memory', 'inbox']);
    assert.doesNotMatch(moreMatch[1], /data-action="thought-partner"/);
  }
  assert.match(preparedHtml, /<div class="sidebar-header">[\s\S]*?<a class="sidebar-all-projects" href="\/" target="_top">All projects<\/a>/);
  assert.match(preparedHtml, /<details class="nav-more" id="navMore">[\s\S]*?<a class="nav-item project-setup-link" href="\/setup" target="_top">/);
  assert.match(preparedHtml, /<div class="sidebar-footer">[\s\S]*?id="notificationButton"[\s\S]*?href="\/feedback"[\s\S]*?data-theme-toggle[\s\S]*?id="profile"/);
  assert.doesNotMatch(preparedHtml, /4-person demo|href="\/demo"/);
  assert.match(app, /const navMore=\$\('#navMore'\);\s*if\(navMore&&\['updates','details','memory','inbox'\]\.includes\(ui\.view\)\)navMore\.open=true;/);
});

test('inline status dropdown respects organizer, archive, access-lost, verification, and prerequisite gates', () => {
  const markup = app.slice(app.indexOf('  const completionNeedsReview'), app.indexOf('  const empty ='));
  const person = app.slice(app.indexOf('  const person ='), app.indexOf('  const statusBadge'));
  const renderRow = ({ organizer = true, accessLost = false, blocked = false, task = {} } = {}) => {
    const current = { id: 't1', title: 'Book <hall>', category: 'Venue', owner: 'p1', status: 'todo', ...task };
    const ctx = vm.createContext({
      guideTaskId: '', ui: { tab: 'all', actor: 'org' }, current, h: esc,
      isOrganizer: () => organizer,
      dependencyInfo: () => ({ open: blocked ? [{}] : [] }),
      latestUpdateRecord: () => ({ text: '' }),
      updateAttribution: () => '',
      due: () => 'Nov 18', timeLabel: () => 'Nov 20', completionText: () => 'Done', commitment: () => '',
      statusBadge: s => `<span class="status-badge status-${s}">${s}</span>`,
      icon: name => `<svg data-icon="${name}"></svg>`,
      member: () => ({ name: 'Alex' }), avatar: () => '<span>AL</span>',
      store: { getState: () => ({ tasks: [current] }) },
      window: accessLost ? { GatherAccessLost: true } : {},
    });
    vm.runInContext(person + markup, ctx);
    return vm.runInContext('taskRow(current)', ctx);
  };

  // Ordinary active task for organizer -> inline select with all 4 statuses
  const orgRow = renderRow();
  assert.match(orgRow, /<select class="status-select status-todo" data-inline-status="t1" data-prev-status="todo" aria-label="Status for Book &lt;hall&gt;">/);
  assert.match(orgRow, /<option value="done">Done<\/option>/);

  // Verification-required or open prerequisite task -> Done omitted from inline select
  for (const opts of [{ blocked: true }, { task: { requiresVerification: true } }]) {
    const gated = renderRow(opts);
    assert.match(gated, /data-inline-status="t1"/);
    assert.doesNotMatch(gated, /<option value="done"/);
  }

  // Non-organizer, archived, access-lost, awaiting-verification -> static badge, never <select>
  for (const opts of [
    { organizer: false },
    { accessLost: true },
    { task: { archivedAt: '2026-11-01T00:00:00Z' } },
    { task: { requiresVerification: true, reportedAt: '2026-11-01T00:00:00Z' } },
  ]) {
    assert.doesNotMatch(renderRow(opts), /data-inline-status/);
  }
});

test('inline status change handler never bypasses verification/prerequisites, rolls back on pendingSave/failure, and restores focus', () => {
  const pendingLine = app.split('\n').find(l => l.includes('if(ui.pendingSave){if(el.matches'));
  assert.ok(pendingLine, 'Expected pendingSave revert guard for [data-inline-status]');
  const start = app.indexOf("    if(el.matches('[data-inline-status]')){");
  const end = app.indexOf("    if(el.id==='ownerFilter')", start);
  assert.ok(start > 0 && end > start);
  const block = pendingLine + '\n' + app.slice(start, end);

  const runChange = ({ nextStatus, prevStatus = 'todo', organizer = true, needsReview = false, pendingSave = false, taskPatch = {}, updateThrows = null } = {}) => {
    const calls = [];
    const task = { id: 't1', status: prevStatus, ...taskPatch };
    const el = {
      value: nextStatus,
      dataset: { inlineStatus: 't1', prevStatus },
      matches: s => s === '[data-inline-status]',
    };
    const body = {};
    const rerenderedSelect = { dataset: { inlineStatus: 't1' }, focus: () => calls.push('focus:t1') };
    const ctx = vm.createContext({
      el,
      document: { body, activeElement: body },
      $: () => null,
      $$: selector => (selector === '#taskRows [data-inline-status]' ? [rerenderedSelect] : []),
      ui: { actor: 'org', pendingSave },
      window: { GatherCompletionUI: { celebrate: () => calls.push('celebrate') } },
      isOrganizer: () => organizer,
      taskListStatus: t => (t.requiresVerification && t.reportedAt && !t.verifiedAt ? 'awaiting-verification' : t.status),
      completionNeedsReview: () => needsReview,
      saveLock: () => () => calls.push('release'),
      store: {
        getState: () => ({ tasks: [task] }),
        updateTask: (id, patch, actor) => {
          if (updateThrows) throw updateThrows;
          calls.push(['update', id, patch.status, actor]);
          task.status = patch.status;
        },
      },
      taskDialog: id => calls.push(['dialog', id]),
      render: () => calls.push('render'),
      toast: msg => calls.push(['toast', msg]),
      showPendingUpdate: () => calls.push('conflict'),
    });
    vm.runInContext(`(function(){${block}})()`, ctx);
    return { calls, value: el.value };
  };

  // Concurrent save in flight reverts the select cleanly instead of leaving it visibly dirty
  const busy = runChange({ nextStatus: 'progress', pendingSave: true });
  assert.equal(busy.value, 'todo');
  assert.deepEqual(busy.calls, []);

  // Defense-in-depth: selecting Done on verification/prereq-gated task never updates, reverts select, opens dialog
  const blocked = runChange({ nextStatus: 'done', needsReview: true });
  assert.equal(blocked.value, 'todo');
  assert.deepEqual(blocked.calls, [['dialog', 't1']]);

  // Non-organizer cannot mutate
  const nonOrg = runChange({ nextStatus: 'progress', organizer: false });
  assert.equal(nonOrg.value, 'todo');
  assert.deepEqual(nonOrg.calls, []);

  // Organizer changing todo -> progress updates, renders, restores keyboard focus, toasts, releases lock
  const ok = runChange({ nextStatus: 'progress' });
  assert.deepEqual(ok.calls, [['update', 't1', 'progress', 'org'], 'render', 'focus:t1', ['toast', 'Status updated.'], 'release']);

  // Organizer reopening done -> todo preserves reopen toast and restores focus
  const reopened = runChange({ prevStatus: 'done', nextStatus: 'todo' });
  assert.deepEqual(reopened.calls, [['update', 't1', 'todo', 'org'], 'render', 'focus:t1', ['toast', 'Task reopened. Its history is preserved.'], 'release']);

  // 409 conflict rolls back select value and triggers pending update notice
  const conflict = runChange({ nextStatus: 'blocked', updateThrows: Object.assign(new Error('Stale'), { status: 409 }) });
  assert.equal(conflict.value, 'todo');
  assert.deepEqual(conflict.calls, ['conflict', ['toast', 'Stale'], 'release']);

  // Prepared bundle must await both store.addTask (quick add) and store.updateTask (inline status)
  assert.match(preparedApp, /if\(form\.id==='overviewQuickTaskForm'\|\|form\.id==='tasksQuickTaskForm'\)[\s\S]*?await store\.addTask\(/);
  assert.match(preparedApp, /if\(el\.matches\('\[data-inline-status\]'\)\)[\s\S]*?await store\.updateTask\(/);
});

test('quickAddBar renders only for permitted planners and hides on access loss', () => {
  const line = app.split('\n').find(l => l.includes('const quickAddBar ='));
  assert.ok(line, 'Expected quickAddBar definition');
  const run = (canCreate, accessLost) => {
    const ctx = vm.createContext({
      canCreateTasks: () => canCreate,
      window: accessLost ? { GatherAccessLost: true } : {},
      h: esc,
      icon: () => '<svg></svg>',
    });
    vm.runInContext(line, ctx);
    return vm.runInContext("quickAddBar('overviewQuickTaskForm')", ctx);
  };
  assert.match(run(true, false), /<form class="quick-add-form" id="overviewQuickTaskForm" data-quick-add>/);
  assert.equal(run(false, false), '');
  assert.equal(run(true, true), '');
});

test('Overview hides empty Email briefing and deduplicates only visibly listed personal tasks without hiding closed disclosures, handoffs, or organizer reviews', () => {
  const overviewFn = app.slice(app.indexOf('  function overview(s,showGuideTask=false) {'), app.indexOf('  function filteredTasks(s) {'));
  const renderOverview = ({ emails = [], tasks = [], needs = tasks, organizer = true }) => {
    const state = {
      event: { name: 'Fictional Gala', date: '2099-11-20', location: 'Main Hall', timeZone: 'UTC', setupCompletedAt: '2026-11-01T00:00:00Z' },
      tasks,
      members: [{ id: 'org', name: 'Alex', role: 'Organizer', active: true }, { id: 'maya', name: 'Maya', role: 'Teammate', active: true }],
      activity: [],
      messages: emails,
    };
    const realRecovery = globalThis.GatherRecoveryUI.create({
      store: { getState: () => state },
      ui: { actor: 'org' },
      h: esc,
      options: () => '',
      dayLabel: esc,
      member: id => state.members.find(m => m.id === id) || { name: 'Unassigned' },
    });
    const ctx = vm.createContext({
      state,
      ui: { actor: 'org', organizerReviewsExpanded: false },
      window: {},
      h: esc,
      icon: name => `<svg data-icon="${name}"></svg>`,
      addButton: () => '<button>Add task</button>',
      quickAddBar: id => `<form id="${id}"></form>`,
      pageHeading: () => '<header></header>',
      dateKey: () => '2099-11-10',
      completed: () => [],
      pending: () => emails,
      dayLabel: d => d,
      timeLabel: d => d || '',
      completionText: () => '',
      avatar: () => '',
      empty: t => `<div class="empty-state">${t}</div>`,
      isOrganizer: () => organizer,
      canCreateTasks: () => true,
      taskListStatus: t => (t.requiresVerification && t.reportedAt && !t.verifiedAt ? 'awaiting-verification' : t.status),
      attention: () => needs,
      attentionRoster: () => new Set(['org', 'maya']),
      attentionOwnerAction: t => (!t.owner ? 'Assign owner' : ''),
      attentionItemMarkup: t => `<article data-attention-id="${esc(t.id)}">${esc(t.title)}</article>`,
      activityItem: () => '',
      insightMarkup: () => '',
      linkedResultsPanel: () => '',
      guideTaskPanel: () => '',
      currentGuideTask: () => null,
      guideTaskNeedsReveal: false,
      store: { getSuggestions: () => [] },
      GatherPriorities: globalThis.GatherPriorities,
      GatherInbox: {
        conversations: () => emails.map(e => ({ title: e.subject, pending: [e] })),
        briefing: g => ({ message: g.pending[0], summary: g.pending[0].summary }),
      },
      GatherPlanningUI: { emptyPlanMarkup: () => '' },
      recovery: {
        organizerReviewPanel: () => '',
        nextUpPanel: (s, opts) => realRecovery.nextUpPanel(s, opts),
      },
    });
    vm.runInContext(overviewFn, ctx);
    return vm.runInContext('overview(state)', ctx);
  };

  // Real GatherRecoveryUI scenarios:
  // 1) 't&1' is committed (visibly listed in Your next steps) -> deduplicated even with HTML-escaped ID
  // 2) 't2' is owned & overdue but uncommitted -> lands in CLOSED Suggested next tasks -> MUST stay in Needs attention!
  // 3) 't3' was handed off to Maya via resolved request -> lands in Tasks handed off -> MUST stay in Needs attention!
  // 4) 't4' is owned by organizer and awaiting verification -> MUST stay in Needs attention for organizer review!
  const tasks = [
    { id: 't&1', title: 'Confirm venue', status: 'progress', owner: 'org', acceptedAt: '2026-11-01T00:00:00Z', nextUpAt: '2026-11-01T00:00:00Z', dueDate: '2020-01-01', dependencies: [] },
    { id: 't2', title: 'Hidden suggested task', status: 'todo', owner: 'org', dueDate: '2020-01-01', dependencies: [] },
    { id: 't3', title: 'Handed off task', status: 'blocked', owner: 'maya', dueDate: '2020-01-01', dependencies: [], recoveryRequests: [{ id: 'r1', kind: 'help', status: 'resolved', decision: 'reassigned', createdBy: 'org', resolvedAt: '2026-11-02T00:00:00Z', decisionNote: 'Moved to Maya' }] },
    { id: 't4', title: 'Verify caterer', status: 'progress', owner: 'org', requiresVerification: true, reportedAt: '2026-11-02T00:00:00Z', reportedBy: 'Alex', dependencies: [] },
  ];
  const deduped = renderOverview({ emails: [], tasks, needs: tasks, organizer: true });
  assert.match(deduped, /id="overviewEmail" hidden>/);
  assert.doesNotMatch(deduped, /data-attention-id="t&amp;1"/);
  assert.match(deduped, /data-attention-id="t2"/);
  assert.match(deduped, /data-attention-id="t3"/);
  assert.match(deduped, /data-attention-id="t4"/);
  assert.match(deduped, /\+ 1 item already listed in Your next steps above/);

  // Non-empty emails -> #overviewEmail visible (no hidden attribute)
  const withEmail = renderOverview({
    emails: [{ id: 'm1', subject: 'Venue invoice', sender: 'Hall', summary: 'Ready' }],
    tasks: [{ id: 't9', title: 'Book lighting', status: 'todo', owner: '', dependencies: [] }],
  });
  assert.match(withEmail, /id="overviewEmail">/);
  assert.doesNotMatch(withEmail, /id="overviewEmail" hidden>/);
});

test('FTUE presents clear value proposition while preserving all 14 funnel checkpoints and tutorial version', () => {
  const introHtml = renderToStaticMarkup(createElement(FirstProjectIntro, { onCreate() {} }));
  assert.match(introHtml, /Why teams plan in Weft/);
  assert.match(introHtml, /Replace scattered chats and spreadsheets with one shared event plan/);

  const guideHtml = renderToStaticMarkup(createElement(GuideClient, {
    initial: { version: 1, projectId: null, startedAt: null, finishedAt: null, dismissedAt: null, events: [] },
  }));
  assert.match(guideHtml, /class="weft-guide-pillars"/);
  assert.match(guideHtml, /Clear ownership/);
  assert.match(guideHtml, /Schedule &amp; budget aligned/);
  assert.match(guideHtml, /Human-reviewed AI &amp; privacy/);

  // Preserved analytics contract: TUTORIAL_VERSION = 1 and all 14 checkpoints intact
  assert.match(tutorialSource, /export const TUTORIAL_VERSION = 1;/);
  for (const checkpoint of [
    'started', 'create_project_clicked', 'setup_viewed', 'project_created',
    'add_task_clicked', 'task_created', 'budget_clicked', 'budget_viewed',
    'event_details_clicked', 'event_details_viewed', 'invite_clicked',
    'invite_form_viewed', 'invite_created', 'invite_skipped',
  ]) {
    assert.match(tutorialSource, new RegExp(`'${checkpoint}'`), `Missing preserved funnel checkpoint: ${checkpoint}`);
  }
});

test('Quick tour auto-triggers only for invited teammates and guides them toward All projects when ready', () => {
  for (const src of [app, preparedApp]) {
    assert.match(src, /if\(isLiveTeammate\(\)&&joinWelcome&&ui\.view==='overview'&&\$\('#dialogBackdrop'\)\.hidden\)tour\.offer\(\);/);
    assert.doesNotMatch(src, /if\(\(!window\.GatherMode\|\|window\.GatherMode\.demo\)&&ui\.view==='overview'&&\$\('#dialogBackdrop'\)\.hidden\)tour\.offer\(\);/);
  }
  const planningUi = readFileSync('legacy/planning-ui.js', 'utf8');
  assert.match(planningUi, /You’ve been invited to this shared event workspace/);
  assert.match(planningUi, /Open All projects in the top-left anytime/);

  // Inline status select keeps a single native dropdown indicator without a duplicate background-image caret
  const css = readFileSync('legacy/lovable-ui.css', 'utf8');
  const statusSelectBlock = css.match(/\.status-select \{[^}]*\}/)?.[0] || '';
  assert.ok(statusSelectBlock, 'Expected .status-select CSS block');
  assert.doesNotMatch(statusSelectBlock, /background-image/);
});

test('Invited teammate visiting All projects gets a simplified 2-step Creator FTUE wired into real tutorial analytics', () => {
  const invitedProjects = [{ id: 'p_invited', name: 'Community Gala', openTaskCount: 4, isOwner: false }];
  const shown = renderToStaticMarkup(createElement(ProjectsHome, {
    projects: invitedProjects,
    onCreate() {},
    onOpen() {},
    guideHref: '/guide',
    showInvitedCreatorFtue: true,
    onStartInvitedCreatorFtue() {},
    onDismissInvitedCreatorFtue() {},
  }));
  assert.match(shown, /class="invited-creator-intro"/);
  assert.match(shown, /Make your own project and invite your team/);
  assert.match(shown, /Create your own project[\s\S]*Add tasks &amp; invite your team/);
  assert.match(shown, /Create my own project/);
  assert.match(shown, /Not now/);
  assert.match(shown, /Community Gala/);

  // Suppressed when not eligible, when resuming an active guide, when projects list is empty, or when creation is disabled
  for (const props of [
    { showInvitedCreatorFtue: false },
    { showInvitedCreatorFtue: true, resumeGuide: { next: 'project_created', projectId: null } },
    { showInvitedCreatorFtue: true, projects: [] },
    { showInvitedCreatorFtue: true, canCreate: false },
  ]) {
    const html = renderToStaticMarkup(createElement(ProjectsHome, {
      projects: invitedProjects,
      onCreate() {},
      onOpen() {},
      guideHref: '/guide',
      ...props,
    }));
    assert.doesNotMatch(html, /class="invited-creator-intro"/);
  }

  // Server computes ownership & eligibility without DB migrations and client feeds real funnel checkpoints
  const projectsRoute = readFileSync('app/api/projects/route.ts', 'utf8');
  assert.match(projectsRoute, /projects\.every\(project => !project\.isOwner\)/);
  assert.match(projectsRoute, /invitedCreatorFtueScope: notificationScope\(user\.userId, 'invited-creator-ftue'\)/);
  const projectsClient = readFileSync('app/projects-client.tsx', 'utf8');
  assert.match(projectsClient, /observeTutorial\('started'\)/);
  assert.match(projectsClient, /observeTutorial\('create_project_clicked'\)/);
  assert.match(projectsClient, /window\.location\.assign\('\/setup\?guide=1'\)/);
});

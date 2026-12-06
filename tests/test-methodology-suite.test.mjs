/**
 * Full Software Testing Methodology Showcase Suite for Weft.
 *
 * Explicitly demonstrates all six testing categories against Weft's real
 * production modules, route handlers, and SQLite migrations:
 *   1. Unit test       — single isolated pure module, zero external dependencies
 *   2. Black-box test  — public specification contract (equivalence classes & boundaries)
 *   3. White-box test  — structural branch coverage & internal invariant verification
 *   4. Adversarial test — security/abuse suite (SQLi, CSRF, spoofing, IDOR, XSS)
 *   5. Subsystem test  — cohesive multi-module client planning/dependency layer
 *   6. Integration test — end-to-end dual-entry-point HTTP + SQLite + SSR funnel flow
 */

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createClient } from '@libsql/client';
import { build } from 'esbuild';
import { renderToStaticMarkup } from 'react-dom/server';
import { migrateDatabase, readMigrations } from '../scripts/migrate-vercel.mjs';
import {
  nextTutorialMilestone,
  shouldRecordTutorialCheckpoint,
  TUTORIAL_STEPS,
  tutorialResume,
} from '../lib/guided-tutorial.ts';
import '../legacy/calendar.js';
import '../legacy/store.js';
import '../legacy/priorities.js';
import '../legacy/planning-ui.js';

const origin = 'https://weft-suite.example';
const client = createClient({ url: 'file::memory:', intMode: 'number' });
const identity = new AsyncLocalStorage();
const owner = { userId: 'suite-owner', email: 'owner@example.com', displayName: 'Suite Owner' };
const organizer = { userId: 'suite-org', email: 'organizer@example.com', displayName: 'Alex Organizer' };
const teammate = { userId: 'suite-mate', email: 'teammate@example.com', displayName: 'Sam Teammate' };
const outsider = { userId: 'suite-outsider', email: 'outsider@example.com', displayName: 'Eve Outsider' };

let api, db;
const originalFetch = globalThis.fetch;

const asUser = (user, fn) => identity.run(user, fn);
const jsonRequest = (path, payload, extraHeaders = {}) => new Request(origin + path, {
  method: payload === undefined ? 'GET' : 'POST',
  headers: {
    Origin: origin,
    'Content-Type': 'application/json',
    'X-Gather-Request': '1',
    ...extraHeaders,
  },
  ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
});
const expectJson = async (response, expectedStatus = 200) => {
  const parsed = await response.json();
  assert.equal(response.status, expectedStatus, `Expected HTTP ${expectedStatus}, got ${response.status}: ${JSON.stringify(parsed)}`);
  return parsed;
};

before(async () => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        export { createDatabase } from './lib/platform/database';
        export { registerAccount } from './lib/security';
        export { readOnboardingMilestones } from './lib/onboarding-milestones';
        export { readTutorialFunnel } from './lib/tutorial-funnel';
        export { POST as openApp } from './app/api/activity/route';
        export { GET as readProjects, POST as createProject } from './app/api/projects/route';
        export { GET as readWorkspace, POST as writeWorkspace } from './app/api/workspace/route';
        export { GET as readTutorial, POST as observeTutorial } from './app/api/tutorial/route';
        export { GET as readTeam, POST as writeTeam } from './app/api/team/route';
        export { GET as previewJoin, POST as acceptJoin } from './app/api/join/route';
        export { default as TutorialFunnelPage } from './app/admin/onboarding/funnel/page';
      `,
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    write: false,
    jsx: 'automatic',
    plugins: [{
      name: 'suite-runtime-fixture',
      setup(b) {
        b.onResolve(
          { filter: /^@\/lib\/runtime$|chatgpt-auth$|^next\/(navigation|link)$|^@\/components\/theme-toggle$/ },
          args => ({ path: args.path, namespace: 'fixture' }),
        );
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => {
          const contents = path.endsWith('/runtime')
            ? 'export const env = globalThis.__suiteEnv;'
            : path.endsWith('chatgpt-auth')
              ? 'export async function getChatGPTUser() { return globalThis.__suiteIdentity.getStore() ?? null; } export const chatGPTSignInPath = p => "/sign-in?return_to=" + encodeURIComponent(p);'
              : path === 'next/navigation'
                ? 'export const redirect = p => { throw Object.assign(new Error("Redirect: " + p), { status: 307, location: p }); }; export const notFound = () => { throw Object.assign(new Error("Not found"), { status: 404 }); };'
                : path === 'next/link'
                  ? 'import { createElement } from "react"; export default function Link({ href, prefetch, ...props }) { return createElement("a", { ...props, href: typeof href === "string" ? href : href.pathname }); }'
                  : 'export const ThemeToggle = () => null;';
          return { loader: 'js', contents, resolveDir: process.cwd() };
        });
      },
    }],
  });

  globalThis.__suiteIdentity = identity;
  globalThis.__suiteEnv = {
    GATHER_ORIGIN: origin,
    GATHER_OWNER_EMAIL: owner.email,
    GATHER_ENCRYPTION_KEY: Buffer.alloc(32, 42).toString('base64'),
  };
  globalThis.fetch = async () => { throw new Error('Outbound network requests are blocked in test suite'); };

  const source = bundle.outputFiles[0].text.replace(
    /^(import .*? from )"([^"]+)"/gm,
    (_, prefix, name) => prefix + JSON.stringify(import.meta.resolve(name)),
  );
  api = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  db = api.createDatabase(client);
  globalThis.__suiteEnv.DB = db;

  const migrations = await readMigrations();
  await migrateDatabase(client, { migrations, apply: true });
  for (const account of [owner, organizer, teammate, outsider]) {
    await asUser(account, () => api.registerAccount());
  }
});

after(() => {
  globalThis.fetch = originalFetch;
  delete globalThis.__suiteEnv;
  delete globalThis.__suiteIdentity;
  client.close();
});

// =============================================================================
// 1. UNIT TEST — Single pure function / isolated module, zero I/O or mocks
// =============================================================================
describe('1. Unit Test (isolated pure logic)', () => {
  test('GatherCalendar.localTimeState classifies unique, DST-missing, DST-repeated, and invalid local timestamps', () => {
    const classify = globalThis.GatherCalendar.localTimeState;
    assert.equal(classify('2026-06-15T14:30', 'America/Los_Angeles'), 'unique');
    assert.equal(classify('2026-03-08T02:30', 'America/Los_Angeles'), 'missing');   // US spring-forward gap
    assert.equal(classify('2026-11-01T01:30', 'America/Los_Angeles'), 'repeated');  // US fall-back fold
    assert.equal(classify('2028-02-29T09:00', 'UTC'), 'unique');                    // Leap day valid
    assert.equal(classify('2026-02-29T09:00', 'UTC'), 'invalid');                   // Non-leap Feb 29 invalid
    assert.equal(classify('2026-06-15T14:30', 'Invalid/Zone'), 'invalid');
  });

  test('nextTutorialMilestone and tutorialResume compute the exact next incomplete step purely from state', () => {
    assert.equal(nextTutorialMilestone([]), 'started');
    assert.equal(nextTutorialMilestone(['started', 'project_created']), 'task_created');
    assert.equal(
      nextTutorialMilestone(['started', 'project_created', 'task_created', 'budget_viewed', 'event_details_viewed', 'invite_skipped']),
      null,
    );
    assert.deepEqual(
      tutorialResume({ projectId: 'p_1', reached: ['started', 'project_created'] }, ['p_1', 'p_2']),
      { next: 'task_created', projectId: 'p_1' },
    );
    assert.equal(
      tutorialResume({ projectId: 'p_deleted', reached: ['started', 'project_created'] }, ['p_1']),
      null,
    );
  });
});

// =============================================================================
// 2. BLACK-BOX TEST — Specification-driven equivalence partitions & boundaries
// =============================================================================
describe('2. Black-Box Test (public contract, equivalence classes & boundaries)', () => {
  test('POST /api/projects enforces documented event validation boundaries via public HTTP responses only', async () => {
    // Equivalence class: invalid inputs MUST be rejected with HTTP 400
    const invalidEvents = [
      { label: 'blank name', event: { name: '   ' } },
      { label: '161-char name (1 above 160 boundary)', event: { name: 'E'.repeat(161) } },
      { label: 'non-existent calendar date', event: { name: 'Spring Gala', date: '2026-02-30' } },
      { label: 'negative guest count', event: { name: 'Spring Gala', guestCount: -1 } },
      { label: 'dietary count exceeding guest count', event: { name: 'Spring Gala', guestCount: 10, dietaryOutstanding: 11 } },
      { label: 'invalid IANA time zone', event: { name: 'Spring Gala', timeZone: 'Mars/Olympus' } },
    ];
    for (const { label, event } of invalidEvents) {
      const response = await asUser(organizer, () =>
        api.createProject(jsonRequest('/api/projects', { requestId: crypto.randomUUID(), event })),
      );
      assert.equal(response.status, 400, `Expected 400 for ${label}`);
    }

    // Boundary valid input: exact 160-char event name succeeds with HTTP 201 and persists cleanly
    const maxName = 'G'.repeat(160);
    const created = await asUser(organizer, async () =>
      expectJson(
        await api.createProject(jsonRequest('/api/projects', {
          requestId: crypto.randomUUID(),
          event: { name: maxName, date: '2027-05-15', guestCount: 50, dietaryOutstanding: 50, timeZone: 'America/Los_Angeles' },
        })),
        201,
      ),
    );
    assert.equal(typeof created.id, 'string');

    // Public read & concurrency contract: GET returns persisted 160-char name, stale write returns 409 Conflict
    const initial = await asUser(organizer, async () =>
      expectJson(await api.readWorkspace(jsonRequest('/api/workspace?project=' + created.id))),
    );
    assert.equal(initial.state.event.name, maxName);
    const conflict = await asUser(organizer, () =>
      api.writeWorkspace(jsonRequest('/api/workspace?project=' + created.id, {
        method: 'addTask',
        args: [{ title: 'Stale write' }],
        revision: initial.revision - 1,
      })),
    );
    assert.equal(conflict.status, 409);
  });
});

// =============================================================================
// 3. WHITE-BOX TEST — Structural branch coverage & internal code invariants
// =============================================================================
describe('3. White-Box Test (internal branches, guards & invariants)', () => {
  test('every guard branch of shouldRecordTutorialCheckpoint in lib/guided-tutorial.ts behaves as coded', () => {
    const p = 'p_bound';
    // Branch 1: unknown step ID -> false
    assert.equal(shouldRecordTutorialCheckpoint({ projectId: null, reached: [] }, 'nonexistent', 'interaction', null), false);
    // Branch 2: wrong evidence type (client trying to pass interaction for project_commit) -> false
    assert.equal(shouldRecordTutorialCheckpoint({ projectId: null, reached: ['started'] }, 'project_created', 'interaction', p), false);
    // Branch 3: checkpoint already in progress.reached (idempotency guard) -> false
    assert.equal(shouldRecordTutorialCheckpoint({ projectId: null, reached: ['started'] }, 'started', 'interaction', null), false);
    // Branch 4: missing `after` prerequisite -> false
    assert.equal(shouldRecordTutorialCheckpoint({ projectId: null, reached: [] }, 'setup_viewed', 'view', null), false);
    // Branch 5: `before` checkpoint already reached (e.g. setup_viewed after project_created) -> false
    assert.equal(shouldRecordTutorialCheckpoint({ projectId: p, reached: ['started', 'project_created'] }, 'setup_viewed', 'view', null), false);
    // Branch 6: `project_created` requires non-null projectId AND progress.projectId === null
    assert.equal(shouldRecordTutorialCheckpoint({ projectId: null, reached: ['started'] }, 'project_created', 'project_commit', null), false);
    assert.equal(shouldRecordTutorialCheckpoint({ projectId: p, reached: ['started'] }, 'project_created', 'project_commit', p), false);
    assert.equal(shouldRecordTutorialCheckpoint({ projectId: null, reached: ['started'] }, 'project_created', 'project_commit', p), true);
    // Branch 7: pre-project checkpoints reject non-null projectId
    assert.equal(shouldRecordTutorialCheckpoint({ projectId: null, reached: ['started'] }, 'setup_viewed', 'view', p), false);
    // Branch 8: post-project checkpoints require exact bound projectId match
    assert.equal(shouldRecordTutorialCheckpoint({ projectId: p, reached: ['started', 'project_created'] }, 'add_task_clicked', 'interaction', 'p_other'), false);
    assert.equal(shouldRecordTutorialCheckpoint({ projectId: p, reached: ['started', 'project_created'] }, 'add_task_clicked', 'interaction', p), true);
    // Sanity check: all 14 versioned steps remain registered
    assert.equal(TUTORIAL_STEPS.length, 14);
  });

  test('inline status change handler in legacy/app.js reverts select value on pendingSave and updateTask failure', () => {
    const appSource = readFileSync('legacy/app.js', 'utf8');
    const pendingGuard = appSource.split('\n').find(line => line.includes('if(ui.pendingSave){if(el.matches'));
    const start = appSource.indexOf("    if(el.matches('[data-inline-status]')){");
    const end = appSource.indexOf("    if(el.id==='ownerFilter')", start);
    assert.ok(pendingGuard && start > 0 && end > start, 'Expected inline status branch in legacy/app.js');
    const handlerSnippet = pendingGuard + '\n' + appSource.slice(start, end);

    const runBranch = ({ pendingSave, throwsError }) => {
      const toasts = [];
      let rendered = 0, released = 0;
      const el = {
        value: 'progress',
        dataset: { inlineStatus: 't1', prevStatus: 'todo' },
        matches: selector => selector === '[data-inline-status]',
      };
      const ctx = vm.createContext({
        el,
        ui: { pendingSave, actor: 'jack' },
        window: {},
        isOrganizer: () => true,
        taskListStatus: task => task.status,
        completionNeedsReview: () => false,
        saveLock: () => () => { released++; },
        store: {
          getState: () => ({ tasks: [{ id: 't1', status: 'todo' }] }),
          updateTask: () => {
            if (throwsError) throw new Error('Simulated conflict');
          },
        },
        render: () => { rendered++; },
        $: () => ({ focus() {} }),
        toast: message => toasts.push(message),
      });
      vm.runInContext(`(() => { ${handlerSnippet} })()`, ctx);
      return { finalValue: el.value, rendered, released, toasts };
    };

    // White-box branch A: concurrent pendingSave immediately reverts select to prevStatus
    const blocked = runBranch({ pendingSave: true, throwsError: false });
    assert.equal(blocked.finalValue, 'todo');
    assert.equal(blocked.rendered, 0);
    assert.equal(blocked.released, 0);

    // White-box branch B: thrown save error catches, releases saveLock, restores prevStatus, and surfaces toast
    const failed = runBranch({ pendingSave: false, throwsError: true });
    assert.equal(failed.finalValue, 'todo');
    assert.equal(failed.released, 1);
    assert.match(failed.toasts[0], /Simulated conflict/);
  });
});

// =============================================================================
// 4. ADVERSARIAL TEST — Hostile inputs, auth bypass, SQLi, CSRF, IDOR & XSS
// =============================================================================
describe('4. Adversarial Test (security boundaries & hostile payloads)', () => {
  test('blocks SQL injection cursors, CSRF cross-origin writes, commit spoofing, privilege escalation, and XSS', async () => {
    // 4a. SQL Injection via pagination cursor on admin analytics
    const sqliPayload = "'; DROP TABLE members; --";
    const milestones = await asUser(owner, () => api.readOnboardingMilestones(sqliPayload));
    assert.equal(milestones.after, '', 'Malformed SQLi cursor must be sanitized to empty string');
    const memberCount = await db.prepare('SELECT COUNT(*) AS n FROM members').first('n');
    assert.ok(memberCount >= 4, 'members table must remain intact after SQLi cursor attempt');

    // 4b. CSRF cross-origin POST and missing X-Gather-Request header rejected with 403
    const csrfCrossOrigin = await asUser(organizer, () =>
      api.observeTutorial(jsonRequest('/api/tutorial', { checkpoint: 'started' }, { Origin: 'https://evil.example' })),
    );
    assert.equal(csrfCrossOrigin.status, 403);

    const missingCsrfHeader = await asUser(organizer, () =>
      api.observeTutorial(new Request(origin + '/api/tutorial', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ checkpoint: 'started' }),
      })),
    );
    assert.equal(missingCsrfHeader.status, 403);

    // 4c. Server-commit spoofing: client cannot forge project_created / task_created / invite_created via /api/tutorial
    for (const forged of ['project_created', 'task_created', 'invite_created']) {
      const resp = await asUser(organizer, () =>
        api.observeTutorial(jsonRequest('/api/tutorial', { checkpoint: forged })),
      );
      assert.equal(resp.status, 400, `Client must not be able to forge server commit ${forged}`);
    }

    // 4d. Privilege escalation / IDOR: non-owner and unauthenticated users blocked from private funnel
    await assert.rejects(asUser(outsider, () => api.readTutorialFunnel()), err => err.status === 403);
    await assert.rejects(asUser(null, () => api.readTutorialFunnel()), err => err.status === 401);

    // Outsider cannot read organizer's private project workspace (IDOR check)
    const privateProject = await asUser(organizer, async () =>
      (await expectJson(
        await api.createProject(jsonRequest('/api/projects', { requestId: crypto.randomUUID(), event: { name: 'Confidential Gala' } })),
        201,
      )).id,
    );
    const idorRead = await asUser(outsider, () =>
      api.readWorkspace(jsonRequest('/api/workspace?project=' + privateProject)),
    );
    assert.equal(idorRead.status, 404, 'Outsider probing private project receives 404 anti-enumeration denial');

    // 4e. Stored XSS escaping inside FTUE guideTaskPanel HTML rendering
    const appSource = readFileSync('legacy/app.js', 'utf8');
    const panelCode = appSource.slice(appSource.indexOf('  function currentGuideTask'), appSource.indexOf('  function paintGuide'))
      + appSource.slice(appSource.indexOf('  function guideTaskPanel'), appSource.indexOf('  function revealGuideTask'));
    const xssPayload = '<img src=x onerror=alert(1)>';
    const ctx = vm.createContext({
      guidedWorkspace: true,
      guideTaskId: 'xss-task',
      guideProgress: { projectId: 'p_xss' },
      ui: { view: 'tasks' },
      window: { GatherMode: { projectId: 'p_xss' } },
      isOrganizer: () => true,
      guidePlanTip: () => '',
      icon: () => '',
      statusBadge: () => '<span>To do</span>',
      h: v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
      store: { getState: () => ({ tasks: [{ id: 'xss-task', title: xssPayload, status: 'todo', dueDate: '', dependencies: [] }] }) },
    });
    vm.runInContext(panelCode, ctx);
    const rendered = vm.runInContext('guideTaskPanel(store.getState())', ctx);
    assert.ok(!rendered.includes('<img src=x'), 'Raw script/img XSS tag must never appear unescaped');
    assert.match(rendered, /&lt;img src=x onerror=alert\(1\)&gt;/);
  });
});

// =============================================================================
// 5. SUBSYSTEM TEST — Cohesive multi-module planning, dependency & priority layer
// =============================================================================
describe('5. Subsystem Test (Store + Calendar + Dependencies + Priorities + PlanningUI)', () => {
  test('prerequisite chain gates completion, propagates urgency, and unlocks after organizer verification', () => {
    const fixedNow = Date.parse('2026-10-10T18:00:00Z');
    const store = globalThis.GatherStore.createStore({ storage: null, now: fixedNow });
    store.completeSetup({ name: 'Community Summit', date: '2026-10-20', timeZone: 'America/Los_Angeles' });

    // Create prerequisite task (requires organizer verification) + dependent task with tight deadline
    const prereq = store.addTask({
      title: 'Sign venue contract',
      owner: 'maya',
      status: 'progress',
      dueDate: '',
      requiresVerification: true,
    }, 'jack');
    const dependent = store.addTask({
      title: 'Publish event address to guests',
      owner: 'jack',
      status: 'todo',
      dueDate: '2026-10-12',
      hardDeadline: true,
    }, 'jack');
    store.addDependency(dependent.id, { taskId: prereq.id, kind: 'dependency', reason: 'Contract must be signed first' }, 'jack');

    // Subsystem check 1: PlanningUI readiness reports dependent is blocked by 1 required task
    let state = store.getState();
    let depTask = state.tasks.find(t => t.id === dependent.id);
    let prereqTask = state.tasks.find(t => t.id === prereq.id);
    assert.match(globalThis.GatherPlanningUI.readiness(depTask, state.tasks).label, /Waiting on 1/);

    // Subsystem check 2: Store enforces prerequisite invariant — dependent CANNOT be completed early
    assert.throws(
      () => store.updateTask(dependent.id, { status: 'done' }, 'jack'),
      /required|prerequisite|complete/i,
    );

    // Subsystem check 3: Priorities module relays dependent's urgent deadline upstream to prerequisite
    const prereqPriority = globalThis.GatherPriorities.analyze(prereqTask, state.tasks, new Date(fixedNow), 'America/Los_Angeles');
    assert.ok(prereqPriority.score > 0, 'Undated prerequisite should inherit urgency from hard-deadline dependent');

    // Subsystem check 4: Teammate reports prerequisite complete -> still awaits verification (dependent stays blocked!)
    store.acceptTask(prereq.id, 'maya');
    store.reportCompletion(prereq.id, { note: 'Signed PDF attached' }, 'maya');
    assert.throws(
      () => store.updateTask(dependent.id, { status: 'done' }, 'jack'),
      /required|prerequisite|complete/i,
    );

    // Subsystem check 5: Organizer verifies prerequisite -> dependent unlocks and completes cleanly
    store.verifyTask(prereq.id, 'jack');
    state = store.getState();
    depTask = state.tasks.find(t => t.id === dependent.id);
    assert.equal(globalThis.GatherPlanningUI.readiness(depTask, state.tasks).label, 'No prerequisite blockers');
    store.updateTask(dependent.id, { status: 'done' }, 'jack');
    assert.equal(store.getState().tasks.find(t => t.id === dependent.id).status, 'done');
  });
});

// =============================================================================
// 6. INTEGRATION TEST — End-to-end dual-entry-point HTTP + SQLite + SSR funnel
// =============================================================================
describe('6. Integration Test (full HTTP routes + SQLite migrations + dual-entry FTUE funnel)', () => {
  test('Entry Point A organizer invites Entry Point B teammate who collaborates and converts into a new organizer', async () => {
    const orgA = { userId: 'int-org-a', email: 'int-org@example.com', displayName: 'Jordan Organizer' };
    const mateB = { userId: 'int-mate-b', email: 'int-mate@example.com', displayName: 'Taylor Teammate' };
    await asUser(orgA, () => api.registerAccount());
    await asUser(mateB, () => api.registerAccount());

    // 1. Entry Point A: Organizer opens app, starts guide, creates guided project
    await asUser(orgA, async () => expectJson(await api.openApp(jsonRequest('/api/activity', {}))));
    await asUser(orgA, async () => expectJson(await api.observeTutorial(jsonRequest('/api/tutorial', { checkpoint: 'started' }))));
    await asUser(orgA, async () => expectJson(await api.observeTutorial(jsonRequest('/api/tutorial', { checkpoint: 'create_project_clicked' }))));
    await asUser(orgA, async () => expectJson(await api.observeTutorial(jsonRequest('/api/tutorial', { checkpoint: 'setup_viewed' }))));
    const projectA = await asUser(orgA, async () =>
      expectJson(
        await api.createProject(jsonRequest('/api/projects', {
          requestId: crypto.randomUUID(),
          guidedTutorial: true,
          event: { name: 'Integration Launch Party', date: '2027-08-20', timeZone: 'America/Los_Angeles' },
        })),
        201,
      ),
    );

    // 2. Organizer saves first task, then practices status change, due date, and marking complete via /api/workspace
    await asUser(orgA, async () => expectJson(await api.observeTutorial(jsonRequest('/api/tutorial', { checkpoint: 'add_task_clicked', project: projectA.id }))));
    const snap0 = await asUser(orgA, async () => expectJson(await api.readWorkspace(jsonRequest('/api/workspace?project=' + projectA.id))));
    const snap1 = await asUser(orgA, async () => expectJson(await api.writeWorkspace(jsonRequest('/api/workspace?project=' + projectA.id, {
      method: 'addTask',
      args: [{ title: 'Book sound engineer' }],
      revision: snap0.revision,
    }))));
    const taskId = snap1.result.id;
    const snap2 = await asUser(orgA, async () => expectJson(await api.writeWorkspace(jsonRequest('/api/workspace?project=' + projectA.id, {
      method: 'updateTask',
      args: [taskId, { status: 'progress', dueDate: '2027-08-10' }],
      revision: snap1.revision,
    }))));
    assert.equal(snap2.state.tasks.find(t => t.id === taskId).dueDate, '2027-08-10');
    await asUser(orgA, async () => expectJson(await api.writeWorkspace(jsonRequest('/api/workspace?project=' + projectA.id, {
      method: 'updateTask',
      args: [taskId, { status: 'done' }],
      revision: snap2.revision,
    }))));

    // 3. Organizer explores Budget & Event info, then invites Entry Point B teammate via POST /api/team
    for (const cp of ['budget_clicked', 'budget_viewed', 'event_details_clicked', 'event_details_viewed', 'invite_clicked', 'invite_form_viewed']) {
      await asUser(orgA, async () => expectJson(await api.observeTutorial(jsonRequest('/api/tutorial', { checkpoint: cp, project: projectA.id }))));
    }
    const teamResult = await asUser(orgA, async () => expectJson(await api.writeTeam(jsonRequest('/api/team?project=' + projectA.id, {
      action: 'invite',
      email: mateB.email,
      requestId: crypto.randomUUID(),
      guidedTutorial: true,
    }))));
    const inviteLink = teamResult.invitations.find(i => i.email === mateB.email)?.link;
    assert.ok(inviteLink && inviteLink.startsWith('/join?invite='), 'Expected real /join invite link');
    const inviteToken = new URL(origin + inviteLink).searchParams.get('invite');

    // 4. Entry Point B: Teammate previews & accepts invitation via real /api/join routes
    const preview = await asUser(mateB, async () => expectJson(await api.previewJoin(jsonRequest('/api/join?invite=' + encodeURIComponent(inviteToken)))));
    assert.equal(preview.name, 'Integration Launch Party');
    assert.equal(preview.joined, false);
    const joined = await asUser(mateB, async () => expectJson(await api.acceptJoin(jsonRequest('/api/join', { token: inviteToken }))));
    assert.equal(joined.projectId, projectA.id);

    // 5. Teammate visits All projects (GET /api/projects) -> server enables simplified 2-step Creator FTUE
    const mateProjectsBefore = await asUser(mateB, async () => expectJson(await api.readProjects()));
    assert.equal(mateProjectsBefore.invitedCreatorFtue, true);
    assert.equal(mateProjectsBefore.projects.length, 1);
    assert.equal(mateProjectsBefore.projects[0].isOwner, false);

    // 6. Teammate converts via All projects Creator FTUE into a new Entry Point A organizer!
    await asUser(mateB, async () => expectJson(await api.observeTutorial(jsonRequest('/api/tutorial', { checkpoint: 'started' }))));
    await asUser(mateB, async () => expectJson(await api.observeTutorial(jsonRequest('/api/tutorial', { checkpoint: 'create_project_clicked' }))));
    const projectB = await asUser(mateB, async () => expectJson(await api.createProject(jsonRequest('/api/projects', {
      requestId: crypto.randomUUID(),
      guidedTutorial: true,
      event: { name: 'Taylor Viral Event', date: '2027-09-01', timeZone: 'America/Los_Angeles' },
    })), 201));
    const mateSnap = await asUser(mateB, async () => expectJson(await api.readWorkspace(jsonRequest('/api/workspace?project=' + projectB.id))));
    await asUser(mateB, async () => expectJson(await api.writeWorkspace(jsonRequest('/api/workspace?project=' + projectB.id, {
      method: 'addTask',
      args: [{ title: 'Reserve park pavilion' }],
      revision: mateSnap.revision,
    }))));

    // After owning their own project, invitedCreatorFtue flips off cleanly
    const mateProjectsAfter = await asUser(mateB, async () => expectJson(await api.readProjects()));
    assert.equal(mateProjectsAfter.invitedCreatorFtue, false);

    // 7. Built-in Metrics Server reflects BOTH Entry Point A & Entry Point B viral conversion with zero PII leaks
    const funnel = await asUser(owner, () => api.readTutorialFunnel());
    const byCheckpoint = new Map(funnel.counts.map(c => [c.checkpoint, c.accounts]));
    assert.equal(byCheckpoint.get('started'), 2);
    assert.equal(byCheckpoint.get('project_created'), 2);
    assert.equal(byCheckpoint.get('task_created'), 2);
    assert.equal(byCheckpoint.get('invite_created'), 1);
    assert.equal(funnel.invitedFunnel.invitationsCreated, 1);
    assert.equal(funnel.invitedFunnel.teammatesJoined, 1);
    assert.equal(funnel.invitedFunnel.teammatesCreatedTask, 1);
    assert.equal(funnel.invitedFunnel.teammatesStartedCreatorFtue, 1);
    assert.equal(funnel.invitedFunnel.teammatesCreatedOwnProject, 1);

    // Verify SSR dashboard renders both sections and never leaks emails or event names
    const html = renderToStaticMarkup(await asUser(owner, () => api.TutorialFunnelPage({ searchParams: Promise.resolve({}) })));
    assert.match(html, /Entry Point A · Organizer FTUE checkpoint totals/);
    assert.match(html, /Entry Point B · Invited teammate/);
    assert.doesNotMatch(html, /int-org@example\.com|int-mate@example\.com|Integration Launch Party|Taylor Viral Event/);
  });
});

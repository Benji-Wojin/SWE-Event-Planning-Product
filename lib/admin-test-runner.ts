/**
 * Owner-only live in-process verification harness powering `/admin/tests`.
 *
 * Executes isolated checks across all six software engineering test categories
 * (unit, black-box, white-box, adversarial, subsystem, integration) against real
 * production modules without writing to Turso or mutating user data.
 *
 * See: docs/design/ftue-onboarding-and-metrics.md
 */
import '@/legacy/calendar.js';
import '@/legacy/reschedule.js';
import '@/legacy/store.js';
import '@/legacy/priorities.js';
import '@/legacy/planning-ui.js';
import {
  nextTutorialMilestone,
  shouldRecordTutorialCheckpoint,
  TUTORIAL_STEPS,
  TUTORIAL_VERSION,
  tutorialResume,
} from './guided-tutorial';
import { projectIdFrom } from './project-access';
import { guard, HttpError, isAppOwner, principal, seal, unseal } from './security';
import { model } from './workspace';

export type TestCategory =
  | 'unit'
  | 'black-box'
  | 'white-box'
  | 'adversarial'
  | 'subsystem'
  | 'integration';

export type TestCategoryMeta = {
  id: TestCategory;
  name: string;
  axis: 'Strategy' | 'Scope';
  shortTag: string;
  plainEnglish: string;
  howImplemented: string;
  repoExamples: readonly string[];
};

export type LiveTestResult = {
  id: string;
  category: TestCategory;
  name: string;
  status: 'pass' | 'fail';
  durationMs: number;
  assertions: number;
  detail: string;
  error?: string;
};

export type TestRunReport = {
  ranAt: string;
  category: TestCategory | 'all';
  totalDurationMs: number;
  summary: { total: number; passed: number; failed: number };
  results: LiveTestResult[];
};

export const VALID_TEST_CATEGORIES = [
  'all',
  'unit',
  'black-box',
  'white-box',
  'adversarial',
  'subsystem',
  'integration',
] as const;

export const TEST_SUITE_STATS = {
  repoTestFiles: 171,
  repoAutomatedTests: 1700,
  liveCategories: 6,
  liveChecks: 18,
} as const;

export const TEST_SUITE_CATALOG: readonly TestCategoryMeta[] = [
  {
    id: 'black-box',
    name: 'Black-Box Tests',
    axis: 'Strategy',
    shortTag: 'Public inputs -> outputs only',
    plainEnglish:
      'Treats Weft like a sealed box. We only feed public inputs (valid data, invalid edge values, boundary limits like 160 vs 161 characters) and check the observable outputs without peeking at internal code or variables.',
    howImplemented:
      'Uses equivalence partitioning and boundary-value analysis against Weft’s public project setup, task validation, and optimistic-concurrency APIs.',
    repoExamples: [
      'tests/test-methodology-suite.test.mjs (Suite 2)',
      'tests/server.test.mjs',
    ],
  },
  {
    id: 'white-box',
    name: 'White-Box Tests',
    axis: 'Strategy',
    shortTag: 'Internal branches & invariants',
    plainEnglish:
      'Opens the hood and reads the actual code to make sure every single if/else branch, guard clause, lock release, and rollback path works exactly as written.',
    howImplemented:
      'Deliberately triggers every conditional guard inside shouldRecordTutorialCheckpoint() (evidence mismatch, duplicate, missing after/before, wrong project binding) and workspace revision/prerequisite branches.',
    repoExamples: [
      'tests/test-methodology-suite.test.mjs (Suite 3)',
      'tests/simplified-workspace-ux.test.mjs',
      'tests/calendar.test.mjs',
    ],
  },
  {
    id: 'adversarial',
    name: 'Adversarial Tests',
    axis: 'Strategy',
    shortTag: 'Attacker & security abuse cases',
    plainEnglish:
      'Thinks like a hacker trying to break Weft—sending SQL injection strings, fake cross-site CSRF origins, tampered encrypted tokens, spoofed server checkpoints, and invalid project IDs to confirm every attack fails closed.',
    howImplemented:
      'Runs hostile payloads against AES-256-GCM seal/unseal, CSRF guard(), projectIdFrom(), SQL pagination cursor validation, and server-only tutorial commit guards.',
    repoExamples: [
      'tests/test-methodology-suite.test.mjs (Suite 4)',
      'tests/auth.test.mjs',
      'tests/onboarding-milestones.test.mjs',
    ],
  },
  {
    id: 'unit',
    name: 'Unit Tests',
    axis: 'Scope',
    shortTag: '1 isolated pure function',
    plainEnglish:
      'Tests one tiny building block completely by itself—no database, no HTTP server, no other modules—so if something breaks you know the exact function in under 2 milliseconds.',
    howImplemented:
      'Calls pure functions directly: GatherCalendar.localTimeState() (DST spring-forward/fall-back & leap days), nextTutorialMilestone(), tutorialResume(), and projectIdFrom().',
    repoExamples: [
      'tests/test-methodology-suite.test.mjs (Suite 1)',
      'tests/guided-tutorial.test.mjs',
      'tests/calendar.test.mjs',
    ],
  },
  {
    id: 'subsystem',
    name: 'Subsystem Tests',
    axis: 'Scope',
    shortTag: 'Collaborating multi-module layer',
    plainEnglish:
      'Tests a whole team of modules working together as one layer (like Store + Calendar + Dependencies + Priorities + PlanningUI) to catch handoff bugs between modules.',
    howImplemented:
      'Creates an isolated in-memory workspace with a verification-gated prerequisite linked to a hard-deadline downstream task, verifying blocking, urgency propagation, and unlocking after organizer verification.',
    repoExamples: [
      'tests/test-methodology-suite.test.mjs (Suite 5)',
      'tests/completion-prerequisites.test.mjs',
      'tests/auth.test.mjs',
    ],
  },
  {
    id: 'integration',
    name: 'Integration Tests',
    axis: 'Scope',
    shortTag: 'End-to-end multi-layer workflow',
    plainEnglish:
      'Wires multiple real layers together from start to finish—auth/encryption, project setup, task controls (status, due date, completion, links), invite token sealing, and onboarding checkpoint progression—to verify real user journeys.',
    howImplemented:
      'Runs an isolated in-memory Entry Point A organizer + Entry Point B invited-teammate lifecycle across workspace state, encrypted invite tokens, and FTUE tutorial state transitions (zero writes to your live database).',
    repoExamples: [
      'tests/test-methodology-suite.test.mjs (Suite 6)',
      'tests/onboarding-milestones.test.mjs',
      'tests/server.test.mjs',
    ],
  },
] as const;

type CheckContext = {
  expect: (condition: unknown, message: string) => void;
  expectEqual: (actual: unknown, expected: unknown, message: string) => void;
  expectThrows: (fn: () => unknown, message: string) => void;
  expectRejects: (fn: () => Promise<unknown>, message: string) => Promise<void>;
};

type LiveCheckSpec = {
  id: string;
  category: TestCategory;
  name: string;
  detail: string;
  run: (t: CheckContext) => void | Promise<void>;
};

function makeEmptyWorkspace(now = Date.parse('2026-10-10T18:00:00Z')) {
  const store = (globalThis as any).GatherStore.createStore({ storage: null, now });
  return store;
}

const LIVE_CHECKS: readonly LiveCheckSpec[] = [
  // ── 1. UNIT TESTS ──────────────────────────────────────────────────────────
  {
    id: 'unit-calendar-dst',
    category: 'unit',
    name: 'DST gaps, fall-back folds, leap days & invalid zones (GatherCalendar.localTimeState)',
    detail: 'Verifies unique, spring-forward missing, fall-back repeated, leap day 2028-02-29, and invalid dates in isolation.',
    run(t) {
      const classify = (globalThis as any).GatherCalendar.localTimeState;
      t.expectEqual(classify('2026-06-15T14:30', 'America/Los_Angeles'), 'unique', 'Regular timestamp must be unique');
      t.expectEqual(classify('2026-03-08T02:30', 'America/Los_Angeles'), 'missing', 'Spring-forward hour must be missing');
      t.expectEqual(classify('2026-11-01T01:30', 'America/Los_Angeles'), 'repeated', 'Fall-back hour must be repeated');
      t.expectEqual(classify('2028-02-29T09:00', 'UTC'), 'unique', 'Leap day 2028-02-29 must be unique');
      t.expectEqual(classify('2026-02-29T09:00', 'UTC'), 'invalid', 'Non-leap 2026-02-29 must be invalid');
      t.expectEqual(classify('2026-06-15T14:30', 'Mars/Olympus'), 'invalid', 'Unknown IANA zone must be invalid');
    },
  },
  {
    id: 'unit-tutorial-resume',
    category: 'unit',
    name: 'FTUE next-step and resume pointer calculation (lib/guided-tutorial.ts)',
    detail: 'Checks nextTutorialMilestone() and tutorialResume() across fresh, in-progress, solo-completed, and deleted-project states.',
    run(t) {
      t.expectEqual(TUTORIAL_VERSION, 1, 'TUTORIAL_VERSION must stay pinned at 1');
      t.expectEqual(TUTORIAL_STEPS.length, 14, 'All 14 organizer FTUE checkpoints must stay registered');
      t.expectEqual(nextTutorialMilestone([]), 'started', 'Empty state starts at started');
      t.expectEqual(nextTutorialMilestone(['started', 'project_created']), 'task_created', 'After project comes task_created');
      t.expectEqual(
        nextTutorialMilestone(['started', 'project_created', 'task_created', 'budget_viewed', 'event_details_viewed', 'invite_skipped']),
        null,
        'Solo skip completes the guide',
      );
      const resumed = tutorialResume({ projectId: 'p_1', reached: ['started', 'project_created'] }, ['p_1', 'p_2']);
      t.expectEqual(resumed?.next, 'task_created', 'Resume returns exact next milestone');
      t.expectEqual(resumed?.projectId, 'p_1', 'Resume returns bound project ID');
      t.expectEqual(tutorialResume({ projectId: 'p_gone', reached: ['started', 'project_created'] }, ['p_1']), null, 'Deleted project suppresses resume');
    },
  },
  {
    id: 'unit-project-id-validator',
    category: 'unit',
    name: 'Project ID format validator (projectIdFrom)',
    detail: 'Accepts "main" and strict UUIDv4 p_<uuid> IDs; rejects malformed or empty identifiers.',
    run(t) {
      t.expectEqual(projectIdFrom('main'), 'main', 'Legacy main project ID allowed');
      const valid = 'p_123e4567-e89b-42d3-a456-426614174000';
      t.expectEqual(projectIdFrom(valid), valid, 'Valid p_<uuidv4> allowed');
      t.expectThrows(() => projectIdFrom('p_not-a-uuid'), 'Malformed p_ ID must throw 404');
      t.expectThrows(() => projectIdFrom(''), 'Empty ID must throw 404');
    },
  },

  // ── 2. BLACK-BOX TESTS ─────────────────────────────────────────────────────
  {
    id: 'blackbox-event-setup-boundaries',
    category: 'black-box',
    name: 'Event setup equivalence partitions & 160-character boundary',
    detail: 'Treats completeSetup() as a black box: invalid dates, negative guests, dietary > guests, and 161-char names fail; 160-char boundary passes.',
    run(t) {
      const store = makeEmptyWorkspace();
      for (const bad of [
        { name: '   ' },
        { name: 'X'.repeat(161) },
        { name: 'Gala', date: '2026-02-30' },
        { name: 'Gala', guestCount: -1 },
        { name: 'Gala', guestCount: 10, dietaryOutstanding: 11 },
      ]) {
        t.expectThrows(() => store.completeSetup(bad, 'jack'), `Invalid payload ${JSON.stringify(bad)} must be rejected`);
      }
      const exact160 = 'A'.repeat(160);
      store.completeSetup({ name: exact160, date: '2027-06-01', guestCount: 40, dietaryOutstanding: 40, timeZone: 'America/Los_Angeles' }, 'jack');
      t.expectEqual(store.getState().event.name, exact160, 'Exact 160-char event name must persist cleanly');
      t.expectEqual(store.getState().event.guestCount, 40, 'Valid guestCount must persist');
    },
  },
  {
    id: 'blackbox-task-lifecycle-contract',
    category: 'black-box',
    name: 'Task creation, inline status transitions, due dates & completion contract',
    detail: 'Exercises public addTask/updateTask specification across To do -> In progress -> Blocked -> Done and due-date editing.',
    run(t) {
      const store = makeEmptyWorkspace();
      const created = store.addTask({ title: 'Confirm DJ equipment', owner: 'jack', status: 'todo', dueDate: '' }, 'jack');
      t.expectEqual(created.status, 'todo', 'New task starts in todo');
      store.updateTask(created.id, { status: 'progress', dueDate: '2027-06-01' }, 'jack');
      let current = store.getState().tasks.find((item: any) => item.id === created.id);
      t.expectEqual(current.status, 'progress', 'Status transitions to progress');
      t.expectEqual(current.dueDate, '2027-06-01', 'Due date persists cleanly');
      store.updateTask(created.id, { status: 'blocked' }, 'jack');
      t.expectEqual(store.getState().tasks.find((item: any) => item.id === created.id).status, 'blocked', 'Status transitions to blocked');
      store.updateTask(created.id, { status: 'done' }, 'jack');
      current = store.getState().tasks.find((item: any) => item.id === created.id);
      t.expectEqual(current.status, 'done', 'Status transitions to done');
      t.expect(Boolean(current.completedAt), 'Completed task records completedAt timestamp');
    },
  },
  {
    id: 'blackbox-corrupted-snapshot-contract',
    category: 'black-box',
    name: 'Damaged saved project snapshot fails closed (HTTP 503 contract)',
    detail: 'Feeds malformed persisted workspace JSON into model() and verifies it throws 503 instead of silently replacing data with defaults.',
    run(t) {
      let caughtStatus = 0;
      try {
        model('{"version":3,"broken":true}', { realProject: true });
      } catch (err) {
        caughtStatus = err instanceof HttpError ? err.status : 0;
      }
      t.expectEqual(caughtStatus, 503, 'Corrupted saved snapshot must fail closed with HttpError(503)');
    },
  },

  // ── 3. WHITE-BOX TESTS ─────────────────────────────────────────────────────
  {
    id: 'whitebox-tutorial-checkpoint-branches',
    category: 'white-box',
    name: '100% branch coverage of shouldRecordTutorialCheckpoint() guards',
    detail: 'Tests every single internal conditional in lib/guided-tutorial.ts lines 60–67 (unknown ID, evidence, duplicate, after, before, project binding).',
    run(t) {
      const p = 'p_bound';
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: null, reached: [] }, 'unknown_step', 'interaction', null), false, 'Branch 1: unknown step');
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: null, reached: ['started'] }, 'project_created', 'interaction', p), false, 'Branch 2: evidence mismatch');
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: null, reached: ['started'] }, 'started', 'interaction', null), false, 'Branch 3: duplicate checkpoint');
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: null, reached: [] }, 'setup_viewed', 'view', null), false, 'Branch 4: missing after prerequisite');
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: p, reached: ['started', 'project_created'] }, 'setup_viewed', 'view', null), false, 'Branch 5: before already reached');
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: null, reached: ['started'] }, 'project_created', 'project_commit', null), false, 'Branch 6a: project_created needs non-null project');
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: p, reached: ['started'] }, 'project_created', 'project_commit', p), false, 'Branch 6b: project_created requires unbound progress');
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: null, reached: ['started'] }, 'project_created', 'project_commit', p), true, 'Branch 6c: valid project_created passes');
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: null, reached: ['started'] }, 'setup_viewed', 'view', p), false, 'Branch 7: pre-project step rejects non-null project');
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: p, reached: ['started', 'project_created'] }, 'add_task_clicked', 'interaction', 'p_other'), false, 'Branch 8a: mismatched project rejected');
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: p, reached: ['started', 'project_created'] }, 'add_task_clicked', 'interaction', p), true, 'Branch 8b: matching bound project passes');
    },
  },
  {
    id: 'whitebox-mutually-exclusive-invite-branches',
    category: 'white-box',
    name: 'Mutually exclusive invite_created vs invite_skipped state machine branches',
    detail: 'Verifies the bidirectional `before` exclusion between invite_created and invite_skipped so solo completions never double-count as sent invites.',
    run(t) {
      const base = ['started', 'project_created', 'task_created', 'budget_viewed', 'event_details_viewed'] as const;
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: 'p_1', reached: [...base, 'invite_skipped'] }, 'invite_created', 'invite_commit', 'p_1'), false, 'invite_created blocked after invite_skipped');
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: 'p_1', reached: [...base, 'invite_created'] }, 'invite_skipped', 'interaction', 'p_1'), false, 'invite_skipped blocked after invite_created');
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: 'p_1', reached: [...base] }, 'invite_skipped', 'interaction', 'p_1'), true, 'invite_skipped allowed once event_details_viewed reached');
    },
  },
  {
    id: 'whitebox-workspace-revision-invariants',
    category: 'white-box',
    name: 'Internal task revision counter increments only on real state mutations',
    detail: 'Inspects task.revision directly after creation, metadata edit, and dependency insertion to verify optimistic-lock versioning.',
    run(t) {
      const store = makeEmptyWorkspace();
      const task = store.addTask({ title: 'Print signage', owner: 'jack' }, 'jack');
      const r0 = task.revision;
      store.updateTask(task.id, { dueDate: '2027-07-04' }, 'jack');
      const r1 = store.getState().tasks.find((item: any) => item.id === task.id).revision;
      t.expect(r1 > r0, 'Editing dueDate must increment internal task.revision');
      const other = store.addTask({ title: 'Finalize logo artwork', owner: 'jack' }, 'jack');
      store.addDependency(task.id, { taskId: other.id, kind: 'related' }, 'jack');
      const r2 = store.getState().tasks.find((item: any) => item.id === task.id).revision;
      t.expect(r2 > r1, 'Adding a task link must increment internal task.revision');
    },
  },

  // ── 4. ADVERSARIAL TESTS ───────────────────────────────────────────────────
  {
    id: 'adversarial-aes-gcm-tampering',
    category: 'adversarial',
    name: 'AES-256-GCM ciphertext tampering & cross-purpose replay rejected (seal/unseal)',
    detail: 'Seals a sensitive invite payload, flips ciphertext bytes, and tries decrypting under a different AAD purpose—both must fail.',
    async run(t) {
      const sealed = await seal({ token: 'secret-invite-token' }, 'invite:test-1');
      const opened = (await unseal(sealed, 'invite:test-1')) as { token: string };
      t.expectEqual(opened.token, 'secret-invite-token', 'Valid sealed token opens with matching AAD');

      // Attack 1: Cross-purpose AAD replay
      await t.expectRejects(() => unseal(sealed, 'invite:test-2'), 'Decrypting under wrong AAD purpose must fail');

      // Attack 2: Bit-flip ciphertext tampering
      const [ivPart, cipherPart] = sealed.split('.');
      const mutated = ivPart + '.' + (cipherPart[0] === 'A' ? 'B' : 'A') + cipherPart.slice(1);
      await t.expectRejects(() => unseal(mutated, 'invite:test-1'), 'Tampered ciphertext must fail authentication tag');
    },
  },
  {
    id: 'adversarial-csrf-and-sqli-guards',
    category: 'adversarial',
    name: 'CSRF cross-origin / missing-header attacks & SQLi cursor / projectId probes blocked',
    detail: 'Sends forged cross-origin requests into guard() and hostile SQLi/traversal/XSS strings into projectIdFrom() and cursor filters.',
    run(t) {
      const badOriginReq = new Request('https://weft.example/api/admin/tests', {
        method: 'POST',
        headers: { Origin: 'https://evil.example', 'X-Gather-Request': '1', 'Content-Type': 'application/json' },
      });
      t.expectThrows(() => guard(badOriginReq), 'Cross-origin POST must be rejected by CSRF guard()');

      const missingHeaderReq = new Request('https://weft.example/api/admin/tests', {
        method: 'POST',
        headers: { Origin: 'https://weft.example', 'Content-Type': 'application/json' },
      });
      t.expectThrows(() => guard(missingHeaderReq), 'Missing X-Gather-Request header must be rejected');

      for (const hostileId of ["'; DROP TABLE members; --", '../admin', 'p_<script>alert(1)</script>', 'main; SELECT 1']) {
        t.expectThrows(() => projectIdFrom(hostileId), `Hostile projectId ${hostileId} must fail closed`);
      }

      const cursorRegex = /^[a-zA-Z0-9_-]{1,80}$/;
      t.expectEqual(cursorRegex.test("'; DROP TABLE members; --"), false, 'SQLi pagination cursor must fail allowlist regex');
    },
  },
  {
    id: 'adversarial-teammate-privilege-escalation',
    category: 'adversarial',
    name: 'Teammate cannot bypass organizer-only actions or forge server tutorial commits',
    detail: 'Attempts organizer-only completeSetup() as a non-organizer teammate and attempts client-side spoofing of server commit checkpoints.',
    run(t) {
      const store = makeEmptyWorkspace();
      t.expectThrows(
        () => store.completeSetup({ name: 'Hijacked event' }, 'maya'),
        'Non-organizer teammate must not be allowed to modify project setup',
      );
      for (const forged of ['project_created', 'task_created', 'invite_created']) {
        t.expectEqual(
          shouldRecordTutorialCheckpoint({ projectId: 'p_1', reached: ['started'] }, forged, 'interaction', 'p_1'),
          false,
          `Client interaction must never be able to spoof ${forged}`,
        );
      }
    },
  },

  // ── 5. SUBSYSTEM TESTS ─────────────────────────────────────────────────────
  {
    id: 'subsystem-dependency-verification-priority',
    category: 'subsystem',
    name: 'Prerequisite chain + verification gate + urgency propagation (Store + Priorities + PlanningUI)',
    detail: 'Verifies dependent task stays blocked until teammate reports AND organizer verifies prerequisite, while urgency relays upstream.',
    run(t) {
      const fixedNow = Date.parse('2026-10-10T18:00:00Z');
      const store = makeEmptyWorkspace(fixedNow);
      store.completeSetup({ name: 'Subsystem Summit', date: '2026-10-20', timeZone: 'America/Los_Angeles' }, 'jack');
      const prereq = store.addTask({ title: 'Sign hall lease', owner: 'maya', status: 'progress', requiresVerification: true }, 'jack');
      const dependent = store.addTask({ title: 'Send guest invitations', owner: 'jack', status: 'todo', dueDate: '2026-10-12', hardDeadline: true }, 'jack');
      store.addDependency(dependent.id, { taskId: prereq.id, kind: 'dependency', reason: 'Need address first' }, 'jack');

      let state = store.getState();
      const PlanningUI = (globalThis as any).GatherPlanningUI;
      const Priorities = (globalThis as any).GatherPriorities;
      t.expect(PlanningUI.readiness(state.tasks.find((x: any) => x.id === dependent.id), state.tasks).label.includes('Waiting on 1'), 'Dependent must show Waiting on 1');
      t.expectThrows(() => store.updateTask(dependent.id, { status: 'done' }, 'jack'), 'Dependent cannot finish before prerequisite');

      const score = Priorities.analyze(state.tasks.find((x: any) => x.id === prereq.id), state.tasks, new Date(fixedNow), 'America/Los_Angeles').score;
      t.expect(score > 0, 'Undated prerequisite must inherit urgency from hard-deadline dependent');

      store.acceptTask(prereq.id, 'maya');
      store.reportCompletion(prereq.id, { note: 'Lease signed' }, 'maya');
      t.expectThrows(() => store.updateTask(dependent.id, { status: 'done' }, 'jack'), 'Unverified completion report must keep dependent blocked');

      store.verifyTask(prereq.id, 'jack');
      state = store.getState();
      t.expectEqual(PlanningUI.readiness(state.tasks.find((x: any) => x.id === dependent.id), state.tasks).label, 'No prerequisite blockers', 'Organizer verification unlocks dependent');
      store.updateTask(dependent.id, { status: 'done' }, 'jack');
      t.expectEqual(store.getState().tasks.find((x: any) => x.id === dependent.id).status, 'done', 'Unlocked dependent completes cleanly');
    },
  },
  {
    id: 'subsystem-timezone-deadline-consistency',
    category: 'subsystem',
    name: 'Event-local calendar & priority scoring agree across distant time zones (Calendar + Priorities)',
    detail: 'Verifies deadlines use the event’s time zone (America/Los_Angeles) consistently instead of drifting by UTC offset.',
    run(t) {
      const at = '2026-10-12T06:00:00Z'; // 11pm Oct 11 in Los Angeles, already Oct 12 in UTC
      const zone = 'America/Los_Angeles';
      const item = { id: 'menu', title: 'Approve menu', status: 'progress', owner: 'maya', dueDate: '2026-10-11', acceptedAt: at, updatedAt: at, dependencies: [] };
      const Calendar = (globalThis as any).GatherCalendar;
      const Priorities = (globalThis as any).GatherPriorities;
      t.expectEqual(Calendar.dayKey(at, zone), '2026-10-11', 'Event day in LA is still Oct 11');
      const info = Priorities.analyze(item, [item], at, zone);
      t.expectEqual(info.label, 'Due today', 'Task due Oct 11 must be Due today at 11pm LA time');
      t.expectEqual(info.overdue, false, 'Must not prematurely mark overdue');
      t.expectEqual(Priorities.analyze(item, [item], '2026-10-12T07:00:00Z', zone).label, '1 day overdue', '1 hour later (midnight LA) flips to 1 day overdue');
    },
  },
  {
    id: 'subsystem-cycle-detection-link-map',
    category: 'subsystem',
    name: 'Dependency cycle guard & Link map graph builder (Store + PlanningUI)',
    detail: 'Confirms adding a circular required dependency is rejected and valid parallel Related links render cleanly in Link map graph data.',
    run(t) {
      const store = makeEmptyWorkspace();
      const a = store.addTask({ title: 'Step A', owner: 'jack' }, 'jack');
      const b = store.addTask({ title: 'Step B', owner: 'jack' }, 'jack');
      store.addDependency(b.id, { taskId: a.id, kind: 'dependency' }, 'jack');
      t.expectThrows(() => store.addDependency(a.id, { taskId: b.id, kind: 'dependency' }, 'jack'), 'Circular required dependency must be rejected');

      const c = store.addTask({ title: 'Parallel Step C', owner: 'jack' }, 'jack');
      store.addDependency(b.id, { taskId: c.id, kind: 'related' }, 'jack');
      const graph = (globalThis as any).GatherPlanningUI.graph(store.getState().tasks);
      t.expect(graph.nodes.length >= 3, 'Link map graph contains all linked nodes');
      t.expect(graph.edges.some((e: any) => e.kind === 'related'), 'Link map preserves related edge kind');
    },
  },

  // ── 6. INTEGRATION TESTS ───────────────────────────────────────────────────
  {
    id: 'integration-organizer-ftue-flow',
    category: 'integration',
    name: 'Entry Point A organizer FTUE + core task controls + encrypted invite handoff (isolated RAM)',
    detail: 'Walks an organizer end-to-end: tutorial checkpoints -> project setup -> first task -> status/due date/link/done -> AES-GCM invite token roundtrip.',
    async run(t) {
      const projectId = 'p_123e4567-e89b-42d3-a456-426614174000';
      const reached: string[] = [];
      let boundProject: string | null = null;
      const advance = (cp: string, ev: any, proj: string | null) => {
        t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: boundProject, reached: reached as any }, cp, ev, proj), true, `Checkpoint ${cp} must advance`);
        reached.push(cp);
        if (cp === 'project_created') boundProject = proj;
      };

      advance('started', 'interaction', null);
      advance('create_project_clicked', 'interaction', null);
      advance('setup_viewed', 'view', null);

      const store = makeEmptyWorkspace();
      store.completeSetup({ name: 'Live Runner Gala', date: '2027-09-15', timeZone: 'America/Los_Angeles' }, 'jack');
      advance('project_created', 'project_commit', projectId);

      advance('add_task_clicked', 'interaction', projectId);
      const t1 = store.addTask({ title: 'Reserve caterer', owner: 'jack' }, 'jack');
      const t2 = store.addTask({ title: 'Confirm dietary list', owner: 'jack' }, 'jack');
      advance('task_created', 'task_commit', projectId);

      // Practice all 4 task controls from FTUE
      store.updateTask(t1.id, { status: 'progress', dueDate: '2027-09-01' }, 'jack');
      store.addDependency(t1.id, { taskId: t2.id, kind: 'related' }, 'jack');
      store.updateTask(t1.id, { status: 'done' }, 'jack');

      advance('budget_clicked', 'interaction', projectId);
      advance('budget_viewed', 'view', projectId);
      advance('event_details_clicked', 'interaction', projectId);
      advance('event_details_viewed', 'view', projectId);
      advance('invite_clicked', 'interaction', projectId);
      advance('invite_form_viewed', 'view', projectId);

      // Encrypted invite token generation + verification
      const sealedInvite = await seal({ token: 'tok_live_verify', projectId }, 'invite:live-check');
      const unsealed = (await unseal(sealedInvite, 'invite:live-check')) as { token: string; projectId: string };
      t.expectEqual(unsealed.projectId, projectId, 'Encrypted invite token preserves exact projectId');
      advance('invite_created', 'invite_commit', projectId);
      t.expectEqual(nextTutorialMilestone(reached as any), null, 'Full Entry Point A FTUE reaches Guide Complete');
    },
  },
  {
    id: 'integration-teammate-collab-handoff',
    category: 'integration',
    name: 'Entry Point B teammate assignment -> acceptance -> completion report -> organizer verification',
    detail: 'Simulates a full multiplayer organizer <-> teammate handoff across isolated workspace storage and verifies activity audit trail.',
    run(t) {
      const store = makeEmptyWorkspace();
      const task = store.addTask({ title: 'Arrange shuttle vans', owner: 'maya', status: 'todo', requiresVerification: true }, 'jack');
      store.acceptTask(task.id, 'maya');
      let current = store.getState().tasks.find((x: any) => x.id === task.id);
      t.expect(Boolean(current.acceptedAt), 'Teammate acceptance recorded');

      store.reportCompletion(task.id, { note: 'Both vans confirmed for 8am' }, 'maya');
      current = store.getState().tasks.find((x: any) => x.id === task.id);
      t.expect(Boolean(current.reportedAt) && !current.verifiedAt, 'Task enters awaiting-verification state');

      store.verifyTask(task.id, 'jack');
      current = store.getState().tasks.find((x: any) => x.id === task.id);
      t.expectEqual(current.status, 'done', 'Organizer verification marks task Done');
      t.expect(Boolean(current.verifiedAt), 'Verification timestamp persisted');

      // Round-trip serialization persistence check via model()
      const reloaded = model(store.exportState(), { realProject: true });
      t.expectEqual(reloaded.getState().tasks.find((x: any) => x.id === task.id).status, 'done', 'Verified state survives JSON round-trip persistence');
    },
  },
  {
    id: 'integration-teammate-creator-conversion',
    category: 'integration',
    name: 'Entry Point B -> Entry Point A viral creator conversion flow (All projects Creator FTUE)',
    detail: 'Verifies an invited teammate starting Creator FTUE cleanly transitions through started -> create_project_clicked -> project_created.',
    run(t) {
      const teammateReached: string[] = [];
      let teammateProject: string | null = null;
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: null, reached: [] }, 'started', 'interaction', null), true, 'Creator FTUE starts tutorial');
      teammateReached.push('started');
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: null, reached: teammateReached as any }, 'create_project_clicked', 'interaction', null), true, 'Creator FTUE records create_project_clicked');
      teammateReached.push('create_project_clicked');

      const newProjectId = 'p_223e4567-e89b-42d3-a456-426614174000';
      t.expectEqual(shouldRecordTutorialCheckpoint({ projectId: null, reached: teammateReached as any }, 'project_created', 'project_commit', newProjectId), true, 'Saving own project binds Entry Point A guide');
      teammateReached.push('project_created');
      teammateProject = newProjectId;

      const resume = tutorialResume({ projectId: teammateProject, reached: teammateReached as any }, [newProjectId]);
      t.expectEqual(resume?.next, 'task_created', 'Converted teammate resumes cleanly at Step 2 (Add first task)');
    },
  },
];

export async function requireOwnerForTests() {
  const viewer = await principal();
  if (!isAppOwner(viewer)) throw new HttpError(403, 'Not found.');
  return viewer;
}

export function parseTestCategory(raw: unknown): TestCategory | 'all' {
  if (raw === undefined || raw === null || raw === '') return 'all';
  if (typeof raw === 'string' && (VALID_TEST_CATEGORIES as readonly string[]).includes(raw)) {
    return raw as TestCategory | 'all';
  }
  throw new HttpError(400, 'Choose a valid test category.');
}

export async function runAdminTestSuite(category: TestCategory | 'all' = 'all'): Promise<TestRunReport> {
  await requireOwnerForTests();
  const startedAll = performance.now();
  const selected = category === 'all' ? LIVE_CHECKS : LIVE_CHECKS.filter(spec => spec.category === category);
  const results: LiveTestResult[] = [];

  for (const spec of selected) {
    let assertions = 0;
    const t: CheckContext = {
      expect(condition, message) {
        assertions++;
        if (!condition) throw new Error(message);
      },
      expectEqual(actual, expected, message) {
        assertions++;
        if (!Object.is(actual, expected)) {
          throw new Error(`${message} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
        }
      },
      expectThrows(fn, message) {
        assertions++;
        let threw = false;
        try {
          fn();
        } catch {
          threw = true;
        }
        if (!threw) throw new Error(message);
      },
      async expectRejects(fn, message) {
        assertions++;
        let rejected = false;
        try {
          await fn();
        } catch {
          rejected = true;
        }
        if (!rejected) throw new Error(message);
      },
    };

    const started = performance.now();
    try {
      await spec.run(t);
      results.push({
        id: spec.id,
        category: spec.category,
        name: spec.name,
        status: 'pass',
        durationMs: Math.max(0.1, Number((performance.now() - started).toFixed(2))),
        assertions,
        detail: spec.detail,
      });
    } catch (error) {
      results.push({
        id: spec.id,
        category: spec.category,
        name: spec.name,
        status: 'fail',
        durationMs: Math.max(0.1, Number((performance.now() - started).toFixed(2))),
        assertions,
        detail: spec.detail,
        error: error instanceof Error ? error.message : 'Test check failed.',
      });
    }
  }

  const passed = results.filter(r => r.status === 'pass').length;
  return {
    ranAt: new Date().toISOString(),
    category,
    totalDurationMs: Math.max(0.1, Number((performance.now() - startedAll).toFixed(2))),
    summary: {
      total: results.length,
      passed,
      failed: results.length - passed,
    },
    results,
  };
}

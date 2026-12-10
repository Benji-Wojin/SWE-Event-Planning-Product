import { before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

let sqlite, db, workspaceApi, projectsApi, teamApi, joinApi, accountApi, assignmentEmail;

function makeDb(raw) {
  function prepare(sql) {
    let args = [];
    const exec = () => {
      const stmt = raw.prepare(sql);
      return stmt.run(...args);
    };
    return {
      bind(...values) {
        args = values;
        return this;
      },
      async first() {
        return raw.prepare(sql).get(...args) ?? null;
      },
      async all() {
        return { results: raw.prepare(sql).all(...args) };
      },
      async run() {
        const res = exec();
        return { meta: { changes: Number(res.changes || 0) } };
      },
      _sql: sql,
      _getArgs: () => args,
    };
  }
  return {
    prepare,
    async batch(statements) {
      raw.exec('BEGIN');
      try {
        const out = [];
        for (const stmt of statements) {
          const res = raw.prepare(stmt._sql).run(...stmt._getArgs());
          out.push({ meta: { changes: Number(res.changes || 0) } });
        }
        raw.exec('COMMIT');
        return out;
      } catch (err) {
        raw.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

function post(path, body, origin = 'https://www.weftplan.com') {
  return new Request('https://www.weftplan.com' + path, {
    method: 'POST',
    headers: {
      origin,
      'x-gather-request': '1',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

function get(path) {
  return new Request('https://www.weftplan.com' + path);
}

before(async () => {
  sqlite = new DatabaseSync(':memory:');
  const drizzleDir = join(process.cwd(), 'drizzle');
  for (const name of readdirSync(drizzleDir).filter(f => f.endsWith('.sql')).sort()) {
    for (const sql of readFileSync(join(drizzleDir, name), 'utf8').split('--> statement-breakpoint')) {
      if (sql.trim()) sqlite.exec(sql);
    }
  }
  db = makeDb(sqlite);
  globalThis.__assignEnv = {
    DB: db,
    GATHER_ORIGIN: 'https://www.weftplan.com',
    GATHER_OWNER_EMAIL: 'owner@nuevaschool.org',
    GATHER_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    WEFT_PRIVATE_BETA: 'false',
    RESEND_API_KEY: 're_test_key_123',
    RESEND_EMAIL_DOMAIN: 'weftplan.com',
  };
  globalThis.__assignUser = null;

  const dir = mkdtempSync(join(tmpdir(), 'weft-assign-email-'));
  await build({
    entryPoints: {
      workspaceApi: 'app/api/workspace/route.ts',
      projectsApi: 'app/api/projects/route.ts',
      teamApi: 'app/api/team/route.ts',
      joinApi: 'app/api/join/route.ts',
      accountApi: 'app/api/account/route.ts',
      assignmentEmail: 'lib/task-assignment-email.ts',
    },
    outdir: dir,
    bundle: true,
    platform: 'node',
    format: 'esm',
    plugins: [
      {
        name: 'assign-email-mocks',
        setup(b) {
          b.onResolve({ filter: /^@\/lib\/runtime$|^@\/app\/chatgpt-auth$|^server-only$/ }, args => ({
            path: args.path,
            namespace: 'mock',
          }));
          b.onLoad({ filter: /.*/, namespace: 'mock' }, args => {
            if (args.path === '@/lib/runtime') {
              return { loader: 'js', contents: 'export const env = globalThis.__assignEnv;' };
            }
            if (args.path === '@/app/chatgpt-auth') {
              return {
                loader: 'js',
                contents: 'export async function getChatGPTUser() { return globalThis.__assignUser; }',
              };
            }
            return { loader: 'js', contents: '' };
          });
        },
      },
    ],
  });
  [workspaceApi, projectsApi, teamApi, joinApi, accountApi, assignmentEmail] = await Promise.all(
    ['workspaceApi', 'projectsApi', 'teamApi', 'joinApi', 'accountApi', 'assignmentEmail'].map(name =>
      import(pathToFileURL(join(dir, name + '.js'))),
    ),
  );
});

const OWNER = { userId: 'google:owner', email: 'owner@nuevaschool.org', displayName: 'Benji Organizer', fullName: 'Benji Organizer' };
const MAYA = { userId: 'google:maya', email: 'maya@nuevaschool.org', displayName: 'Maya Teammate', fullName: 'Maya Teammate' };
const DEV = { userId: 'google:dev', email: 'dev@nuevaschool.org', displayName: 'Dev Helper', fullName: 'Dev Helper' };

async function createProjectWithTeammate(name = 'Spring Formal') {
  globalThis.__assignUser = OWNER;
  const pRes = await projectsApi.POST(post('/api/projects', { requestId: crypto.randomUUID(), event: { name } }));
  assert.equal(pRes.status, 201);
  const { id: projectId } = await pRes.json();

  const invRes = await teamApi.POST(
    post('/api/team?project=' + projectId, {
      action: 'invite',
      email: MAYA.email,
      requestId: crypto.randomUUID(),
    }),
  );
  assert.equal(invRes.status, 200);
  const inv = (await invRes.json()).invitations.find(i => i.email === MAYA.email);
  const token = new URL(inv.link, 'https://www.weftplan.com').searchParams.get('invite');

  globalThis.__assignUser = MAYA;
  const joinRes = await joinApi.POST(post('/api/join', { token }));
  assert.equal(joinRes.status, 200);

  const memberRow = sqlite
    .prepare("SELECT actor_id FROM project_members WHERE project_id=? AND user_id=? AND revoked_at=''")
    .get(projectId, MAYA.userId);
  globalThis.__assignUser = OWNER;
  return { projectId, mayaActorId: memberRow.actor_id };
}

beforeEach(() => {
  sqlite.exec('DELETE FROM resource_usage; DELETE FROM settings;');
  globalThis.__assignEnv.RESEND_API_KEY = 're_test_key_123';
  globalThis.__assignEnv.RESEND_EMAIL_DOMAIN = 'weftplan.com';
  globalThis.__assignEnv.GATHER_ORIGIN = 'https://www.weftplan.com';
});

test('assigning a single task via addTask sends one clean Resend email with deep link and does not re-email on unrelated edits', async () => {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    sent.push({ url, headers: options.headers, body: JSON.parse(options.body) });
    return Response.json({ id: 're_msg_1' }, { status: 200 });
  };
  try {
    const { projectId, mayaActorId } = await createProjectWithTeammate('Nueva Winter Showcase');
    const ws = await (await workspaceApi.GET(get('/api/workspace?project=' + projectId))).json();

    // 1. Add a task assigned directly to Maya.
    const addRes = await workspaceApi.POST(
      post('/api/workspace?project=' + projectId, {
        method: 'addTask',
        args: [{ title: 'Confirm stage lighting', owner: mayaActorId, dueDate: '2027-01-18' }],
        revision: ws.revision,
      }),
    );
    assert.equal(addRes.status, 200);
    const added = await addRes.json();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, 'https://api.resend.com/emails');
    assert.equal(sent[0].headers['Idempotency-Key'], `weft-assign/${projectId}/${added.revision}/${MAYA.userId}`);
    assert.equal(sent[0].body.from, 'Weft <notifications@weftplan.com>');
    assert.deepEqual(sent[0].body.to, [MAYA.email]);
    assert.equal(sent[0].body.subject, 'New task in Nueva Winter Showcase: Confirm stage lighting');
    assert.match(sent[0].body.text, /Benji Organizer assigned you a task in Nueva Winter Showcase/);
    assert.match(sent[0].body.text, /Due: 2027-01-18/);
    assert.match(
      sent[0].body.text,
      new RegExp(`https://www\\.weftplan\\.com/project\\?project=${projectId}&task=${added.result.id}`),
    );
    assert.match(sent[0].body.text, /https:\/\/www\.weftplan\.com\/account/);

    // 2. Updating the same task's note without changing owner sends ZERO emails.
    const editRes = await workspaceApi.POST(
      post('/api/workspace?project=' + projectId, {
        method: 'updateTask',
        args: [added.result.id, { note: 'Check LED dimmers too' }],
        revision: added.revision,
      }),
    );
    assert.equal(editRes.status, 200);
    assert.equal(sent.length, 1);

    // 3. Self-assigning a task as the organizer sends ZERO emails.
    const afterEdit = await editRes.json();
    const selfRes = await workspaceApi.POST(
      post('/api/workspace?project=' + projectId, {
        method: 'addTask',
        args: [{ title: 'Organizer checklist', owner: 'jack' }],
        revision: afterEdit.revision,
      }),
    );
    assert.equal(selfRes.status, 200);
    assert.equal(sent.length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('bulk assignTasks batches multiple assignments into one email and strips CR/LF header injection attempts', async () => {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    sent.push({ url, body: JSON.parse(options.body) });
    return Response.json({ id: 're_msg_batch' }, { status: 200 });
  };
  try {
    const { projectId, mayaActorId } = await createProjectWithTeammate('Spring Gala\r\nBcc: evil@attacker.test');
    let ws = await (await workspaceApi.GET(get('/api/workspace?project=' + projectId))).json();

    // Create two unassigned tasks (no emails yet).
    const t1Res = await workspaceApi.POST(
      post('/api/workspace?project=' + projectId, {
        method: 'addTask',
        args: [{ title: 'Book DJ\r\nCc: phish@evil.test', owner: '' }],
        revision: ws.revision,
      }),
    );
    ws = await t1Res.json();
    const t1 = ws.result;

    const t2Res = await workspaceApi.POST(
      post('/api/workspace?project=' + projectId, {
        method: 'addTask',
        args: [{ title: 'Order photo booth', owner: '', dueDate: '2027-02-10' }],
        revision: ws.revision,
      }),
    );
    ws = await t2Res.json();
    const t2 = ws.result;
    assert.equal(sent.length, 0);

    // Bulk assign both tasks to Maya -> ONE batched email.
    const bulkRes = await workspaceApi.POST(
      post('/api/workspace?project=' + projectId, {
        method: 'assignTasks',
        args: [
          {
            owner: mayaActorId,
            tasks: [
              { id: t1.id, revision: t1.revision },
              { id: t2.id, revision: t2.revision },
            ],
          },
        ],
        revision: ws.revision,
      }),
    );
    assert.equal(bulkRes.status, 200);
    assert.equal(sent.length, 1);
    assert.doesNotMatch(sent[0].body.subject, /[\r\n]/);
    assert.match(sent[0].body.subject, /^2 new tasks assigned in Spring Gala/);
    assert.match(sent[0].body.text, /- Book DJ Cc: phish@evil\.test/);
    assert.match(sent[0].body.text, /- Order photo booth \(due 2027-02-10\)/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('account opt-out suppresses assignment emails, rejects CSRF/invalid payloads, and re-enabling resumes delivery', async () => {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    sent.push(JSON.parse(options.body));
    return Response.json({ id: 're_msg_pref' }, { status: 200 });
  };
  try {
    const { projectId, mayaActorId } = await createProjectWithTeammate('Robotics Regional');

    // Maya checks default preference (true) and turns it off.
    globalThis.__assignUser = MAYA;
    const beforePref = await (await accountApi.GET()).json();
    assert.equal(beforePref.taskAssignmentEmails, true);

    // Cross-origin CSRF and invalid payload are rejected.
    const csrfRes = await accountApi.POST(
      post('/api/account', { taskAssignmentEmails: false }, 'https://evil.example'),
    );
    assert.equal(csrfRes.status, 403);
    const badRes = await accountApi.POST(post('/api/account', { taskAssignmentEmails: 'no' }));
    assert.equal(badRes.status, 400);

    const offRes = await accountApi.POST(post('/api/account', { taskAssignmentEmails: false }));
    assert.equal(offRes.status, 200);
    assert.equal((await offRes.json()).taskAssignmentEmails, false);

    // Organizer assigns Maya a task -> zero emails sent because she opted out.
    globalThis.__assignUser = OWNER;
    let ws = await (await workspaceApi.GET(get('/api/workspace?project=' + projectId))).json();
    const res1 = await workspaceApi.POST(
      post('/api/workspace?project=' + projectId, {
        method: 'addTask',
        args: [{ title: 'Pack spare batteries', owner: mayaActorId }],
        revision: ws.revision,
      }),
    );
    assert.equal(res1.status, 200);
    ws = await res1.json();
    assert.equal(sent.length, 0);

    // Maya turns assignment emails back on -> next assignment sends cleanly.
    globalThis.__assignUser = MAYA;
    assert.equal((await accountApi.POST(post('/api/account', { taskAssignmentEmails: true }))).status, 200);

    globalThis.__assignUser = OWNER;
    const res2 = await workspaceApi.POST(
      post('/api/workspace?project=' + projectId, {
        method: 'addTask',
        args: [{ title: 'Charge driver laptop', owner: mayaActorId }],
        revision: ws.revision,
      }),
    );
    assert.equal(res2.status, 200);
    assert.equal(sent.length, 1);
    assert.match(sent[0].subject, /Charge driver laptop/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Resend outages never fail workspace saves, unconfigured Resend leaves resource_usage untouched, and daily quotas cap spam', async () => {
  const realFetch = globalThis.fetch;
  try {
    const { projectId, mayaActorId } = await createProjectWithTeammate('Science Night');
    let ws = await (await workspaceApi.GET(get('/api/workspace?project=' + projectId))).json();

    // 1. Network failure from Resend never breaks the committed workspace save.
    globalThis.fetch = async () => {
      throw new Error('Resend network outage');
    };
    const outageRes = await workspaceApi.POST(
      post('/api/workspace?project=' + projectId, {
        method: 'addTask',
        args: [{ title: 'Reserve microscopes', owner: mayaActorId }],
        revision: ws.revision,
      }),
    );
    assert.equal(outageRes.status, 200);
    ws = await outageRes.json();
    assert.equal(ws.result.title, 'Reserve microscopes');

    // 2. Per-recipient daily cap (25/day) blocks email #26 while still saving the task.
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls++;
      return Response.json({ id: 're_ok' }, { status: 200 });
    };
    const day = new Date().toISOString().slice(0, 10);
    sqlite
      .prepare('INSERT OR REPLACE INTO resource_usage (id,count) VALUES (?,25)')
      .run(`task-email-user:${MAYA.userId}:${day}`);
    const cappedRes = await workspaceApi.POST(
      post('/api/workspace?project=' + projectId, {
        method: 'addTask',
        args: [{ title: 'Print lab signage', owner: mayaActorId }],
        revision: ws.revision,
      }),
    );
    assert.equal(cappedRes.status, 200);
    ws = await cappedRes.json();
    assert.equal(fetchCalls, 0);

    // 3. Unconfigured RESEND_API_KEY performs zero DB usage writes and zero network calls.
    sqlite.exec('DELETE FROM resource_usage');
    globalThis.__assignEnv.RESEND_API_KEY = '';
    const noKeyRes = await workspaceApi.POST(
      post('/api/workspace?project=' + projectId, {
        method: 'addTask',
        args: [{ title: 'Set up registration desk', owner: mayaActorId }],
        revision: ws.revision,
      }),
    );
    assert.equal(noKeyRes.status, 200);
    assert.equal(fetchCalls, 0);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM resource_usage').get().n, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('detectNewTaskAssignments ignores self-assignments, completed tasks, archived tasks, and unchanged owners', () => {
  const beforeTasks = [
    { id: 't1', title: 'Old task', owner: 'u_maya', status: 'todo', dueDate: '', archivedAt: '' },
    { id: 't2', title: 'Reassigned', owner: 'jack', status: 'todo', dueDate: '2027-03-01', archivedAt: '' },
  ];
  const afterTasks = [
    { id: 't1', title: 'Old task edited', owner: 'u_maya', status: 'progress', dueDate: '', archivedAt: '' },
    { id: 't2', title: 'Reassigned', owner: 'u_maya', status: 'todo', dueDate: '2027-03-01', archivedAt: '' },
    { id: 't3', title: 'Self task', owner: 'jack', status: 'todo', dueDate: '', archivedAt: '' },
    { id: 't4', title: 'Already done', owner: 'u_maya', status: 'done', dueDate: '', archivedAt: '' },
    { id: 't5', title: 'Archived', owner: 'u_maya', status: 'todo', dueDate: '', archivedAt: '2027-01-01T00:00:00Z' },
    { id: 't6', title: 'Brand new for Dev', owner: 'u_dev', status: 'todo', dueDate: 'invalid', archivedAt: '' },
  ];
  const grouped = assignmentEmail.detectNewTaskAssignments(beforeTasks, afterTasks, 'jack');
  assert.deepEqual([...grouped.keys()], ['u_maya', 'u_dev']);
  assert.deepEqual(grouped.get('u_maya'), [{ id: 't2', title: 'Reassigned', dueDate: '2027-03-01' }]);
  assert.deepEqual(grouped.get('u_dev'), [{ id: 't6', title: 'Brand new for Dev', dueDate: '' }]);
});

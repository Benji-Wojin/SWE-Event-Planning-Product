import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import { build } from 'esbuild';
import '../legacy/guests.js';

let sqlite, db, infoApi, projectsApi, teamApi, joinApi;

function makeDb(raw) {
  function prepare(sql) {
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async first() { return raw.prepare(sql).get(...args) ?? null; },
      async all() { return { results: raw.prepare(sql).all(...args) }; },
      async run() { return { meta: { changes: Number(raw.prepare(sql).run(...args).changes || 0) } }; },
      _sql: sql,
      _getArgs: () => args,
    };
  }
  return {
    prepare,
    async batch(statements) {
      raw.exec('BEGIN');
      try {
        const out = statements.map(s => ({ meta: { changes: Number(raw.prepare(s._sql).run(...s._getArgs()).changes || 0) } }));
        raw.exec('COMMIT');
        return out;
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

const post = (path, body) => new Request('https://www.weftplan.com' + path, {
  method: 'POST',
  headers: { origin: 'https://www.weftplan.com', 'x-gather-request': '1', 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const get = path => new Request('https://www.weftplan.com' + path);

before(async () => {
  sqlite = new DatabaseSync(':memory:');
  const drizzleDir = join(process.cwd(), 'drizzle');
  for (const name of readdirSync(drizzleDir).filter(f => f.endsWith('.sql')).sort()) {
    for (const sql of readFileSync(join(drizzleDir, name), 'utf8').split('--> statement-breakpoint')) {
      if (sql.trim()) sqlite.exec(sql);
    }
  }
  db = makeDb(sqlite);
  globalThis.__infoNotesEnv = {
    DB: db,
    GATHER_ORIGIN: 'https://www.weftplan.com',
    GATHER_OWNER_EMAIL: 'owner@nuevaschool.org',
    GATHER_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
    WEFT_PRIVATE_BETA: 'false',
  };
  globalThis.__infoNotesUser = null;

  const dir = mkdtempSync(join(tmpdir(), 'weft-info-notes-'));
  await build({
    entryPoints: {
      infoApi: 'app/api/info/route.ts',
      projectsApi: 'app/api/projects/route.ts',
      teamApi: 'app/api/team/route.ts',
      joinApi: 'app/api/join/route.ts',
    },
    outdir: dir,
    bundle: true,
    platform: 'node',
    format: 'esm',
    plugins: [{
      name: 'info-notes-mocks',
      setup(b) {
        b.onResolve({ filter: /^@\/lib\/runtime$|^@\/app\/chatgpt-auth$|^server-only$/ }, args => ({ path: args.path, namespace: 'mock' }));
        b.onLoad({ filter: /.*/, namespace: 'mock' }, args => {
          if (args.path === '@/lib/runtime') return { loader: 'js', contents: 'export const env = globalThis.__infoNotesEnv;' };
          if (args.path === '@/app/chatgpt-auth') return { loader: 'js', contents: 'export async function getChatGPTUser() { return globalThis.__infoNotesUser; }' };
          return { loader: 'js', contents: '' };
        });
      },
    }],
  });
  [infoApi, projectsApi, teamApi, joinApi] = await Promise.all(
    ['infoApi', 'projectsApi', 'teamApi', 'joinApi'].map(name => import(pathToFileURL(join(dir, name + '.js')))),
  );
});

const OWNER = { userId: 'google:owner', email: 'owner@nuevaschool.org', displayName: 'Benji Organizer', fullName: 'Benji Organizer' };
const TEAMMATE = { userId: 'google:maya', email: 'maya@nuevaschool.org', displayName: 'Maya Teammate', fullName: 'Maya Teammate' };

test('organizer can save encrypted venue & event notes via /api/info while teammates can read them but cannot overwrite them', async () => {
  globalThis.__infoNotesUser = OWNER;
  const pRes = await projectsApi.POST(post('/api/projects', { requestId: crypto.randomUUID(), event: { name: 'Nueva Spring Showcase', location: 'Bay Meadows Commons', guestCount: 140 } }));
  assert.equal(pRes.status, 201);
  const { id: projectId } = await pRes.json();

  // Invite and join teammate.
  const invRes = await teamApi.POST(post('/api/team?project=' + projectId, { action: 'invite', email: TEAMMATE.email, requestId: crypto.randomUUID() }));
  const inv = (await invRes.json()).invitations.find(i => i.email === TEAMMATE.email);
  const token = new URL(inv.link, 'https://www.weftplan.com').searchParams.get('invite');
  globalThis.__infoNotesUser = TEAMMATE;
  assert.equal((await joinApi.POST(post('/api/join', { token }))).status, 200);

  // Initial read returns empty details shape.
  globalThis.__infoNotesUser = OWNER;
  const initial = await (await infoApi.GET(get('/api/info?project=' + projectId))).json();
  assert.equal(initial.details.venueNotes, '');

  // Organizer saves multi-line venue & event notes.
  const reqId = crypto.randomUUID();
  const saveRes = await infoApi.POST(post('/api/info?project=' + projectId, {
    action: 'eventNotes',
    revision: initial.revision,
    requestId: reqId,
    notes: {
      venueNotes: 'Bay Meadows Commons\nLoad-in starts at 4 PM through the east doors.',
      parkingAccess: 'Main garage level 2; elevator next to north lobby.',
      dressCode: 'Smart casual',
      generalNotes: 'Rain backup: move outdoor tables into atrium.',
    },
  }));
  assert.equal(saveRes.status, 200);
  const saved = await saveRes.json();
  assert.equal(saved.details.venueNotes, 'Bay Meadows Commons\nLoad-in starts at 4 PM through the east doors.');
  assert.equal(saved.details.dressCode, 'Smart casual');

  // Verify stored payload in DB is encrypted (not plaintext).
  const rawRow = sqlite.prepare('SELECT payload FROM project_info WHERE scope=?').get(projectId);
  assert.doesNotMatch(rawRow.payload, /Bay Meadows Commons/);

  // Idempotent retry with same requestId succeeds cleanly without bumping revision again.
  const retryRes = await infoApi.POST(post('/api/info?project=' + projectId, {
    action: 'eventNotes',
    revision: initial.revision,
    requestId: reqId,
    notes: {
      venueNotes: 'Bay Meadows Commons\nLoad-in starts at 4 PM through the east doors.',
      parkingAccess: 'Main garage level 2; elevator next to north lobby.',
      dressCode: 'Smart casual',
      generalNotes: 'Rain backup: move outdoor tables into atrium.',
    },
  }));
  assert.equal(retryRes.status, 200);
  assert.equal((await retryRes.json()).revision, saved.revision);

  // Teammate can read notes, but POST returns 403.
  globalThis.__infoNotesUser = TEAMMATE;
  const memberRead = await (await infoApi.GET(get('/api/info?project=' + projectId))).json();
  assert.equal(memberRead.details.parkingAccess, 'Main garage level 2; elevator next to north lobby.');
  const denied = await infoApi.POST(post('/api/info?project=' + projectId, {
    action: 'eventNotes',
    revision: saved.revision,
    requestId: crypto.randomUUID(),
    notes: { venueNotes: 'Hijacked', parkingAccess: '', dressCode: '', generalNotes: '' },
  }));
  assert.equal(denied.status, 403);
});

test('GatherInfoUI renders event date, venue, guest count, logistics, and escaped venue notes at the top of Event info', async () => {
  const source = readFileSync('legacy/info-ui.js', 'utf8');
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let html = '';
  const host = {
    isConnected: true,
    contains: () => false,
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    get innerHTML() { return html; },
    set innerHTML(v) { html = v; },
  };
  const window = { GatherGuests: globalThis.GatherGuests, GatherMode: { projectId: 'p_demo' } };
  vm.runInNewContext(source, {
    window,
    document: { hidden: false, activeElement: null },
    URLSearchParams,
    FormData,
    crypto,
    setInterval: () => 1,
    clearInterval() {},
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        revision: 2,
        identity: { actor: 'jack', name: 'Benji', admin: true },
        uploadsAvailable: true,
        guests: [],
        files: [],
        details: {
          venueNotes: 'East entrance\n<script>alert(1)</script>',
          parkingAccess: 'North garage',
          dressCode: 'Semi-formal',
          generalNotes: '',
          updatedAt: '2026-12-13T12:00:00Z',
          updatedName: 'Benji',
        },
      }),
    }),
  });
  const ui = window.GatherInfoUI.create({
    h: escape,
    openDialog() {},
    closeDialog() {},
    toast() {},
    saveLock: () => () => {},
    isDialogOpen: () => false,
    getWorkspace: () => ({
      event: {
        name: 'Nueva Spring Showcase',
        date: '2027-01-15',
        timeZone: 'America/Los_Angeles',
        location: 'Bay Meadows Commons',
        guestCount: 140,
        dietaryOutstanding: 12,
        cateringDeadline: '2027-01-08',
        outdoor: false,
        transportNeeded: true,
      },
    }),
  });
  ui.mount(host);
  await setImmediate();
  assert.match(html, /Event details &amp; venue notes/);
  assert.match(html, /Bay Meadows Commons/);
  assert.match(html, /America\/Los_Angeles/);
  assert.match(html, /140 expected/);
  assert.match(html, /12 dietary pending/);
  assert.match(html, /Organized transport/);
  assert.match(html, /Catering cutoff/);
  assert.match(html, /East entrance<br>&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /North garage/);
  assert.match(html, /Semi-formal/);
  assert.doesNotMatch(html, /<script>alert/);
});

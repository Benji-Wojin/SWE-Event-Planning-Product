import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createClient } from '@libsql/client';
import { build } from 'esbuild';
import { renderToStaticMarkup } from 'react-dom/server';
import { migrateDatabase, readMigrations } from '../scripts/migrate-vercel.mjs';

const origin = 'https://admin-tests.example';
const client = createClient({ url: 'file::memory:', intMode: 'number' });
const identity = new AsyncLocalStorage();
const owner = { userId: 'owner-u1', email: 'benjiwojin@gmail.com', displayName: 'Benji Wojin' };
const regularUser = { userId: 'regular-u2', email: 'regular@example.com', displayName: 'Regular User' };

let api, db;
const runAs = (user, fn) => identity.run(user, fn);
const req = (payload, extraHeaders = {}) => new Request(origin + '/api/admin/tests', {
  method: payload === undefined ? 'GET' : 'POST',
  headers: {
    Origin: origin,
    'Content-Type': 'application/json',
    'X-Gather-Request': '1',
    ...extraHeaders,
  },
  ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
});

before(async () => {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        export { createDatabase } from './lib/platform/database';
        export { registerAccount } from './lib/security';
        export { GET as getTests, POST as runTests } from './app/api/admin/tests/route';
        export { default as AdminTestsPage } from './app/admin/tests/page';
        export { default as AccountPage } from './app/account/page';
      `,
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    write: false,
    jsx: 'automatic',
    plugins: [{
      name: 'admin-tests-fixture',
      setup(b) {
        b.onResolve(
          { filter: /^@\/lib\/runtime$|chatgpt-auth$|^next\/(navigation|link)$|^@\/components\/theme-toggle$|^@\/app\/account\/account-client$/ },
          args => ({ path: args.path, namespace: 'fixture' }),
        );
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => {
          const contents = path.endsWith('/runtime')
            ? 'export const env = globalThis.__adminTestsEnv;'
            : path.endsWith('chatgpt-auth')
              ? 'export async function getChatGPTUser() { return globalThis.__adminTestsIdentity.getStore() ?? null; } export async function requireChatGPTUser() { const u = globalThis.__adminTestsIdentity.getStore(); if (!u) throw Object.assign(new Error("Redirect: /sign-in"), { status: 307 }); return u; } export const chatGPTSignInPath = p => "/sign-in?return_to=" + encodeURIComponent(p);'
              : path === 'next/navigation'
                ? 'export const redirect = p => { throw Object.assign(new Error("Redirect: " + p), { status: 307, location: p }); }; export const notFound = () => { throw Object.assign(new Error("Not found"), { status: 404 }); };'
                : path === 'next/link'
                  ? 'import { createElement } from "react"; export default function Link({ href, prefetch, ...props }) { return createElement("a", { ...props, href: typeof href === "string" ? href : href.pathname }); }'
                  : path.endsWith('account-client')
                    ? 'import { createElement } from "react"; export function AccountClient({ name, email }) { return createElement("div", null, name + " " + email); }'
                    : 'export const ThemeToggle = () => null;';
          return { loader: 'js', contents, resolveDir: process.cwd() };
        });
      },
    }],
  });

  globalThis.__adminTestsIdentity = identity;
  globalThis.__adminTestsEnv = {
    GATHER_ORIGIN: origin,
    GATHER_OWNER_EMAIL: owner.email,
    GATHER_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
  };

  const source = result.outputFiles[0].text.replace(
    /^(import .*? from )"([^"]+)"/gm,
    (_, prefix, name) => prefix + JSON.stringify(import.meta.resolve(name)),
  );
  api = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  db = api.createDatabase(client);
  globalThis.__adminTestsEnv.DB = db;

  const migrations = await readMigrations();
  await migrateDatabase(client, { migrations, apply: true });
  for (const user of [owner, regularUser]) {
    await runAs(user, () => api.registerAccount());
  }
});

after(() => {
  delete globalThis.__adminTestsEnv;
  delete globalThis.__adminTestsIdentity;
  client.close();
});

test('non-owners and anonymous users are blocked from /api/admin/tests and /admin/tests', async () => {
  assert.equal((await runAs(null, () => api.getTests())).status, 401);
  assert.equal((await runAs(null, () => api.runTests(req({ category: 'all' })))).status, 401);
  assert.equal((await runAs(regularUser, () => api.getTests())).status, 403);
  assert.equal((await runAs(regularUser, () => api.runTests(req({ category: 'all' })))).status, 403);

  await assert.rejects(runAs(null, () => api.AdminTestsPage()), err => err.status === 307);
  await assert.rejects(runAs(regularUser, () => api.AdminTestsPage()), err => err.status === 404);
});

test('CSRF cross-origin requests and unknown categories are rejected on POST /api/admin/tests', async () => {
  const csrf = await runAs(owner, () => api.runTests(req({ category: 'all' }, { Origin: 'https://evil.example' })));
  assert.equal(csrf.status, 403);

  const badCategory = await runAs(owner, () => api.runTests(req({ category: 'rm -rf /' })));
  assert.equal(badCategory.status, 400);
});

test('app owner can load the /admin/tests page and execute all 6 live test categories cleanly', async () => {
  const getResp = await runAs(owner, () => api.getTests());
  assert.equal(getResp.status, 200);
  const meta = await getResp.json();
  assert.equal(meta.catalog.length, 6);

  const runResp = await runAs(owner, () => api.runTests(req({ category: 'all' })));
  assert.equal(runResp.status, 200);
  const report = await runResp.json();
  assert.equal(report.summary.failed, 0, JSON.stringify(report.results.filter(r => r.status === 'fail')));
  assert.equal(report.summary.total, 18);
  assert.equal(report.summary.passed, 18);
  assert.deepEqual(
    [...new Set(report.results.map(r => r.category))].sort(),
    ['adversarial', 'black-box', 'integration', 'subsystem', 'unit', 'white-box'],
  );

  // Single-category run returns only that category
  const advResp = await runAs(owner, () => api.runTests(req({ category: 'adversarial' })));
  assert.equal(advResp.status, 200);
  const advReport = await advResp.json();
  assert.equal(advReport.summary.total, 3);
  assert.equal(advReport.summary.passed, 3);

  // SSR page renders cleanly for owner
  const pageHtml = renderToStaticMarkup(await runAs(owner, () => api.AdminTestsPage()));
  assert.match(pageHtml, /Test suite/);
  assert.match(pageHtml, /Run all live tests/);
  assert.match(pageHtml, /Black-Box Tests/);
  assert.match(pageHtml, /Adversarial Tests/);
});

test('Account page links to /admin/tests only for the app owner, never for regular accounts', async () => {
  const ownerHtml = renderToStaticMarkup(await runAs(owner, () => api.AccountPage()));
  assert.match(ownerHtml, /href="\/admin\/onboarding"/);
  assert.match(ownerHtml, /href="\/admin\/tests"[^>]*>Test suite/);

  const regularHtml = renderToStaticMarkup(await runAs(regularUser, () => api.AccountPage()));
  assert.doesNotMatch(regularHtml, /\/admin\/tests/);
  assert.doesNotMatch(regularHtml, /\/admin\/onboarding/);
  assert.match(regularHtml, /Your Weft account code/);
});

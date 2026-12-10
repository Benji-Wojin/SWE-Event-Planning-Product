'use client';
/**
 * Interactive UI for `/admin/tests` allowing the app owner to inspect test methodology
 * explanations and execute live verification checks per category or across all 6 categories.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { accountRequest } from '@/lib/account-request';
import type {
  LiveTestResult,
  TestCategory,
  TestCategoryMeta,
  TestRunReport,
} from '@/lib/admin-test-runner';

type Stats = {
  repoTestFiles: number;
  repoAutomatedTests: number;
  liveCategories: number;
  liveChecks: number;
};

export function AdminTestDashboard({
  catalog,
  stats,
}: {
  catalog: readonly TestCategoryMeta[];
  stats: Stats;
}) {
  const [running, setRunning] = useState<TestCategory | 'all' | null>(null);
  const [error, setError] = useState('');
  const [lastRunAt, setLastRunAt] = useState('');
  const [lastDurationMs, setLastDurationMs] = useState<number | null>(null);
  const [resultsById, setResultsById] = useState<Record<string, LiveTestResult>>({});

  async function runTests(category: TestCategory | 'all') {
    if (running) return;
    setRunning(category);
    setError('');
    try {
      const report = await accountRequest<TestRunReport>('/api/admin/tests', { category });
      setLastRunAt(report.ranAt);
      setLastDurationMs(report.totalDurationMs);
      setResultsById(prev => {
        const next = { ...prev };
        for (const item of report.results) next[item.id] = item;
        return next;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not run tests. Try again.');
    } finally {
      setRunning(null);
    }
  }

  const allResults = Object.values(resultsById);
  const passedCount = allResults.filter(r => r.status === 'pass').length;
  const failedCount = allResults.filter(r => r.status === 'fail').length;

  const strategyCategories = catalog.filter(c => c.axis === 'Strategy');
  const scopeCategories = catalog.filter(c => c.axis === 'Scope');

  const renderCategoryCard = (cat: TestCategoryMeta) => {
    const catResults = allResults.filter(r => r.category === cat.id);
    const catPassed = catResults.filter(r => r.status === 'pass').length;
    const catFailed = catResults.filter(r => r.status === 'fail').length;
    const isBusy = running === 'all' || running === cat.id;

    return (
      <article key={cat.id} className="space-y-3 rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold">{cat.name}</h3>
              <span className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground">
                {cat.shortTag}
              </span>
              {catResults.length > 0 && (
                <span
                  className={
                    catFailed === 0
                      ? 'rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300'
                      : 'rounded-full bg-destructive/15 px-2 py-0.5 text-xs font-medium text-destructive'
                  }
                >
                  {catFailed === 0
                    ? `${catPassed}/${catResults.length} passed`
                    : `${catFailed} failed`}
                </span>
              )}
            </div>
            <p className="text-sm leading-relaxed text-muted-foreground">{cat.plainEnglish}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={running !== null}
            onClick={() => void runTests(cat.id)}
          >
            {isBusy ? 'Running…' : `Run ${cat.name.replace(' Tests', '')}`}
          </Button>
        </div>

        <p className="text-xs leading-relaxed text-muted-foreground">
          <strong className="font-medium text-foreground">In Weft: </strong>
          {cat.howImplemented}
        </p>

        <div className="flex flex-wrap gap-2 text-xs">
          {cat.repoExamples.map(file => (
            <code key={file} className="rounded bg-muted px-2 py-0.5 font-mono text-muted-foreground">
              {file}
            </code>
          ))}
        </div>

        {catResults.length > 0 && (
          <ul className="divide-y rounded-lg border text-sm">
            {catResults.map(item => (
              <li key={item.id} className="space-y-1 px-3 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={
                        item.status === 'pass'
                          ? 'inline-block rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-xs font-semibold text-emerald-700 dark:text-emerald-300'
                          : 'inline-block rounded bg-destructive/15 px-1.5 py-0.5 font-mono text-xs font-semibold text-destructive'
                      }
                    >
                      {item.status === 'pass' ? 'PASS' : 'FAIL'}
                    </span>
                    <span className="font-medium">{item.name}</span>
                  </div>
                  <span className="tabular-nums text-xs text-muted-foreground">
                    {item.assertions} {item.assertions === 1 ? 'assertion' : 'assertions'} · {item.durationMs} ms
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">{item.detail}</p>
                {item.error && (
                  <p role="alert" className="font-mono text-xs text-destructive">
                    {item.error}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </article>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <div className="flex flex-wrap gap-4">
          <a href="/account" className="underline">Back to account</a>
          <a href="/admin/onboarding" className="underline">Usage analytics</a>
          <a href="/admin/onboarding/funnel" className="underline">Tutorial funnel</a>
        </div>
        <Button type="button" disabled={running !== null} onClick={() => void runTests('all')}>
          {running === 'all' ? 'Running all 6 categories…' : 'Run all live tests'}
        </Button>
      </div>

      <section aria-label="Test suite overview" className="space-y-3">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border bg-card p-3">
            <dt className="text-xs text-muted-foreground">Full repo test files</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums">{stats.repoTestFiles}</dd>
          </div>
          <div className="rounded-xl border bg-card p-3">
            <dt className="text-xs text-muted-foreground">Automated repo tests</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums">{stats.repoAutomatedTests.toLocaleString('en-US')}+</dd>
          </div>
          <div className="rounded-xl border bg-card p-3">
            <dt className="text-xs text-muted-foreground">Live in-app checks</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums">
              {allResults.length > 0 ? `${passedCount}/${allResults.length} pass` : `${stats.liveChecks} ready`}
            </dd>
          </div>
          <div className="rounded-xl border bg-card p-3">
            <dt className="text-xs text-muted-foreground">Last live run</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums">
              {lastDurationMs !== null ? `${lastDurationMs} ms` : '—'}
            </dd>
          </div>
        </dl>

        <p className="text-sm leading-relaxed text-muted-foreground">
          Owner-only test console. Live tests run directly against Weft’s real server modules in isolated
          in-memory workspaces—they never modify your production projects or database.
          {lastRunAt && (
            <> Last run at <time dateTime={lastRunAt}>{new Date(lastRunAt).toLocaleTimeString()}</time>
              {failedCount > 0 ? ` (${failedCount} failed)` : ' (all passing)'}.</>
          )}
        </p>

        {error && (
          <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}
      </section>

      <section aria-labelledby="axis-strategy" className="space-y-3">
        <div>
          <h2 id="axis-strategy" className="text-lg font-semibold">
            Axis 1 · Test Design Strategy (How inputs are chosen)
          </h2>
          <p className="text-sm text-muted-foreground">
            Whether you test from the public spec (Black-Box), from reading internal branches (White-Box), or like an attacker (Adversarial).
          </p>
        </div>
        <div className="space-y-3">{strategyCategories.map(renderCategoryCard)}</div>
      </section>

      <section aria-labelledby="axis-scope" className="space-y-3">
        <div>
          <h2 id="axis-scope" className="text-lg font-semibold">
            Axis 2 · System Scope (How much of Weft runs together)
          </h2>
          <p className="text-sm text-muted-foreground">
            From 1 isolated function (Unit), to a multi-module layer (Subsystem), to a complete end-to-end user journey (Integration).
          </p>
        </div>
        <div className="space-y-3">{scopeCategories.map(renderCategoryCard)}</div>
      </section>

      <details className="rounded-xl border bg-card p-4 text-sm">
        <summary className="cursor-pointer font-medium">
          Terminal commands for the complete {stats.repoTestFiles}-file repo suite
        </summary>
        <div className="mt-3 space-y-2 text-xs text-muted-foreground">
          <p>Run the 6-category showcase suite (including real SQLite migrations &amp; HTTP routes):</p>
          <pre className="overflow-x-auto rounded-lg bg-muted p-3 font-mono text-foreground">
            node --test tests/test-methodology-suite.test.mjs
          </pre>
          <p>Run TypeScript verification and all {stats.repoTestFiles} test files:</p>
          <pre className="overflow-x-auto rounded-lg bg-muted p-3 font-mono text-foreground">
            npm run typecheck &amp;&amp; npm test
          </pre>
        </div>
      </details>
    </div>
  );
}

// CT-06flow: the light paths of .github/workflows/ci.yml, read from the real file: the low-risk
// front-end path of a pull request (ledger-only-detect output `frontend`, job verify-frontend) and
// the light pushes to main (verify-reuse output `delta`). Pinned: no label triggers; the decision
// scripts are the base copy; the heavy jobs are skipped only by these outputs; verify-frontend runs
// front-end tests only and leaves no `verified-…` record; ci-gate passes a skipped heavy job only
// with the matching decision and, for front-end changes, a successful verify-frontend.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { checkWorkflows } from './check-workflows.ts';

const REPO = resolve(import.meta.dirname, '../..');
const CI = readFileSync(join(REPO, '.github/workflows/ci.yml'), 'utf8');
// Spelled from its parts: test-guard (no-skip-only) matches the dot-only text.
const ONLY = ['needs.ledger-only-detect.outputs', 'only'].join('.');
const FRONTEND = 'needs.ledger-only-detect.outputs.frontend';
const DELTA = 'needs.verify-reuse.outputs.delta';
const HEAVY = [
  'verify-unit',
  ...[1, 2, 3].map((i) => `verify-spec-${String(i)}`),
  ...[1, 2, 3].map((i) => `verify-props-${String(i)}`),
  ...[1, 2, 3].map((i) => `verify-props-sha-${String(i)}`),
  ...[1, 2, 3, 4, 5, 6].map((i) => `verify-int-${String(i)}`),
];

/** The text of one job, comment lines left out. */
function job(id: string): string {
  const at = CI.indexOf(`\n  ${id}:\n`);
  expect(at, `ci.yml has a job ${id}`).toBeGreaterThan(0);
  const rest = CI.slice(at + id.length + 5);
  const end = rest.search(/^ {2}[a-z][a-z0-9-]*:$/m);
  return (end < 0 ? rest : rest.slice(0, end))
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n');
}

function jobIf(id: string): string {
  return /^ {4}if: (.*)$/m.exec(job(id))?.[1] ?? '';
}

// --- 1. triggers and decisions -----------------------------------------------------------------

it('[CT-06flow] ci.yml runs on opened, synchronize, reopened and pushes to main, not on labels', () => {
  const on = CI.slice(CI.indexOf('\non:\n'), CI.indexOf('\nconcurrency:\n'));
  const types = on.split('\n').filter((l) => /^\s+types:/.test(l));
  expect(types.map((l) => l.trim())).toEqual(['types: [opened, synchronize, reopened]']);
  expect(on).toMatch(/\n {2}push:\n(?: {4}#.*\n)* {4}branches: \[main\]/);
});

it('[CT-06flow] the front-end decision runs the base copy only and says false when it cannot run', () => {
  const detect = job('ledger-only-detect');
  expect(detect).toContain('frontend: ${{ steps.frontend.outputs.frontend }}');
  const mentions = [...detect.matchAll(/(\S*)tools\/ci\/frontend-only\.ts/g)].map((m) => m[1]);
  expect(mentions.length).toBeGreaterThan(0);
  for (const prefix of mentions) expect(prefix).toBe('base/');
  expect(detect).toContain('|| echo "frontend=false" >> "$GITHUB_OUTPUT"');
});

it('[CT-06flow] verify-reuse asks main-delta only on a push without a reusable pass, with the history checked out', () => {
  const reuse = job('verify-reuse');
  expect(reuse).toContain('delta: ${{ steps.delta.outputs.delta }}');
  expect(reuse).toContain("fetch-depth: ${{ github.event_name == 'push' && '0' || '1' }}");
  const step = reuse.slice(reuse.indexOf('        id: delta\n'));
  expect(step).toContain(
    "if: ${{ github.event_name == 'push' && steps.find.outputs.reuse != 'true' }}",
  );
  expect(step).toContain('node tools/ci/main-delta.ts');
});

it.each(HEAVY.map((id) => ({ id })))(
  '[CT-06flow] $id is skipped by the light decisions, each read exactly',
  ({ id }) => {
    const terms = jobIf(id)
      .replace(/^\$\{\{ | \}\}$/g, '')
      .split(' && ');
    expect(terms).toEqual([
      '!cancelled()',
      "needs.verify-reuse.outputs.reuse != 'true'",
      "needs.verify-reuse.outputs.moved != 'true'",
      `${ONLY} != 'true'`,
      `${FRONTEND} != 'true'`,
      `${DELTA} == ''`,
    ]);
  },
);

it('[CT-06flow] verify-static and guard-git know nothing of the light paths', () => {
  for (const id of ['verify-static', 'guard-git']) {
    expect(jobIf(id), id).not.toMatch(/frontend|delta/);
  }
});

// --- 2. verify-frontend ------------------------------------------------------------------------

it('[CT-06flow] verify-frontend runs exactly on the front-end decisions', () => {
  expect(jobIf('verify-frontend')).toBe(
    "${{ !cancelled() && needs.verify-reuse.outputs.reuse != 'true' && " +
      `needs.verify-reuse.outputs.moved != 'true' && (${FRONTEND} == 'true' || ${DELTA} == 'frontend') }}`,
  );
  expect(job('verify-frontend')).toContain('needs: [verify-reuse, ledger-only-detect]');
});

it('[CT-06flow] verify-frontend builds and runs the front-end tests, no other tests, and leaves no reuse record', () => {
  const text = job('verify-frontend');
  const runs = [...text.matchAll(/^ {6}- run: (.*)$/gm)].map((m) => m[1]);
  expect(runs).toEqual([
    'pnpm install --frozen-lockfile',
    'pnpm build',
    'pnpm exec turbo run test --env-mode=loose --filter=@couli/admin --filter=@couli/h5',
    'pnpm --filter @couli/spec-tests run test spec/frontend/ spec/contracts/bridge-save-image-and-settlement/',
    'pnpm --filter @couli/spec-tests run test:browser',
    'pnpm --filter @couli/spec-tests run test:smoke',
  ]);
  expect(text).not.toMatch(/upload-artifact|verified-|continue-on-error|test:int|PROP_|services:/);
});

it('[CT-06flow] verify-frontend reads the browser and apt caches under the keys verify-int-4 saves', () => {
  const keys = (id: string): string[] => [
    ...new Set(
      [...job(id).matchAll(/^ +(key: (?:ms-playwright|apt-debs)-.*|echo "packages=.*)$/gm)].map(
        (m) => m[1] ?? '',
      ),
    ),
  ];
  expect(keys('verify-frontend')).toHaveLength(3);
  expect(keys('verify-frontend')).toEqual(keys('verify-int-4'));
  expect(job('verify-frontend')).not.toContain('actions/cache/save@');
});

// --- 3. ci-gate --------------------------------------------------------------------------------

type Gate = {
  event?: string;
  /** Results of single jobs; every heavy job not named is `heavy`. */
  jobs?: Record<string, string>;
  heavy?: string;
  frontendJob?: string;
  detect?: [result: string, frontend: string];
  reuse?: [result: string, delta: string];
};

function runGate(g: Gate): { status: number | null; out: string } {
  const text = job('ci-gate');
  const from = text.indexOf('        run: |\n') + '        run: |\n'.length;
  const envAt = text.indexOf('\n        env:\n');
  const script = text
    .slice(from, envAt)
    .split('\n')
    .map((l) => l.slice(10))
    .join('\n');
  const event = g.event ?? 'pull_request';
  const push = event === 'push';
  const values: Record<string, string> = {
    'github.event_name': event,
    'needs.verify-static.result': 'success',
    'needs.guard-git.result': push ? 'skipped' : 'success',
    'needs.verify-frontend.result': g.frontendJob ?? 'success',
    'needs.verify-reuse.result': g.reuse?.[0] ?? (push ? 'success' : 'skipped'),
    'needs.verify-reuse.outputs.reuse': push ? 'false' : '',
    [DELTA]: g.reuse?.[1] ?? '',
    'needs.ledger-only-detect.result': g.detect?.[0] ?? (push ? 'skipped' : 'success'),
    [ONLY]: push ? '' : 'false',
    [FRONTEND]: g.detect?.[1] ?? '',
  };
  for (const id of HEAVY) values[`needs.${id}.result`] = g.heavy ?? 'skipped';
  for (const [id, result] of Object.entries(g.jobs ?? {})) values[`needs.${id}.result`] = result;
  const env: Record<string, string> = { PATH: process.env['PATH'] ?? '' };
  for (const m of text.slice(envAt).matchAll(/^ {10}([A-Z0-9_]+): \$\{\{ (.+) \}\}$/gm)) {
    const value = values[m[2] ?? ''];
    if (value === undefined) throw new Error(`no scenario value for ${String(m[2])}`);
    env[m[1] ?? ''] = value;
  }
  const res = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
    encoding: 'utf8',
    env,
  });
  return { status: res.status, out: `${res.stdout}\n${res.stderr}` };
}

const YES: [string, string] = ['success', 'true'];
const PUSH = { event: 'push' };

const GATES: [string, Gate, 0 | 1][] = [
  ['PR: front-end change, verify-frontend passed', { detect: YES }, 0],
  ['PR: verify-frontend failed', { detect: YES, frontendJob: 'failure' }, 1],
  ['PR: verify-frontend cancelled', { detect: YES, frontendJob: 'cancelled' }, 1],
  ['PR: verify-frontend skipped', { detect: YES, frontendJob: 'skipped' }, 1],
  ['PR: detection failed after its output', { detect: ['failure', 'true'] }, 1],
  ['PR: detection cancelled', { detect: ['cancelled', 'true'] }, 1],
  ['PR: no decision', { detect: ['success', ''] }, 1],
  ['PR: frontend=false', { detect: ['success', 'false'] }, 1],
  ['PR: frontend=TRUE', { detect: ['success', 'TRUE'] }, 1],
  ['PR: a push decision does not count', { reuse: ['success', 'frontend'] }, 1],
  ['PR: verify-static failed', { detect: YES, jobs: { 'verify-static': 'failure' } }, 1],
  ['PR: verify-static skipped', { detect: YES, jobs: { 'verify-static': 'skipped' } }, 1],
  ['PR: guard-git failed', { detect: YES, jobs: { 'guard-git': 'failure' } }, 1],
  ['PR: a heavy job failed', { detect: YES, jobs: { 'verify-int-3': 'failure' } }, 1],
  ['PR: a heavy job cancelled', { detect: YES, jobs: { 'verify-unit': 'cancelled' } }, 1],
  ['PR: full run passed', { heavy: 'success', frontendJob: 'skipped' }, 0],
  ['PR: full run, verify-frontend failed', { heavy: 'success', frontendJob: 'failure' }, 1],
  ['push: ledger range', { ...PUSH, reuse: ['success', 'ledger'], frontendJob: 'skipped' }, 0],
  ['push: front-end range, passed', { ...PUSH, reuse: ['success', 'frontend'] }, 0],
  [
    'push: front-end range, verify-frontend skipped',
    { ...PUSH, reuse: ['success', 'frontend'], frontendJob: 'skipped' },
    1,
  ],
  [
    'push: front-end range, verify-frontend failed',
    { ...PUSH, reuse: ['success', 'frontend'], frontendJob: 'failure' },
    1,
  ],
  ['push: verify-reuse failed after its output', { ...PUSH, reuse: ['failure', 'ledger'] }, 1],
  ['push: verify-reuse cancelled', { ...PUSH, reuse: ['cancelled', 'frontend'] }, 1],
  ['push: empty delta', { ...PUSH, reuse: ['success', ''], frontendJob: 'skipped' }, 1],
  ['push: unknown delta', { ...PUSH, reuse: ['success', 'docs'] }, 1],
  ['push: a pull request decision does not count', { ...PUSH, detect: YES }, 1],
  [
    'push: ledger range, a heavy job failed',
    { ...PUSH, reuse: ['success', 'ledger'], jobs: { 'verify-spec-1': 'failure' } },
    1,
  ],
  [
    'push: ledger range, verify-static failed',
    { ...PUSH, reuse: ['success', 'ledger'], jobs: { 'verify-static': 'failure' } },
    1,
  ],
  ['another event', { event: 'workflow_dispatch', detect: YES, reuse: ['success', 'ledger'] }, 1],
];

it.each(GATES.map(([name, gate, exit]) => ({ name, gate, exit })))(
  '[CT-06flow] ci-gate: $name -> exit $exit',
  ({ gate, exit }) => {
    const r = runGate(gate);
    expect(r.status, r.out).toBe(exit);
  },
);

it('[CT-06flow] check-workflows reports no problem for the workflows as they are', () => {
  expect(checkWorkflows(REPO)).toEqual([]);
});

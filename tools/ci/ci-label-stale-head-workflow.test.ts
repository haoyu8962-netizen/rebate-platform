// CT-06flow (owner decision 2026-12-25, 规划/11 §7.3 row 18): labels play no part in
// .github/workflows/ci.yml, read from the real file.
//
// Pinned here:
//   1. A label event does not start the workflow, so it can neither wait for, repeat nor cancel a
//      check; nothing in the workflow branches on the event action, and no job waits for a run.
//   2. verify-reuse runs on a push to main only. On the pull request code events it is skipped and
//      every verify job runs; when it fails without an output, every verify job runs too.
//   3. verify-reuse keeps exactly its three read permissions; ci-gate is still the required check.
//
// The job conditions are evaluated as JavaScript (see `evaluate`): they use only property access,
// string literals, cancelled() and the operators ! == != && ||.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { checkWorkflows } from './check-workflows.ts';

const REPO = resolve(import.meta.dirname, '../..');
const CI = readFileSync(join(REPO, '.github/workflows/ci.yml'), 'utf8');
/** The workflow without its comment lines. */
const CODE = CI.split('\n')
  .filter((l) => !l.trim().startsWith('#'))
  .join('\n');
const CODE_EVENTS = ['opened', 'synchronize', 'reopened'];
const VERIFY_JOBS = [
  'verify-static',
  'verify-unit',
  ...[1, 2, 3].map((i) => `verify-spec-${String(i)}`),
  ...[1, 2, 3].map((i) => `verify-props-${String(i)}`),
  ...[1, 2, 3].map((i) => `verify-props-sha-${String(i)}`),
  ...[1, 2, 3, 4, 5, 6].map((i) => `verify-int-${String(i)}`),
];

/** The text of one job, comment lines left out. */
function job(id: string): string {
  const at = CODE.indexOf(`\n  ${id}:\n`);
  expect(at, `ci.yml has a job ${id}`).toBeGreaterThan(0);
  const rest = CODE.slice(at + id.length + 5);
  const end = rest.search(/^ {2}[a-z][a-z0-9-]*:$/m);
  return end < 0 ? rest : rest.slice(0, end);
}

/** The one-line `if:` of a job, without its `${{ }}` wrapper. */
function jobIf(id: string): string {
  const text = /^ {4}if: (.*)$/m.exec(job(id))?.[1] ?? '';
  expect(text, `${id} has a one-line if`).toMatch(/^[^>|]/);
  return /^\$\{\{\s*(.+?)\s*\}\}$/.exec(text)?.[1] ?? text;
}

/** The `key: value` lines of the `permissions:` block at indentation `indent` of `text`. */
function permissions(text: string, indent: number): Record<string, string> {
  const pad = ' '.repeat(indent);
  const block = new RegExp(`^${pad}permissions:\\n((?:${pad} {2}\\S.*\\n)+)`, 'm').exec(text)?.[1];
  return Object.fromEntries(
    (block ?? '')
      .split('\n')
      .filter(Boolean)
      .map((l) => l.trim().split(/:\s*/) as [string, string]),
  );
}

type Context = { github: Record<string, unknown>; needs?: Record<string, unknown> };

/**
 * Evaluates a job condition. GitHub and JavaScript agree on it for the values used here: every
 * output is a string ('' when the job was skipped or wrote none, as GitHub compares a missing one).
 * A hyphenated property (needs.verify-reuse) becomes an index.
 */
function evaluate(cond: string, ctx: Context): boolean {
  const js = cond.replace(/\.([a-z]+(?:-[a-z0-9]+)+)/g, "['$1']");
  return Boolean(runInNewContext(js, { ...ctx, cancelled: () => false }));
}

const pullRequest = (action: string): Record<string, unknown> => ({
  event_name: 'pull_request',
  ref: 'refs/pull/7/merge',
  event: { action },
});
const push = (ref: string): Record<string, unknown> => ({ event_name: 'push', ref, event: {} });

// --- 1. label events ---------------------------------------------------------------------------

it('[CT-06flow] a label event does not start ci.yml: the pull_request types are the three code events only', () => {
  const on = CODE.slice(CODE.indexOf('\non:\n'), CODE.indexOf('\npermissions:\n'));
  expect(on.trim().split('\n')).toEqual([
    'on:',
    '  pull_request:',
    '    types: [opened, synchronize, reopened]',
    '  push:',
    '    branches: [main]',
  ]);
});

it('[CT-06flow] no expression or script of ci.yml reads a label or the event action', () => {
  expect(CODE).not.toMatch(/\b(?:un)?labeled\b|github\.event\.(?:action|label)|\.labels\b/);
});

it('[CT-06flow] verify-reuse has no wait: no sleep, no polling, no pull request head lookup', () => {
  const text = job('verify-reuse');
  expect(text).not.toMatch(/\bsleep\b|\bwhile\b|\buntil\b|gh run watch|REUSE_(?:WAIT|POLL)/);
  expect(text).not.toMatch(/\/pulls\/\$/);
  const outputs = /^ {4}outputs:\n((?: {6}.*\n)+)/m.exec(text)?.[1] ?? '';
  expect(outputs.trim().split(/\n\s*/)).toEqual([
    'reuse: ${{ steps.find.outputs.reuse }}',
    'delta: ${{ steps.delta.outputs.delta }}',
  ]);
});

// --- 2. when verify-reuse runs, and what runs without it ---------------------------------------

it('[CT-06flow] verify-reuse runs on a push to main only', () => {
  const cond = jobIf('verify-reuse');
  expect(evaluate(cond, { github: push('refs/heads/main') })).toBe(true);
  expect(evaluate(cond, { github: push('refs/heads/release') })).toBe(false);
  for (const action of [...CODE_EVENTS, 'labeled', 'unlabeled'])
    expect(evaluate(cond, { github: pullRequest(action) }), action).toBe(false);
});

it.each(VERIFY_JOBS.map((id) => ({ id })))(
  '[CT-06flow] $id runs on every pull request code event, and on a push whose verify-reuse left no output',
  ({ id }) => {
    const cond = jobIf(id);
    const noReuse = { outputs: { reuse: '', delta: '' } };
    for (const action of CODE_EVENTS) {
      const needs = {
        'verify-reuse': { result: 'skipped', ...noReuse },
        'ledger-only-detect': { result: 'success', outputs: { only: 'false', frontend: 'false' } },
      };
      expect(evaluate(cond, { github: pullRequest(action), needs }), action).toBe(true);
    }
    const needs = {
      'verify-reuse': { result: 'failure', ...noReuse },
      'ledger-only-detect': { result: 'skipped', outputs: { only: '', frontend: '' } },
    };
    expect(evaluate(cond, { github: push('refs/heads/main'), needs }), 'push').toBe(true);
  },
);

// --- 3. permissions and the required check -----------------------------------------------------

it('[CT-06zzzzj] verify-reuse keeps exactly contents, actions and pull-requests read; nothing writes', () => {
  const text = job('verify-reuse');
  expect(permissions(text, 4)).toEqual({
    contents: 'read',
    actions: 'read',
    'pull-requests': 'read',
  });
  expect(permissions(CODE, 0)).toEqual({ contents: 'read' });
  expect(text).not.toMatch(/secrets\.(?!GITHUB_TOKEN\b)/);
  expect(text).not.toMatch(/(?:-X|--method)\s*(?:POST|PUT|PATCH|DELETE)/i);
});

it('[CT-06zzzzj] the required status check of ci.yml is still ci-gate, which runs always()', () => {
  const bp = JSON.parse(readFileSync(join(REPO, 'ops/branch-protection.json'), 'utf8')) as {
    rules: { type: string; parameters?: { required_status_checks?: { context: string }[] } }[];
  };
  const contexts = bp.rules
    .flatMap((r) => r.parameters?.required_status_checks ?? [])
    .map((c) => c.context);
  expect(contexts).toContain('ci-gate');
  expect(jobIf('ci-gate')).toBe('always()');
});

it('[CT-06zzzzj] check-workflows reports no problem for the workflows as they are', () => {
  expect(checkWorkflows(REPO)).toEqual([]);
});

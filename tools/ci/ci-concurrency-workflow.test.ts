// CT-06zzzze (D10-1024 B1), CT-06flow: the concurrency of .github/workflows/ci.yml, read from the
// real file. One group per ref: a new pull request event cancels the older run of the same pull
// request, and a push to main is never cancelled by the next push.
//
// The two values are evaluated as JavaScript: they use only property access, string literals and
// the operators == && ||, on which GitHub and JavaScript agree for the lowercase strings used here.
// Anything else in them fails the test instead of being guessed at.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { checkWorkflows } from './check-workflows.ts';

const REPO = resolve(import.meta.dirname, '../..');
const CI = readFileSync(join(REPO, '.github/workflows/ci.yml'), 'utf8');

type Github = { event_name: string; ref: string; event: Record<string, unknown> };

function prEvent(action: string, number = 7): Github {
  return {
    event_name: 'pull_request',
    ref: `refs/pull/${String(number)}/merge`,
    event: { action, number },
  };
}

function pushEvent(): Github {
  return { event_name: 'push', ref: 'refs/heads/main', event: {} };
}

/** The workflow-level concurrency block as key -> value. */
function concurrency(): Record<string, string> {
  const blocks = [...CI.matchAll(/^concurrency:\n((?: {2}.*\n)+)/gm)];
  expect(blocks.length, 'one workflow-level concurrency block').toBe(1);
  const out: Record<string, string> = {};
  for (const line of (blocks[0]?.[1] ?? '').split('\n')) {
    const m = /^ {2}([a-z-]+): (.*)$/.exec(line);
    if (m) out[m[1] ?? ''] = (m[2] ?? '').trim();
  }
  return out;
}

function evaluate(expr: string, github: Github): unknown {
  expect(expr, 'an expression this test can evaluate').toMatch(
    /^(?:[a-z_.()\s]|'[^']*'|==|&&|\|\|)+$/,
  );
  return runInNewContext(expr, { github });
}

function groupOf(github: Github): string {
  return (concurrency()['group'] ?? '').replace(/\$\{\{\s*(.+?)\s*\}\}/g, (_, expr: string) =>
    String(evaluate(expr, github)),
  );
}

function cancelOf(github: Github): unknown {
  const expr = /^\$\{\{\s*(.+?)\s*\}\}$/.exec(concurrency()['cancel-in-progress'] ?? '')?.[1];
  expect(expr, 'cancel-in-progress is one ${{ }} expression').toBeDefined();
  return evaluate(expr ?? '', github);
}

it('[CT-06zzzze] ci.yml keeps one workflow-level concurrency block with exactly group and cancel-in-progress', () => {
  expect(Object.keys(concurrency()).sort()).toEqual(['cancel-in-progress', 'group']);
});

it.each([
  { name: 'opened on PR #7', github: prEvent('opened'), group: 'ci-refs/pull/7/merge' },
  { name: 'synchronize on PR #7', github: prEvent('synchronize'), group: 'ci-refs/pull/7/merge' },
  { name: 'reopened on PR #7', github: prEvent('reopened'), group: 'ci-refs/pull/7/merge' },
  { name: 'another PR, #8', github: prEvent('synchronize', 8), group: 'ci-refs/pull/8/merge' },
  { name: 'push to main', github: pushEvent(), group: 'ci-refs/heads/main' },
])('[CT-06zzzze] concurrency group: $name -> $group', ({ github, group }) => {
  expect(groupOf(github)).toBe(group);
});

it.each([
  { name: 'push to main', github: pushEvent(), cancel: false },
  { name: 'opened', github: prEvent('opened'), cancel: true },
  { name: 'synchronize', github: prEvent('synchronize'), cancel: true },
  { name: 'reopened', github: prEvent('reopened'), cancel: true },
  { name: 'synchronize on PR #8', github: prEvent('synchronize', 8), cancel: true },
])('[CT-06zzzze] cancel-in-progress: $name -> $cancel', ({ github, cancel }) => {
  expect(cancelOf(github)).toBe(cancel);
});

it('[CT-06zzzze] check-workflows reports no problem for the workflows as they are', () => {
  expect(checkWorkflows(REPO)).toEqual([]);
});

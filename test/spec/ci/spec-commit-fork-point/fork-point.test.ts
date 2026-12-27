import { spawnSync } from 'node:child_process';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  cleanupFixtures,
  fixtureGit as git,
  makeRepo,
  writeFiles,
} from '../../../../tools/guard/lib/fixture-kit.ts';
import { resolveSpecBase } from '../../../../tools/guard/lib/spec-base.ts';
import { tryGit } from '../../../../tools/lib/git.ts';
import { repoRoot } from '../../../../tools/lib/paths.ts';
import { CLI_TIMEOUT, taskYaml } from '../../../../tools/ops/test-helpers.ts';

const task = 'CT-06zzzzzzzze';
const evidence = `ops/evidence/${task}.json`;
const rule = 'test/spec/catalog/item.test.ts';
const item = 'apps/api/src/modules/catalog/item.ts';
const money = 'packages/money/src/amount.ts';
const other = 'apps/api/src/modules/health/status.ts';
type Files = Record<string, string>;

afterEach(cleanupFixtures);

function commit(root: string, message: string, files: Files): string {
  writeFiles(root, files);
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', message]);
  return git(root, ['rev-parse', 'HEAD']);
}

// previous -- fork -- tip (main)
//                \-- spec -- head (task)
function branch(main: Files = { [other]: 'export const ready = true;\n' }, initial: Files = {}) {
  const { root, base: previous } = makeRepo(initial);
  const fork = commit(root, 'task ledger', {
    [`ops/tasks/${task}.yaml`]: taskYaml({
      id: task,
      paths: "\n  - 'apps/api/src/modules/catalog/**'",
      test_paths: "\n  - 'test/spec/catalog/**'",
      impl: 'claude',
      tester: 'codex',
    }),
  });
  const tip = commit(root, 'advance main', main);
  git(root, ['checkout', '-qb', `task/${task}`, fork]);
  return { root, previous, fork, tip };
}

function tests(root: string, extra: Files = {}): string {
  return commit(root, 'rule tests', {
    [rule]: "it('[AC-CT-06#1] item', () => { expect(item()).toBe(1); });\n",
    ...extra,
  });
}

function record(root: string, spec: string, files: Files = {}): string {
  return commit(root, 'record evidence', {
    [evidence]: JSON.stringify({ task, spec_commit: spec }),
    ...files,
  });
}

function guard(root: string, base: string) {
  return spawnSync(
    process.execPath,
    [join(repoRoot(), 'tools/guard/run.ts'), 'git', '--cwd', root, '--base', base, '--task', task],
    { encoding: 'utf8', env: { ...process.env, HEAD_REF: `task/${task}` } },
  );
}

it('[AC-CT-06zzzzzzzze#1] only evidence between the fork and the supplied head qualifies', () => {
  const { root, previous, tip } = branch();
  const spec = tests(root);
  const valid = record(root, spec.slice(0, 12), { [item]: 'export const item = () => 1;\n' });
  const tooEarly = record(root, previous);
  const offBranch = record(root, tip);
  git(root, ['checkout', '-q', 'main']);

  expect(resolveSpecBase(root, tip, tooEarly, task).ok).toBe(false);
  expect(resolveSpecBase(root, tip, offBranch, task).ok).toBe(false);
  expect(resolveSpecBase(root, tip, valid, task)).toMatchObject({
    ok: true,
    specCommit: spec,
    evidenceFile: evidence,
  });
});

it(
  '[AC-CT-06zzzzzzzze#2] main-only money changes count against neither task author',
  () => {
    const { root, tip } = branch({ [money]: 'export type Amount = number;\n' });
    const spec = tests(root, {
      [item]: "export function item(): number { throw new Error('NotImplemented: item'); }\n",
    });
    record(root, spec, { [item]: 'export function item(): number { return 1; }\n' });

    const result = guard(root, tip);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/^PASS path-guard$/m);
    expect(result.stdout).toMatch(/^PASS path-guard-author$/m);
  },
  CLI_TIMEOUT,
);

it(
  '[AC-CT-06zzzzzzzze#3] identical edits on main cannot hide an out-of-scope author edit',
  () => {
    const shared = { [other]: 'export const ready = false;\n' };
    const { root, tip } = branch(shared);
    const spec = tests(root, shared);
    record(root, spec);

    const result = guard(root, tip);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toMatch(/^PASS path-guard$/m);
    expect(result.stdout).toContain('FAIL path-guard-author');
    expect(result.stderr).toContain(`path-guard-author: ${other}:`);
  },
  CLI_TIMEOUT,
);

function rejection(root: string, fork: string, tip: string, head: string, spec: string) {
  expect(resolveSpecBase(root, fork, head, task)).toMatchObject({ ok: true, specCommit: spec });
  const stale = resolveSpecBase(root, tip, head, task);
  expect(stale.ok).toBe(false);
  return stale.ok ? '' : stale.reason;
}

it('[AC-CT-06zzzzzzzze#4] money added after the tests still requires the latest base', () => {
  const { root, fork, tip } = branch();
  const spec = tests(root);
  const head = record(root, spec, { [money]: 'export type Amount = number;\n' });
  expect(rejection(root, fork, tip, head, spec)).toMatch(/money|attribution|资金|归属/i);
});

it('[AC-CT-06zzzzzzzze#5] a rename out of an attribution path keeps the strict rule', () => {
  const source = 'apps/api/src/modules/Linking/owner.ts';
  const { root, fork, tip } = branch(undefined, { [source]: 'export type Owner = string;\n' });
  const spec = tests(root);
  git(root, ['mv', source, 'owner.ts']);
  const head = record(root, spec);
  expect(rejection(root, fork, tip, head, spec)).toMatch(/money|attribution|资金|归属|linking/i);
});

it('[AC-CT-06zzzzzzzze#6] a migration already in both tips still changed since the fork', () => {
  const migration = { 'db/migrations/0001_item.sql': 'SELECT 1;\n' };
  const { root, fork, tip } = branch(migration);
  const spec = tests(root, migration);
  const head = record(root, spec);
  expect(rejection(root, fork, tip, head, spec)).toMatch(/money|attribution|资金|归属|migration/i);
});

it('[AC-CT-06zzzzzzzze#7] an unreadable change list rules out the fork-point allowance', () => {
  const { root, fork, tip } = branch();
  const spec = tests(root);
  const head = record(root, spec);
  const readable = resolveSpecBase(root, tip, head, task);

  // Hide only the fixture's fork tree. Commit ancestry and the evidence at head remain readable.
  const tree = git(root, ['rev-parse', `${fork}^{tree}`]);
  const object = join(root, '.git/objects', tree.slice(0, 2), tree.slice(2));
  renameSync(object, join(root, '.git/missing-tree'));
  expect(git(root, ['merge-base', tip, head])).toBe(fork);
  expect(tryGit(['diff', '--name-only', fork, head], { cwd: root }).status).not.toBe(0);
  expect(resolveSpecBase(root, fork, head, task)).toMatchObject({ ok: true, specCommit: spec });
  expect(resolveSpecBase(root, tip, head, task).ok).toBe(false);
  expect(readable).toMatchObject({ ok: true, specCommit: spec });
});

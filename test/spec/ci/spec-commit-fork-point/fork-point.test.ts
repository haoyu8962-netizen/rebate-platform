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

import { expandBraces, matchesAny } from '../../../../tools/lib/glob.ts';
import { MONEY_PATHS } from '../../../../tools/lib/task-file.ts';

// Exercise each alternative independently, including modules grouped in a single glob.
const strictGlobs = MONEY_PATHS.flatMap(expandBraces);

function samplePath(glob: string): string {
  expect(glob).not.toBe('');
  const path = glob.replaceAll(/\*+/g, 'sample').replaceAll('?', 'x');
  expect(matchesAny(path, [glob]), glob).toBe(true);
  return path;
}

const renamed = 'renamed.ts';

// Keep both the main-only edit and the strict edit inside the task scope. An ordinary
// path violation must not be what stops a branch without usable evidence.
function strictRepo(path: string, initial: Files = {}) {
  return makeRepo({
    ...initial,
    [`ops/tasks/${task}.yaml`]: taskYaml({
      id: task,
      paths: `\n  - '${item}'\n  - '${path}'\n  - '${renamed}'`,
      test_paths: "\n  - 'test/spec/catalog/**'",
      impl: 'claude',
      tester: 'codex',
    }),
  });
}

function strictBranch(initial: Files = {}) {
  const path = samplePath(strictGlobs[0] ?? '');
  const { root, base } = strictRepo(path, initial);
  const tip = commit(root, 'advance main', { [item]: 'export const item = 1;\n' });
  git(root, ['checkout', '-qb', `task/${task}`, base]);
  return { root, tip, files: { [path]: 'export type Amount = number;\n' } };
}

function pathProblems(stderr: string): string[] {
  return stderr
    .split('\n')
    .filter((line) => /^path-guard: (?!notice:|warning:)/.test(line))
    .map((line) => line.slice('path-guard: '.length));
}

const strictScope = /money|funds?|attribution|资金|归属/i;

function expectStrictFailure(root: string, tip: string) {
  const result = guard(root, tip);
  const reason = pathProblems(result.stderr).join('\n');
  expect(reason, result.stderr).toMatch(strictScope);
  expect(reason).toMatch(/base|main|主干|基线/i);
  expect(reason).toMatch(
    /latest|current|tip|descend|ancestor|rebase|behind|on --base|最新|落后|重接|后代|祖先/i,
  );
  expect(result.stdout).toMatch(/^FAIL path-guard /m);
  expect(result.status, result.stderr).toBe(1);
}

it(
  '[AC-CT-06zzzzzzzze#8] valid evidence cannot excuse a money branch behind main',
  () => {
    const { root, tip, files } = strictBranch();
    record(root, tests(root), files);
    expectStrictFailure(root, tip);
  },
  CLI_TIMEOUT,
);

it(
  '[AC-CT-06zzzzzzzze#9] a money branch behind main fails even without evidence',
  () => {
    const { root, tip, files } = strictBranch();
    commit(root, 'implementation without evidence', files);
    expectStrictFailure(root, tip);
  },
  CLI_TIMEOUT,
);

it(
  '[AC-CT-06zzzzzzzze#10] only the out-of-scope file edited after the tests is reported',
  () => {
    const { root, tip } = branch();
    const outside = 'apps/api/src/modules/health/ping.ts';
    const spec = tests(root);
    record(root, spec, { [outside]: 'export const ping = () => 1;\n' });

    const result = guard(root, tip);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toMatch(/^FAIL path-guard /m);
    const paths = pathProblems(result.stderr).map((problem) => problem.split(':')[0]);
    expect(paths).toEqual([outside]);
    expect(result.stdout).toMatch(/^PASS path-guard-author$/m);
  },
  CLI_TIMEOUT,
);

it(
  '[AC-CT-06zzzzzzzze#11] deleting a money file still requires the latest base',
  () => {
    const path = samplePath(strictGlobs[0] ?? '');
    const { root, fork, tip } = branch(undefined, { [path]: 'export type Amount = number;\n' });
    const spec = tests(root);
    git(root, ['rm', '--', path]);
    const head = record(root, spec);
    expect(rejection(root, fork, tip, head, spec)).toMatch(strictScope);
    expectStrictFailure(root, tip);
  },
  CLI_TIMEOUT,
);

it.each(strictGlobs)(
  '[AC-CT-06zzzzzzzze#12] a change matching %s requires the latest base',
  (glob) => {
    const { root, fork, tip } = branch();
    const spec = tests(root);
    const head = record(root, spec, { [samplePath(glob)]: 'sample change\n' });
    expect(rejection(root, fork, tip, head, spec)).toMatch(strictScope);
    expectStrictFailure(root, tip);
  },
  CLI_TIMEOUT,
);

it(
  '[AC-CT-06zzzzzzzze#13] without evidence main-only files affect neither scope nor money checks',
  () => {
    const path = samplePath(strictGlobs[0] ?? '');
    const { root, tip } = branch({
      [other]: 'export const ready = true;\n',
      [path]: 'export type Amount = number;\n',
    });
    commit(root, 'in-scope implementation', { [item]: 'export const item = 1;\n' });

    const result = guard(root, tip);
    expect(pathProblems(result.stderr)).toEqual([]);
    expect(result.stdout, result.stderr).toMatch(/^PASS path-guard$/m);
    expect(result.status, result.stderr).toBe(0);
  },
  CLI_TIMEOUT,
);

it.each([
  { label: 'invalid JSON', content: () => '{' },
  {
    label: 'another task',
    content: (spec: string) => JSON.stringify({ task: 'CT-06a', spec_commit: spec }),
  },
  {
    label: 'malformed commit id',
    content: () => JSON.stringify({ task, spec_commit: 'HEAD' }),
  },
  {
    label: 'missing commit',
    content: () => JSON.stringify({ task, spec_commit: 'f'.repeat(40) }),
  },
  {
    label: 'commit outside the head ancestry',
    content: (_spec: string, tip: string) => JSON.stringify({ task, spec_commit: tip }),
  },
])(
  '[AC-CT-06zzzzzzzze#14] $label cannot excuse a money branch behind main',
  ({ content }) => {
    const { root, tip, files } = strictBranch();
    const spec = commit(root, 'in-scope skeleton', {
      [item]: "export function item(): number { throw new Error('NotImplemented: item'); }\n",
    });
    commit(root, 'invalid evidence', { ...files, [evidence]: content(spec, tip) });
    expectStrictFailure(root, tip);
  },
  CLI_TIMEOUT,
);

it(
  '[AC-CT-06zzzzzzzze#15] without evidence identical money edits on both branches still count',
  () => {
    const path = samplePath(strictGlobs[0] ?? '');
    const { root, base } = strictRepo(path, { [path]: 'export type Amount = string;\n' });
    const shared = { [path]: 'export type Amount = number;\n' };
    const tip = commit(root, 'main changes amount', shared);
    git(root, ['checkout', '-qb', `task/${task}`, base]);
    commit(root, 'task independently changes amount', shared);

    expect(git(root, ['diff', '--name-only', tip, 'HEAD'])).toBe('');
    expectStrictFailure(root, tip);
  },
  CLI_TIMEOUT,
);

it(
  '[AC-CT-06zzzzzzzze#16] without evidence a rename still counts its original money path',
  () => {
    const path = samplePath(strictGlobs[0] ?? '');
    const { root, tip } = strictBranch({ [path]: 'export type Amount = number;\n' });
    git(root, ['mv', path, renamed]);
    commit(root, 'move amount out of its original directory', {});
    expectStrictFailure(root, tip);
  },
  CLI_TIMEOUT,
);

it(
  '[AC-CT-06zzzzzzzze#17] without evidence unrelated histories require the latest base',
  () => {
    const path = samplePath(strictGlobs[0] ?? '');
    const { root, base: tip } = strictRepo(path);
    git(root, ['checkout', '-q', '--orphan', `task/${task}`]);
    commit(root, 'independent task root', { [path]: 'export type Amount = number;\n' });

    expect(tryGit(['merge-base', tip, 'HEAD'], { cwd: root }).status).toBe(1);
    expectStrictFailure(root, tip);
  },
  CLI_TIMEOUT,
);

// CT-06flow: verify-static leaves out typecheck, lint and depcruise only when nothing but plain
// metadata changed since a commit of main that passed (tools/ci/metadata-static.ts). The steps are
// read from the real ci.yml; the two steps that call the script are executed with bash against a
// fixture repository under .tmp/, with a fake `gh` and the real Prettier.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { metadataFiles } from './metadata-static.ts';

const REPO = resolve(import.meta.dirname, '../..');
const SCRATCH = join(REPO, '.tmp', `ci-metadata-static-${process.pid}`);
const FIXTURE = join(SCRATCH, 'repo');
const BIN = join(SCRATCH, 'bin');
const OUTPUT = join(SCRATCH, 'github-output');
const GH_REPO = 'o/r';
const TIMEOUT_MS = 120_000;
const ENV = {
  PATH: `${BIN}:${process.env['PATH'] ?? ''}`,
  HOME: SCRATCH,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};

// --- the real workflow -------------------------------------------------------------------------

const CI = readFileSync(join(REPO, '.github/workflows/ci.yml'), 'utf8');
const JOB = (/\n {2}verify-static:\n([\s\S]*?)\n {2}[a-z][a-z0-9-]*:\n/.exec(CI)?.[1] ?? '')
  .split('\n')
  .filter((l) => !l.trim().startsWith('#'))
  .join('\n');
const STEPS = JOB.split(/\n {6}- /)
  .slice(1)
  .map((text) => {
    const key = (name: string): string =>
      new RegExp(`^(?: {8})?${name}: (.*)$`, 'm').exec(text)?.[1] ?? '';
    const block = /^(?: {8})?run: \|\n((?: {10}.*(?:\n|$))+)/m.exec(text)?.[1];
    return {
      text,
      label: key('name') || key('uses').replace(/@.*/, '') || key('id') || key('run'),
      cond: key('if'),
      run: block === undefined ? key('run') : block.replace(/^ {10}/gm, ''),
    };
  });
const JUDGE = 'Judge whether only plain metadata changed since the last passed commit of main';
const FORMAT = 'Format check of the changed ledgers and docs';
const FULL = "${{ steps.metadata.outputs.base == '' }}";
const LIGHT = "${{ steps.metadata.outputs.base != '' }}";

function step(label: string): (typeof STEPS)[number] {
  const found = STEPS.filter((s) => s.label === label);
  expect(found, `one step ${label}`).toHaveLength(1);
  return found[0] as (typeof STEPS)[number];
}

it('[CT-06flow] verify-static: only typecheck, lint, format:check, depcruise and the pass record depend on the decision', () => {
  expect(STEPS.map((s) => [s.label, s.label === JUDGE ? 'judge' : s.cond])).toEqual([
    ['actions/checkout', ''],
    ['tested', ''],
    ['pnpm/action-setup', ''],
    ['actions/setup-node', ''],
    [JUDGE, 'judge'],
    ['Check out the planning repository', ''],
    ['pnpm install --frozen-lockfile', ''],
    ['pnpm run typecheck', FULL],
    ['pnpm run lint', FULL],
    ['pnpm run format:check', FULL],
    [FORMAT, LIGHT],
    ['pnpm run depcruise', FULL],
    ['pnpm run lint:migrations', ''],
    ['pnpm run contracts:check', ''],
    ['pnpm run guard:static', ''],
    ['Task ledger check', ''],
    ['Client vectors manifest', ''],
    ['TOKENS-LAG (H5, warn only)', ''],
    ['actions/upload-artifact', FULL],
  ]);
  expect(JOB).not.toContain('continue-on-error');
});

it('[CT-06flow] verify-static keeps its if, reads only, and gives the token to the judging step alone', () => {
  expect(JOB).toContain('    needs: [verify-reuse, ledger-only-detect]\n');
  expect(JOB).toContain(
    "    if: ${{ !cancelled() && needs.verify-reuse.outputs.reuse != 'true' }}\n",
  );
  expect(JOB).toContain('    permissions:\n      contents: read\n      actions: read\n    steps:');
  const withToken = STEPS.filter((s) => /GH_TOKEN|github\.token|secrets\./.test(s.text));
  expect(withToken.map((s) => s.label)).toEqual([JUDGE]);
  // Values reach the scripts through the environment, never through the script text.
  for (const label of [JUDGE, FORMAT]) expect(step(label).run).not.toContain('${{');
});

it.each([
  { name: 'PR: ledgers and docs', detected: 'true', delta: '', runs: true },
  { name: 'PR: anything else', detected: 'false', delta: '', runs: false },
  { name: 'PR: no decision', detected: '', delta: '', runs: false },
  { name: 'push: ledger range', detected: '', delta: 'ledger', runs: true },
  { name: 'push: front-end range', detected: '', delta: 'frontend', runs: false },
  { name: 'push: unknown range', detected: '', delta: '', runs: false },
])('[CT-06flow] the judging step runs only after a trusted decision: $name', (c) => {
  const js = step(JUDGE)
    .cond.replace(/^\$\{\{ | \}\}$/g, '')
    .replace(/\.([a-z]+(?:-[a-z0-9]+)+)/g, "['$1']");
  const needs = {
    'ledger-only-detect': { outputs: { only: c.detected } },
    'verify-reuse': { outputs: { delta: c.delta } },
  };
  expect(runInNewContext(js, { needs })).toBe(c.runs);
});

// --- the fixture -------------------------------------------------------------------------------

function git(...args: string[]): string {
  const res = spawnSync('git', ['-C', FIXTURE, ...args], { encoding: 'utf8', env: ENV });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

function put(path: string, text: string): void {
  mkdirSync(dirname(join(FIXTURE, path)), { recursive: true });
  writeFileSync(join(FIXTURE, path), text);
}

const LEDGER = 'ops/tasks/A1-01.yaml';
const DOC = 'docs/guide.md';
const CODE = 'apps/api/src/x.ts';
const GOOD = 'id: A1-01\ntitle: x\nstatus: done\n';

/** Commits `change` on top of `from` and leaves it checked out. */
function commit(from: string, change: () => void): string {
  git('checkout', '-q', '--detach', from);
  change();
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'change');
  return git('rev-parse', 'HEAD');
}

type Run = { status: number | null; log: string };

/** Runs the script of a step as the runner does, on the fixture as the workspace. */
function runStep(label: string, env: Record<string, string>): Run {
  const res = spawnSync('bash', ['--noprofile', '--norc', '-e', '-c', step(label).run], {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...ENV, GITHUB_WORKSPACE: FIXTURE, GITHUB_OUTPUT: OUTPUT, ...env },
  });
  return { status: res.status, log: `${res.stdout}\n${res.stderr}` };
}

/** The `base` output of the judging step for the checked out commit; gh answers `answer`. */
function judge(answer: string, code = 0): string {
  writeFileSync(join(BIN, 'answer'), answer);
  writeFileSync(join(BIN, 'gh'), `#!/bin/sh\ncat '${join(BIN, 'answer')}'\nexit ${String(code)}\n`);
  chmodSync(join(BIN, 'gh'), 0o755);
  writeFileSync(OUTPUT, '');
  const r = runStep(JUDGE, { GH_TOKEN: 'not-a-real-token', REPO: GH_REPO });
  expect(r.status, r.log).toBe(0);
  const lines = readFileSync(OUTPUT, 'utf8').trim().split('\n');
  expect(lines, r.log).toHaveLength(1);
  return (lines[0] ?? '').replace(/^base=/, '');
}

function passed(sha: string, over: Record<string, unknown> = {}): string {
  const run = {
    head_sha: sha,
    event: 'push',
    head_branch: 'main',
    status: 'completed',
    conclusion: 'success',
    head_repository: { full_name: GH_REPO },
    ...over,
  };
  return JSON.stringify({ workflow_runs: [run] });
}

let base = '';

beforeAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(FIXTURE, { recursive: true });
  mkdirSync(BIN, { recursive: true });
  git('init', '-q', '-b', 'main');
  put(LEDGER, 'id: A1-01\ntitle: x\nstatus: todo\n');
  put(DOC, '# guide\n\nSome text that is long enough for a rename to be found.\n');
  put(CODE, 'export const x = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  base = git('rev-parse', 'HEAD');
}, TIMEOUT_MS);

afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

// --- which changes count -----------------------------------------------------------------------

it('[CT-06flow] plain metadata: ledgers and documents added, edited or deleted; deleted ones are not format-checked', () => {
  const head = commit(base, () => {
    put(LEDGER, GOOD);
    put('ops/tasks/CT-06flow.yaml', GOOD);
    put('docs/qa/检查清单.md', '# x\n');
    rmSync(join(FIXTURE, DOC));
  });
  expect(metadataFiles({ repo: FIXTURE, base, head }).sort()).toEqual(
    [LEDGER, 'ops/tasks/CT-06flow.yaml', 'docs/qa/检查清单.md'].sort(),
  );
});

const NOT_PLAIN: [string, () => void][] = [
  ['nothing changed', () => undefined],
  ['code', () => put(CODE, 'export const x = 2;\n')],
  ['a ledger with code', () => [put(LEDGER, GOOD), put(CODE, 'export const x = 2;\n')]],
  ['docs/research', () => put('docs/research/a.md', '# a\n')],
  ['a script under docs', () => put('docs/a.ts', 'export {};\n')],
  ['agent rules under docs', () => put('docs/AGENTS.md', '# a\n')],
  ['a ledger without a task number', () => put('ops/tasks/notes.yaml', GOOD)],
  ['a ledger named like a glob', () => put('ops/tasks/*.yaml', GOOD)],
  ['a file named like an option', () => put('--write', 'x\n')],
  ['a line break in a name', () => put('docs/a\nb.md', '# a\n')],
  ['evidence', () => put('ops/evidence/A1-01.json', '{}\n')],
  ['an executable document', () => chmodSync(join(FIXTURE, DOC), 0o755)],
  ['a renamed document', () => renameSync(join(FIXTURE, DOC), join(FIXTURE, 'docs/other.md'))],
  ['a symbolic link', () => symlinkSync('guide.md', join(FIXTURE, 'docs/link.md'))],
];

it.each(NOT_PLAIN.map(([name, change]) => ({ name, change })))(
  '[CT-06flow] every static check runs: $name',
  ({ change }) => {
    const head = commit(base, () => void change());
    expect(() => metadataFiles({ repo: FIXTURE, base, head })).toThrow(
      /not plain metadata|no path changed/,
    );
    expect(judge(passed(base))).toBe('');
  },
  TIMEOUT_MS,
);

// --- which commit of main counts ---------------------------------------------------------------

it(
  '[CT-06flow] push: the base is the nearest passed ancestor, and everything since then is judged',
  () => {
    const code = commit(base, () => put(CODE, 'export const x = 3;\n'));
    commit(code, () => put(LEDGER, GOOD));
    expect(judge(passed(code))).toBe(code);
    // The run of the code commit did not pass: the ledger commit on top must not hide it.
    expect(judge(passed(base))).toBe('');
  },
  TIMEOUT_MS,
);

it(
  '[CT-06flow] pull request: the merge commit is judged along main, its first parent',
  () => {
    const branch = commit(base, () => put(LEDGER, GOOD));
    const merge = (main: string): void => {
      git('checkout', '-q', '--detach', main);
      git('merge', '-q', '--no-ff', '-m', 'merge', branch);
    };
    const docs = commit(base, () => put(DOC, '# guide, edited\n'));
    merge(docs);
    expect(judge(passed(docs))).toBe(docs);
    expect(judge(passed(base)), 'main moved on by a document').toBe(base);
    expect(judge(passed(branch)), 'the branch is not main').toBe('');
    const code = commit(base, () => put(CODE, 'export const x = 4;\n'));
    merge(code);
    expect(judge(passed(base)), 'main moved on by code that has not passed yet').toBe('');
    expect(judge(passed(code))).toBe(code);
  },
  TIMEOUT_MS,
);

it(
  '[CT-06flow] no usable answer about main means every static check runs',
  () => {
    commit(base, () => put(LEDGER, GOOD));
    expect(judge(passed(base)), 'the control case').toBe(base);
    expect(judge(passed(base), 1), 'gh fails').toBe('');
    expect(judge('not json'), 'not JSON').toBe('');
    expect(judge('{}'), 'no run list').toBe('');
    expect(judge('{"workflow_runs":[]}'), 'no passed run').toBe('');
    for (const over of [
      { conclusion: 'cancelled' },
      { conclusion: 'failure' },
      { status: 'in_progress', conclusion: null },
      { event: 'pull_request' },
      { head_branch: 'other' },
      { head_repository: { full_name: 'evil/r' } },
    ]) {
      expect(judge(passed(base, over)), JSON.stringify(over)).toBe('');
    }
  },
  TIMEOUT_MS,
);

// --- the format check --------------------------------------------------------------------------

it(
  '[CT-06flow] the format step checks the changed files only and hands on every failure',
  () => {
    const format = (from = base): Run => runStep(FORMAT, { BASE: from });
    commit(base, () => put(LEDGER, GOOD));
    expect(format()).toMatchObject({ status: 0 });

    const ugly = commit(base, () => put(LEDGER, 'id:    A1-01\ntitle: x\n'));
    const bad = format();
    expect(bad.status, bad.log).toBe(1);
    expect(bad.log).toContain(LEDGER);

    commit(ugly, () => put('ops/tasks/A1-02.yaml', GOOD));
    expect(format(ugly), 'an unchanged file is not checked').toMatchObject({ status: 0 });

    commit(base, () => put(LEDGER, 'id: [\n'));
    expect(format().status, 'a file Prettier cannot parse').toBe(2);

    commit(base, () => rmSync(join(FIXTURE, LEDGER)));
    expect(format(), 'only a deletion').toMatchObject({ status: 0 });

    commit(base, () => put(CODE, 'export const x = 5;\n'));
    expect(format().status, 'a range that is not metadata').toBe(2);
    expect(format('').status, 'no base').toBe(2);
  },
  TIMEOUT_MS,
);

// CT-06flow: tools/ci/frontend-only.ts (which pull requests take the light front-end path) and
// tools/ci/main-delta.ts (what a push to main may skip). Every doubt must come out as a full run.
//
// Fixture: a git repository under .tmp/ with one base commit and one commit per scenario on top of
// it; the push cases use a linear history and a fake `gh` that answers a fixed run list.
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
import { afterAll, beforeAll, expect, it } from 'vitest';
import { detectFrontendOnly } from './frontend-only.ts';
import { decideDelta, passedCommits } from './main-delta.ts';

const REPO = resolve(import.meta.dirname, '../..');
const SCRATCH = join(REPO, '.tmp', `ci-frontend-only-${process.pid}`);
const FIXTURE = join(SCRATCH, 'repo');
const GH_REPO = 'o/r';
const HOOK_TIMEOUT_MS = 120_000;

const ENV = {
  PATH: process.env['PATH'] ?? '',
  HOME: SCRATCH,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};

function git(...args: string[]): string {
  const res = spawnSync('git', ['-C', FIXTURE, ...args], { encoding: 'utf8', env: ENV });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

function put(path: string, text: string | Buffer): void {
  mkdirSync(dirname(join(FIXTURE, path)), { recursive: true });
  writeFileSync(join(FIXTURE, path), text);
}

const PAGE = 'apps/admin/src/pages/app-versions/CreateDialog.tsx';
const PAGE_TEST = 'apps/admin/src/pages/app-versions/CreateDialog.test.tsx';
const MODEL = 'apps/admin/src/pages/app-versions/model.ts';
const H5_PAGE = 'apps/h5/src/entries/app/pages/help/help-page.tsx';
const SPEC = 'test/spec/frontend/admin-app-versions-create/create.test.ts';
const API = 'apps/api/src/modules/health/health.ts';
const LEDGER = 'ops/tasks/F1-10ha.yaml';
const EVIDENCE = 'ops/evidence/F1-10ha.json';
const TEXTS = 'apps/admin/src/texts/app-versions.ts';
/** A plain page that already checks a permission. */
const GUARDED = 'apps/admin/src/pages/home-config/HomeConfigPage.tsx';
const GUARD = "const allowed = access.can('content.page');\n";
const GUARDED_TEXT = `${GUARD}if (allowed) loadAll();\nexport const title = '标题';\n`;

const BASE_FILES = [
  PAGE,
  PAGE_TEST,
  MODEL,
  H5_PAGE,
  SPEC,
  API,
  LEDGER,
  'ops/tasks/A1-01.yaml',
  'docs/guide.md',
  'package.json',
  'apps/admin/src/App.tsx',
  'apps/admin/src/pages/withdrawals/List.tsx',
];

type Step = () => void;
const edit =
  (...paths: string[]): Step =>
  () => {
    for (const p of paths) put(p, `// changed ${p}\n`);
  };
const remove =
  (path: string): Step =>
  () =>
    rmSync(join(FIXTURE, path));
const move =
  (from: string, to: string): Step =>
  () => {
    mkdirSync(dirname(join(FIXTURE, to)), { recursive: true });
    renameSync(join(FIXTURE, from), join(FIXTURE, to));
  };

/** Commits `steps` on top of `from` and returns the commit. */
function commit(from: string, ...steps: Step[]): string {
  git('checkout', '-q', '--detach', from);
  for (const step of steps) step();
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'change');
  return git('rev-parse', 'HEAD');
}

let base = '';

beforeAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(FIXTURE, { recursive: true });
  git('init', '-q', '-b', 'main');
  // Distinct contents, long enough for git to recognise a rename.
  for (const p of BASE_FILES) put(p, `// ${p}\n`.repeat(5));
  put(GUARDED, GUARDED_TEXT);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  base = git('rev-parse', 'HEAD');
}, HOOK_TIMEOUT_MS);

afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

// --- 1. pull requests --------------------------------------------------------------------------

const LIGHT: [string, Step[]][] = [
  ['an admin page', [edit(PAGE)]],
  ['an H5 page', [edit(H5_PAGE)]],
  ['the base style sheet', [edit('apps/h5/src/shared/styles/index.css')]],
  [
    'the colours of #1387',
    [
      edit(
        'apps/admin/src/theme.ts',
        'apps/admin/src/components/search/search.css',
        'apps/admin/src/pages/dashboard/dashboard.css',
      ),
    ],
  ],
  [
    'a page whose unchanged lines check a permission',
    [() => put(GUARDED, GUARDED_TEXT.replace('标题', '新标题'))],
  ],
  ['a page deleted', [edit(PAGE), remove(MODEL)]],
  [
    'the files of #1348: page, unit test, model, texts, new rule tests, ledger, evidence',
    [
      edit(
        PAGE,
        PAGE_TEST,
        MODEL,
        'apps/admin/src/texts/app-versions.ts',
        'test/spec/frontend/admin-app-versions-create/choices.ts',
        'test/spec/frontend/admin-app-versions-create/more.test.ts',
        'test/spec/frontend/admin-app-versions-create/dialog.browser.test.tsx',
        LEDGER,
        EVIDENCE,
      ),
    ],
  ],
];

it.each(LIGHT.map(([name, steps]) => ({ name, steps })))(
  '[CT-06flow] a low-risk front-end change takes the light path: $name',
  ({ steps }) => {
    const r = detectFrontendOnly({ repo: FIXTURE, base, head: commit(base, ...steps) });
    expect(r.frontendOnly, r.reason).toBe(true);
  },
);

const FULL: [string, Step[]][] = [
  ['no change at all', []],
  ['only a ledger', [edit(LEDGER)]],
  ['only a new rule test', [edit('test/spec/frontend/admin-app-versions-create/n.test.ts')]],
  ['a frozen rule test modified', [edit(PAGE, SPEC)]],
  ['a frozen rule test deleted', [edit(PAGE), remove(SPEC)]],
  [
    'a frozen rule test renamed',
    [edit(PAGE), move(SPEC, 'test/spec/frontend/admin-app-versions-create/other.test.ts')],
  ],
  [
    'a new front-end integration test',
    [edit(PAGE, 'test/spec/frontend/admin-app-versions-create/a.int.test.ts')],
  ],
  [
    'a rule test no Vitest project runs',
    [edit(PAGE, 'test/spec/frontend/admin-app-versions-create/dialog.test.tsx')],
  ],
  [
    'an integration test beside an admin page, which no Vitest project runs',
    [edit(PAGE, 'apps/admin/src/pages/app-versions/save.int.test.ts')],
  ],
  [
    'an integration test beside an H5 page, which no Vitest project runs',
    [edit(H5_PAGE, 'apps/h5/src/entries/app/pages/help/help.int.test.ts')],
  ],
  ['only a document', [edit('docs/guide.md')]],
  [
    'a permission sentence in a plain dictionary',
    [() => put(TEXTS, "export const t = '无权限执行该操作，权限可能已被收回。';\n")],
  ],
  [
    'a billing sentence in a plain dictionary',
    [() => put(TEXTS, "export const t = '每次通知都会给用户发短信，按条计费。';\n")],
  ],
  [
    'only the use of a permission variable changed',
    [() => put(GUARDED, `${GUARD}if (true) loadAll();\nexport const title = '标题';\n`)],
  ],
  ['a unit test deleted', [edit(PAGE), remove(PAGE_TEST)]],
  ['a file moved to another directory', [move(MODEL, 'apps/admin/src/pages/messages/model.ts')]],
  ['a back-end file moved into a page', [move(API, 'apps/admin/src/pages/messages/h.ts')]],
  ['a plain API module', [edit(API)]],
  ['a page and a plain API module', [edit(PAGE, API)]],
  ['a page and docs', [edit(PAGE, 'docs/guide.md')]],
  ['a page and the ledgers of two tasks', [edit(PAGE, LEDGER, 'ops/tasks/A1-01.yaml')]],
  ['a ledger deleted', [edit(PAGE), remove(LEDGER)]],
  ['a page and package.json', [edit(PAGE, 'package.json')]],
  ['a page and a workflow', [edit(PAGE, '.github/workflows/ci.yml')]],
  ['a page and another package', [edit(PAGE, 'packages/bridge-sdk/src/index.ts')]],
  ['a page and a tool', [edit(PAGE, 'tools/ci/frontend-only.ts')]],
  ['a page and an app configuration', [edit(PAGE, 'apps/admin/vite.config.ts')]],
  ['the shared application shell', [edit('apps/admin/src/App.tsx')]],
  ['the shared API client', [edit(PAGE, 'apps/admin/src/api/client.ts')]],
  ['the withdrawals page', [edit('apps/admin/src/pages/withdrawals/List.tsx')]],
  ['a permission check removed', [() => put(GUARDED, "export const title = '标题';\n")]],
  ['a permission check added', [() => put(PAGE, GUARD)]],
  ['a promise in a plain dictionary', [() => put(TEXTS, "export const t = '提现秒到账';\n")]],
  ['the style sheet of the sign-in page', [edit('apps/admin/src/pages/login/login.css')]],
  ['a style sheet in an unknown directory', [edit('apps/h5/src/styles/x.css')]],
  ['an unknown page', [edit('apps/admin/src/pages/brand-new/Page.tsx')]],
  ['a generated file', [edit('apps/admin/src/pages/app-versions/x.gen.ts')]],
  [
    'an image',
    [edit(PAGE), () => put('apps/admin/src/pages/app-versions/a.png', Buffer.from([137, 80, 0]))],
  ],
  [
    'a symbolic link',
    [
      edit(PAGE),
      () => symlinkSync('model.ts', join(FIXTURE, 'apps/admin/src/pages/app-versions/link.ts')),
    ],
  ],
  [
    'a page turned into a symbolic link',
    [remove(PAGE), () => symlinkSync('model.ts', join(FIXTURE, PAGE))],
  ],
  ['a page made executable', [() => chmodSync(join(FIXTURE, PAGE), 0o755)]],
];

it.each(FULL.map(([name, steps]) => ({ name, steps })))(
  '[CT-06flow] every job runs: $name',
  ({ steps }) => {
    const r = detectFrontendOnly({ repo: FIXTURE, base, head: commit(base, ...steps) });
    expect(r.frontendOnly, r.reason).toBe(false);
    expect(r.reason).toMatch(/\S/);
  },
);

function cli(script: string, args: string[], path = ENV.PATH): { out: string; output: string } {
  const file = join(SCRATCH, 'github-output');
  writeFileSync(file, '');
  const res = spawnSync(process.execPath, [join(REPO, 'tools/ci', script), ...args], {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...ENV, PATH: path, GITHUB_OUTPUT: file },
  });
  expect(res.status, res.stderr).toBe(0);
  return { out: res.stdout, output: readFileSync(file, 'utf8') };
}

it('[CT-06flow] frontend-only CLI writes frontend=true / false, and false with exit 0 on any error', () => {
  const page = commit(base, edit(PAGE));
  const yes = cli('frontend-only.ts', ['--repo', FIXTURE, '--base', base, '--head', page]);
  expect(yes).toEqual({ out: 'frontend=true\n', output: 'frontend=true\n' });
  for (const args of [
    [],
    ['--unknown'],
    ['--repo', FIXTURE, '--base', base, '--head', 'main'],
    ['--repo', FIXTURE, '--base', '0'.repeat(40), '--head', page],
    ['--repo', join(SCRATCH, 'none'), '--base', base, '--head', page],
  ]) {
    const no = cli('frontend-only.ts', args);
    expect(no, args.join(' ')).toEqual({ out: 'frontend=false\n', output: 'frontend=false\n' });
  }
});

// --- 2. pushes to main -------------------------------------------------------------------------

function apiRun(sha: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    head_sha: sha,
    event: 'push',
    head_branch: 'main',
    status: 'completed',
    conclusion: 'success',
    head_repository: { full_name: GH_REPO },
    ...over,
  };
}

it('[CT-06flow] passedCommits takes only completed, successful push runs of main of this repository', () => {
  const sha = (c: string): string => c.repeat(40);
  const answer = {
    workflow_runs: [
      apiRun(sha('a')),
      apiRun(sha('b'), { conclusion: 'failure' }),
      apiRun(sha('c'), { conclusion: 'cancelled' }),
      apiRun(sha('d'), { status: 'in_progress', conclusion: null }),
      apiRun(sha('e'), { event: 'pull_request' }),
      apiRun(sha('f'), { head_branch: 'other' }),
      apiRun(sha('0'), { head_repository: { full_name: 'evil/r' } }),
      apiRun(sha('1'), { head_repository: null }),
      apiRun('short'),
      null,
    ],
  };
  expect([...passedCommits(answer, GH_REPO)]).toEqual([sha('a')]);
  expect(() => passedCommits({}, GH_REPO)).toThrow();
  expect(() => passedCommits(null, GH_REPO)).toThrow();
});

it(
  '[CT-06flow] main-delta judges everything since the nearest passed ancestor, not only the last merge',
  () => {
    const ledger = commit(base, edit(LEDGER, 'docs/guide.md'));
    const page = commit(ledger, edit(PAGE, EVIDENCE));
    const other = commit(page, edit('ops/tasks/A1-01.yaml', H5_PAGE));
    const api = commit(other, edit(API));
    const last = commit(api, edit('ops/tasks/A1-02.yaml'));
    const delta = (head: string, ...passed: string[]): string =>
      decideDelta(FIXTURE, head, new Set(passed)).delta;

    expect(delta(ledger, base)).toBe('ledger');
    expect(delta(page, ledger)).toBe('frontend');
    // Several merged tasks and docs in one range.
    expect(delta(other, base)).toBe('frontend');
    // The nearest passed ancestor is the base.
    expect(decideDelta(FIXTURE, other, new Set([base, page])).base).toBe(page);
    // A ledger commit on top of a change whose own run did not pass never skips that change.
    expect(delta(last, other)).toBe('');
    expect(delta(last, api)).toBe('ledger');
    // No passed ancestor; a pass of the pushed commit itself or of a commit elsewhere is none.
    expect(delta(ledger)).toBe('');
    expect(delta(ledger, ledger)).toBe('');
    expect(delta(ledger, commit(base, edit(H5_PAGE)))).toBe('');
  },
  HOOK_TIMEOUT_MS,
);

it('[CT-06flow] main-delta: evidence or docs with evidence alone, and a reverted range, run everything', () => {
  const evidence = commit(base, edit(EVIDENCE, 'docs/guide.md'));
  expect(decideDelta(FIXTURE, evidence, new Set([base])).delta).toBe('');
  const empty = commit(base);
  expect(decideDelta(FIXTURE, empty, new Set([base])).delta).toBe('');
});

it('[CT-06flow] main-delta CLI asks gh for the passed push runs; an API error or a bad answer is an empty delta with exit 0', () => {
  const head = commit(base, edit(LEDGER));
  const bin = join(SCRATCH, 'bin');
  mkdirSync(bin, { recursive: true });
  const args = ['--repo', FIXTURE, '--head', head, '--github-repo', GH_REPO];
  const withGh = (body: string, code = 0): { out: string; output: string } => {
    writeFileSync(join(bin, 'answer'), body);
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/sh\nprintf '%s\\n' "$*" > '${join(bin, 'args')}'\ncat '${join(bin, 'answer')}'\nexit ${String(code)}\n`,
    );
    chmodSync(join(bin, 'gh'), 0o755);
    return cli('main-delta.ts', args, `${bin}:${ENV.PATH}`);
  };
  const good = JSON.stringify({ workflow_runs: [apiRun(base)] });
  expect(withGh(good)).toEqual({ out: 'delta=ledger\n', output: 'delta=ledger\n' });
  const asked = readFileSync(join(bin, 'args'), 'utf8');
  expect(asked).toContain(`api repos/${GH_REPO}/actions/workflows/ci.yml/runs?`);
  for (const q of ['branch=main', 'event=push', 'status=success']) expect(asked).toContain(q);

  const none = { out: 'delta=\n', output: 'delta=\n' };
  expect(withGh(good, 1), 'gh fails').toEqual(none);
  expect(withGh('not json'), 'not JSON').toEqual(none);
  expect(withGh('{"workflow_runs":[]}'), 'no passed run').toEqual(none);
  expect(cli('main-delta.ts', ['--repo', FIXTURE]), 'missing arguments').toEqual(none);
});

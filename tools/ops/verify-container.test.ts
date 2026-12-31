// Unit tests for the parts of verify-container.sh that need neither Docker nor the network: usage,
// refusals and the --dry-run plan (commit, tree). The container path itself is exercised by
// tools/ops/verify-container.selftest.sh (run by hand, see tools/ops/README.md).
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { readFastParts, verifyFastSteps } from '../ci/fast-parts.ts';
import { readIntShards } from '../ci/int-shards.ts';
import { matchesAny } from '../lib/glob.ts';
import { repoRoot } from '../lib/paths.ts';
import { loadRedProjects } from './red-plan.ts';
import {
  CLI_TIMEOUT,
  fixtureGit,
  OPS_DIR,
  removeDir,
  scratchDir,
  taskYaml,
  writeFiles,
} from './test-helpers.ts';

const SCRIPT = join(OPS_DIR, 'verify-container.sh');

let base = '';
let runs = '';

function fixture(name: string, verify: string): string {
  const dir = join(base, name);
  writeFiles(dir, {
    'package.json': `${JSON.stringify({ name, private: true, scripts: { verify } }, null, 2)}\n`,
    'pnpm-workspace.yaml': 'packages: []\n',
  });
  return dir;
}

function run(args: string[], env: Record<string, string> = {}) {
  // CT-06zzzzu: a COULI_VERIFY_MEMORY of the machine running these tests (the LAN test machine
  // sets one) must not reach the cases that expect it unset; a case that needs it passes it here.
  const inherited: NodeJS.ProcessEnv = { ...process.env };
  Reflect.deleteProperty(inherited, 'COULI_VERIFY_MEMORY');
  const res = spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...inherited, COULI_RUNS: runs, COULI_TRUSTED_ROOT: repoRoot(), ...env },
  });
  return { status: res.status ?? -1, stdout: res.stdout, stderr: res.stderr };
}

/** The --dry-run plan without its `memory` field, which the [CT-06zzzzu] tests check on their own. */
function planWithoutMemory(stdout: string): Record<string, unknown> {
  const plan = JSON.parse(stdout) as Record<string, unknown>;
  Reflect.deleteProperty(plan, 'memory');
  return plan;
}

beforeAll(() => {
  base = scratchDir('verify');
  runs = join(base, 'runs');
});
afterAll(() => removeDir(base));

it(
  'the scripts are valid bash',
  () => {
    for (const file of [
      'verify-container.sh',
      'verify-container.selftest.sh',
      'verify-image/entrypoint.sh',
    ]) {
      expect(spawnSync('bash', ['-n', join(OPS_DIR, file)]).status).toBe(0);
    }
  },
  CLI_TIMEOUT,
);

it('the image default pnpm version equals the root packageManager', () => {
  const pkg = JSON.parse(readFileSync(join(repoRoot(), 'package.json'), 'utf8')) as {
    packageManager: string;
  };
  const dockerfile = readFileSync(join(OPS_DIR, 'verify-image', 'Dockerfile'), 'utf8');
  expect(dockerfile).toContain(`ARG PNPM_VERSION=${pkg.packageManager.replace('pnpm@', '')}\n`);
  expect(dockerfile).toContain('FROM node:24-bookworm-slim\n');
  expect(dockerfile).toContain('USER node\n');
  expect(dockerfile).not.toMatch(/corepack enable/);
});

it('[F1-01j] the image default playwright version equals the one of pnpm-lock.yaml', () => {
  const lock = readFileSync(join(repoRoot(), 'pnpm-lock.yaml'), 'utf8');
  // The packages and snapshots sections both carry the `playwright@<version>:` key.
  const keys = [...lock.matchAll(/^ {2}playwright@([^:(]+)[^\n]*:$/gm)].map((m) => m[1]);
  const versions = new Set(keys);
  expect([...versions]).toHaveLength(1);
  const version = [...versions][0] ?? '';
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  const dockerfile = readFileSync(join(OPS_DIR, 'verify-image', 'Dockerfile'), 'utf8');
  expect(dockerfile).toContain(`ARG PLAYWRIGHT_VERSION=${version}\n`);
  // The test package pins the same release (F1-01i).
  const spec = JSON.parse(readFileSync(join(repoRoot(), 'test', 'package.json'), 'utf8')) as {
    devDependencies: Record<string, string>;
  };
  expect(spec.devDependencies['playwright']).toBe(version);
  // Installed where the read-only, non-root container finds it; only the headless shell (what
  // Playwright launches for headless Chromium); Chinese fonts with a built font cache. The
  // install runs before the switch to the non-root user.
  expect(dockerfile).toContain('ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright\n');
  expect(dockerfile).toContain(
    'npx -y "playwright@${PLAYWRIGHT_VERSION}" install --with-deps --only-shell chromium;',
  );
  expect(dockerfile).toContain('fonts-noto-cjk');
  expect(dockerfile).toContain('fc-cache -f;');
  expect(dockerfile).toContain('chmod -R a+rX /ms-playwright;');
  expect(dockerfile.indexOf('install --with-deps')).toBeLessThan(dockerfile.indexOf('USER node\n'));
});

it(
  'refuses bad usage and worktrees under the temp directories',
  () => {
    expect(run([]).status).toBe(2);
    expect(run(['../x', '--dry-run']).stderr).toContain('invalid task id');
    expect(run(['V1-01', '--bogus']).status).toBe(2);
    expect(run(['V1-01', '--worktree', join(base, 'missing'), '--dry-run']).stderr).toContain(
      'worktree does not exist',
    );
    const ok = fixture('usage', 'true');
    for (const pair of [
      ['--fast', '--red'],
      ['--fast', '--browser'],
      ['--browser', '--red'],
    ]) {
      const res = run(['V1-01', '--worktree', ok, ...pair, '--dry-run']);
      expect(res.stderr).toContain('at most one of --fast, --red and --browser');
    }
    for (const extra of [[], ['--browser']]) {
      const res = run(['V1-01', '--worktree', ok, ...extra, '--base', 'main', '--dry-run']);
      // CT-06zzzzv: --base now serves --related as well.
      expect(res.stderr).toContain('--base applies to --red and --related only');
    }
    const inTmp = mkdtempSync(join(tmpdir(), 'couli-verify-test-'));
    try {
      writeFileSync(join(inTmp, 'package.json'), '{"scripts":{"verify":"true"}}\n');
      const res = run(['V1-01', '--worktree', inTmp, '--dry-run']);
      expect(res.status).toBe(2);
      expect(res.stderr).toContain('refusing a worktree under');
    } finally {
      rmSync(inTmp, { recursive: true, force: true });
    }
    // Nothing was recorded for the refused runs.
    expect(existsSync(join(runs, 'V1-01'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it('[CT-06zxg] the host-services lock wait follows the time limit like RuntimeMaxSec (D10-382)', () => {
  const text = readFileSync(SCRIPT, 'utf8');
  expect(text).toContain('local lock_wait=$((MAX_TIMEOUT_SECS * 2 + 1800))');
  expect(text).toContain('flock -w "$lock_wait" 9');
  expect(text).toContain('RuntimeMaxSec=$((TIMEOUT_SECS * 2 + 1800))');
  expect(text).not.toContain('flock -w 3600');
});

it(
  '[CT-06zzza] COULI_VERIFY_VITEST_MAX_WORKERS defaults to 2 and must be an integer 1..32',
  () => {
    const ok = fixture('workers', 'true');
    for (const value of ['0', '33', 'x', '1.5', '-1']) {
      const bad = run(['V1-01', '--worktree', ok, '--dry-run'], {
        COULI_VERIFY_VITEST_MAX_WORKERS: value,
      });
      expect(bad.status, value).toBe(2);
      expect(bad.stderr, value).toContain(
        'COULI_VERIFY_VITEST_MAX_WORKERS must be an integer 1..32',
      );
    }
    for (const value of ['1', '8', '32']) {
      expect(
        run(['V1-01', '--worktree', ok, '--dry-run'], { COULI_VERIFY_VITEST_MAX_WORKERS: value })
          .stderr,
        value,
      ).not.toContain('COULI_VERIFY_VITEST_MAX_WORKERS must be');
    }
    const text = readFileSync(SCRIPT, 'utf8');
    expect(text).toContain('VITEST_WORKERS="${COULI_VERIFY_VITEST_MAX_WORKERS:-2}"');
    expect(text).toContain('VITEST_ENV=(-e "VITEST_MAX_WORKERS=$VITEST_WORKERS")');
    expect(existsSync(join(runs, 'V1-01'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06v] the time limit defaults to 3600 s (CT-06zxf) and may not go beyond 3600 s',
  () => {
    const ok = fixture('limit', 'true');
    const over = run(['V1-01', '--worktree', ok, '--dry-run'], {
      COULI_VERIFY_TIMEOUT_SECS: '3601',
    });
    expect(over.status).toBe(2);
    expect(over.stderr).toContain('COULI_VERIFY_TIMEOUT_SECS is capped at 3600');
    expect(
      run(['V1-01', '--worktree', ok, '--dry-run'], { COULI_VERIFY_TIMEOUT_SECS: '0' }).stderr,
    ).toContain('must be a positive integer');
    for (const value of ['3600', '2400', '5']) {
      expect(
        run(['V1-01', '--worktree', ok, '--dry-run'], { COULI_VERIFY_TIMEOUT_SECS: value }).stderr,
      ).not.toContain('capped at');
    }
    // The script's own numbers: default 3600 (CT-06zxf, D10-372), cap 3600 (the switch may lower it).
    const text = readFileSync(SCRIPT, 'utf8');
    expect(text).toContain('MAX_TIMEOUT_SECS=3600');
    expect(text).toContain('DEFAULT_TIMEOUT_SECS=3600');
    expect(text).toContain('TIMEOUT_SECS="${COULI_VERIFY_TIMEOUT_SECS:-$DEFAULT_TIMEOUT_SECS}"');
    expect(existsSync(join(runs, 'V1-01'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06zzc] PROP_RUNS stays a positive integer with no default here; test:int holds the 2000 of the CI integration job (D10-499)',
  () => {
    const ok = fixture('prop-runs', 'true');
    for (const value of ['0', '-1', '1.5', '007', 'many']) {
      const res = run(['V1-06', '--worktree', ok, '--dry-run'], { PROP_RUNS: value });
      expect(res.status).toBe(2);
      expect(res.stderr).toContain('PROP_RUNS must be a positive integer');
    }
    // Empty counts as unset.
    for (const value of ['', '7', '100000']) {
      const res = run(['V1-06', '--worktree', ok, '--dry-run'], { PROP_RUNS: value });
      expect(res.status, res.stderr).toBe(0);
    }
    // The pure property tests keep the 10000 of @couli/testing (规划/11 §4.2): no default here.
    expect(readFileSync(SCRIPT, 'utf8')).not.toContain('DEFAULT_PROP_RUNS');
    // Every test:int defaults to 2000 and yields to the caller, on the vitest command itself.
    for (const dir of ['test', join('apps', 'api'), join('packages', 'db')]) {
      const pkg = JSON.parse(readFileSync(join(repoRoot(), dir, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>;
      };
      expect(pkg.scripts['test:int']).toContain(
        'PROP_RUNS=${PROP_RUNS:-2000} vitest run --config vitest.integration.config.ts',
      );
    }
    // The same number as the verify-int job (D10-210).
    const ci = readFileSync(join(repoRoot(), '.github', 'workflows', 'ci.yml'), 'utf8');
    // CT-06zzb: verify-int is split into shards (CT-06zzzj: turbo streams its log); CT-06zzzzq: six
    // jobs verify-int-1 … -6 shard @couli/spec-tests, and the lightest one also runs the other
    // packages' test:int unsharded. Every one of these commands carries the same env.
    const intCommands = [
      ...[1, 2, 3, 4, 5, 6].map(
        (i) =>
          `pnpm test:int --log-order=stream --filter=@couli/spec-tests -- --shard=${String(i)}/6`,
      ),
      "pnpm test:int --log-order=stream --filter='!@couli/spec-tests'",
    ];
    for (const command of intCommands) {
      expect(ci).toContain(
        `      - run: ${command}\n        env:\n          TEST_REDIS_URL: redis://127.0.0.1:6379/0\n          PROP_RUNS: '2000'\n`,
      );
    }
    expect(ci).not.toContain('pnpm test:int --log-order=stream -- --shard=');
    expect(existsSync(join(runs, 'V1-06'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  '[CR-01] there is no host fallback: --host is refused for verify and verify:fast alike',
  () => {
    const dir = fixture('host', 'node -e "process.exit(0)"');
    for (const extra of [[], ['--fast']]) {
      const res = run(['V1-02', '--worktree', dir, '--host', ...extra]);
      expect(res.status).toBe(2);
      expect(res.stderr).toContain('--host is no longer accepted');
      expect(res.stderr).toContain('hand the run to CI');
    }
    expect(existsSync(join(runs, 'V1-02'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  'refuses to run from a checkout that is not the trusted root',
  () => {
    const res = run(['V1-03', '--worktree', fixture('untrusted', 'true'), '--dry-run'], {
      COULI_TRUSTED_ROOT: base,
    });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('run this script from the trusted root');
  },
  CLI_TIMEOUT,
);

it(
  '--dry-run names the commit and the tree of the worktree as it would be verified',
  () => {
    const repo = fixture('dry', 'node -e "process.exit(0)"');
    fixtureGit(repo, ['init', '-q', '-b', 'main']);
    fixtureGit(repo, ['add', '-A']);
    fixtureGit(repo, ['commit', '-q', '-m', 'fixture']);
    const head = fixtureGit(repo, ['rev-parse', 'HEAD']);
    const headTree = fixtureGit(repo, ['rev-parse', 'HEAD^{tree}']);

    const plan = run(['V1-05', '--worktree', repo, '--dry-run']);
    expect(plan.status, plan.stderr).toBe(0);
    expect(planWithoutMemory(plan.stdout)).toEqual({
      script: 'verify',
      commit: head,
      tree: headTree,
    });

    // Uncommitted work changes the tree, not the commit; the real index stays untouched.
    writeFileSync(join(repo, 'new-file.txt'), 'uncommitted\n');
    const dirty = JSON.parse(run(['V1-05', '--worktree', repo, '--fast', '--dry-run']).stdout) as {
      script: string;
      commit: string;
      tree: string;
    };
    expect(dirty.script).toBe('verify:fast');
    expect(dirty.commit).toBe(head);
    expect(dirty.tree).toMatch(/^[0-9a-f]{40}$/);
    expect(dirty.tree).not.toBe(headTree);
    expect(fixtureGit(repo, ['status', '--porcelain'])).toBe('?? new-file.txt');
    const browser = run(['V1-05', '--worktree', repo, '--browser', '--dry-run']);
    expect(browser.status, browser.stderr).toBe(0);
    expect(planWithoutMemory(browser.stdout)).toEqual({
      script: 'browser',
      commit: head,
      tree: dirty.tree,
    });
    // No run directory and no result for a plan.
    expect(existsSync(join(runs, 'V1-05'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  '[CR-12] --red needs the task in the trusted ledger and stops before anything runs',
  () => {
    const repo = fixture('red', 'node -e "process.exit(0)"');
    fixtureGit(repo, ['init', '-q', '-b', 'main']);
    fixtureGit(repo, ['add', '-A']);
    fixtureGit(repo, ['commit', '-q', '-m', 'fixture']);
    const res = run(['V9-99', '--worktree', repo, '--red', '--base', 'main', '--dry-run']);
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("cannot list the task's rule-test files");
    expect(existsSync(join(runs, 'V9-99'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  '[CR3-01] --red for B1-02b (legacy ledger, no test_paths): the old scope gives it files to run',
  () => {
    // The real trusted ledger: B1-02b is on tools/guard/legacy-tasks.json and has no test_paths.
    const repo = fixture('red-legacy', 'node -e "process.exit(0)"');
    fixtureGit(repo, ['init', '-q', '-b', 'main']);
    fixtureGit(repo, ['add', '-A']);
    fixtureGit(repo, ['commit', '-q', '-m', 'fixture']);
    writeFiles(repo, {
      'test/spec/identity/devices.test.ts': "it('[BR-ID-05] x', () => {});\n",
      'test/spec/identity/devices.int.test.ts': "it('[BR-ID-05] y', () => {});\n",
      'apps/api/src/modules/identity/devices.ts': 'export {};\n',
    });
    const res = run(['B1-02b', '--worktree', repo, '--red', '--base', 'main', '--dry-run']);
    expect(res.status, res.stderr).toBe(0);
    const plan = JSON.parse(res.stdout) as {
      red_files: string[];
      red_plan: { name: string; files: string[] }[];
    };
    expect(plan.red_files).toEqual([
      'test/spec/identity/devices.int.test.ts',
      'test/spec/identity/devices.test.ts',
    ]);
    expect(plan.red_plan.map((g) => `${g.name}: ${g.files.join(' ')}`)).toEqual([
      'spec-int: spec/identity/devices.int.test.ts',
      'spec-unit: spec/identity/devices.test.ts',
    ]);
  },
  CLI_TIMEOUT,
);

it(
  '[F1-01j] --red --dry-run: a browser rule test is planned for spec-browser, marked browser',
  () => {
    const repo = fixture('red-browser', 'node -e "process.exit(0)"');
    fixtureGit(repo, ['init', '-q', '-b', 'main']);
    fixtureGit(repo, ['add', '-A']);
    fixtureGit(repo, ['commit', '-q', '-m', 'fixture']);
    writeFiles(repo, {
      'test/spec/identity/devices.browser.test.ts': "it('[BR-ID-05] z', () => {});\n",
    });
    const res = run(['B1-02b', '--worktree', repo, '--red', '--base', 'main', '--dry-run']);
    expect(res.status, res.stderr).toBe(0);
    const plan = JSON.parse(res.stdout) as { red_plan: unknown[] };
    expect(plan.red_plan).toEqual([
      {
        name: 'spec-browser',
        dir: 'test',
        config: 'vitest.browser.config.ts',
        database: false,
        browser: true,
        files: ['spec/identity/devices.browser.test.ts'],
      },
    ]);
  },
  CLI_TIMEOUT,
);

// CT-06zzzzt (FU-RED-RUNS-TEST-GUARD, D10-1235 / D10-1283 ②): --red runs the trusted test-guard
// against its base before anything else, as guard-git does in CI. A fixture repository on `main`
// (committed `baseFiles`), with `head` written on top and `removed` deleted, both uncommitted.
// B1-02b (legacy ledger) gives test/spec/identity/** to the red run, as in [CR3-01].
function redRepo(
  name: string,
  baseFiles: Record<string, string>,
  head: Record<string, string>,
  removed: string[] = [],
): string {
  const repo = fixture(name, 'node -e "process.exit(0)"');
  writeFiles(repo, baseFiles);
  fixtureGit(repo, ['init', '-q', '-b', 'main']);
  fixtureGit(repo, ['add', '-A']);
  fixtureGit(repo, ['commit', '-q', '-m', 'fixture']);
  writeFiles(repo, head);
  for (const rel of removed) rmSync(join(repo, rel));
  return repo;
}

// Two static findings of test-guard in a new rule-test file: describe() (rule-tests-top-level-it,
// the #3120 case) on line 2 and a focused test (no-skip-only) on line 3. The focus modifier is
// spelt in two pieces so that test-guard does not flag this file itself.
const STATIC_PROBLEMS = {
  'test/spec/identity/devices.test.ts': [
    "import { describe, it } from 'vitest';",
    "describe('devices', () => {",
    '  it.' + 'only' + "('[BR-ID-05] x', () => {});",
    '});',
    '',
  ].join('\n'),
};

type RedDryPlan = {
  red_files?: string[];
  test_guard?: { findings: number; add_only_violations: number };
};

it(
  '[CT-06zzzzt] --red: static test-guard findings stop the run before anything runs (exit 2, every finding listed)',
  () => {
    const repo = redRepo('red-tg-findings', {}, STATIC_PROBLEMS);
    const res = run(['B1-02b', '--worktree', repo, '--red', '--base', 'main', '--dry-run']);
    expect(res.status, res.stderr).toBe(2);
    // No plan is printed: the run stops before the dry-run plan.
    expect(res.stdout).toBe('');
    const head = res.stderr
      .split('\n')
      .find((l) => l.startsWith('verify-container: test-guard (trusted, against main):'));
    expect(head, res.stderr).toBeDefined();
    // The count of findings is in the message.
    expect(head).toMatch(/\b2\b/);
    // Each finding is listed.
    expect(res.stderr).toContain('test/spec/identity/devices.test.ts');
    expect(res.stderr).toContain('no-skip-only');
    expect(res.stderr).toContain('rule-tests-top-level-it');
    // Never "add-only": no ledger declaration lets these through.
    expect(res.stderr).not.toContain('add-only finding(s)');
    expect(existsSync(join(runs, 'B1-02b'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06zzzzt] --red --dry-run: a clean test-guard goes on, the plan carries test_guard with zero counts',
  () => {
    const repo = redRepo(
      'red-tg-clean',
      {},
      { 'test/spec/identity/devices.test.ts': "it('[BR-ID-05] x', () => {});\n" },
    );
    const res = run(['B1-02b', '--worktree', repo, '--red', '--base', 'main', '--dry-run']);
    expect(res.status, res.stderr).toBe(0);
    const plan = JSON.parse(res.stdout) as RedDryPlan;
    expect(plan.red_files).toEqual(['test/spec/identity/devices.test.ts']);
    expect(plan.test_guard).toEqual({ findings: 0, add_only_violations: 0 });
    expect(res.stderr).not.toContain('add-only finding(s)');
    expect(res.stderr).not.toContain('test-guard (trusted');
    expect(existsSync(join(runs, 'B1-02b'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06zzzzt] --red: add-only findings alone (changed frozen test assets) are noted on stderr and the run goes on; with a static finding too it stops',
  () => {
    const frozen = {
      'test/spec/identity/sessions.test.ts': "it('[BR-ID-05] a', () => {});\n",
      'test/spec/identity/tokens.test.ts': "it('[BR-ID-05] b', () => {});\n",
    };
    // One frozen file modified, one deleted: two add-only violations, no static finding.
    const repo = redRepo(
      'red-tg-add-only',
      frozen,
      {
        'test/spec/identity/sessions.test.ts': "it('[BR-ID-05] a changed', () => {});\n",
        'test/spec/identity/devices.test.ts': "it('[BR-ID-05] x', () => {});\n",
      },
      ['test/spec/identity/tokens.test.ts'],
    );
    const res = run(['B1-02b', '--worktree', repo, '--red', '--base', 'main', '--dry-run']);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stderr).toContain(
      "verify-container: test-guard: 2 add-only finding(s) (changed frozen test assets): CI lets them through only when the main session declares them truthfully in this task's ledger (modify_existing / protected_paths) and provides the applicable evidence",
    );
    expect(res.stderr).not.toContain('test-guard (trusted');
    const plan = JSON.parse(res.stdout) as RedDryPlan;
    expect(plan.red_files).toContain('test/spec/identity/devices.test.ts');
    expect(plan.test_guard).toEqual({ findings: 0, add_only_violations: 2 });

    // The same branch with a static finding as well: the findings decide, exit 2.
    writeFiles(repo, STATIC_PROBLEMS);
    const both = run(['B1-02b', '--worktree', repo, '--red', '--base', 'main', '--dry-run']);
    expect(both.status, both.stderr).toBe(2);
    expect(both.stdout).toBe('');
    expect(both.stderr).toContain('verify-container: test-guard (trusted, against main):');
    expect(existsSync(join(runs, 'B1-02b'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06zzzzt] --red: a test-guard that cannot run (no JSON) stops the run with exit 2 naming test-guard',
  () => {
    const repo = redRepo(
      'red-tg-broken',
      {},
      { 'test/spec/identity/devices.test.ts': "it('[BR-ID-05] x', () => {});\n" },
    );
    // A file test-guard must read but cannot: it ends with an internal error (EACCES) and prints
    // no JSON; red-check --print-expected still lists the file (it only reads git).
    const locked = join(repo, 'test', 'spec', 'identity', 'locked.test.ts');
    writeFileSync(locked, "it('[BR-ID-05] y', () => {});\n");
    chmodSync(locked, 0o000);
    try {
      const res = run(['B1-02b', '--worktree', repo, '--red', '--base', 'main', '--dry-run']);
      expect(res.status, res.stderr).toBe(2);
      expect(res.stdout).toBe('');
      const line = res.stderr.split('\n').find((l) => l.startsWith('verify-container:')) ?? '';
      expect(line, res.stderr).toContain('test-guard');
      // The first lines of test-guard's stderr are quoted.
      expect(res.stderr).toContain('EACCES');
      expect(existsSync(join(runs, 'B1-02b'))).toBe(false);
    } finally {
      chmodSync(locked, 0o644);
    }
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06zzzzt] test-guard runs for --red only: verify, --fast and --browser dry-runs are unchanged',
  () => {
    const repo = redRepo('red-tg-other-modes', {}, STATIC_PROBLEMS);
    for (const extra of [[], ['--fast'], ['--browser']]) {
      const res = run(['B1-02b', '--worktree', repo, ...extra, '--dry-run']);
      expect(res.status, `${extra.join(' ')}: ${res.stderr}`).toBe(0);
      const plan = JSON.parse(res.stdout) as Record<string, unknown>;
      // CT-06zzzzu added memory to every dry-run plan; test_guard stays --red only.
      // CT-06zzzzzzzb (补充 C): the --fast plan also names its steps; the other modes are unchanged.
      const keys = ['commit', 'memory', 'script', 'tree'];
      expect(Object.keys(plan).sort(), extra.join(' ')).toEqual(
        extra[0] === '--fast' ? [...keys, 'steps'].sort() : keys,
      );
      expect(res.stderr, extra.join(' ')).not.toContain('test-guard');
    }
    expect(existsSync(join(runs, 'B1-02b'))).toBe(false);
  },
  CLI_TIMEOUT,
);

// --- CT-06zzzzu (FU-VERIFY-CONTAINER-MEMORY, D10-1219 / D10-1283 ③): COULI_VERIFY_MEMORY --------

/** A committed fixture repository (the plan then names its commit and tree). */
function committedFixture(name: string): string {
  const repo = fixture(name, 'node -e "process.exit(0)"');
  fixtureGit(repo, ['init', '-q', '-b', 'main']);
  fixtureGit(repo, ['add', '-A']);
  fixtureGit(repo, ['commit', '-q', '-m', 'fixture']);
  return repo;
}

/** A committed fixture with one rule test of B1-02b (as [CR3-01]), so that --red has a plan. */
function redFixture(name: string): string {
  const repo = committedFixture(name);
  writeFiles(repo, { 'test/spec/identity/devices.test.ts': "it('[BR-ID-05] x', () => {});\n" });
  return repo;
}

const MEMORY_MODES: { name: string; task: string; args: (wt: string) => string[] }[] = [
  { name: 'verify', task: 'V1-07', args: (wt) => ['--worktree', wt] },
  { name: 'verify:fast', task: 'V1-07', args: (wt) => ['--worktree', wt, '--fast'] },
  { name: 'browser', task: 'V1-07', args: (wt) => ['--worktree', wt, '--browser'] },
  {
    name: 'red',
    task: 'B1-02b',
    args: (wt) => ['--worktree', wt, '--red', '--base', 'main'],
  },
];

it(
  '[CT-06zzzzu] --dry-run: memory is null when COULI_VERIFY_MEMORY is unset or empty',
  () => {
    const plain = committedFixture('memory-unset');
    const red = redFixture('memory-unset-red');
    for (const mode of MEMORY_MODES) {
      const wt = mode.name === 'red' ? red : plain;
      for (const env of [{}, { COULI_VERIFY_MEMORY: '' }]) {
        const res = run([mode.task, ...mode.args(wt), '--dry-run'], env);
        expect(res.status, `${mode.name} ${res.stderr}`).toBe(0);
        const plan = JSON.parse(res.stdout) as Record<string, unknown>;
        expect(plan['script'], mode.name).toBe(mode.name);
        expect(Object.keys(plan), mode.name).toContain('memory');
        expect(plan['memory'], mode.name).toBeNull();
      }
    }
    expect(existsSync(join(runs, 'V1-07'))).toBe(false);
    expect(existsSync(join(runs, 'B1-02b'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06zzzzu] --dry-run: memory is the value of COULI_VERIFY_MEMORY when it is valid',
  () => {
    const plain = committedFixture('memory-set');
    const red = redFixture('memory-set-red');
    for (const mode of MEMORY_MODES) {
      const wt = mode.name === 'red' ? red : plain;
      const res = run([mode.task, ...mode.args(wt), '--dry-run'], { COULI_VERIFY_MEMORY: '9g' });
      expect(res.status, `${mode.name} ${res.stderr}`).toBe(0);
      const plan = JSON.parse(res.stdout) as Record<string, unknown>;
      expect(plan['script'], mode.name).toBe(mode.name);
      expect(plan['memory'], mode.name).toBe('9g');
    }
    // The other valid forms: megabytes, and up to six digits.
    for (const value of ['12g', '512m', '1m', '999999m', '100000g']) {
      const res = run(['V1-07', '--worktree', plain, '--dry-run'], { COULI_VERIFY_MEMORY: value });
      expect(res.status, `${value} ${res.stderr}`).toBe(0);
      expect((JSON.parse(res.stdout) as Record<string, unknown>)['memory'], value).toBe(value);
    }
    expect(existsSync(join(runs, 'V1-07'))).toBe(false);
  },
  CLI_TIMEOUT,
);

const BAD_MEMORY = [
  '9',
  '9G',
  '0g',
  '9gb',
  '-1g',
  ' 9g',
  '9g ',
  '9.5g',
  'g',
  '09g',
  '1234567g',
  '9k',
];

it(
  '[CT-06zzzzu] an invalid COULI_VERIFY_MEMORY stops a --dry-run with exit 2, naming the variable',
  () => {
    const plain = committedFixture('memory-bad-dry');
    const red = redFixture('memory-bad-dry-red');
    for (const value of BAD_MEMORY) {
      for (const mode of MEMORY_MODES) {
        const wt = mode.name === 'red' ? red : plain;
        const res = run([mode.task, ...mode.args(wt), '--dry-run'], { COULI_VERIFY_MEMORY: value });
        expect(res.status, `${mode.name} '${value}'`).toBe(2);
        expect(res.stderr, `${mode.name} '${value}'`).toContain('COULI_VERIFY_MEMORY');
        expect(res.stdout, `${mode.name} '${value}'`).toBe('');
      }
    }
    expect(existsSync(join(runs, 'V1-07'))).toBe(false);
    expect(existsSync(join(runs, 'B1-02b'))).toBe(false);
  },
  CLI_TIMEOUT * 2,
);

it(
  '[CT-06zzzzu] an invalid COULI_VERIFY_MEMORY stops a real run before any docker call and any run directory',
  () => {
    // A stub docker first on PATH records every call; nothing may reach it.
    const bin = join(base, 'memory-bin');
    const calls = join(base, 'memory-docker-calls.txt');
    writeFiles(bin, {
      docker: '#!/bin/sh\nprintf \'%s\\n\' "$*" >>"$COULI_TEST_DOCKER_CALLS"\nexit 1\n',
    });
    chmodSync(join(bin, 'docker'), 0o755);
    const ws = fixture('memory-bad-real', 'true');
    for (const value of ['9', '9G', '0g', '9gb', '-1g', ' 9g', '9.5g']) {
      for (const extra of [[], ['--fast'], ['--browser']]) {
        const res = run(['V1-08', '--worktree', ws, ...extra], {
          COULI_VERIFY_MEMORY: value,
          COULI_TEST_DOCKER_CALLS: calls,
          COULI_VERIFY_SLOT_DIR: join(base, 'memory-slot'),
          PATH: `${bin}:${process.env['PATH'] ?? ''}`,
        });
        expect(res.status, `${extra.join(' ')} '${value}'`).toBe(2);
        expect(res.stderr, `${extra.join(' ')} '${value}'`).toContain('COULI_VERIFY_MEMORY');
        expect(existsSync(join(runs, 'V1-08')), `${extra.join(' ')} '${value}'`).toBe(false);
      }
    }
    expect(existsSync(calls)).toBe(false);
  },
  CLI_TIMEOUT * 2,
);

/**
 * The docker run commands of the script whose first line contains `head` (comment lines skipped),
 * each with its continuation lines joined into one string.
 */
function dockerRuns(text: string, head: string): string[] {
  const lines = text.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    i += 1;
    if (line.trimStart().startsWith('#') || !line.includes(head)) continue;
    let cmd = line;
    while (cmd.endsWith('\\') && i < lines.length) {
      cmd = `${cmd.slice(0, -1)} ${lines[i] ?? ''}`;
      i += 1;
    }
    out.push(cmd);
  }
  return out;
}

it('[CT-06zzzzu] only the containers that run tests get --memory and --memory-swap of one value', () => {
  const text = readFileSync(SCRIPT, 'utf8');
  // The array (or arrays) that carry the limit: --memory and --memory-swap from the same variable.
  const assigns = [
    ...text.matchAll(
      /^[ \t]*([A-Za-z_][A-Za-z0-9_]*)\+?=\([^)\n]*--memory[ =]"\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?"[^)\n]*--memory-swap[ =]"\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?"/gm,
    ),
  ];
  expect(assigns.length).toBeGreaterThan(0);
  for (const m of assigns) expect(m[3], m[0]).toBe(m[2]);
  const names = [...new Set(assigns.map((m) => m[1] ?? ''))];
  // Expanded the set -u safe way, so that an empty array adds nothing on bash 3.2.
  const uses = (cmd: string) => names.some((n) => cmd.includes(`\${${n}[@]+"\${${n}[@]}"}`));
  const mentions = (cmd: string) =>
    names.some((n) => cmd.includes(`\${${n}[@]`)) || /(^|\s)--memory(-swap)?[\s=]/.test(cmd);

  // Test containers: --browser, --fast, --int-shard (CT-06zzzzzzza) and the full verify (one line
  // for both service modes) …
  const verifyRuns = dockerRuns(text, 'docker run --rm --name "$VERIFY_NAME"');
  expect(verifyRuns).toHaveLength(4);
  // … and the --red groups (red_container, with or without a database).
  const redRuns = dockerRuns(text, 'docker run --rm --name "$1"');
  expect(redRuns).toHaveLength(1);
  for (const cmd of [...verifyRuns, ...redRuns]) expect(uses(cmd), cmd).toBe(true);

  // pnpm fetch, PostgreSQL and Redis: never.
  const others = [
    ...dockerRuns(text, 'docker run --rm --name "$FETCH_NAME"'),
    ...dockerRuns(text, 'docker run -d --name "$PG_NAME"'),
    ...dockerRuns(text, 'docker run -d --name "$REDIS_NAME"'),
  ];
  expect(others).toHaveLength(3);
  for (const cmd of others) expect(mentions(cmd), cmd).toBe(false);
  // The image build neither.
  for (const cmd of dockerRuns(text, 'docker build ')) expect(mentions(cmd), cmd).toBe(false);
});

it('[CT-06zzzzu] the variable is documented in the script header and in tools/ops/README.md', () => {
  const header = readFileSync(SCRIPT, 'utf8').split('\nset -')[0] ?? '';
  expect(header).toMatch(/^#.*COULI_VERIFY_MEMORY/m);
  expect(readFileSync(join(OPS_DIR, 'README.md'), 'utf8')).toContain('COULI_VERIFY_MEMORY');
});

// --- CT-06zzzzv (FU-RED-RUNS-TEST-GUARD, D10-1292 step 1): --related ----------------------------
// `vitest related` on the PR head for the source files the branch changed (tools/ops/
// related-sources.ts). The fixture: `main` with one source and one frozen test, then a branch
// `task` that commits `changes` on top (related-sources diffs <base>...HEAD, commits only).

const RELATED_SOURCE = 'apps/api/src/modules/content/domain/config-registry.ts';
const RELATED_TEST = 'test/spec/content/config-items/registry.test.ts';

/** CT-06zzzzz ③: `git status --porcelain=v1 -z --untracked-files=all`, byte for byte (not trimmed). */
function porcelain(repo: string): string {
  const res = spawnSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
    cwd: repo,
    encoding: 'utf8',
  });
  if (res.status !== 0) throw new Error(`git status failed: ${res.stderr}`);
  return res.stdout;
}

function relatedRepo(
  name: string,
  changes: Record<string, string>,
): { repo: string; head: string; tree: string; mainCommit: string } {
  const repo = fixture(name, 'node -e "process.exit(0)"');
  writeFiles(repo, {
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
    [RELATED_SOURCE]: 'export const keys = [];\n',
    [RELATED_TEST]: "it('[BR-CONTENT-01] x', () => {});\n",
  });
  fixtureGit(repo, ['init', '-q', '-b', 'main']);
  fixtureGit(repo, ['add', '-A']);
  fixtureGit(repo, ['commit', '-q', '-m', 'fixture']);
  const mainCommit = fixtureGit(repo, ['rev-parse', 'HEAD']);
  fixtureGit(repo, ['checkout', '-q', '-b', 'task']);
  writeFiles(repo, changes);
  fixtureGit(repo, ['add', '-A']);
  fixtureGit(repo, ['commit', '-q', '-m', 'task']);
  return {
    repo,
    head: fixtureGit(repo, ['rev-parse', 'HEAD']),
    tree: fixtureGit(repo, ['rev-parse', 'HEAD^{tree}']),
    mainCommit,
  };
}

it(
  '[CT-06zzzzv] --related --dry-run: the plan names script related, commit, tree, base and only the changed source files',
  () => {
    const fx = relatedRepo('related-dry', {
      [RELATED_SOURCE]: "export const keys = ['new.key'];\n",
      [RELATED_TEST]: "it('[BR-CONTENT-01] x changed', () => {});\n",
    });
    const res = run(['B1-02b', '--worktree', fx.repo, '--related', '--base', 'main', '--dry-run']);
    expect(res.status, res.stderr).toBe(0);
    const plan = JSON.parse(res.stdout) as Record<string, unknown>;
    expect(plan).toMatchObject({
      script: 'related',
      commit: fx.head,
      tree: fx.tree,
      base: 'main',
      sources: [RELATED_SOURCE],
      memory: null,
    });
    // --red's fields stay --red's.
    expect(plan).not.toHaveProperty('red_files');
    expect(plan).not.toHaveProperty('test_guard');

    // Without --base: the merge base with main, as --red takes it.
    const noBase = run(['B1-02b', '--worktree', fx.repo, '--related', '--dry-run']);
    expect(noBase.status, noBase.stderr).toBe(0);
    expect(JSON.parse(noBase.stdout)).toMatchObject({
      script: 'related',
      base: fx.mainCommit,
      sources: [RELATED_SOURCE],
    });
    // No run directory for a plan.
    expect(existsSync(join(runs, 'B1-02b'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06zzzzv] --related --dry-run carries COULI_VERIFY_MEMORY as memory; an invalid value stops it with exit 2',
  () => {
    const fx = relatedRepo('related-memory', {
      [RELATED_SOURCE]: "export const keys = ['new.key'];\n",
    });
    const args = ['B1-02b', '--worktree', fx.repo, '--related', '--base', 'main', '--dry-run'];
    const ok = run(args, { COULI_VERIFY_MEMORY: '9g' });
    expect(ok.status, ok.stderr).toBe(0);
    expect(JSON.parse(ok.stdout)).toMatchObject({ script: 'related', memory: '9g' });
    for (const value of ['9G', '0g', '9gb']) {
      const bad = run(args, { COULI_VERIFY_MEMORY: value });
      expect(bad.status, value).toBe(2);
      expect(bad.stderr, value).toContain('COULI_VERIFY_MEMORY');
      expect(bad.stdout, value).toBe('');
    }
    expect(existsSync(join(runs, 'B1-02b'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06zzzzv] --related together with --fast, --red or --browser is a usage error',
  () => {
    const ok = fixture('related-usage', 'true');
    for (const other of ['--fast', '--red', '--browser']) {
      for (const pair of [
        ['--related', other],
        [other, '--related'],
      ]) {
        const res = run(['V1-10', '--worktree', ok, ...pair, '--dry-run']);
        expect(res.status, pair.join(' ')).toBe(2);
        expect(res.stderr, pair.join(' ')).toContain('at most one of');
        expect(res.stdout, pair.join(' ')).toBe('');
      }
    }
    expect(existsSync(join(runs, 'V1-10'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06zzzzv] --base is still refused for verify, --fast and --browser, with the new message',
  () => {
    const ok = fixture('related-base', 'true');
    for (const extra of [[], ['--fast'], ['--browser']]) {
      const res = run(['V1-10', '--worktree', ok, ...extra, '--base', 'main', '--dry-run']);
      expect(res.status, extra.join(' ')).toBe(2);
      expect(res.stderr, extra.join(' ')).toContain('--base applies to --red and --related only');
    }
    expect(existsSync(join(runs, 'V1-10'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06zzzzv] --related: a source path outside [A-Za-z0-9_./@-] stops the run with exit 2',
  () => {
    const fx = relatedRepo('related-bad-path', {
      'packages/money/src/名字.ts': 'export const n = 1;\n',
    });
    const res = run(['B1-02b', '--worktree', fx.repo, '--related', '--base', 'main', '--dry-run']);
    expect(res.status, res.stderr).toBe(2);
    expect(res.stdout).toBe('');
    // Refused for the path, not as an unknown option.
    expect(res.stderr).toMatch(/^verify-container: /m);
    expect(res.stderr).not.toContain('unknown option');
    expect(existsSync(join(runs, 'B1-02b'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06zzzzv] --related without a source change starts no container: related/<n>/related.json is skipped, result.json exit 0',
  () => {
    // Only a test file and a document changed: nothing for vitest related.
    const fx = relatedRepo('related-skip', {
      [RELATED_TEST]: "it('[BR-CONTENT-01] x changed', () => {});\n",
      'docs/a.md': '# a\n',
    });
    const bin = join(base, 'related-bin');
    const calls = join(base, 'related-docker-calls.txt');
    writeFiles(bin, {
      docker: '#!/bin/sh\nprintf \'%s\\n\' "$*" >>"$COULI_TEST_DOCKER_CALLS"\nexit 1\n',
    });
    chmodSync(join(bin, 'docker'), 0o755);
    const relatedRuns = join(base, 'related-runs');
    const env = {
      COULI_RUNS: relatedRuns,
      COULI_TEST_DOCKER_CALLS: calls,
      COULI_VERIFY_SLOT_DIR: join(base, 'related-slot'),
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    };

    const dry = run(
      ['B1-02b', '--worktree', fx.repo, '--related', '--base', 'main', '--dry-run'],
      env,
    );
    expect(dry.status, dry.stderr).toBe(0);
    expect(JSON.parse(dry.stdout)).toMatchObject({ script: 'related', sources: [] });
    expect(existsSync(join(relatedRuns, 'B1-02b'))).toBe(false);

    const res = run(['B1-02b', '--worktree', fx.repo, '--related', '--base', 'main'], env);
    expect(res.status, res.stderr).toBe(0);
    const vdir = join(relatedRuns, 'B1-02b', 'related', '1');
    const related = JSON.parse(readFileSync(join(vdir, 'related.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(related).toMatchObject({
      status: 'skipped',
      reason: 'no source change',
      base: 'main',
      commit: fx.head,
      sources: [],
    });
    const result = JSON.parse(readFileSync(join(vdir, 'result.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(result).toMatchObject({
      mode: 'container',
      script: 'related',
      exit_code: 0,
      commit: fx.head,
    });
    // Same shape as the other modes' result.json.
    for (const key of ['tree', 'prop_seed', 'prop_runs', 'started_at', 'finished_at']) {
      expect(Object.keys(result), key).toContain(key);
    }
    // CT-06zzzzz ②: the closing line itself (the last line on stderr) carries the counts.
    expect(closingLine(res.stderr)).toMatch(
      /^verify-container: B1-02b run 1 \(container, related\) exit 0\b.*\b0 file\(s\), 0 test\(s\)/,
    );
    // CT-06zzzzz ⑦: the two ends of the diff — the fork point with main (40 hex) and the snapshot
    // tree, the same tree as result.json.
    expect(related['fork_point']).toBe(fx.mainCommit);
    expect(related['fork_point']).toMatch(/^[0-9a-f]{40}$/);
    expect(related['tree']).toMatch(/^[0-9a-f]{40}$/);
    expect(related['tree']).toBe(result['tree']);
    expect(related['tree']).toBe(fx.tree);
    // The snapshot (if any was made) is not kept.
    expect(existsSync(join(vdir, 'src'))).toBe(false);

    // A second run takes the next number; without --base the base is the merge base with main.
    const again = run(['B1-02b', '--worktree', fx.repo, '--related'], env);
    expect(again.status, again.stderr).toBe(0);
    const second = JSON.parse(
      readFileSync(join(relatedRuns, 'B1-02b', 'related', '2', 'related.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(second).toMatchObject({ status: 'skipped', base: fx.mainCommit, sources: [] });

    // Docker was never called.
    expect(existsSync(calls)).toBe(false);
  },
  CLI_TIMEOUT,
);

// --- CT-06zzzzv round 2 (D10-1337): the real --related run against a stub docker ----------------
// A stub `docker` first on PATH records every call (JSON lines, with the environment handed to the
// container) and answers like a healthy daemon with the image and the store in place. The test
// container (`--name <prefix>-run-…`) writes into the directory mounted on /out what the case file
// STUB_RELATED_SPEC says ({ exit, files: { <name>: { text } | { symlink } | { fifo } | { dir } } })
// and exits with `exit`; related_judge on the host then reads vitest.exit, vitest.seconds and
// vitest-report.json from there.

const RELATED_STUB = String.raw`'use strict';
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const env = {};
args.forEach((a, i) => {
  if (args[i - 1] !== '-e') return;
  const eq = a.indexOf('=');
  if (eq === -1) env[a] = process.env[a] ?? null;
  else env[a.slice(0, eq)] = a.slice(eq + 1);
});
fs.appendFileSync(process.env.STUB_DOCKER_LOG, JSON.stringify({ args, env }) + '\n');
function answer(text, code) {
  if (text !== '') fs.writeSync(1, text + '\n');
  process.exit(code);
}
if (args[0] === 'version') answer('28.0.1', 0);
// Redis readiness (start_services, --int-shard): the reply, not the exit code.
if (args[0] === 'exec' && args.includes('ping')) answer('PONG', 0);
const at = args.indexOf('--name');
const name = at === -1 ? '' : args[at + 1] || '';
if (args[0] === 'run' && /-run-/.test(name)) {
  const spec = process.env.STUB_RELATED_SPEC
    ? JSON.parse(fs.readFileSync(process.env.STUB_RELATED_SPEC, 'utf8'))
    : { exit: 0, files: {} };
  const mount = args.find((a, i) => args[i - 1] === '-v' && a.endsWith(':/out'));
  if (mount) {
    const out = mount.slice(0, -':/out'.length);
    for (const [file, how] of Object.entries(spec.files || {})) {
      const p = out + '/' + file;
      if (typeof how.text === 'string') fs.writeFileSync(p, how.text);
      else if (typeof how.symlink === 'string') fs.symlinkSync(how.symlink, p);
      else if (how.fifo) spawnSync('mkfifo', [p]);
      else if (how.dir) fs.mkdirSync(p);
    }
  }
  answer('', spec.exit ?? 0);
}
answer('', 0);
`;

type DockerCall = { args: string[]; env: Record<string, string | null> };
type StubbedRun = {
  status: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  calls: DockerCall[];
};
type OutFile = { text: string } | { symlink: string } | { fifo: true } | { dir: true };
type ContainerSpec = { exit?: number; files: Record<string, OutFile> };

let stubBin = '';
let stubRuns = 0;

function stubDocker(): string {
  if (stubBin !== '') return stubBin;
  stubBin = join(base, 'related-stub-bin');
  writeFiles(stubBin, { 'docker-stub.cjs': RELATED_STUB });
  const docker = join(stubBin, 'docker');
  writeFileSync(
    docker,
    `#!/bin/sh\nexec '${process.execPath}' '${join(stubBin, 'docker-stub.cjs')}' "$@"\n`,
  );
  chmodSync(docker, 0o755);
  return stubBin;
}

/**
 * Runs the script against the stub docker in its own process group; past `limitMs` the whole
 * group is killed (a host that reads a FIFO from out/ would hang) and timedOut is true.
 */
function runStubbed(
  args: string[],
  runsDir: string,
  spec: ContainerSpec | null,
  limitMs = 45_000,
): Promise<StubbedRun> {
  stubRuns += 1;
  const log = join(base, `related-calls-${String(stubRuns)}.jsonl`);
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of [
    'COULI_VERIFY_MEMORY',
    'PROP_RUNS',
    'PROP_SEED',
    'COULI_VERIFY_TIMEOUT_SECS',
    'COULI_VERIFY_HOST_SERVICES',
    'COULI_VERIFY_VITEST_MAX_WORKERS',
  ]) {
    Reflect.deleteProperty(env, name);
  }
  Object.assign(env, {
    PATH: `${stubDocker()}:${process.env['PATH'] ?? ''}`,
    COULI_RUNS: runsDir,
    COULI_TRUSTED_ROOT: repoRoot(),
    COULI_VERIFY_PREFIX: 'couli-reltest',
    COULI_VERIFY_SLOT_DIR: join(runsDir, 'slot'),
    STUB_DOCKER_LOG: log,
  });
  if (spec !== null) {
    const specFile = join(base, `related-spec-${String(stubRuns)}.json`);
    writeFileSync(specFile, JSON.stringify(spec));
    env['STUB_RELATED_SPEC'] = specFile;
  }
  return new Promise((resolve) => {
    const child = spawn('bash', [SCRIPT, ...args], { env, detached: true, stdio: 'pipe' });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-(child.pid ?? 0), 'SIGKILL');
      } catch {
        // already gone
      }
    }, limitMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      const calls = existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter((l) => l !== '')
            .map((l) => JSON.parse(l) as DockerCall)
        : [];
      resolve({ status: code ?? -1, stdout, stderr, timedOut, calls });
    });
  });
}

/** The test container's docker run (the one named <prefix>-run-…). */
function testContainer(calls: readonly DockerCall[]): DockerCall | undefined {
  return calls.find((c) => {
    const at = c.args.indexOf('--name');
    return c.args[0] === 'run' && at !== -1 && /-run-/.test(c.args[at + 1] ?? '');
  });
}

const RUN_ROOT = '/work/repo';

type ReportTest = { ancestors?: string[]; title: string; status: string };
type ReportFile = { rel: string; status: string; tests: ReportTest[]; message?: string };

/** A Vitest `--reporter=json` report as the container writes it (paths under /work/repo). */
function vitestReport(files: ReportFile[]): string {
  const all = files.flatMap((f) => f.tests);
  return JSON.stringify({
    numTotalTests: all.length,
    numFailedTests: all.filter((t) => t.status === 'failed').length,
    numPassedTests: all.filter((t) => t.status === 'passed').length,
    success: all.every((t) => t.status !== 'failed'),
    testResults: files.map((f) => ({
      name: `${RUN_ROOT}/${f.rel}`,
      status: f.status,
      message: f.message ?? '',
      assertionResults: f.tests.map((t) => ({
        ancestorTitles: t.ancestors ?? [],
        title: t.title,
        fullName: [...(t.ancestors ?? []), t.title].join(' '),
        status: t.status,
      })),
    })),
  });
}

const GREEN_REPORT = vitestReport([
  {
    rel: RELATED_TEST,
    status: 'passed',
    tests: [
      { ancestors: ['registry'], title: '[BR-CONTENT-01] lists every key', status: 'passed' },
      { title: '[BR-CONTENT-01] keys are unique', status: 'passed' },
    ],
  },
  {
    rel: 'apps/api/src/modules/content/domain/config-registry.test.ts',
    status: 'passed',
    tests: [{ title: 'loads', status: 'passed' }],
  },
]);

const RED_REPORT = vitestReport([
  {
    rel: RELATED_TEST,
    status: 'failed',
    tests: [
      { ancestors: ['registry'], title: '[BR-CONTENT-01] lists every key', status: 'failed' },
      { title: '[BR-CONTENT-01] keys are unique', status: 'passed' },
    ],
  },
]);

function out(vitestExit: string, report: string | null, seconds = '12'): ContainerSpec {
  const files: Record<string, OutFile> = {
    'vitest.exit': { text: `${vitestExit}\n` },
    'vitest.seconds': { text: `${seconds}\n` },
  };
  if (report !== null) files['vitest-report.json'] = { text: report };
  return { exit: 0, files };
}

/** A workspace the container path accepts, with `main` and a branch `task` that changed a source. */
function relatedWorkspace(
  name: string,
  changes: Record<string, string> = { [RELATED_SOURCE]: "export const keys = ['new.key'];\n" },
  edit?: (repo: string) => void,
): { repo: string; head: string } {
  const root = JSON.parse(readFileSync(join(repoRoot(), 'package.json'), 'utf8')) as {
    packageManager: string;
  };
  const repo = join(base, name);
  writeFiles(repo, {
    'package.json': `${JSON.stringify(
      { name, private: true, packageManager: root.packageManager, scripts: { verify: 'true' } },
      null,
      2,
    )}\n`,
    'pnpm-workspace.yaml': 'packages: []\n',
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
    [RELATED_SOURCE]: 'export const keys = [];\n',
    [RELATED_TEST]: "it('[BR-CONTENT-01] x', () => {});\n",
    'packages/money/src/old.ts': 'export const old = 1;\n',
    'packages/money/src/before.ts':
      'export const before = 1;\nexport const twice = 2;\nexport const thrice = 3;\n',
  });
  fixtureGit(repo, ['init', '-q', '-b', 'main']);
  fixtureGit(repo, ['add', '-A']);
  fixtureGit(repo, ['commit', '-q', '-m', 'fixture']);
  fixtureGit(repo, ['checkout', '-q', '-b', 'task']);
  writeFiles(repo, changes);
  edit?.(repo);
  fixtureGit(repo, ['add', '-A']);
  fixtureGit(repo, ['commit', '-q', '-m', 'task']);
  return { repo, head: fixtureGit(repo, ['rev-parse', 'HEAD']) };
}

let relatedFx: { repo: string; head: string } | null = null;
function relatedFixture(): { repo: string; head: string } {
  relatedFx ??= relatedWorkspace('related-judge');
  return relatedFx;
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

/** CT-06zzzzz ②: the closing line is the last line on stderr. */
function closingLine(stderr: string): string {
  return stderr.trimEnd().split('\n').at(-1) ?? '';
}

const RELATED_ARGS = (repo: string) => [
  'B1-02b',
  '--worktree',
  repo,
  '--related',
  '--base',
  'main',
];
const JUDGE_TIMEOUT = 120_000;

it(
  '[CT-06zzzzv] --related green: exit 0, related.json green with the counts, result.json written; the container is offline, mounts out/ and gets no VERIFY_SCRIPT',
  async () => {
    const fx = relatedFixture();
    const runsDir = join(base, 'rj-green');
    const res = await runStubbed(RELATED_ARGS(fx.repo), runsDir, out('0', GREEN_REPORT));
    expect(res.timedOut).toBe(false);
    expect(res.status, res.stderr).toBe(0);
    const vdir = join(runsDir, 'B1-02b', 'related', '1');
    expect(readJson(join(vdir, 'related.json'))).toMatchObject({
      status: 'green',
      base: 'main',
      commit: fx.head,
      sources: [RELATED_SOURCE],
      related_files: 2,
      tests: 3,
      duration_s: 12,
      over_cap: false,
      failed: [],
      load_errors: [],
      data_sources: [],
      removed_or_renamed: [],
      force_all: false,
    });
    expect(readJson(join(vdir, 'result.json'))).toMatchObject({
      mode: 'container',
      script: 'related',
      exit_code: 0,
      commit: fx.head,
    });
    // ⑤ (CT-06zzzzz ②): the closing line itself, the last line on stderr, carries the counts.
    expect(closingLine(res.stderr)).toMatch(
      /^verify-container: B1-02b run 1 \(container, related\) exit 0 .*\b2 file\(s\), 3 test\(s\)/,
    );

    const container = testContainer(res.calls);
    expect(container, JSON.stringify(res.calls.map((c) => c.args[0]))).toBeDefined();
    const args = container?.args ?? [];
    expect(args[args.indexOf('--network') + 1]).toBe('none');
    const mounts = args.filter((a, i) => args[i - 1] === '-v' && a.endsWith(':/out'));
    expect(mounts).toHaveLength(1);
    const real = realpathSync(runsDir);
    expect([`${runsDir}/B1-02b/related/1/out:/out`, `${real}/B1-02b/related/1/out:/out`]).toContain(
      mounts[0],
    );
    expect(Object.keys(container?.env ?? {})).not.toContain('VERIFY_SCRIPT');
    expect(args.some((a) => a.startsWith('VERIFY_SCRIPT'))).toBe(false);
  },
  JUDGE_TIMEOUT,
);

it(
  '[CT-06zzzzv] --related red: exit 1, every red test on stdout as "file > full name", related.json red, result.json exit 1',
  async () => {
    const fx = relatedFixture();
    const runsDir = join(base, 'rj-red');
    const res = await runStubbed(RELATED_ARGS(fx.repo), runsDir, out('1', RED_REPORT));
    expect(res.timedOut).toBe(false);
    expect(res.status, res.stderr).toBe(1);
    expect(res.stdout.split('\n')).toContain(
      `${RELATED_TEST} > registry > [BR-CONTENT-01] lists every key`,
    );
    expect(res.stdout).not.toContain('keys are unique');
    const vdir = join(runsDir, 'B1-02b', 'related', '1');
    expect(readJson(join(vdir, 'related.json'))).toMatchObject({
      status: 'red',
      failed: [{ file: RELATED_TEST, test: 'registry > [BR-CONTENT-01] lists every key' }],
    });
    expect(readJson(join(vdir, 'result.json'))).toMatchObject({ script: 'related', exit_code: 1 });
    // CT-06zzzzz ②: on the closing line itself.
    expect(closingLine(res.stderr)).toMatch(
      /^verify-container: B1-02b run 1 \(container, related\) exit 1 .*\b1 file\(s\), 2 test\(s\)/,
    );
  },
  JUDGE_TIMEOUT,
);

it(
  '[CT-06zzzzv] --related with sources but no related test: exit 0, related.json no_related_tests, "0 file(s), 0 test(s)"',
  async () => {
    const fx = relatedFixture();
    const runsDir = join(base, 'rj-none');
    const res = await runStubbed(RELATED_ARGS(fx.repo), runsDir, out('0', vitestReport([])));
    expect(res.timedOut).toBe(false);
    expect(res.status, res.stderr).toBe(0);
    const vdir = join(runsDir, 'B1-02b', 'related', '1');
    expect(readJson(join(vdir, 'related.json'))).toMatchObject({
      status: 'no_related_tests',
      sources: [RELATED_SOURCE],
      related_files: 0,
      tests: 0,
    });
    expect(readJson(join(vdir, 'result.json'))).toMatchObject({ script: 'related', exit_code: 0 });
    // CT-06zzzzz ②: on the closing line itself.
    expect(closingLine(res.stderr)).toMatch(
      /^verify-container: B1-02b run 1 \(container, related\) exit 0 .*\b0 file\(s\), 0 test\(s\)/,
    );
  },
  JUDGE_TIMEOUT,
);

// Exit 2 and no result.json: nothing trustworthy came out of the container.
const outsideDir = () => join(base, 'related-outside');
// CT-06zzzzz ① (D10-1350): every case also names the text only its branch of related_judge prints,
// so that removing any one branch turns its case red.
const ENV_ERRORS: {
  what: string;
  spec: () => ContainerSpec;
  message: string;
  limitMs?: number;
  /** The cases CT-06zzzzz ① added carry its tag. */
  tag?: string;
}[] = [
  {
    what: 'the container exits non-zero',
    spec: () => ({ ...out('0', GREEN_REPORT), exit: 3 }),
    message: 'the related run stopped before Vitest had a result (exit 3)',
  },
  {
    what: 'vitest.exit is missing',
    message: 'out/vitest.exit is missing or not a regular file',
    spec: () => {
      const s = out('0', GREEN_REPORT);
      Reflect.deleteProperty(s.files, 'vitest.exit');
      return s;
    },
  },
  {
    what: 'vitest.exit is 124 (time limit)',
    spec: () => out('124', GREEN_REPORT),
    message: 'vitest related ran past the time limit',
  },
  // CT-06zzzzz ①: the time limit wins over a report that shows red (never judged red).
  {
    what: 'vitest.exit is 124 (time limit) and the report has a red test',
    tag: '[CT-06zzzzz]',
    spec: () => out('124', RED_REPORT),
    message: 'vitest related ran past the time limit',
  },
  // CT-06zzzzz ①: an exit code file that is not a number.
  {
    what: 'vitest.exit is not a number (abc)',
    tag: '[CT-06zzzzz]',
    spec: () => out('abc', GREEN_REPORT),
    message: 'the related run left no Vitest exit code',
  },
  {
    what: 'vitest.seconds is not a number (abc)',
    tag: '[CT-06zzzzz]',
    spec: () => out('0', GREEN_REPORT, 'abc'),
    message: 'the related run left no duration',
  },
  {
    what: 'the report is missing',
    spec: () => out('0', null),
    message: 'vitest related wrote no report (exit 0)',
  },
  {
    what: 'the report is not the expected shape',
    spec: () => out('1', '{"testResults":"x"}'),
    message: 'related-report rejected the Vitest report (exit 2)',
  },
  {
    what: 'the report is not JSON',
    spec: () => out('1', '{ not json'),
    message: 'related-report rejected the Vitest report (exit 2)',
  },
  {
    what: 'Vitest exited 1 but the report has nothing red',
    spec: () => out('1', GREEN_REPORT),
    message:
      'vitest related exited 1 but its report has no failed test and no file that failed to load',
  },
  // ②: out/ is written by untrusted code; the host reads only regular files there.
  {
    what: 'vitest.exit is a symbolic link (to a file that says 0)',
    message: 'out/vitest.exit is missing or not a regular file',
    spec: () => {
      writeFiles(outsideDir(), { 'exit-zero': '0\n' });
      return {
        exit: 0,
        files: {
          'vitest.exit': { symlink: join(outsideDir(), 'exit-zero') },
          'vitest.seconds': { text: '12\n' },
          'vitest-report.json': { text: GREEN_REPORT },
        },
      };
    },
  },
  {
    what: 'vitest.exit is a FIFO (the host must not hang)',
    message: 'out/vitest.exit is missing or not a regular file',
    limitMs: 20_000,
    spec: () => ({
      exit: 0,
      files: {
        'vitest.exit': { fifo: true },
        'vitest.seconds': { text: '12\n' },
        'vitest-report.json': { text: GREEN_REPORT },
      },
    }),
  },
  {
    what: 'vitest.exit is a directory',
    message: 'out/vitest.exit is missing or not a regular file',
    spec: () => ({
      exit: 0,
      files: {
        'vitest.exit': { dir: true },
        'vitest.seconds': { text: '12\n' },
        'vitest-report.json': { text: GREEN_REPORT },
      },
    }),
  },
  {
    what: 'vitest.seconds is a symbolic link',
    message: 'out/vitest.seconds is missing or not a regular file',
    spec: () => {
      writeFiles(outsideDir(), { seconds: '12\n' });
      return {
        exit: 0,
        files: {
          'vitest.exit': { text: '0\n' },
          'vitest.seconds': { symlink: join(outsideDir(), 'seconds') },
          'vitest-report.json': { text: GREEN_REPORT },
        },
      };
    },
  },
  {
    what: 'the report is a symbolic link (to a green report)',
    message: 'out/vitest-report.json is not a regular file',
    spec: () => {
      writeFiles(outsideDir(), { 'green.json': GREEN_REPORT });
      return {
        exit: 0,
        files: {
          'vitest.exit': { text: '0\n' },
          'vitest.seconds': { text: '12\n' },
          'vitest-report.json': { symlink: join(outsideDir(), 'green.json') },
        },
      };
    },
  },
];

ENV_ERRORS.forEach((c, i) => {
  it(
    `${c.tag ?? '[CT-06zzzzv]'} --related: ${c.what} → exit 2, no result.json, never green`,
    async () => {
      const fx = relatedFixture();
      const runsDir = join(base, `rj-env-${String(i)}`);
      const res = await runStubbed(RELATED_ARGS(fx.repo), runsDir, c.spec(), c.limitMs);
      expect(res.timedOut, 'the run hung and was killed').toBe(false);
      expect(res.status, res.stderr).toBe(2);
      // ①: the text of this case's own branch.
      expect(res.stderr).toContain(c.message);
      const vdir = join(runsDir, 'B1-02b', 'related', '1');
      expect(existsSync(join(vdir, 'result.json'))).toBe(false);
      // The test container did run (the error is about what it left behind).
      expect(testContainer(res.calls)).toBeDefined();
      if (existsSync(join(vdir, 'related.json'))) {
        expect(readJson(join(vdir, 'related.json'))['status']).not.toBe('green');
      }
    },
    JUDGE_TIMEOUT,
  );
});

it(
  '[CT-06zzzzv] --related red: a test name with a newline and ESC is one escaped line on stdout; related.json keeps it whole',
  async () => {
    const fx = relatedFixture();
    const runsDir = join(base, 'rj-control');
    const title = 'two\nlines \u001b[31mred';
    const report = vitestReport([
      { rel: RELATED_TEST, status: 'failed', tests: [{ title, status: 'failed' }] },
    ]);
    const res = await runStubbed(RELATED_ARGS(fx.repo), runsDir, out('1', report));
    expect(res.timedOut).toBe(false);
    expect(res.status, res.stderr).toBe(1);
    expect(res.stdout).not.toContain('\u001b');
    const printed = res.stdout.split('\n').filter((l) => l.startsWith(`${RELATED_TEST} > `));
    expect(printed).toHaveLength(1);
    expect(printed[0]).toContain('two\\nlines ');
    expect(printed[0]).toMatch(/\\(x1b|u001b)\[31mred/i);
    expect(res.stdout.split('\n').some((l) => l.startsWith('lines '))).toBe(false);
    const related = readJson(join(runsDir, 'B1-02b', 'related', '1', 'related.json'));
    expect(related['failed']).toEqual([{ file: RELATED_TEST, test: title }]);
  },
  JUDGE_TIMEOUT,
);

it(
  '[CT-06zzzzv] --related red with 201 red tests: stdout has exactly 200 of them and "… and 1 more in related.json"',
  async () => {
    const fx = relatedFixture();
    const runsDir = join(base, 'rj-many');
    const tests = Array.from({ length: 201 }, (_, i) => ({
      title: `t${String(i).padStart(3, '0')}`,
      status: 'failed',
    }));
    const res = await runStubbed(
      RELATED_ARGS(fx.repo),
      runsDir,
      out('1', vitestReport([{ rel: RELATED_TEST, status: 'failed', tests }])),
    );
    expect(res.timedOut).toBe(false);
    expect(res.status, res.stderr).toBe(1);
    const lines = res.stdout.split('\n');
    expect(lines.filter((l) => l.startsWith(`${RELATED_TEST} > `))).toHaveLength(200);
    expect(lines).toContain('… and 1 more in related.json');
    const related = readJson(join(runsDir, 'B1-02b', 'related', '1', 'related.json'));
    expect(related['failed']).toHaveLength(201);
  },
  JUDGE_TIMEOUT,
);

it(
  '[CT-06zzzzv] --related records data_sources, removed_or_renamed and force_all in related.json (selection unchanged)',
  async () => {
    const fx = relatedWorkspace(
      'related-classes',
      {
        [RELATED_SOURCE]: "export const keys = ['new.key'];\n",
        'db/seeds/0001_config-defaults.sql': 'select 1;\n',
        'apps/api/package.json': '{"name":"api","private":true}\n',
      },
      (repo) => {
        fixtureGit(repo, ['rm', '-q', 'packages/money/src/old.ts']);
        fixtureGit(repo, ['mv', 'packages/money/src/before.ts', 'packages/money/src/after.ts']);
      },
    );
    const runsDir = join(base, 'rj-classes');
    const res = await runStubbed(RELATED_ARGS(fx.repo), runsDir, out('0', GREEN_REPORT));
    expect(res.timedOut).toBe(false);
    expect(res.status, res.stderr).toBe(0);
    const related = readJson(join(runsDir, 'B1-02b', 'related', '1', 'related.json'));
    expect(related['force_all']).toBe(true);
    expect(related['data_sources']).toEqual(
      expect.arrayContaining(['db/seeds/0001_config-defaults.sql']),
    );
    for (const f of (related['data_sources'] as string[] | undefined) ?? []) {
      expect(f).not.toMatch(/\.ts$/);
    }
    expect([...((related['removed_or_renamed'] as string[] | undefined) ?? [])].sort()).toEqual([
      'packages/money/src/before.ts',
      'packages/money/src/old.ts',
    ]);
    // Recorded only: the sources handed to vitest related still include the changed TS file.
    expect(related['sources']).toEqual(expect.arrayContaining([RELATED_SOURCE]));
    expect(related['status']).toBe('green');
  },
  JUDGE_TIMEOUT,
);

it(
  '[CT-06zzzzv] --related --dry-run counts the uncommitted and untracked source files of the tree that runs',
  () => {
    const repo = fixture('related-dirty', 'node -e "process.exit(0)"');
    writeFiles(repo, {
      'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
      [RELATED_SOURCE]: 'export const keys = [];\n',
      [RELATED_TEST]: "it('[BR-CONTENT-01] x', () => {});\n",
    });
    fixtureGit(repo, ['init', '-q', '-b', 'main']);
    fixtureGit(repo, ['add', '-A']);
    fixtureGit(repo, ['commit', '-q', '-m', 'fixture']);
    fixtureGit(repo, ['checkout', '-q', '-b', 'task']);
    // Nothing committed on the branch: one tracked source changed, one new source file.
    writeFiles(repo, {
      [RELATED_SOURCE]: "export const keys = ['new.key'];\n",
      'packages/money/src/new.ts': 'export const n = 1;\n',
    });
    const before = porcelain(repo);
    const res = run(['B1-02b', '--worktree', repo, '--related', '--base', 'main', '--dry-run']);
    expect(res.status, res.stderr).toBe(0);
    const plan = JSON.parse(res.stdout) as { sources: string[]; tree: string };
    expect(plan.sources).toEqual([RELATED_SOURCE, 'packages/money/src/new.ts']);
    expect(plan.tree).not.toBe(fixtureGit(repo, ['rev-parse', 'HEAD^{tree}']));
    // CT-06zzzzz ③: the real index and the work tree are untouched — git status (porcelain v1,
    // -z, every untracked file) is byte for byte the same before and after the run.
    expect(before).toContain('?? packages/money/src/new.ts');
    expect(porcelain(repo)).toBe(before);
    expect(existsSync(join(runs, 'B1-02b'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06zzzzv] --fast keeps its docker run: no /out mount, VERIFY_SCRIPT=verify:fast, offline',
  async () => {
    const root = JSON.parse(readFileSync(join(repoRoot(), 'package.json'), 'utf8')) as {
      packageManager: string;
    };
    const ws = join(base, 'related-fast');
    writeFiles(ws, {
      'package.json': `${JSON.stringify(
        { name: 'fast', private: true, packageManager: root.packageManager, scripts: {} },
        null,
        2,
      )}\n`,
      'pnpm-workspace.yaml': 'packages: []\n',
      'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
    });
    const res = await runStubbed(
      ['V1-11', '--worktree', ws, '--fast'],
      join(base, 'rj-fast'),
      null,
    );
    expect(res.timedOut).toBe(false);
    expect(res.status, res.stderr).toBe(0);
    const container = testContainer(res.calls);
    expect(container).toBeDefined();
    const args = container?.args ?? [];
    expect(args.some((a) => a.endsWith(':/out'))).toBe(false);
    expect(args[args.indexOf('--network') + 1]).toBe('none');
    expect(container?.env['VERIFY_SCRIPT']).toBe('verify:fast');
    expect(args.slice(-2)).toEqual(['couli-verify-entrypoint', 'verify']);
  },
  JUDGE_TIMEOUT,
);

it('[CT-06zzzzv] tools/ops/README.md names the three related.json lists and no_related_tests', () => {
  const readme = readFileSync(join(OPS_DIR, 'README.md'), 'utf8');
  for (const word of ['data_sources', 'removed_or_renamed', 'force_all', 'no_related_tests']) {
    expect(readme, word).toContain(word);
  }
});

// --- CT-06zzzzz ④ ⑦ (D10-1350): the fork point is the start of the diff; related.json records both ends

it(
  "[CT-06zzzzz] --related: main moved on after the fork (a new source on main) — only the branch's changes are sources; related.json records fork_point and tree",
  async () => {
    const fx = relatedWorkspace('related-moved-main');
    const forkPoint = fixtureGit(fx.repo, ['rev-parse', 'main']);
    // main moves on after the fork: a new source file there.
    fixtureGit(fx.repo, ['checkout', '-q', 'main']);
    writeFiles(fx.repo, { 'packages/money/src/on-main.ts': 'export const m = 1;\n' });
    fixtureGit(fx.repo, ['add', '-A']);
    fixtureGit(fx.repo, ['commit', '-q', '-m', 'main moves on']);
    const mainTip = fixtureGit(fx.repo, ['rev-parse', 'HEAD']);
    fixtureGit(fx.repo, ['checkout', '-q', 'task']);
    expect(mainTip).not.toBe(forkPoint);

    const dry = run([...RELATED_ARGS(fx.repo), '--dry-run']);
    expect(dry.status, dry.stderr).toBe(0);
    expect(JSON.parse(dry.stdout)).toMatchObject({ sources: [RELATED_SOURCE] });

    const runsDir = join(base, 'rj-moved-main');
    const res = await runStubbed(RELATED_ARGS(fx.repo), runsDir, out('0', GREEN_REPORT));
    expect(res.timedOut).toBe(false);
    expect(res.status, res.stderr).toBe(0);
    const vdir = join(runsDir, 'B1-02b', 'related', '1');
    const related = readJson(join(vdir, 'related.json'));
    const result = readJson(join(vdir, 'result.json'));
    expect(related['sources']).toEqual([RELATED_SOURCE]);
    expect(related['sources']).not.toContain('packages/money/src/on-main.ts');
    // ⑦: the fork point (not main's tip) and the snapshot tree that ran.
    expect(related['fork_point']).toBe(forkPoint);
    expect(related['tree']).toMatch(/^[0-9a-f]{40}$/);
    expect(related['tree']).toBe(result['tree']);
    expect(related['tree']).toBe(fixtureGit(fx.repo, ['rev-parse', 'HEAD^{tree}']));
  },
  JUDGE_TIMEOUT,
);

it("[CT-06zzzzz] tools/ops/README.md: report the cleaned stdout lines, never copy related.json into a notice; the full integration suite is CI's (⑥, D10-1340)", () => {
  const readme = readFileSync(join(OPS_DIR, 'README.md'), 'utf8');
  expect(readme).toContain('stdout 上清洗过的行');
  expect(readme).toContain('related.json 的原文不要转抄进公告');
  expect(readme).not.toContain('原样报出');
  expect(readme).toMatch(/完整集成测试套件以 CI 为准/);
});

// CT-06zzzzzz (D10-2341; money-codex r1 S1 ① ③): the evidence shape check of --red runs on the
// commit of the snapshot tree red-check ran (uncommitted rule tests included), and when it cannot
// run the log gets one line only, its stderr going to evidence-shape.err. A stub docker copies a
// canned report into the red run's out/; the real test-guard, red-check and evidence-check run.
// The task is this one: the red run takes its test_paths from the trusted ledger, as the rule tests
// of test/spec/ci/evidence-check-early do; the frozen test lies outside those paths.
const SHAPE_TASK = 'CT-06zzzzzz';
const SHAPE_FROZEN = 'test/spec/identity/shape-unit/frozen.test.ts';
const SHAPE_NEW = 'test/spec/ci/evidence-check-early/shape-unit.test.ts';
const SHAPE_TITLE = '[AC-CT-06#1] shape unit new test';
const SHAPE_DOCKER = [
  '#!/bin/bash',
  'set -eu',
  'if [[ "$1" == run && "${@: -1}" == red ]]; then',
  '  for arg in "$@"; do',
  '    case "$arg" in',
  '      *:/out) cp "$SHAPE_UNIT_REPORT" "${arg%:/out}/spec-unit.json"; exit 0 ;;',
  '    esac',
  '  done',
  '  exit 2',
  'fi',
  'exit 0',
  '',
].join('\n');

/** main with a frozen rule test, then the task branch with the ledger and a new red test, uncommitted. */
function shapeFixture(name: string, ledger: boolean): { root: string; repo: string; base: string } {
  const root = join(base, `shape-${name}`);
  const repo = join(root, 'rule test worktree');
  writeFiles(repo, {
    'package.json': '{"private":true,"packageManager":"pnpm@10.33.1"}\n',
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
    'pnpm-workspace.yaml': 'packages: []\n',
    'test-manifest.json': '{}\n',
    [SHAPE_FROZEN]:
      "import { expect, it } from 'vitest';\nit('[AC-CT-06#2] frozen', () => {\n  expect(1).toBeGreaterThan(0);\n});\n",
  });
  fixtureGit(repo, ['init', '-q', '-b', 'main', '--object-format=sha1']);
  fixtureGit(repo, ['add', '-A']);
  fixtureGit(repo, ['-c', 'commit.gpgSign=false', 'commit', '-qm', 'baseline']);
  const baseSha = fixtureGit(repo, ['rev-parse', 'HEAD']);
  fixtureGit(repo, ['switch', '-qc', `task/${SHAPE_TASK}`]);
  writeFiles(repo, {
    [SHAPE_NEW]: `import { expect, it } from 'vitest';\nit('${SHAPE_TITLE}', () => {\n  expect(1).toBe(2);\n});\n`,
    ...(ledger
      ? {
          [`ops/tasks/${SHAPE_TASK}.yaml`]: taskYaml({
            id: SHAPE_TASK,
            title: 'Evidence shape unit fixture',
            type: 'guard-change',
            refs: '[]',
            refs_hash: '{}',
            paths: "\n  - 'tools/ci/evidence-check.ts'",
            test_paths: "\n  - 'test/spec/ci/evidence-check-early/**'",
            impl: 'claude',
            tester: 'codex',
          }),
        }
      : {}),
  });
  return { root, repo, base: baseSha };
}

function shapeRun(
  fx: { root: string; repo: string; base: string },
  status: 'failed' | 'passed',
  dryRun = false,
) {
  const runsDir = join(fx.root, 'runs');
  writeFiles(fx.root, {
    'bin/docker': SHAPE_DOCKER,
    'report.json': JSON.stringify({
      testResults: [
        {
          name: `${RUN_ROOT}/${SHAPE_NEW}`,
          assertionResults: [
            {
              fullName: SHAPE_TITLE,
              status,
              failureMessages: status === 'failed' ? ['AssertionError: expected 1 to be 2'] : [],
            },
          ],
        },
      ],
    }),
  });
  chmodSync(join(fx.root, 'bin', 'docker'), 0o755);
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of ['COULI_VERIFY_MEMORY', 'COULI_VERIFY_TIMEOUT_SECS']) {
    Reflect.deleteProperty(env, name);
  }
  const res = spawnSync(
    'bash',
    [
      SCRIPT,
      SHAPE_TASK,
      '--worktree',
      fx.repo,
      '--red',
      '--base',
      fx.base,
      ...(dryRun ? ['--dry-run'] : []),
    ],
    {
      encoding: 'utf8',
      timeout: CLI_TIMEOUT,
      env: {
        ...env,
        PATH: `${join(fx.root, 'bin')}:${process.env['PATH'] ?? ''}`,
        COULI_RUNS: runsDir,
        COULI_TRUSTED_ROOT: repoRoot(),
        COULI_VERIFY_HOST_SERVICES: '',
        SHAPE_UNIT_REPORT: join(fx.root, 'report.json'),
      },
    },
  );
  return { res, vdir: join(runsDir, SHAPE_TASK, 'red', '1') };
}

it(
  '[CT-06zzzzzz] --red checks the evidence shape of the snapshot it ran: an uncommitted change of a frozen test is reported',
  () => {
    const fx = shapeFixture('uncommitted', true);
    writeFiles(fx.repo, {
      [SHAPE_FROZEN]:
        "import { expect, it } from 'vitest';\nit('[AC-CT-06#2] frozen', () => {\n  expect(1).toBe(1);\n});\n",
    });
    const head = fixtureGit(fx.repo, ['rev-parse', 'HEAD']);
    const dry = shapeRun(fx, 'failed', true);
    expect(dry.res.status, dry.res.stderr).toBe(0);
    const args = (JSON.parse(dry.res.stdout) as { evidence_shape: string[] }).evidence_shape;
    const planned = args[args.indexOf('--spec') + 1] ?? '';
    expect(planned).toMatch(/^[0-9a-f]{40}$/u);
    expect(planned).not.toBe(head);

    const { res, vdir } = shapeRun(fx, 'failed');
    expect(res.status, res.stderr).toBe(0);
    const result = readJson(join(vdir, 'result.json'));
    expect(result).toMatchObject({ exit_code: 0, commit: head });
    const shape = readJson(join(vdir, 'evidence-shape.json'));
    // The snapshot commit: the tree red-check ran, on HEAD; the same one --dry-run planned.
    expect(shape['spec']).toBe(planned);
    expect(fixtureGit(fx.repo, ['rev-parse', `${planned}^{tree}`])).toBe(result['tree']);
    expect(fixtureGit(fx.repo, ['rev-parse', `${planned}^`])).toBe(head);
    expect(shape['problems']).toEqual([expect.stringContaining(SHAPE_FROZEN)]);
    // No ref moved, the work tree still has its uncommitted changes.
    expect(fixtureGit(fx.repo, ['rev-parse', 'HEAD'])).toBe(head);
    expect(fixtureGit(fx.repo, ['status', '--porcelain'])).toContain(SHAPE_FROZEN);
    const log = readFileSync(join(vdir, 'log.txt'), 'utf8').trimEnd().split('\n');
    expect(log.at(-1)).toMatch(/evidence shape: 1 problem\(s\)$/u);
    expect(log.at(-2)).toContain(
      `checked ${planned}, a commit of the snapshot tree on HEAD ${head}`,
    );
    // CT-06zzzzzzzn: the type check ran after red-check (the stub compiler prints nothing and
    // exits 0), its line comes before the evidence shape lines.
    expect(result['typecheck']).toEqual({ exit_code: 0, errors: [] });
    expect(log.at(-3)).toMatch(/type check \(tsc -b test\): passed \(exit 0\)$/u);
  },
  JUDGE_TIMEOUT,
);

it(
  '[CT-06zzzzzz] --red: when the evidence shape check exits 2 the log gets only the one not-checked line, its stderr goes to evidence-shape.err',
  () => {
    const fx = shapeFixture('no-ledger', false);
    const { res, vdir } = shapeRun(fx, 'passed');
    expect(res.status, res.stderr).toBe(1);
    const err = readFileSync(join(vdir, 'evidence-shape.err'), 'utf8');
    expect(err).toMatch(/cannot read ops\/tasks\/CT-06zzzzzz\.yaml/u);
    const log = readFileSync(join(vdir, 'log.txt'), 'utf8').trimEnd().split('\n');
    expect(log.filter((line) => /evidence shape|evidence-check[: ]/u.test(line))).toEqual([
      expect.stringMatching(/evidence shape: not checked \(exit 2\)$/u),
    ]);
    expect(log.at(-1)).toMatch(/evidence shape: not checked \(exit 2\)$/u);
    expect(log.some((line) => line.includes('cannot read'))).toBe(false);
    // CT-06zzzzzzzn: red-check rejected the run, so nothing was compiled.
    expect(readJson(join(vdir, 'result.json'))).toMatchObject({ exit_code: 1, typecheck: null });
    expect(log.at(-2)).toMatch(/type check \(tsc -b test\): not run \(red-check did not pass\)$/u);
    expect(existsSync(join(vdir, 'typecheck.txt'))).toBe(false);
  },
  JUDGE_TIMEOUT,
);

// --- CT-06zzzzzzza (FU-VERIFY-FULL-SHARDED, D10-2443 ②): --int-shard -----------------------------
// One segment of test:int as CI runs it; the segments and commands come from the trusted root's
// .github/workflows/ci.yml (tools/ci/int-shards.ts), never from the worktree.

it(
  '[CT-06zzzzzzza] --int-shard --dry-run prints the segment and its trusted CI command, starts nothing',
  () => {
    const repo = committedFixture('int-shard-dry');
    // The worktree's own ci.yml (one shard, another command) is not read.
    writeFiles(repo, {
      '.github/workflows/ci.yml':
        'jobs:\n  verify-int-1:\n    steps:\n      - run: pnpm test:int --filter=@couli/spec-tests -- --shard=1/1\n      - run: pnpm test:int --filter=x\n',
    });
    fixtureGit(repo, ['add', '-A']);
    fixtureGit(repo, ['commit', '-q', '-m', 'workflow']);
    const head = fixtureGit(repo, ['rev-parse', 'HEAD']);
    const tree = fixtureGit(repo, ['rev-parse', 'HEAD^{tree}']);
    const trusted = readIntShards(
      readFileSync(join(repoRoot(), '.github/workflows/ci.yml'), 'utf8'),
    ).segments;
    expect(trusted.length).toBeGreaterThan(1);
    for (const seg of trusted) {
      const res = run(['V1-09', '--worktree', repo, '--int-shard', seg.id, '--dry-run']);
      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout.trimEnd().split('\n')).toHaveLength(1);
      expect(planWithoutMemory(res.stdout)).toEqual({
        script: 'int-shard',
        commit: head,
        tree,
        int_shard: { segment: seg.id, command: seg.command },
      });
    }
    expect(existsSync(join(runs, 'V1-09'))).toBe(false);
  },
  CLI_TIMEOUT * 2,
);

it(
  '[CT-06zzzzzzza] --int-shard: no segment, a segment not in the trusted ci.yml, another mode or --base → exit 2',
  () => {
    const repo = committedFixture('int-shard-usage');
    const dry = (...args: string[]) => run(['V1-10', '--worktree', repo, ...args, '--dry-run']);
    for (const bad of [[], ['0'], ['bogus'], ['1/6'], ['-1']]) {
      const res = dry('--int-shard', ...bad);
      expect(res.status, bad.join(' ')).toBe(2);
      expect(res.stderr, bad.join(' ')).toContain('--int-shard needs a segment');
    }
    const n = readIntShards(readFileSync(join(repoRoot(), '.github/workflows/ci.yml'), 'utf8')).n;
    const beyond = dry('--int-shard', String(n + 1));
    expect(beyond.status).toBe(2);
    expect(beyond.stderr).toContain('is not a segment of');
    for (const other of [
      ['--fast'],
      ['--red'],
      ['--related'],
      ['--browser'],
      ['--tests', 'test'],
      ['--base', 'main'],
      ['--int-shard', 'rest'],
    ]) {
      for (const args of [
        ['--int-shard', '1', ...other],
        [...other, '--int-shard', '1'],
      ]) {
        const res = dry(...args);
        expect(res.status, args.join(' ')).toBe(2);
        expect(res.stderr, args.join(' ')).toContain('--int-shard runs alone');
      }
    }
    expect(existsSync(join(runs, 'V1-10'))).toBe(false);
  },
  CLI_TIMEOUT * 2,
);

// --- CT-06zzzzzzza r2 (money-codex r1 S1): a segment that exits 0 without its Vitest report -------
// The stub test container exits as told and leaves in out/ only the files of the case; the host
// then sums the reports with the trusted int-shards.ts and names the packages without one.

function intShardWorkspace(name: string): string {
  const root = JSON.parse(readFileSync(join(repoRoot(), 'package.json'), 'utf8')) as {
    packageManager: string;
  };
  const ws = join(base, name);
  writeFiles(ws, {
    'package.json': `${JSON.stringify(
      { name, private: true, packageManager: root.packageManager, scripts: {} },
      null,
      2,
    )}\n`,
    'pnpm-workspace.yaml': 'packages:\n  - test\n',
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
    'test/package.json': `${JSON.stringify({
      name: '@couli/spec-tests',
      private: true,
      scripts: { 'test:int': 'vitest run -c vitest.integration.config.ts' },
    })}\n`,
    'test/spec/a/one.int.test.ts': "it('[X-1] one', () => {});\n",
    'test/spec/b/two.int.test.ts': "it('[X-2] two', () => {});\n",
  });
  return ws;
}

const INT_REPORT = JSON.stringify({
  numTotalTests: 3,
  numFailedTests: 0,
  testResults: [{ name: '/work/repo/test/spec/a/one.int.test.ts' }],
});

it(
  '[CT-06zzzzzzza] --int-shard: exit 0 with the spec-tests report missing from out/ → result exit_code 2 with error, script exits 2',
  async () => {
    const ws = intShardWorkspace('int-shard-report');
    const runsDir = join(base, 'is-report');
    const result = (n: number) =>
      readJson(join(runsDir, 'V1-12', 'int-shard', String(n), 'result.json'));

    const missing = await runStubbed(['V1-12', '--worktree', ws, '--int-shard', '1'], runsDir, {
      exit: 0,
      files: {},
    });
    expect(missing.timedOut).toBe(false);
    expect(missing.status, missing.stderr).toBe(2);
    expect(testContainer(missing.calls)).toBeDefined();
    expect(result(1)).toMatchObject({
      script: 'int-shard',
      segment: '1',
      exit_code: 2,
      files: 0,
      tests: 0,
      int_files_total: 2,
    });
    expect(String(result(1)['error'])).toContain('report missing: @couli/spec-tests');

    // The same run with the report in out/: exit 0, counted, no error.
    const ok = await runStubbed(['V1-12', '--worktree', ws, '--int-shard', '1'], runsDir, {
      exit: 0,
      files: { 'test.vitest-report.json': { text: INT_REPORT } },
    });
    expect(ok.status, ok.stderr).toBe(0);
    expect(result(2)).toMatchObject({ exit_code: 0, files: 1, tests: 3, int_files_total: 2 });
    expect(result(2)).not.toHaveProperty('error');

    // A failed command keeps its own exit code; the missing report is only added as error.
    const failed = await runStubbed(['V1-12', '--worktree', ws, '--int-shard', '1'], runsDir, {
      exit: 1,
      files: {},
    });
    expect(failed.status, failed.stderr).toBe(1);
    expect(result(3)).toMatchObject({ exit_code: 1, files: 0 });
    expect(String(result(3)['error'])).toContain('report missing: @couli/spec-tests');

    // A report that is not a regular file after exit 0: exit 2, the rejection in error.
    const linked = await runStubbed(['V1-12', '--worktree', ws, '--int-shard', '1'], runsDir, {
      exit: 0,
      files: { 'test.vitest-report.json': { symlink: '/etc/hosts' } },
    });
    expect(linked.status, linked.stderr).toBe(2);
    expect(result(4)).toMatchObject({ exit_code: 2, files: 0, tests: 0 });
    expect(String(result(4)['error'])).toMatch(/rejected/);
  },
  JUDGE_TIMEOUT * 2,
);

// --- CT-06zzzzzzzb (FU-VERIFY-FAST-PROFILE, D10-2503 / D10-2504): --fast-part and --fast steps ----
// The parts and the steps come from the trusted root's ci.yml and package.json
// (tools/ci/fast-parts.ts), never from the worktree.

it(
  '[CT-06zzzzzzzb] --fast-part --dry-run prints the part and its trusted commands; --fast --dry-run its steps',
  () => {
    const repo = committedFixture('fast-part-dry');
    const parts = readFastParts(
      readFileSync(join(repoRoot(), '.github', 'workflows', 'ci.yml'), 'utf8'),
      readFileSync(join(repoRoot(), 'package.json'), 'utf8'),
    );
    expect(parts.parts.map((p) => p.id)).toEqual([
      'base',
      ...Array.from({ length: parts.n }, (_, i) => `spec-${String(i + 1)}`),
    ]);
    for (const part of parts.parts) {
      const res = run(['V1-13', '--worktree', repo, '--fast-part', part.id, '--dry-run']);
      expect(res.status, res.stderr).toBe(0);
      expect(planWithoutMemory(res.stdout)).toMatchObject({
        script: 'fast-part',
        fast_part: { part: part.id, commands: part.commands },
      });
    }
    const fast = run(['V1-13', '--worktree', repo, '--fast', '--dry-run']);
    expect(fast.status, fast.stderr).toBe(0);
    expect(planWithoutMemory(fast.stdout)).toMatchObject({
      script: 'verify:fast',
      steps: verifyFastSteps(readFileSync(join(repoRoot(), 'package.json'), 'utf8')),
    });
    expect(existsSync(join(runs, 'V1-13'))).toBe(false);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06zzzzzzzb] --fast-part: no part, a part not in the trusted ci.yml, another mode or --base → exit 2 naming --fast-part',
  () => {
    const repo = committedFixture('fast-part-usage');
    const dry = (...args: string[]) => run(['V1-13', '--worktree', repo, ...args, '--dry-run']);
    for (const bad of [[], ['unknown'], ['spec-0'], ['spec-1x'], ['--fast']]) {
      const res = dry('--fast-part', ...bad);
      expect(res.status, bad.join(' ')).toBe(2);
      expect(res.stderr, bad.join(' ')).toContain('--fast-part needs a part');
    }
    const n = readFastParts(
      readFileSync(join(repoRoot(), '.github', 'workflows', 'ci.yml'), 'utf8'),
      readFileSync(join(repoRoot(), 'package.json'), 'utf8'),
    ).n;
    const beyond = dry('--fast-part', `spec-${String(n + 1)}`);
    expect(beyond.status).toBe(2);
    expect(beyond.stderr).toContain('is not a part of');
    for (const other of [
      ['--fast'],
      ['--red'],
      ['--related'],
      ['--browser'],
      ['--tests', 'test'],
      ['--int-shard', '1'],
      ['--base', 'main'],
      ['--fast-part', 'spec-1'],
    ]) {
      for (const args of [
        ['--fast-part', 'base', ...other],
        [...other, '--fast-part', 'base'],
      ]) {
        const res = dry(...args);
        expect(res.status, args.join(' ')).toBe(2);
        expect(res.stderr, args.join(' ')).toContain('--fast-part');
      }
    }
    expect(existsSync(join(runs, 'V1-13'))).toBe(false);
  },
  CLI_TIMEOUT,
);

// --- CT-06zzzzzzzb r3: the exit code of --fast-part is the container's ---------------------------
// The steps record (out/steps.tsv) only fills `steps`; it never turns a failed container into 0,
// and after an exit 0 a missing or unsound record makes the run exit 2 with `error`.

function fastPartWorkspace(name: string): string {
  const root = JSON.parse(readFileSync(join(repoRoot(), 'package.json'), 'utf8')) as {
    packageManager: string;
  };
  const ws = join(base, name);
  writeFiles(ws, {
    'package.json': `${JSON.stringify(
      { name, private: true, packageManager: root.packageManager, scripts: {} },
      null,
      2,
    )}\n`,
    'pnpm-workspace.yaml': 'packages: []\n',
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
  });
  return ws;
}

it(
  '[CT-06zzzzzzzb] --fast-part: the container exits 3 → script and result.json 3; exit 0 without a steps record → 2 with error; a sound record → 0 with steps',
  async () => {
    const ws = fastPartWorkspace('fast-part-exit');
    const runsDir = join(base, 'fp-exit');
    const result = (n: number) =>
      readJson(join(runsDir, 'V1-14', 'fast-part', String(n), 'result.json'));
    const part = readFastParts(
      readFileSync(join(repoRoot(), '.github', 'workflows', 'ci.yml'), 'utf8'),
      readFileSync(join(repoRoot(), 'package.json'), 'utf8'),
    ).parts.find((p) => p.id === 'base');
    expect(part).toBeDefined();
    const commands = part?.commands ?? [];
    const args = ['V1-14', '--worktree', ws, '--fast-part', 'base'];

    // Failed container, no record: its own exit code, never 0.
    const failed = await runStubbed(args, runsDir, { exit: 3, files: {} });
    expect(failed.timedOut).toBe(false);
    expect(failed.status, failed.stderr).toBe(3);
    const container = testContainer(failed.calls);
    expect(container).toBeDefined();
    expect(container?.args.slice(-commands.length - 1)).toEqual(['couli-fast-steps', ...commands]);
    expect(result(1)).toMatchObject({
      script: 'fast-part',
      exit_code: 3,
      fast_part: { part: 'base', commands },
      steps: [],
    });

    // Failed container whose record says every step passed: still 3.
    const t = '2026-11-22T00:00:00Z';
    const allPassed = commands.map((_, i) => `${String(i + 1)}\t${t}\t${t}\t0\n`).join('');
    const lying = await runStubbed(args, runsDir, {
      exit: 3,
      files: { 'steps.tsv': { text: allPassed } },
    });
    expect(lying.status, lying.stderr).toBe(3);
    expect(result(2)).toMatchObject({ exit_code: 3 });

    // Exit 0 without a record: 2 and error.
    const missing = await runStubbed(args, runsDir, { exit: 0, files: {} });
    expect(missing.status, missing.stderr).toBe(2);
    expect(result(3)).toMatchObject({ exit_code: 2, steps: [] });
    expect(String(result(3)['error'])).toMatch(/steps record/);

    // Exit 0 with a record that is a link, or that names a failed step: 2 and error.
    const linked = await runStubbed(args, runsDir, {
      exit: 0,
      files: { 'steps.tsv': { symlink: '/etc/hosts' } },
    });
    expect(linked.status, linked.stderr).toBe(2);
    expect(result(4)).toMatchObject({ exit_code: 2, steps: [] });
    expect(String(result(4)['error'])).toMatch(/not a regular file/);
    const failedStep = await runStubbed(args, runsDir, {
      exit: 0,
      files: { 'steps.tsv': { text: `1\t${t}\t${t}\t1\n` } },
    });
    expect(failedStep.status, failedStep.stderr).toBe(2);
    expect(result(5)).toMatchObject({ exit_code: 2, steps: [] });

    // Exit 0 with every step recorded as passed: 0, steps from the record, no error.
    const ok = await runStubbed(args, runsDir, {
      exit: 0,
      files: { 'steps.tsv': { text: allPassed } },
    });
    expect(ok.status, ok.stderr).toBe(0);
    expect(result(6)).toMatchObject({
      exit_code: 0,
      steps: commands.map((command) => ({
        command,
        started_at: t,
        finished_at: t,
        exit_code: 0,
      })),
    });
    expect(result(6)).not.toHaveProperty('error');
  },
  JUDGE_TIMEOUT * 2,
);

// --- CT-06zzzzzzzo (D10-3369): --browser counts the exported screenshot comparison report ---------
// The stub test container leaves in out/ what the entrypoint would have exported; the host counts
// out/visual-baseline/ (regular files; summary-*.json at its top) into the log and result.json,
// and never changes the exit code for it. The rule tests in test/spec/ci/browser-visual-export
// cover the export itself with the real entrypoint.

function browserWorkspace(name: string): string {
  const root = JSON.parse(readFileSync(join(repoRoot(), 'package.json'), 'utf8')) as {
    packageManager: string;
  };
  const ws = join(base, name);
  writeFiles(ws, {
    'package.json': `${JSON.stringify(
      { name, private: true, packageManager: root.packageManager, scripts: {} },
      null,
      2,
    )}\n`,
    'pnpm-workspace.yaml': 'packages: []\n',
    'pnpm-lock.yaml':
      "lockfileVersion: '9.0'\npackages:\n  playwright@1.60.0:\n    resolution: {integrity: sha512-x}\n",
  });
  return ws;
}

/** The log lines of a --browser run that mention the visual-baseline report. */
function visualBaselineLines(runsDir: string, id: string, n: number): string[] {
  return readFileSync(join(runsDir, id, 'browser', String(n), 'log.txt'), 'utf8')
    .split('\n')
    .filter((line) => line.includes('visual-baseline exported'));
}

it(
  '[CT-06zzzzzzzo] --browser with a report directory: result.json visual_baseline counts its regular files and top-level summaries, the log says so',
  async () => {
    const ws = browserWorkspace('browser-visual');
    const runsDir = join(base, 'browser-visual');
    const res = await runStubbed(['V1-15', '--worktree', ws, '--browser'], runsDir, {
      exit: 0,
      files: {
        screenshots: { dir: true },
        'screenshots/page.png': { text: 'png' },
        'visual-baseline': { dir: true },
        'visual-baseline/summary-app.json': { text: '{"overThreshold":[]}\n' },
        'visual-baseline/summary-admin.json': { text: '{"overThreshold":[]}\n' },
        'visual-baseline/summary-app.txt': { text: 'OK\n' },
        'visual-baseline/pages': { dir: true },
        // Below the top: a page entry, not a summary.
        'visual-baseline/pages/summary-nested.json': { text: '{}\n' },
        'visual-baseline/pages/account-light.diff.png': { text: 'png' },
        // A link is not a regular file: never counted.
        'visual-baseline/summary-linked.json': { symlink: '/etc/hosts' },
      },
    });
    expect(res.timedOut).toBe(false);
    expect(res.status, res.stderr).toBe(0);
    expect(testContainer(res.calls)?.args.slice(-2)).toEqual([
      'couli-verify-entrypoint',
      'browser',
    ]);
    expect(readJson(join(runsDir, 'V1-15', 'browser', '1', 'result.json'))).toMatchObject({
      script: 'browser',
      exit_code: 0,
      visual_baseline: { files: 5, summaries: 2 },
    });
    expect(visualBaselineLines(runsDir, 'V1-15', 1)).toEqual([
      expect.stringMatching(
        /\] visual-baseline exported: 5 files, 2 summaries \(out\/visual-baseline\)$/u,
      ),
    ]);
  },
  JUDGE_TIMEOUT,
);

it(
  '[CT-06zzzzzzzo] --browser without a report directory (or with a link in its place): visual_baseline 0 and 0, the run keeps its own exit code',
  async () => {
    const ws = browserWorkspace('browser-no-visual');
    const runsDir = join(base, 'browser-no-visual');
    const args = ['V1-16', '--worktree', ws, '--browser'];
    const result = (n: number) =>
      readJson(join(runsDir, 'V1-16', 'browser', String(n), 'result.json'));

    // Green with a screenshot and no report: 0, counts 0 and 0.
    const green = await runStubbed(args, runsDir, {
      exit: 0,
      files: { screenshots: { dir: true }, 'screenshots/page.png': { text: 'png' } },
    });
    expect(green.status, green.stderr).toBe(0);
    expect(result(1)).toMatchObject({
      exit_code: 0,
      visual_baseline: { files: 0, summaries: 0 },
    });
    expect(visualBaselineLines(runsDir, 'V1-16', 1)).toEqual([
      expect.stringMatching(/\] visual-baseline exported: 0 files, 0 summaries /u),
    ]);

    // A failed run without a report: its own exit code, still 0 and 0.
    const failed = await runStubbed(args, runsDir, { exit: 3, files: {} });
    expect(failed.status, failed.stderr).toBe(3);
    expect(result(2)).toMatchObject({
      exit_code: 3,
      visual_baseline: { files: 0, summaries: 0 },
    });

    // out/visual-baseline is a link to a directory with summaries: never followed, 0 and 0.
    const outside = join(base, 'browser-no-visual-outside');
    writeFiles(outside, { 'summary-outside.json': '{}\n' });
    const linked = await runStubbed(args, runsDir, {
      exit: 0,
      files: {
        screenshots: { dir: true },
        'screenshots/page.png': { text: 'png' },
        'visual-baseline': { symlink: outside },
      },
    });
    expect(linked.status, linked.stderr).toBe(0);
    expect(result(3)).toMatchObject({
      exit_code: 0,
      visual_baseline: { files: 0, summaries: 0 },
    });
  },
  JUDGE_TIMEOUT * 2,
);

// --- CT-06browsermem: the browser suite keeps Chromium's shared memory off the /tmp tmpfs -------
// Chromium reserves every shared-memory file of its temporary directory in full; on a tmpfs that
// is memory of the container (test machine, 2026-12-31: every --browser run was OOM-killed at its
// 12 GiB limit, with thousands of untouched 2 MiB regions). The two containers that run the whole
// browser suite (--browser, and pnpm verify) get an anonymous volume (the host's disk, removed
// with the container) and hand it to the browser tests as COULI_BROWSER_TMPDIR;
// test/vitest.browser.config.ts makes it the browser's TMPDIR.

/** The values of every `flag <value>` pair in a docker call. */
function flagValues(call: DockerCall | undefined, flag: string): string[] {
  const args = call?.args ?? [];
  return args.flatMap((a, i) => (a === flag ? [args[i + 1] ?? ''] : []));
}

it(
  '[CT-06browsermem] --browser: the test container gets an anonymous volume at /home/node and COULI_BROWSER_TMPDIR names it; /tmp and /work stay tmpfs, the root stays read-only',
  async () => {
    const ws = browserWorkspace('browser-tmp-volume');
    const runsDir = join(base, 'browser-tmp-volume');
    const res = await runStubbed(['V1-17', '--worktree', ws, '--browser'], runsDir, {
      exit: 0,
      files: { screenshots: { dir: true }, 'screenshots/page.png': { text: 'png' } },
    });
    expect(res.timedOut).toBe(false);
    expect(res.status, res.stderr).toBe(0);
    const call = testContainer(res.calls);
    expect(call?.args.slice(-2)).toEqual(['couli-verify-entrypoint', 'browser']);
    // A -v value without a colon is an anonymous volume: no host path, nothing to clean up on the
    // host, and `docker run --rm` removes it with the container.
    const anonymous = flagValues(call, '-v').filter((v) => !v.includes(':'));
    expect(anonymous).toEqual(['/home/node']);
    expect(call?.args).toContain('--rm');
    expect(flagValues(call, '-e')).toContain('COULI_BROWSER_TMPDIR=/home/node');
    // Everything else is as before: the hardening, and /tmp and /work on tmpfs.
    expect(call?.args).toContain('--read-only');
    const tmpfs = flagValues(call, '--tmpfs').map((v) => v.split(':')[0]);
    expect(tmpfs).toEqual(expect.arrayContaining(['/tmp', '/work']));
    expect(tmpfs).not.toContain('/home/node');
  },
  JUDGE_TIMEOUT,
);

it('[CT-06browsermem] only the two containers that run the whole browser suite get the volume, and the browser config reads the same variable', () => {
  const text = readFileSync(SCRIPT, 'utf8');
  // One definition: an anonymous volume and the variable that names it, both from one value.
  expect(text).toMatch(/^BROWSER_TMP_VOLUME=\/home\/node$/mu);
  expect(text).toMatch(
    /^BROWSER_TMP=\(-v "\$BROWSER_TMP_VOLUME" -e "COULI_BROWSER_TMPDIR=\$BROWSER_TMP_VOLUME"\)$/mu,
  );
  expect(text.match(/COULI_BROWSER_TMPDIR=/gu)).toHaveLength(1);

  const runs = [
    ...dockerRuns(text, 'docker run --rm --name "$VERIFY_NAME"'),
    ...dockerRuns(text, 'docker run --rm --name "$1"'),
    ...dockerRuns(text, 'docker run --rm --name "$TYPECHECK_NAME"'),
    ...dockerRuns(text, 'docker run --rm --name "$FETCH_NAME"'),
    ...dockerRuns(text, 'docker run -d --name "$PG_NAME"'),
    ...dockerRuns(text, 'docker run -d --name "$REDIS_NAME"'),
  ];
  expect(runs).toHaveLength(9);
  const withVolume = runs.filter((cmd) => cmd.includes('BROWSER_TMP'));
  expect(withVolume).toHaveLength(2);
  for (const cmd of withVolume) expect(cmd, cmd).toContain('"${BROWSER_TMP[@]}"');
  // --browser, and the full verify (pnpm verify runs test:browser); not --fast, --int-shard,
  // the red groups, the type check, pnpm fetch, PostgreSQL or Redis.
  expect(withVolume.map((cmd) => /couli-verify-entrypoint (\S+)/u.exec(cmd)?.[1])).toEqual([
    'browser',
    'verify',
  ]);
  const root = JSON.parse(readFileSync(join(repoRoot(), 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  expect(root.scripts['verify']).toContain('run test:browser');
  expect(root.scripts['verify:fast']).not.toContain('test:browser');

  // The other end: the browser tests' config gives the directory to the browser as its TMPDIR,
  // on top of the environment of the process, and only when the variable is set.
  const config = readFileSync(join(repoRoot(), 'test', 'vitest.browser.config.ts'), 'utf8');
  expect(config).toContain("process.env['COULI_BROWSER_TMPDIR']");
  expect(config).toContain('launchOptions: { env: { ...process.env, TMPDIR: browserTmp } }');
  expect(config).toContain('provider: playwright(launch)');
});

it('[CT-06browsermem] the variable is documented in the script header and in tools/ops/README.md', () => {
  const header = readFileSync(SCRIPT, 'utf8').split('\nset -')[0] ?? '';
  expect(header).toMatch(/^#.*COULI_BROWSER_TMPDIR/mu);
  expect(readFileSync(join(OPS_DIR, 'README.md'), 'utf8')).toContain('COULI_BROWSER_TMPDIR');
});

// --- CT-06zzzzzzzn (FU-SPEC-HANDBACK-TSC + FU-RED-TYPECHECK-NEW-SPEC, D10-3356): --red type check --
// The rule tests in test/spec/ci/red-typecheck cover the verdict; these cover the parser on its own
// (red_typecheck_record, cut out of the script) and the container the type check runs in.

/** Runs red_typecheck_record of the script on `output` and `exitCode`. */
function typecheckRecord(name: string, output: string, exitCode: number) {
  const text = readFileSync(SCRIPT, 'utf8');
  const start = text.indexOf('red_typecheck_record() {');
  const fn = text.slice(start, text.indexOf('\n}\n', start) + 3);
  const dir = join(base, `typecheck-record-${name}`);
  writeFiles(dir, { 'out.txt': output });
  const res = spawnSync(
    'bash',
    [
      '-c',
      `${fn}red_typecheck_record "$1" "$2" "$3"`,
      'record',
      join(dir, 'out.txt'),
      String(exitCode),
      join(dir, 'typecheck.json'),
    ],
    { encoding: 'utf8' },
  );
  const [verdict, count, summary] = res.stdout.split('\n');
  return {
    status: res.status,
    stderr: res.stderr,
    verdict,
    count,
    summary: summary ?? '',
    json: readJson(join(dir, 'typecheck.json')),
  };
}

it('[CT-06zzzzzzzn] typecheck record: every located error in order, continuations joined', () => {
  const rec = typecheckRecord(
    'located',
    [
      '[typecheck] noise that is not a diagnostic',
      "test/spec/a/one.test.ts(4,9): error TS2322: Type '{ value: string; }' is not assignable.",
      "  Types of property 'value' are incompatible.",
      "    Type 'string' is not assignable to type 'number'.",
      '/work/repo/test/spec/b/two.test.ts(3,30): error TS2345: Argument of type number.',
      '\u001b[91mtest/spec/c/three.test.ts(1,1): error TS2304: Cannot find name x.\u001b[0m',
      '',
    ].join('\n'),
    2,
  );
  expect(rec.status, rec.stderr).toBe(0);
  expect(rec.verdict).toBe('fail');
  expect(rec.count).toBe('3');
  expect(rec.json).toEqual({
    exit_code: 2,
    errors: [
      {
        file: 'test/spec/a/one.test.ts',
        line: 4,
        col: 9,
        code: 'TS2322',
        message:
          "Type '{ value: string; }' is not assignable.\nTypes of property 'value' are incompatible.\nType 'string' is not assignable to type 'number'.",
      },
      {
        file: 'test/spec/b/two.test.ts',
        line: 3,
        col: 30,
        code: 'TS2345',
        message: 'Argument of type number.',
      },
      {
        file: 'test/spec/c/three.test.ts',
        line: 1,
        col: 1,
        code: 'TS2304',
        message: 'Cannot find name x.',
      },
    ],
  });
  expect(rec.summary).toBe(
    'red run rejected: the rule tests do not type-check (tsc -b test exit 2, 3 error(s)): test/spec/a/one.test.ts(4,9) TS2322; test/spec/b/two.test.ts(3,30) TS2345; test/spec/c/three.test.ts(1,1) TS2304',
  );
});

it('[CT-06zzzzzzzn] typecheck record: any exit but 0 fails; 0 passes only without errors', () => {
  const killed = typecheckRecord('killed', '', 137);
  expect([killed.verdict, killed.count]).toEqual(['fail', '0']);
  expect(killed.json).toEqual({ exit_code: 137, errors: [] });
  expect(killed.summary).toContain('exit 137, no located error: killed, e.g. by the memory limit');
  const late = typecheckRecord('late', '', 124);
  expect(late.verdict).toBe('fail');
  expect(late.summary).toContain('exit 124, no located error: the time limit');
  const globalOnly = typecheckRecord(
    'global',
    "error TS5083: Cannot read file 'test/tsconfig.json'.\n",
    1,
  );
  expect(globalOnly.verdict).toBe('fail');
  expect(globalOnly.json).toEqual({ exit_code: 1, errors: [] });
  expect(globalOnly.summary).toContain('global: TS5083');
  const clean = typecheckRecord('clean', '', 0);
  expect([clean.verdict, clean.count, clean.summary]).toEqual([
    'ok',
    '0',
    'type check (tsc -b test): passed (exit 0)',
  ]);
  expect(clean.json).toEqual({ exit_code: 0, errors: [] });
  // Fail closed: a located error with exit 0 still fails.
  const odd = typecheckRecord('odd', 'test/spec/x.test.ts(2,3): error TS2322: Bad.\n', 0);
  expect([odd.verdict, odd.count]).toEqual(['fail', '1']);
  // At most 20 named on the log line; all of them in typecheck.json.
  const lines = Array.from({ length: 25 }, (_, i) => `t/m.ts(${i + 1},1): error TS2322: Bad.`);
  const many = typecheckRecord('many', lines.join('\n'), 2);
  expect((many.json['errors'] as unknown[]).length).toBe(25);
  expect(many.summary).toContain('t/m.ts(20,1) TS2322; … 5 more in result.json');
  expect(many.summary).not.toContain('(21,1)');
});

/**
 * A docker stub that records its calls: the red container gets the canned report, the type check
 * prints `stdout` and exits with `exit`.
 */
const TYPECHECK_DOCKER = String.raw`
const fs = require('node:fs');
const args = process.argv.slice(2);
const cfg = JSON.parse(fs.readFileSync(process.env.TC_UNIT_CONFIG, 'utf8'));
fs.appendFileSync(cfg.calls, JSON.stringify({
  args,
  redCheck: fs.existsSync(cfg.vdir + '/red-check.json'),
  shape: fs.existsSync(cfg.vdir + '/evidence-shape.json'),
}) + '\n');
if (args[0] === 'run' && args.at(-1) === 'red') {
  const out = args.find((a) => a.endsWith(':/out'));
  fs.copyFileSync(cfg.report, out.slice(0, -':/out'.length) + '/spec-unit.json');
  process.exit(0);
}
if (args[0] === 'run' && args.at(-1) === 'couli-typecheck') {
  fs.writeSync(1, cfg.stdout);
  process.exit(cfg.exit);
}
process.exit(0);
`;

it(
  '[CT-06zzzzzzzn] --red: the type check runs after red-check in a container like the offline red group; a time-limit exit fails the run and ends the log',
  () => {
    const fx = shapeFixture('typecheck-container', true);
    const runsDir = join(fx.root, 'runs');
    const vdir = join(runsDir, SHAPE_TASK, 'red', '1');
    const calls = join(fx.root, 'calls.jsonl');
    writeFiles(fx.root, {
      'bin/docker': '#!/bin/sh\nexec node "${0%/*}/docker.cjs" "$@"\n',
      'bin/docker.cjs': TYPECHECK_DOCKER,
      'report.json': JSON.stringify({
        testResults: [
          {
            name: `${RUN_ROOT}/${SHAPE_NEW}`,
            assertionResults: [
              {
                fullName: SHAPE_TITLE,
                status: 'failed',
                failureMessages: ['AssertionError: expected 1 to be 2'],
              },
            ],
          },
        ],
      }),
      'config.json': JSON.stringify({
        calls,
        vdir,
        report: join(fx.root, 'report.json'),
        stdout: '',
        exit: 124,
      }),
    });
    chmodSync(join(fx.root, 'bin', 'docker'), 0o755);
    const res = spawnSync(
      'bash',
      [SCRIPT, SHAPE_TASK, '--worktree', fx.repo, '--red', '--base', fx.base],
      {
        encoding: 'utf8',
        timeout: CLI_TIMEOUT,
        env: {
          ...process.env,
          PATH: `${join(fx.root, 'bin')}:${process.env['PATH'] ?? ''}`,
          COULI_RUNS: runsDir,
          COULI_TRUSTED_ROOT: repoRoot(),
          COULI_VERIFY_HOST_SERVICES: '',
          COULI_VERIFY_MEMORY: '3g',
          COULI_VERIFY_TIMEOUT_SECS: '900',
          TC_UNIT_CONFIG: join(fx.root, 'config.json'),
        },
      },
    );
    expect(res.status, res.stderr).toBe(1);
    const recorded = readFileSync(calls, 'utf8')
      .split('\n')
      .filter((l) => l !== '')
      .map((l) => JSON.parse(l) as { args: string[]; redCheck: boolean; shape: boolean });
    const runAt = (last: string) =>
      recorded.findIndex((c) => c.args[0] === 'run' && c.args.at(-1) === last);
    const redAt = runAt('red');
    const tcAt = runAt('couli-typecheck');
    expect(redAt).toBeGreaterThanOrEqual(0);
    expect(tcAt).toBeGreaterThan(redAt);
    expect(recorded.filter((c) => c.args.at(-1) === 'couli-typecheck')).toHaveLength(1);
    const red = recorded[redAt]?.args ?? [];
    const tc = recorded[tcAt]?.args ?? [];
    expect(recorded[tcAt]).toMatchObject({ redCheck: true, shape: true });
    const after = (args: string[], flag: string) =>
      args.flatMap((a, i) => (args[i - 1] === flag ? [a] : []));
    // Same snapshot, no network, the same memory, heap and time limit as the red container.
    expect(after(tc, '--network')).toEqual(['none']);
    expect(after(tc, '-v').filter((v) => v.endsWith(':/src:ro'))).toEqual(
      after(red, '-v').filter((v) => v.endsWith(':/src:ro')),
    );
    expect(after(tc, '--memory')).toEqual(['3g']);
    expect(after(tc, '--memory-swap')).toEqual(['3g']);
    expect(after(tc, '--memory')).toEqual(after(red, '--memory'));
    expect(after(tc, '-e')).toEqual(
      expect.arrayContaining(['VERIFY_TIMEOUT_SECS=900', 'NODE_OPTIONS=--max-old-space-size=8192']),
    );
    expect(after(red, '-e')).toEqual(expect.arrayContaining(['VERIFY_TIMEOUT_SECS=900']));
    for (const flag of ['--read-only', '--init', '--security-opt']) expect(tc).toContain(flag);
    expect(after(tc, '--cap-drop')).toEqual(['ALL']);
    // No output mount, no database address, its own container name; the compiler command.
    expect(tc.some((a) => a.endsWith(':/out'))).toBe(false);
    expect(tc.some((a) => /^TEST_PG_[A-Z_]*=/u.test(a))).toBe(false);
    expect(after(tc, '--name')[0]).toMatch(/-run-tsc-ct-06zzzzzz-1-\d+$/u);
    expect(tc.join(' ')).toContain('./node_modules/.bin/tsc -b --pretty false test');

    expect(readJson(join(vdir, 'result.json'))).toMatchObject({
      exit_code: 1,
      typecheck: { exit_code: 124, errors: [] },
    });
    expect(existsSync(join(vdir, 'typecheck.txt'))).toBe(true);
    const log = readFileSync(join(vdir, 'log.txt'), 'utf8').trimEnd().split('\n');
    expect(log.at(-1)).toMatch(
      /red run rejected: the rule tests do not type-check \(tsc -b test exit 124, no located error: the time limit; see the compiler output above\)$/u,
    );
    const shapeAt = log.length - 2;
    expect(log[shapeAt]).toMatch(/evidence shape: \d+ problem\(s\)$/u);
    const tcLines = log.filter((line) => line.includes('type check (tsc -b test): '));
    expect(tcLines).toHaveLength(1);
    expect(tcLines[0]).toMatch(/type check \(tsc -b test\): exit 124, 0 located error\(s\)$/u);
    expect(log.indexOf(tcLines[0] ?? '')).toBeLessThan(shapeAt);
  },
  JUDGE_TIMEOUT,
);

/** The concrete file names a rule-test include glob takes: braces expanded, wildcards filled in. */
function sampleFiles(glob: string): string[] {
  const brace = /\{([^{}]*)\}/u.exec(glob);
  if (brace !== null) {
    return (brace[1] ?? '').split(',').flatMap((alt) => sampleFiles(glob.replace(brace[0], alt)));
  }
  return [glob.replaceAll('**/', 'frontend/').replaceAll('*', 'example')];
}

it('[CT-06zzzzzzzn] --red type check: tsc -b test takes every rule test the red run runs under test/, .browser.test.tsx included', () => {
  // Codex review r1 S1: a .browser.test.tsx rule test that nothing imports must still be compiled.
  const tsconfig = JSON.parse(readFileSync(join(repoRoot(), 'test', 'tsconfig.json'), 'utf8')) as {
    include: string[];
    exclude?: string[];
  };
  const compiled = (file: string) =>
    matchesAny(file, tsconfig.include) && !matchesAny(file, tsconfig.exclude ?? []);
  // The browser rule tests: the include of test/vitest.browser.config.ts, mirrored by spec-browser.
  const browserConfig = readFileSync(join(repoRoot(), 'test', 'vitest.browser.config.ts'), 'utf8');
  const browserInclude = JSON.parse(
    (/^const INCLUDE = (\[.*\]);$/mu.exec(browserConfig)?.[1] ?? '[]').replaceAll("'", '"'),
  ) as string[];
  const projects = loadRedProjects().filter((p) => p.dir === 'test');
  expect(projects.find((p) => p.name === 'spec-browser')?.include).toEqual(browserInclude);
  const browserFiles = browserInclude.flatMap(sampleFiles);
  expect(browserFiles).toEqual(
    expect.arrayContaining([
      'spec/frontend/example.browser.test.ts',
      'spec/frontend/example.browser.test.tsx',
    ]),
  );
  const notCompiled = [
    ...browserFiles,
    ...projects.flatMap((p) => p.include.flatMap(sampleFiles)),
  ].filter((file) => !compiled(file));
  expect(notCompiled).toEqual([]);
});

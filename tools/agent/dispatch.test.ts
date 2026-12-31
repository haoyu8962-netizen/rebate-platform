// Tests for dispatch.sh and post-run.sh (规划/11 §2.2, §2.3 steps 5-6, §2.5). The CLIs of other
// packages (tools/ops, tools/guard) are stubs under a fixture trusted root; Codex is the fake.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  AGENT_DIR,
  type Fixture,
  gitIn,
  installLoggedState,
  isAlive,
  makeFixture,
  observed,
  observedArgv,
  readJson,
  type RunResult,
  runScript,
  type StubRule,
  stubCalls,
  TASK,
  TOOLS_DIR,
  trustedState,
  trustedTaskState,
  writeStub,
} from './testing/fixture.ts';

const LONG = { timeout: 60_000 };
const STUB_STARTED_AT = '2026-10-01T00:00:00Z';
const fixtures: Fixture[] = [];

afterEach(() => {
  for (const fx of fixtures.splice(0)) fx.cleanup();
});

type Stubs = {
  state?: StubRule[];
  brief?: StubRule[];
  task?: StubRule[];
  pathGuard?: StubRule[];
  protectedPaths?: StubRule[];
};

function stateJson(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: TASK,
    state: 'doing',
    attempts: { impl: 1, 'spec-test': 0, code: 0 },
    spec_commit: null,
    pid: null,
    ...extra,
  });
}

const PATH_GUARD_OK = JSON.stringify({
  ok: true,
  violations: [],
  out_of_scope_ops_docs: [],
  protected_hits: [],
});
const PROTECTED_OK = JSON.stringify({ ok: true, hits: [], class1: [], class2: [], class3: [] });

function fixture(name: string, stubs: Stubs = {}): Fixture {
  const fx = makeFixture(name);
  fixtures.push(fx);
  const ops = join(fx.trusted, 'tools', 'ops');
  const guard = join(fx.trusted, 'tools', 'guard');
  // Token accounting only: dispatch.sh never asks it anything (no quota gate, 规划/11 §1.3).
  writeStub(join(ops, 'usage.ts'), 'usage');
  writeStub(
    join(ops, 'state.ts'),
    'state',
    stubs.state ?? [{ when: ['get'], stdout: stateJson() }],
  );
  writeStub(
    join(ops, 'brief.ts'),
    'brief',
    stubs.brief ?? [{ writeOut: `# 任务 ${TASK}：stub brief\n\n- 本轮阶段：test（stub）\n` }],
  );
  writeStub(
    join(ops, 'task.ts'),
    'task',
    stubs.task ?? [
      {
        when: ['show'],
        stdout: JSON.stringify({
          id: TASK,
          type: 'impl',
          risk: 'RV1',
          tester: 'codex',
          test_paths: ['test/spec/fixture/**'],
        }),
      },
    ],
  );
  writeStub(
    join(guard, 'path-guard.ts'),
    'path-guard',
    stubs.pathGuard ?? [{ stdout: PATH_GUARD_OK }],
  );
  writeStub(
    join(guard, 'protected-paths.ts'),
    'protected-paths',
    stubs.protectedPaths ?? [{ stdout: PROTECTED_OK }],
  );
  mkdirSync(join(fx.worktree, 'node_modules'));
  fx.env['COULI_SESSION'] = 'sess-test';
  return fx;
}

function lastJsonLine(stdout: string): Record<string, unknown> {
  const line = stdout.trim().split('\n').at(-1) ?? '';
  return JSON.parse(line) as Record<string, unknown>;
}

/** Waits until the background wrapper started by dispatch.sh has finished its meta.json. */
function waitForRun(fx: Fixture): Record<string, unknown> {
  const file = join(fx.run, 'meta.impl.json');
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      try {
        const meta = readJson(file);
        // writeMeta() uses a fixed start time; only a meta written by the wrapper counts.
        if (typeof meta['finished_at'] === 'string' && meta['started_at'] !== STUB_STARTED_AT) {
          // The wrapper still records its usage after this point: wait for it to exit, so
          // that nothing runs when the fixture is removed.
          while (isAlive(Number(meta['wrapper_pid'])) && Date.now() < deadline) {
            spawnSync('sleep', ['0.1']);
          }
          return meta;
        }
      } catch {
        // being replaced; read again
      }
    }
    spawnSync('sleep', ['0.1']);
  }
  throw new Error(
    `background run did not finish: ${readFileSync(join(fx.run, 'dispatch.log'), 'utf8')}`,
  );
}

function writeMeta(fx: Fixture, fields: Record<string, unknown>): void {
  const meta = {
    mode: 'impl',
    task: TASK,
    worktree: fx.worktree,
    run: fx.run,
    started_at: STUB_STARTED_AT,
    finished_at: '2026-10-01T00:05:00Z',
    exit_code: 0,
    codex_exit: 0,
    timed_out: false,
    idle_killed: false,
    has_output: true,
    capacity_error: false,
    head_before: fx.baseSha,
    head_after: fx.baseSha,
    pgid: 0,
    group_gone: true,
    wrapper_pid: 0,
    position_changed: [],
    ...fields,
  };
  writeFileSync(join(fx.run, 'meta.impl.json'), JSON.stringify(meta));
}

function writeImpl(fx: Fixture, extra: Record<string, unknown> = {}): void {
  const impl = {
    task_done: true,
    files_changed: ['src/a.ts'],
    commands: [],
    tests_passed: true,
    deps_needed: [],
    outside_needed: [],
    blocked_reason: '',
    notes: '',
    ...extra,
  };
  writeFileSync(join(fx.run, 'impl.json'), JSON.stringify(impl));
}

/** A pid that no longer exists. */
function deadPid(): number {
  const res = spawnSync(process.execPath, ['-e', '']);
  return res.pid;
}

it('dispatch: preflight in order, background launch, pid recorded', LONG, () => {
  const fx = fixture('dispatch-ok');
  const res = runScript('dispatch.sh', [TASK], fx.env);
  expect(res.status, res.stderr).toBe(0);
  const out = lastJsonLine(res.stdout);
  expect(Object.keys(out)).toEqual(['action', 'pid', 'run', 'phase']);
  // Codex writes the rule tests by default (ops/approvals.yaml id 19).
  expect(out).toMatchObject({ action: 'dispatched', run: fx.run, phase: 'test' });
  const pid = Number(out['pid']);
  expect(pid).toBeGreaterThan(1);

  const meta = waitForRun(fx);
  expect(meta).toMatchObject({ mode: 'impl', exit_code: 0, has_output: true });
  // The wrapper records its usage after meta.json is complete: wait until it has exited.
  const deadline = Date.now() + 20_000;
  while (isAlive(pid) && Date.now() < deadline) spawnSync('sleep', ['0.1']);
  expect(isAlive(pid)).toBe(false);
  expect(observed(fx)).toMatchObject({ wrapper: '1', stdin: 'devnull' });

  const calls = stubCalls(fx);
  // No quota gate (owner 2026-10-02, ops/approvals.yaml id 15): the claim comes first, and the
  // usage ledger is only written by the wrapper after the call.
  expect(calls.slice(0, 4)).toEqual([
    ['state', 'claim', TASK, '--owner', 'sess-test'],
    // The pid of a still-running previous dispatch is looked up before anything is counted.
    ['state', 'get', TASK],
    // The ledger must name the task's test_paths (CR-06).
    ['task', 'show', TASK, '--json'],
    // Codex writing tests has its own counter, never the implementation's (RO-07).
    ['state', 'bump-attempt', TASK, 'test'],
  ]);
  expect(calls.filter((call) => call[0] === 'usage' && call[1] !== 'record')).toEqual([]);
  const set = calls.find((call) => call[0] === 'state' && call[1] === 'set');
  expect(set?.slice(0, 7)).toEqual([
    'state',
    'set',
    TASK,
    '--state',
    'doing',
    '--pid',
    String(pid),
  ]);
  expect(set?.[7]).toBe('--started-at');
  expect(Date.parse(set?.[8] ?? '')).not.toBeNaN();
  // The brief was already there: brief.ts is not called; the wrapper recorded its usage.
  expect(calls.some((call) => call[0] === 'brief')).toBe(false);
  expect(calls).toContainEqual([
    'usage',
    'record',
    '--run',
    fx.run,
    '--task',
    TASK,
    '--mode',
    'impl',
  ]);
});

it('dispatch: an open failure breaker stops the task with exit 3 and says why', LONG, () => {
  // 规划/11 §2.5: 10 calls per task, or 3 calls in a row without output (state.ts bump-attempt).
  const why = `${TASK}: 连续 3 次调用没有产出（规划/11 §2.5）；停止该任务并报告`;
  const fx = fixture('dispatch-breaker', {
    state: [
      { when: ['bump-attempt'], exit: 3, stderr: why },
      { when: ['get'], stdout: stateJson() },
    ],
  });
  const res = runScript('dispatch.sh', [TASK], fx.env);
  expect(res.status, res.stderr).toBe(3);
  expect(lastJsonLine(res.stdout)).toEqual({
    action: 'stopped',
    task: TASK,
    reason: 'task-breaker',
    detail: why,
  });
  expect(stubCalls(fx).map((call) => call.slice(0, 2).join(' '))).toEqual([
    'state claim',
    'state get',
    'task show',
    'state bump-attempt',
  ]);
  expect(existsSync(join(fx.run, 'dispatch.log'))).toBe(false);
});

it(
  'dispatch: a task claimed by someone else is not dispatched; an own claim is renewed',
  LONG,
  () => {
    // Claimed by another session: no renewal is even attempted on somebody else's claim.
    const foreign = fixture('dispatch-claimed', {
      state: [
        { when: ['claim'], exit: 1 },
        { when: ['get'], stdout: stateJson({ owner_session: 'sess-other' }) },
      ],
    });
    const refused = runScript('dispatch.sh', [TASK], foreign.env);
    expect(refused.status, refused.stderr).toBe(1);
    expect(lastJsonLine(refused.stdout)).toMatchObject({ action: 'none', reason: 'claim-failed' });
    expect(stubCalls(foreign, 'state')).toEqual([
      ['state', 'claim', TASK, '--owner', 'sess-test'],
      ['state', 'get', TASK],
    ]);

    // Claimed by this very session (same COULI_SESSION): renewed.
    const own = fixture('dispatch-renew', {
      state: [
        { when: ['claim', '--renew'], exit: 0 },
        { when: ['claim'], exit: 1 },
        { when: ['get'], stdout: stateJson({ owner_session: 'sess-test' }) },
      ],
    });
    const renewed = runScript('dispatch.sh', [TASK], own.env);
    expect(renewed.status, renewed.stderr).toBe(0);
    expect(lastJsonLine(renewed.stdout)['action']).toBe('dispatched');
    expect(stubCalls(own, 'state').slice(0, 2)).toEqual([
      ['state', 'claim', TASK, '--owner', 'sess-test'],
      ['state', 'get', TASK],
    ]);
    expect(stubCalls(own, 'state')[2]).toEqual([
      'state',
      'claim',
      TASK,
      '--renew',
      '--owner',
      'sess-test',
    ]);
    waitForRun(own);

    // Without COULI_SESSION the owner is unique to the dispatch process, so a claim that is
    // still held is never renewed by a later dispatch.
    const anonymous = fixture('dispatch-anonymous', {
      state: [
        { when: ['claim'], exit: 1 },
        { when: ['get'], stdout: stateJson({ owner_session: 'orchestrator' }) },
      ],
    });
    delete anonymous.env['COULI_SESSION'];
    const again = runScript('dispatch.sh', [TASK], anonymous.env);
    expect(again.status, again.stderr).toBe(1);
    expect(lastJsonLine(again.stdout)).toMatchObject({ action: 'none', reason: 'claim-failed' });
    expect(stubCalls(anonymous, 'state')[0]?.[4]).toMatch(/^orchestrator-[A-Za-z0-9._-]+-\d+$/);
  },
);

it('dispatch: a run that is still alive, or a dispatch in progress, is not doubled', LONG, () => {
  const alive = fixture('dispatch-alive', {
    state: [{ when: ['get'], stdout: stateJson({ pid: process.pid }) }],
  });
  const res = runScript('dispatch.sh', [TASK], alive.env);
  expect(res.status, res.stderr).toBe(1);
  expect(lastJsonLine(res.stdout)).toMatchObject({ action: 'none', reason: 'run-in-progress' });
  expect(stubCalls(alive, 'state').map((c) => c[1])).toEqual(['claim', 'get']);
  expect(existsSync(join(alive.run, 'dispatch.lock'))).toBe(false);

  const locked = fixture('dispatch-locked');
  mkdirSync(join(locked.run, 'dispatch.lock'));
  const second = runScript('dispatch.sh', [TASK], locked.env);
  expect(second.status, second.stderr).toBe(1);
  expect(lastJsonLine(second.stdout)).toMatchObject({
    action: 'none',
    reason: 'dispatch-in-progress',
  });
  expect(stubCalls(locked)).toEqual([]);
});

it('dispatch: used-up attempts stop the launch', LONG, () => {
  const fx = fixture('dispatch-exhausted', {
    state: [{ when: ['bump-attempt'], exit: 1 }],
  });
  const res = runScript('dispatch.sh', [TASK], fx.env);
  expect(res.status, res.stderr).toBe(1);
  expect(lastJsonLine(res.stdout)).toMatchObject({ action: 'none', reason: 'attempts-exhausted' });
  expect(existsSync(join(fx.run, 'dispatch.log'))).toBe(false);
});

it('dispatch: a missing brief is generated; missing dependencies are never installed', LONG, () => {
  const fx = fixture('dispatch-brief');
  rmSync(join(fx.run, 'brief.md'));
  rmSync(join(fx.worktree, 'node_modules'), { recursive: true });
  const res = runScript('dispatch.sh', [TASK], fx.env);
  expect(res.status, res.stderr).toBe(1);
  expect(lastJsonLine(res.stdout)).toMatchObject({
    action: 'none',
    reason: 'node-modules-missing',
  });
  expect(readFileSync(join(fx.run, 'brief.md'), 'utf8')).toContain('stub brief');
  // The attempt was counted before the brief and the worktree were looked at, and is given back
  // because nothing was started (D10-4436).
  expect(stubCalls(fx).map((call) => call.slice(0, 2).join(' '))).toEqual([
    'state claim',
    'state get',
    'task show',
    'state bump-attempt',
    'state get',
    `brief ${TASK}`,
    'state release',
  ]);
  expect(existsSync(join(fx.worktree, 'node_modules'))).toBe(false);
  expect(existsSync(join(fx.run, 'dispatch.log'))).toBe(false);

  rmSync(join(fx.worktree), { recursive: true });
  const noWorktree = runScript('dispatch.sh', [TASK], fx.env);
  expect(noWorktree.status).toBe(1);
  expect(lastJsonLine(noWorktree.stdout)).toMatchObject({ reason: 'worktree-missing' });
});

it('dispatch: from the second attempt on the brief is regenerated before the launch', LONG, () => {
  // 规划/11 §2.3: a retry is a new round that carries the previous failure output; brief.ts
  // takes both the attempt number and that output from the in-flight state.
  const fx = fixture('dispatch-retry-brief', {
    state: [
      {
        when: ['get'],
        stdout: stateJson({
          attempts: { test: 2, impl: 0, handover: 0, 'spec-test': 0, code: 0 },
        }),
      },
    ],
    brief: [
      { writeOut: `# 任务 ${TASK}：regenerated for attempt 2\n\n- 本轮阶段：test（stub）\n` },
    ],
  });
  expect(readFileSync(join(fx.run, 'brief.md'), 'utf8')).toContain('fixture task');
  const res = runScript('dispatch.sh', [TASK], fx.env);
  expect(res.status, res.stderr).toBe(0);
  waitForRun(fx);
  expect(readFileSync(join(fx.run, 'brief.md'), 'utf8')).toContain('regenerated for attempt 2');
  const order = stubCalls(fx).map((call) => call.slice(0, 2).join(' '));
  expect(order.indexOf(`brief ${TASK}`)).toBeGreaterThan(order.indexOf('state bump-attempt'));
  // Codex was given the regenerated brief, not the stale one.
  expect(observedArgv(fx).at(-1)).toContain('regenerated for attempt 2');
});

it(
  '[规划/11 §2.5] dispatch always counts; the wrapper gives a call without output back',
  LONG,
  () => {
    const fx = fixture('dispatch-capacity');
    // The previous call ended with a capacity error; codex-run.sh settled it back then.
    writeMeta(fx, { exit_code: 11, capacity_error: true, has_output: false });
    const res = runScript('dispatch.sh', [TASK], fx.env);
    expect(res.status, res.stderr).toBe(0);
    waitForRun(fx);
    const stateCalls = stubCalls(fx, 'state').map((call) => call.slice(1, 3).join(' '));
    expect(stateCalls).toContain(`bump-attempt ${TASK}`);
    // The new call is settled by the wrapper when it finishes, after the bump.
    expect(stateCalls.indexOf(`settle ${TASK}`)).toBeGreaterThan(
      stateCalls.indexOf(`bump-attempt ${TASK}`),
    );
    expect(readJson(join(fx.run, 'attempts', '1', 'meta.json'))['exit_code']).toBe(11);
  },
);

it('dispatch: bad usage is exit 2', LONG, () => {
  const fx = fixture('dispatch-usage');
  expect(runScript('dispatch.sh', [], fx.env).status).toBe(2);
  expect(runScript('dispatch.sh', ['../x'], fx.env).status).toBe(2);
  expect(runScript('dispatch.sh', [TASK, 'extra'], fx.env).status).toBe(2);
  expect(stubCalls(fx)).toEqual([]);
});

it(
  'post-run: guards run from the trusted root, then the run is handed to verification',
  LONG,
  () => {
    const fx = fixture('post-verify');
    writeMeta(fx, {});
    writeImpl(fx, { outside_needed: [{ cmd: 'pnpm db:migrate', reason: 'new migration' }] });
    writeFileSync(join(fx.worktree, 'src', 'a.ts'), 'export const a = 2;\n');
    const statusBefore = gitIn(fx.worktree, ['status', '--porcelain']);
    const headBefore = gitIn(fx.worktree, ['rev-parse', 'HEAD']);

    const res = runScript('post-run.sh', [TASK], fx.env);
    expect(res.status, res.stderr).toBe(0);
    expect(lastJsonLine(res.stdout)).toEqual({
      action: 'verify',
      task: TASK,
      run: fx.run,
      attempt: 1,
      base: fx.baseSha,
      worktree: fx.worktree,
      verify: `tools/ops/verify-container.sh ${TASK}`,
      revert_first: [],
      outside_needed: [{ cmd: 'pnpm db:migrate', reason: 'new migration' }],
    });
    expect(stubCalls(fx)).toEqual([
      ['state', 'get', TASK],
      ['task', 'show', TASK, '--json'],
      ['path-guard', '--task', TASK, '--base', fx.baseSha, '--cwd', fx.worktree, '--json'],
      [
        'protected-paths',
        '--base',
        fx.baseSha,
        '--cwd',
        fx.worktree,
        '--json',
        '--task-type',
        'impl',
      ],
    ]);
    // Nothing of the task ran and git state is untouched.
    expect(gitIn(fx.worktree, ['status', '--porcelain'])).toBe(statusBefore);
    expect(gitIn(fx.worktree, ['rev-parse', 'HEAD'])).toBe(headBefore);
  },
);

it('post-run: the rule-test commit is the base of the guards when there is one', LONG, () => {
  const fx = fixture('post-spec-commit');
  writeFileSync(join(fx.worktree, 'src', 'spec.test.ts'), '// rule test\n');
  gitIn(fx.worktree, ['add', '.']);
  gitIn(fx.worktree, ['commit', '-q', '-m', 'test(spec): rule tests']);
  const specCommit = gitIn(fx.worktree, ['rev-parse', 'HEAD']);
  writeStub(join(fx.trusted, 'tools', 'ops', 'state.ts'), 'state', [
    { when: ['get'], stdout: stateJson({ spec_commit: specCommit }) },
  ]);
  writeMeta(fx, {});
  writeImpl(fx);
  const res = runScript('post-run.sh', [TASK], fx.env);
  expect(res.status, res.stderr).toBe(0);
  expect(lastJsonLine(res.stdout)).toMatchObject({ action: 'verify', base: specCommit });
  expect(stubCalls(fx, 'path-guard')[0]).toContain(specCommit);
});

it('post-run: protected class 3 goes to ask, a path violation is a failed attempt', LONG, () => {
  const hit = { path: 'tools/guard/run.ts', class: 3 };
  const ask = fixture('post-ask', {
    protectedPaths: [{ exit: 1, stdout: JSON.stringify({ ok: false, hits: [hit] }) }],
  });
  writeMeta(ask, {});
  writeImpl(ask);
  const asked = runScript('post-run.sh', [TASK], ask.env);
  expect(asked.status, asked.stderr).toBe(0);
  expect(lastJsonLine(asked.stdout)).toMatchObject({
    action: 'ask',
    reason: 'protected-path',
    hits: [hit],
  });

  const violation = { path: 'apps/api/src/other.ts', reason: 'outside task paths' };
  const out = fixture('post-violation', {
    pathGuard: [
      {
        exit: 1,
        stdout: JSON.stringify({ ok: false, violations: [violation], protected_hits: [] }),
      },
    ],
    state: [
      { when: ['get'], stdout: stateJson({ attempts: { impl: 2, 'spec-test': 0, code: 0 } }) },
    ],
  });
  writeMeta(out, {});
  writeImpl(out);
  const retried = runScript('post-run.sh', [TASK], out.env);
  expect(retried.status, retried.stderr).toBe(0);
  expect(lastJsonLine(retried.stdout)).toMatchObject({
    action: 'retry',
    reason: 'out-of-bounds',
    attempt: 2,
    backoff_min: 30,
    violations: [violation],
  });
});

it(
  '[AC-CT-06zzzzzzzzf#5] post-run: after a rule-test run a frozen test declared in the ledger at HEAD is released as in CI; an undeclared one, and any after an implementation, is out of bounds',
  LONG,
  () => {
    const fx = fixture('post-declared', {
      state: [{ when: ['get'], stdout: stateJson({ attempts: { test: 1, impl: 1 } }) }],
    });
    // The real guards of the trusted root instead of the stubs.
    cpSync(join(TOOLS_DIR, 'guard'), join(fx.trusted, 'tools', 'guard'), { recursive: true });
    const declared = 'test/spec/fixture/a.test.ts';
    const other = 'test/spec/fixture/b.test.ts';
    const ledgerFile = `ops/tasks/${TASK}.yaml`;
    const put = (root: string, file: string, text: string): void => {
      mkdirSync(join(root, file, '..'), { recursive: true });
      writeFileSync(join(root, file), text);
    };
    const frozen = (value: number): string =>
      `import { expect, it } from 'vitest';\nit('frozen', () => expect(1).toBe(${value}));\n`;
    const ledger = (files: readonly string[]): string =>
      [
        `id: ${TASK}`,
        'repo: rebate-platform',
        'title: fixture task',
        'type: impl',
        'refs: []',
        'refs_hash: {}',
        'deps: []',
        'paths: ["src/**"]',
        'test_paths: ["test/spec/fixture/**"]',
        'modify_existing:',
        ...files.flatMap((file) => [
          `  - file: "${file}"`,
          '    test: "frozen"',
          '    reason: tighten_only',
          '    note: "The fixture changes this frozen test on purpose"',
        ]),
        'impl: claude',
        'tester: codex',
        'accept: [pnpm verify:fast]',
        'status: todo',
        '',
      ].join('\n');
    for (const file of [declared, other]) put(fx.main, file, frozen(1));
    gitIn(fx.main, ['add', '.']);
    gitIn(fx.main, ['commit', '-q', '-m', 'frozen tests']);
    gitIn(fx.worktree, ['merge', '-q', '--ff-only', 'main']);
    put(fx.trusted, ledgerFile, ledger([declared]));
    put(fx.worktree, ledgerFile, ledger([declared]));
    gitIn(fx.worktree, ['add', ledgerFile]);
    gitIn(fx.worktree, ['commit', '-q', '-m', 'ledger']);
    const postRun = (phase: string): Record<string, unknown> => {
      writeMeta(fx, { phase });
      writeImpl(fx);
      const res = runScript('post-run.sh', [TASK], fx.env);
      expect(res.status, res.stderr).toBe(0);
      return lastJsonLine(res.stdout);
    };

    put(fx.worktree, declared, frozen(2));
    expect(postRun('test')).toMatchObject({ action: 'red-check' });
    // The guard's own output still names the hit.
    expect(readJson(join(fx.run, 'post-run', 'protected-paths.json'))).toMatchObject({
      ok: false,
      class1: [declared],
    });

    // An undeclared frozen test fails, and an edit of the ledger that is not at HEAD declares none.
    put(fx.worktree, other, frozen(2));
    put(fx.worktree, ledgerFile, ledger([declared, other]));
    expect(postRun('test')).toMatchObject({
      action: 'retry',
      reason: 'out-of-bounds',
      protected_class1: [{ path: other, class: 1 }],
    });

    // Nothing is released once the tests are frozen again.
    put(fx.worktree, other, frozen(1));
    put(fx.worktree, ledgerFile, ledger([declared]));
    expect(postRun('impl')).toMatchObject({
      action: 'retry',
      reason: 'out-of-bounds',
      protected_class1: [{ path: declared, class: 1 }],
    });
  },
);

it('post-run: a crashed guard blocks; a missing guard is an error', LONG, () => {
  const fx = fixture('post-guard-error', { pathGuard: [{ exit: 2 }] });
  writeMeta(fx, {});
  writeImpl(fx);
  const res = runScript('post-run.sh', [TASK], fx.env);
  expect(res.status, res.stderr).toBe(0);
  expect(lastJsonLine(res.stdout)).toMatchObject({ action: 'blocked', reason: 'guard-error' });

  rmSync(join(fx.trusted, 'tools', 'guard', 'protected-paths.ts'));
  const missing = runScript('post-run.sh', [TASK], fx.env);
  expect(missing.status).toBe(2);
  expect(missing.stdout).toBe('');
});

it('post-run: failed runs are decided without running any guard', LONG, () => {
  const cases: Array<[Record<string, unknown>, number, Record<string, unknown>, granted?: number]> =
    [
      [
        { exit_code: 10, has_output: false },
        1,
        { action: 'retry', reason: 'no-usable-output', backoff_min: 15 },
      ],
      [
        { exit_code: 124, timed_out: true },
        2,
        { action: 'retry', reason: 'timeout', backoff_min: 30 },
      ],
      [
        { exit_code: 10, has_output: false },
        3,
        { action: 'blocked', reason: 'attempts-exhausted' },
      ],
      // [approvals 300] One round granted: attempt 3 is not the last one, attempt 4 is.
      [{ exit_code: 10, has_output: false }, 3, { action: 'retry', backoff_min: 60 }, 1],
      [
        { exit_code: 10, has_output: false },
        4,
        { action: 'blocked', reason: 'attempts-exhausted' },
        1,
      ],
      [
        { exit_code: 11, capacity_error: true },
        1,
        { action: 'capacity-retry', counts_as_attempt: false },
      ],
      [
        { exit_code: 12, position_changed: ['head'] },
        1,
        { action: 'blocked', reason: 'position-assertion', position_changed: ['head'] },
      ],
    ];
  for (const [meta, attempts, expected, granted] of cases) {
    const fx = fixture('post-failed', {
      state: [
        {
          when: ['get'],
          stdout: stateJson({
            attempts: { impl: attempts, 'spec-test': 0, code: 0 },
            ...(granted === undefined ? {} : { granted_attempts: { impl: granted } }),
          }),
        },
      ],
    });
    writeMeta(fx, meta);
    const res = runScript('post-run.sh', [TASK], fx.env);
    expect(res.status, res.stderr).toBe(0);
    expect(lastJsonLine(res.stdout)).toMatchObject(expected);
    expect(stubCalls(fx).map((call) => call[0])).toEqual(['state']);
  }
});

it('post-run: a run that is still going on is left alone (exit 1)', LONG, () => {
  const fx = fixture('post-running');
  writeMeta(fx, { finished_at: null, exit_code: null, wrapper_pid: process.pid });
  const res = runScript('post-run.sh', [TASK], fx.env);
  expect(res.status, res.stderr).toBe(1);
  expect(lastJsonLine(res.stdout)).toMatchObject({ action: 'none', reason: 'wrapper-running' });
  expect(stubCalls(fx).map((call) => call[0])).toEqual(['state']);
});

it(
  'post-run: an orphaned Codex group is ended as a whole and counted as a failed attempt',
  LONG,
  () => {
    const fx = fixture('post-orphan');
    // A process group whose "wrapper" is gone: started through a shell that exits at once.
    const started = spawnSync(
      'bash',
      ['-c', `perl -e 'setpgrp(0, 0); exec "sleep", "120"' >/dev/null 2>&1 </dev/null & echo $!`],
      { encoding: 'utf8' },
    );
    const pgid = Number(started.stdout.trim());
    expect(pgid).toBeGreaterThan(1);
    const deadline = Date.now() + 5_000;
    while (!isAlive(pgid) && Date.now() < deadline) spawnSync('sleep', ['0.05']);
    expect(isAlive(pgid)).toBe(true);

    mkdirSync(join(fx.run, 'wrapper-impl'), { recursive: true });
    writeFileSync(join(fx.run, 'wrapper-impl', 'pgid'), `${pgid}\n`);
    writeMeta(fx, { finished_at: null, exit_code: null, wrapper_pid: deadPid() });
    const res = runScript('post-run.sh', [TASK], fx.env);
    expect(res.status, res.stderr).toBe(0);
    expect(isAlive(pgid)).toBe(false);
    expect(lastJsonLine(res.stdout)).toMatchObject({
      action: 'retry',
      reason: 'orphan',
      backoff_min: 15,
    });
  },
);

it('post-run: a wrapper that never started Codex is reported as blocked', LONG, () => {
  const fx = fixture('post-no-meta');
  writeFileSync(join(fx.run, 'dispatch.log'), 'codex-run: worktree not found: /x\n');
  const res = runScript('post-run.sh', [TASK], fx.env);
  expect(res.status, res.stderr).toBe(0);
  expect(lastJsonLine(res.stdout)).toMatchObject({
    action: 'blocked',
    reason: 'wrapper-failed',
    detail: 'codex-run: worktree not found: /x',
  });
  expect(runScript('post-run.sh', [], fx.env).status).toBe(2);
});

it(
  '[ops/approvals.yaml id 19] dispatch: committed rule tests are never rewritten by Codex',
  LONG,
  () => {
    const fx = fixture('dispatch-spec-done', {
      state: [{ when: ['get'], stdout: stateJson({ spec_commit: 'abc1234' }) }],
    });
    const res = runScript('dispatch.sh', [TASK], fx.env);
    expect(res.status, res.stderr).toBe(1);
    expect(lastJsonLine(res.stdout)).toMatchObject({
      action: 'none',
      reason: 'spec-commit-exists',
    });
    expect(String(lastJsonLine(res.stdout)['detail'])).toContain('Claude Opus subagent');
    // Nothing was counted and nothing was launched.
    expect(stubCalls(fx, 'state').some((call) => call[1] === 'bump-attempt')).toBe(false);
    expect(existsSync(join(fx.run, 'dispatch.log'))).toBe(false);
  },
);

it(
  '[规划/11 §2.5] dispatch --handover: RV0 / RV1 only, its own counter and an impl brief',
  LONG,
  () => {
    const rv2 = fixture('dispatch-handover-rv2', {
      task: [{ when: ['show'], stdout: JSON.stringify({ id: TASK, type: 'impl', risk: 'RV2' }) }],
      state: [{ when: ['get'], stdout: stateJson({ spec_commit: 'abc1234' }) }],
    });
    const refused = runScript('dispatch.sh', [TASK, '--handover'], rv2.env);
    expect(refused.status).toBe(1);
    expect(lastJsonLine(refused.stdout)).toMatchObject({ reason: 'handover-refused' });
    expect(stubCalls(rv2, 'state').some((call) => call[1] === 'bump-attempt')).toBe(false);

    const fx = fixture('dispatch-handover', {
      state: [{ when: ['get'], stdout: stateJson({ spec_commit: 'abc1234' }) }],
      brief: [{ writeOut: `# 任务 ${TASK}：handover brief\n\n- 本轮阶段：handover（stub）\n` }],
    });
    const res = runScript('dispatch.sh', [TASK, '--handover'], fx.env);
    expect(res.status, res.stderr).toBe(0);
    expect(lastJsonLine(res.stdout)).toMatchObject({ action: 'dispatched', phase: 'handover' });
    const meta = waitForRun(fx);
    expect(meta).toMatchObject({ mode: 'impl', phase: 'handover', exit_code: 0 });
    const calls = stubCalls(fx);
    expect(calls).toContainEqual(['state', 'bump-attempt', TASK, 'handover']);
    // CR-09: the in-flight state names Codex as the implementer, so its code review goes to Claude.
    const set = calls.find((call) => call[0] === 'state' && call[1] === 'set') ?? [];
    expect(set.slice(-2)).toEqual(['--implementer', 'codex']);
    // The test-phase brief of the fixture is not reused for an implementation.
    expect(calls).toContainEqual([
      'brief',
      TASK,
      '--phase',
      'handover',
      '--out',
      join(fx.run, 'brief.md'),
    ]);
    expect(observedArgv(fx).at(-1)).toContain('handover brief');
  },
);

it(
  'post-run: a Codex rule-test run is guarded as the rule-test author and goes to the red check',
  LONG,
  () => {
    const fx = fixture('post-test-phase', {
      state: [
        {
          when: ['get'],
          stdout: stateJson({
            attempts: { test: 1, impl: 0, handover: 0, 'spec-test': 0, code: 0 },
          }),
        },
      ],
    });
    writeMeta(fx, { phase: 'test' });
    writeImpl(fx);
    const res = runScript('post-run.sh', [TASK], fx.env);
    expect(res.status, res.stderr).toBe(0);
    expect(lastJsonLine(res.stdout)).toMatchObject({
      action: 'red-check',
      phase: 'test',
      attempt: 1,
      base: fx.baseSha,
    });
    expect(stubCalls(fx, 'path-guard')[0]).toEqual([
      'path-guard',
      '--task',
      TASK,
      '--base',
      fx.baseSha,
      '--cwd',
      fx.worktree,
      '--json',
      '--author',
    ]);
  },
);

it(
  '[CR-06] dispatch: a ledger without test_paths gets no test phase and nothing is counted',
  LONG,
  () => {
    const fx = fixture('dispatch-no-test-paths', {
      task: [{ when: ['show'], stdout: JSON.stringify({ id: TASK, type: 'impl', risk: 'RV1' }) }],
    });
    const res = runScript('dispatch.sh', [TASK], fx.env);
    expect(res.status, res.stderr).toBe(1);
    expect(lastJsonLine(res.stdout)).toMatchObject({
      action: 'none',
      reason: 'test-paths-missing',
    });
    expect(stubCalls(fx, 'state').some((call) => call[1] === 'bump-attempt')).toBe(false);
    expect(existsSync(join(fx.run, 'dispatch.log'))).toBe(false);
  },
);

it(
  '[CT-06flow] dispatch: a plain task is pointed to the direct entry before anything is claimed or counted; a strict one is dispatched as before',
  LONG,
  () => {
    const fx = fixture('dispatch-direct');
    const plan = join(fx.trusted, 'tools', 'ops', 'delivery-plan.ts');
    const answer = (direct: boolean): void =>
      writeStub(plan, 'plan', [{ stdout: JSON.stringify({ delivery: { direct } }) }]);
    answer(true);
    const res = runScript('dispatch.sh', [TASK], fx.env);
    expect(res.status, res.stderr).toBe(1);
    expect(lastJsonLine(res.stdout)).toMatchObject({ action: 'none', reason: 'direct-delivery' });
    expect(stubCalls(fx, 'plan')).toEqual([['plan', TASK, '--worktree', fx.worktree, '--json']]);
    expect(stubCalls(fx, 'state')).toEqual([]);
    expect(existsSync(join(fx.run, 'dispatch.lock'))).toBe(false);

    answer(false);
    const strict = runScript('dispatch.sh', [TASK], fx.env);
    expect(strict.status, strict.stderr).toBe(0);
    expect(lastJsonLine(strict.stdout)).toMatchObject({ action: 'dispatched', phase: 'test' });
    expect(waitForRun(fx)).toMatchObject({ exit_code: 0 });
  },
);

it(
  '[legacy flow] dispatch: a legacy impl: codex ledger is dispatched as the old Codex implementation',
  LONG,
  () => {
    const fx = fixture('dispatch-legacy', {
      task: [
        {
          when: ['show'],
          stdout: JSON.stringify({
            id: TASK,
            type: 'impl',
            risk: 'RV2',
            impl: 'codex',
            tester: 'claude',
          }),
        },
      ],
      state: [{ when: ['get'], stdout: stateJson({ spec_commit: 'abc1234' }) }],
      brief: [{ writeOut: `# 任务 ${TASK}：legacy\n\n- 本轮阶段：impl（旧分工）\n` }],
    });
    mkdirSync(join(fx.trusted, 'tools', 'guard'), { recursive: true });
    writeFileSync(
      join(fx.trusted, 'tools', 'guard', 'legacy-tasks.json'),
      JSON.stringify({ baseline: 'fixture', tasks: [TASK] }),
    );
    const res = runScript('dispatch.sh', [TASK], fx.env);
    expect(res.status, res.stderr).toBe(0);
    expect(lastJsonLine(res.stdout)).toMatchObject({ action: 'dispatched', phase: 'impl' });
    const meta = waitForRun(fx);
    expect(meta).toMatchObject({ mode: 'impl', phase: 'impl', exit_code: 0 });
    const calls = stubCalls(fx);
    // The implementation counter, an implementation brief, no test_paths asked, no handover mark.
    expect(calls).toContainEqual(['state', 'bump-attempt', TASK, 'impl']);
    expect(calls).toContainEqual([
      'brief',
      TASK,
      '--phase',
      'impl',
      '--out',
      join(fx.run, 'brief.md'),
    ]);
    const set = calls.find((call) => call[0] === 'state' && call[1] === 'set') ?? [];
    expect(set).not.toContain('--implementer');
  },
);

it(
  '[CR3-01] dispatch: B1-02b shape (legacy, impl: claude, no test_paths) goes to the test phase',
  LONG,
  () => {
    const fx = fixture('dispatch-legacy-test', {
      task: [
        {
          when: ['show'],
          stdout: JSON.stringify({
            id: TASK,
            type: 'impl',
            risk: 'RV1',
            impl: 'claude',
            tester: 'codex',
          }),
        },
      ],
    });
    mkdirSync(join(fx.trusted, 'tools', 'guard'), { recursive: true });
    writeFileSync(
      join(fx.trusted, 'tools', 'guard', 'legacy-tasks.json'),
      JSON.stringify({ baseline: 'fixture', tasks: [TASK] }),
    );
    const res = runScript('dispatch.sh', [TASK], fx.env);
    expect(res.status, res.stderr).toBe(0);
    expect(lastJsonLine(res.stdout)).toMatchObject({ action: 'dispatched', phase: 'test' });
    expect(waitForRun(fx)).toMatchObject({ mode: 'impl', phase: 'test', exit_code: 0 });
    expect(stubCalls(fx)).toContainEqual(['state', 'bump-attempt', TASK, 'test']);
  },
);

it(
  '[approvals 23] dispatch: a codex-impl-tasks.json ledger (impl: codex, tester: claude) is dispatched as the Codex implementation once spec_commit is set',
  LONG,
  () => {
    const task = [
      {
        when: ['show'],
        stdout: JSON.stringify({
          id: TASK,
          type: 'impl',
          risk: 'RV2',
          impl: 'codex',
          tester: 'claude',
          test_paths: ['test/spec/demo/**'],
        }),
      },
    ];
    const list = (root: string): void => {
      mkdirSync(join(root, 'tools', 'guard'), { recursive: true });
      writeFileSync(
        join(root, 'tools', 'guard', 'codex-impl-tasks.json'),
        JSON.stringify({ approval: 23, tasks: [TASK] }),
      );
    };
    // Without spec_commit Claude's rule tests are not frozen yet: nothing is counted.
    const early = fixture('dispatch-codex-first-early', {
      task,
      state: [{ when: ['get'], stdout: stateJson({}) }],
    });
    list(early.trusted);
    const refused = runScript('dispatch.sh', [TASK], early.env);
    expect(refused.status).toBe(1);
    expect(lastJsonLine(refused.stdout)).toMatchObject({
      action: 'none',
      reason: 'spec-commit-missing',
    });
    expect(stubCalls(early, 'state').some((call) => call[1] === 'bump-attempt')).toBe(false);

    const fx = fixture('dispatch-codex-first', {
      task,
      state: [{ when: ['get'], stdout: stateJson({ spec_commit: 'abc1234' }) }],
      brief: [{ writeOut: `# 任务 ${TASK}：codex first\n\n- 本轮阶段：impl（Codex 首发）\n` }],
    });
    list(fx.trusted);
    const res = runScript('dispatch.sh', [TASK], fx.env);
    expect(res.status, res.stderr).toBe(0);
    expect(lastJsonLine(res.stdout)).toMatchObject({ action: 'dispatched', phase: 'impl' });
    const meta = waitForRun(fx);
    expect(meta).toMatchObject({ mode: 'impl', phase: 'impl', exit_code: 0 });
    const calls = stubCalls(fx);
    expect(calls).toContainEqual(['state', 'bump-attempt', TASK, 'impl']);
    expect(calls).toContainEqual([
      'brief',
      TASK,
      '--phase',
      'impl',
      '--out',
      join(fx.run, 'brief.md'),
    ]);
    const set = calls.find((call) => call[0] === 'state' && call[1] === 'set') ?? [];
    expect(set).not.toContain('--implementer');
    // Already a Codex implementation: no Codex handover on top (S2-7).
    const handover = fixture('dispatch-codex-first-handover', {
      task: [{ when: ['show'], stdout: task[0]!.stdout.replace('"RV2"', '"RV1"') }],
      state: [{ when: ['get'], stdout: stateJson({ spec_commit: 'abc1234' }) }],
    });
    list(handover.trusted);
    const refusedHandover = runScript('dispatch.sh', [TASK, '--handover'], handover.env);
    expect(refusedHandover.status).toBe(1);
    expect(lastJsonLine(refusedHandover.stdout)).toMatchObject({
      action: 'none',
      reason: 'handover-refused',
    });
    expect(stubCalls(handover, 'state').some((call) => call[1] === 'bump-attempt')).toBe(false);
  },
);

// CT-06zzzzzzzza (FU-DISPATCH-BRIEF-PHASE-UNBOUND): in a UTF-8 locale bash 3.2, the /bin/bash of
// macOS, reads the bytes of a non-ASCII character as part of the variable name before it.

/** /bin/bash where it is a 3.2 (macOS); elsewhere the current bash, which never had the defect. */
function oldBash(): string {
  const res = spawnSync('/bin/bash', ['--version'], { encoding: 'utf8' });
  return (res.stdout ?? '').includes('version 3.2') ? '/bin/bash' : 'bash';
}

/** dispatch.sh under that bash in `locale`. */
function dispatchIn(fx: Fixture, locale: string, extraEnv: Record<string, string> = {}): RunResult {
  const res = spawnSync(oldBash(), [join(AGENT_DIR, 'dispatch.sh'), TASK], {
    encoding: 'utf8',
    env: { ...fx.env, LANG: locale, LC_ALL: locale, ...extraEnv },
    timeout: 60_000,
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

it(
  '[CT-06zzzzzzzza] bash 3.2（没有 3.2 的系统用当前 bash）加 UTF-8 locale 下派工成功：输出派工 JSON，codex-run 真的被启动',
  LONG,
  () => {
    const fx = fixture('dispatch-utf8');
    const res = dispatchIn(fx, 'en_US.UTF-8');
    expect(res.stdout, `exit ${res.status}: ${res.stderr}`).toContain('"action":"dispatched"');
    expect(res.status, res.stderr).toBe(0);
    expect(lastJsonLine(res.stdout)).toMatchObject({ run: fx.run, phase: 'test' });
    expect(waitForRun(fx)).toMatchObject({ mode: 'impl', exit_code: 0, has_output: true });
    expect(observed(fx)).toMatchObject({ wrapper: '1' });
    // The brief of this phase was recognised, not written again.
    expect(stubCalls(fx, 'brief')).toEqual([]);
  },
);

it('[CT-06zzzzzzzza] tools/agent 的脚本里没有变量名后紧跟非 ASCII 字符的写法', () => {
  const scripts = readdirSync(AGENT_DIR, { recursive: true, encoding: 'utf8' }).filter((file) =>
    file.endsWith('.sh'),
  );
  expect(scripts).toContain('dispatch.sh');
  const found = scripts.flatMap((file) =>
    readFileSync(join(AGENT_DIR, file), 'utf8')
      .split('\n')
      .flatMap((line, i) =>
        /\$[A-Za-z_][A-Za-z0-9_]*[^\p{ASCII}]/u.test(line) ? [`${file}:${i + 1}`] : [],
      ),
  );
  expect(found).toEqual([]);
});

/** Every `state.ts release` call so far: `['state', 'release', <id>, …]`. */
function releases(fx: Fixture): string[][] {
  return stubCalls(fx, 'state').filter((call) => call[1] === 'release');
}

/**
 * The one release dispatch.sh made, checked in full, and its --call id. The kind matters most:
 * `release <id>` without one drops the claim of the task instead of giving a round back.
 */
function expectRelease(fx: Fixture, kind: string): string {
  const calls = releases(fx);
  expect(calls).toHaveLength(1);
  const [, , id, given, ...rest] = calls[0] ?? [];
  expect([id, given]).toEqual([TASK, kind]);
  const flags = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) flags.set(rest[i] ?? '', rest[i + 1] ?? '');
  expect([...flags.keys()].sort()).toEqual(['--call', '--engine', '--reason']);
  expect(rest).toHaveLength(6);
  expect(flags.get('--engine')).toBe('codex');
  for (const flag of ['--reason', '--call']) expect(flags.get(flag), flag).toMatch(/^[^-\s]/);
  return flags.get('--call') ?? '';
}

/**
 * Runs a dispatch twice that counts a round of `kind` and then starts nothing. Both times: not 0,
 * not reported as dispatched, the round given back by a complete release, the claim kept. The
 * second one proves that --call names one dispatch: state.ts gives nothing back for an id that
 * already gave back a round.
 */
function expectGivenBackTwice(fx: Fixture, kind: string, run: () => RunResult): void {
  const ids: string[] = [];
  for (const round of [1, 2]) {
    rmSync(join(fx.log, 'calls.log'), { force: true });
    const res = run();
    const state = trustedTaskState(fx);
    const bumps = state?.pending_bumps ?? [];
    expect(
      {
        failed: res.status !== 0,
        dispatched: res.stdout.includes('"action":"dispatched"'),
        attempts: state?.attempts[kind],
        // A round that was counted and neither settled nor given back.
        pending: bumps.filter((bump) => bump['outcome'] === null).length,
      },
      `dispatch ${round}: exit ${res.status}: ${res.stdout}${res.stderr}`,
    ).toEqual({ failed: true, dispatched: false, attempts: 0, pending: 0 });
    // Nothing to give back when the check comes before the count; otherwise the counted kind.
    const counted = stubCalls(fx, 'state').filter((call) => call[1] === 'bump-attempt');
    if (counted.length === 0) {
      expect(releases(fx)).toEqual([]);
    } else {
      expect(counted).toEqual([['state', 'bump-attempt', TASK, kind]]);
      const call = expectRelease(fx, kind);
      expect(bumps.at(-1)).toMatchObject({ kind, engine: 'codex', outcome: 'refused', call });
      ids.push(call);
    }
    // The claim is still this session's: only the round was given back.
    expect(readJson(join(fx.runs, 'state', `${TASK}.json`))['owner_session']).toBe('sess-test');
  }
  expect(new Set(ids).size).toBe(ids.length);
  expect(observed(fx)).toEqual({});
}

it.each([
  [
    '任务书生成失败',
    (fx: Fixture) => {
      rmSync(join(fx.run, 'brief.md'));
      writeStub(join(fx.trusted, 'tools', 'ops', 'brief.ts'), 'brief', [
        { exit: 1, stderr: 'brief.ts: no such task' },
      ]);
      return {};
    },
  ],
  [
    '脚本在计数之后异常中止',
    (fx: Fixture) => {
      // An unset variable at the step that writes the brief, as the defect above was: with
      // `set -u` it ends the script itself, past every `|| stop`.
      rmSync(join(fx.run, 'brief.md'));
      const file = join(fx.root, 'bash-env.sh');
      writeFileSync(
        file,
        'node() {\n  case "$1" in */brief.ts) : "$COULI_TEST_NEVER_SET" ;; esac\n  command node "$@"\n}\n',
      );
      return { BASH_ENV: file };
    },
  ],
  [
    '工作树不在',
    (fx: Fixture) => {
      rmSync(fx.worktree, { recursive: true });
      return {};
    },
  ],
  [
    '可信副本里没有 codex-run.sh',
    (fx: Fixture) => {
      rmSync(join(fx.trusted, 'tools', 'agent', 'codex-run.sh'));
      return {};
    },
  ],
  [
    'dispatch.log 写不了',
    (fx: Fixture) => {
      mkdirSync(join(fx.run, 'dispatch.log'));
      return {};
    },
  ],
] as [string, (fx: Fixture) => Record<string, string>][])(
  '[CT-06zzzzzzzza] 派工没有真正启动（%s）：退出码非 0，不报 dispatched，已计的轮次退回',
  LONG,
  (_label, breakIt) => {
    const fx = fixture('dispatch-not-started');
    installLoggedState(fx);
    const extraEnv = breakIt(fx);
    // The C locale: the defect of the UTF-8 one must not end the script before the broken step.
    expectGivenBackTwice(fx, 'test', () => dispatchIn(fx, 'C', extraEnv));
  },
);

it(
  '[CT-06zzzzzzzza] 派工没有真正启动时退回的是本次计的那一种：--handover 退 handover，旧分工的 Codex 实现退 impl',
  LONG,
  () => {
    const handover = fixture('dispatch-release-handover');
    installLoggedState(handover);
    rmSync(handover.worktree, { recursive: true });
    expectGivenBackTwice(handover, 'handover', () =>
      runScript('dispatch.sh', [TASK, '--handover'], handover.env, { LC_ALL: 'C' }),
    );

    const ledger = { id: TASK, type: 'impl', risk: 'RV2', impl: 'codex', tester: 'claude' };
    const impl = fixture('dispatch-release-impl', {
      task: [{ when: ['show'], stdout: JSON.stringify(ledger) }],
    });
    installLoggedState(impl);
    writeFileSync(
      join(impl.trusted, 'tools', 'guard', 'legacy-tasks.json'),
      JSON.stringify({ baseline: 'fixture', tasks: [TASK] }),
    );
    rmSync(impl.worktree, { recursive: true });
    expectGivenBackTwice(impl, 'impl', () => dispatchIn(impl, 'C'));
  },
);

it(
  '[CT-06zzzzzzzza] 守护：没有计数就停下的各分支和派工成功时，dispatch.sh 都不调 release（带不带种类都不调）',
  LONG,
  () => {
    const claimed = { when: ['claim'], exit: 1 };
    const cases: [string, Stubs, number][] = [
      ['claim-failed', { state: [claimed, { when: ['get'], stdout: stateJson() }] }, 1],
      [
        'run-in-progress',
        { state: [{ when: ['get'], stdout: stateJson({ pid: process.pid }) }] },
        1,
      ],
      [
        'test-paths-missing',
        { task: [{ when: ['show'], stdout: JSON.stringify({ id: TASK, risk: 'RV1' }) }] },
        1,
      ],
      [
        'spec-commit-exists',
        { state: [{ when: ['get'], stdout: stateJson({ spec_commit: 'abc1234' }) }] },
        1,
      ],
      // A bump that was refused counted nothing: a release would give back an older round.
      ['task-breaker', { state: [{ when: ['bump-attempt'], exit: 3 }] }, 3],
      ['attempts-exhausted', { state: [{ when: ['bump-attempt'], exit: 1 }] }, 1],
      ['state-error', { state: [{ when: ['bump-attempt'], exit: 2 }] }, 2],
    ];
    for (const [reason, stubs, status] of cases) {
      const fx = fixture(`dispatch-no-release-${reason}`, stubs);
      const res = dispatchIn(fx, 'C');
      expect(res.status, `${reason}: ${res.stderr}`).toBe(status);
      expect(lastJsonLine(res.stdout)).toMatchObject({ reason });
      expect(releases(fx), reason).toEqual([]);
    }
    const fx = fixture('dispatch-no-release-ok');
    const res = dispatchIn(fx, 'C');
    expect(res.status, res.stderr).toBe(0);
    expect(waitForRun(fx)).toMatchObject({ exit_code: 0 });
    expect(releases(fx)).toEqual([]);
  },
);

/** Waits until `done` holds, at most 20 s. */
function waitUntil(what: string, done: () => boolean): void {
  const deadline = Date.now() + 20_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    spawnSync('sleep', ['0.1']);
  }
}

it(
  '[CT-06zzzzzzzza] 守护：codex-run.sh 已启动、随后自己拒绝并退轮的，dispatch.sh 不再退，这一轮一共只退一次',
  LONG,
  () => {
    const fx = fixture('dispatch-refused-later');
    installLoggedState(fx);
    // An older round still pending: a second release, under another id, would give that one back.
    const older = trustedState(fx, ['bump-attempt', TASK, 'test']);
    expect(older.status, older.stderr).toBe(0);
    // codex-run.sh refuses this binary itself, before any call to it.
    const notExecutable = join(fx.root, 'codex-not-executable');
    writeFileSync(notExecutable, '#!/bin/sh\nexit 0\n', { mode: 0o644 });
    dispatchIn(fx, 'C', { COULI_CODEX_BIN: notExecutable });
    const log = join(fx.run, 'dispatch.log');
    waitUntil('the refusal of codex-run.sh', () => releases(fx).length > 0);
    const pid = Number(readJson(join(fx.runs, 'state', `${TASK}.json`))['pid'] ?? 0);
    if (pid > 0) waitUntil('codex-run.sh to end', () => !isAlive(pid));

    expect(readFileSync(log, 'utf8')).toContain('is not executable');
    const call = expectRelease(fx, 'test');
    const state = trustedTaskState(fx);
    expect(state?.attempts['test']).toBe(1);
    expect(state?.pending_bumps.map((bump) => [bump['outcome'], bump['call']])).toEqual([
      [null, undefined],
      ['refused', call],
    ]);
  },
);

it(
  '[CT-06zzzzzzzza] 守护：codex-run.sh 已启动之后派工脚本自己出错，不退这一轮，由 codex-run.sh 结算',
  LONG,
  () => {
    const fx = fixture('dispatch-late-abort');
    installLoggedState(fx);
    // The script is ended by an unset variable while it reports the launch.
    const file = join(fx.root, 'bash-env.sh');
    writeFileSync(
      file,
      'node() {\n  case "$*" in *action=dispatched*) : "$COULI_TEST_NEVER_SET" ;; esac\n  command node "$@"\n}\n',
    );
    const res = dispatchIn(fx, 'C', { BASH_ENV: file });
    expect(res.stdout).not.toContain('dispatched');
    expect(waitForRun(fx)).toMatchObject({ exit_code: 0, has_output: true });
    expect(releases(fx)).toEqual([]);
    const state = trustedTaskState(fx);
    expect(state?.attempts['test']).toBe(1);
    expect(state?.pending_bumps.map((bump) => bump['outcome'])).toEqual(['kept']);
  },
);

it.each([
  [
    '工作树不在',
    (fx: Fixture) => {
      rmSync(fx.worktree, { recursive: true });
    },
  ],
  [
    '任务书生成失败',
    (fx: Fixture) => {
      rmSync(join(fx.run, 'brief.md'));
      writeStub(join(fx.trusted, 'tools', 'ops', 'brief.ts'), 'brief', [{ exit: 1 }]);
    },
  ],
] as [string, (fx: Fixture) => void][])(
  '[CT-06zzzzzzzza] 退轮本身失败只告警（%s）：stderr 有提示，退出码仍非 0，输出仍是没有派工的 JSON',
  LONG,
  (_label, breakIt) => {
    const fx = fixture('dispatch-release-fails', {
      state: [
        { when: ['release'], exit: 1, stderr: 'state.ts: cannot write the state file' },
        { when: ['get'], stdout: stateJson() },
      ],
    });
    breakIt(fx);
    const res = dispatchIn(fx, 'C');
    expectRelease(fx, 'test');
    // As codex-run.sh says it: one line of the script itself, not only what state.ts printed.
    expect(
      res.stderr.split('\n').filter((line) => /^dispatch: .*warning.*release/.test(line)),
      res.stderr,
    ).toHaveLength(1);
    expect(res.status).toBe(1);
    expect(lastJsonLine(res.stdout)).toMatchObject({ action: 'none', task: TASK });
  },
);

/**
 * [AC-CT-06zzzzzzzzf#6]: a dispatch with the real state.ts, one round counted before, and every other
 * CLI of the trusted root logging its calls, so an empty log says that none of them ran.
 */
function identityFixture(name: string): Fixture {
  const fx = fixture(name);
  installLoggedState(fx);
  writeStub(join(fx.trusted, 'tools', 'ops', 'delivery-plan.ts'), 'plan', [
    { stdout: JSON.stringify({ delivery: { direct: false } }) },
  ]);
  const older = trustedState(fx, ['bump-attempt', TASK, 'test']);
  expect(older.status, older.stderr).toBe(0);
  return fx;
}

it.each([
  [
    'the default worktree is a link to the trusted checkout',
    (fx: Fixture) => {
      rmSync(fx.worktree, { recursive: true });
      symlinkSync(fx.trusted, fx.worktree);
      return fx.trusted;
    },
  ],
  [
    'the trusted checkout lies at the default worktree itself, COULI_TRUSTED_ROOT is a link to it',
    (fx: Fixture) => {
      rmSync(fx.worktree, { recursive: true });
      renameSync(fx.trusted, fx.worktree);
      symlinkSync(fx.worktree, fx.trusted);
      return fx.worktree;
    },
  ],
] as [string, (fx: Fixture) => string][])(
  '[AC-CT-06zzzzzzzzf#6] dispatch: %s: refused before anything of the trusted root runs, nothing claimed, counted or started',
  LONG,
  (_label, arrange) => {
    const fx = identityFixture('dispatch-trusted-is-worktree');
    const checkout = arrange(fx);
    // Everything later steps ask for is there: only the identity check can stop this dispatch.
    mkdirSync(join(checkout, 'node_modules'), { recursive: true });
    const stateFile = join(fx.runs, 'state', `${TASK}.json`);
    const before = readFileSync(stateFile, 'utf8');
    // As in practice dispatch.sh is the one of the trusted checkout; one of another checkout too.
    const own = relative(AGENT_DIR, join(checkout, 'tools', 'agent', 'dispatch.sh'));
    for (const script of [own, 'dispatch.sh']) {
      for (const args of [[TASK], [TASK, '--handover']]) {
        const res = runScript(script, args, fx.env);
        expect(stubCalls(fx), res.stderr).toEqual([]);
        expect(readFileSync(stateFile, 'utf8')).toBe(before);
        expect(trustedTaskState(fx)?.attempts['test']).toBe(1);
        expect(res.status, res.stderr).toBe(2);
        const out = lastJsonLine(res.stdout);
        expect(out).toMatchObject({ action: 'none', reason: 'worktree-is-trusted-root' });
        expect(out['detail']).toContain('the trusted root is the worktree under test');
        // codex-run.sh was not started, and the lock is gone.
        expect(existsSync(join(fx.run, 'dispatch.log'))).toBe(false);
        expect(existsSync(join(fx.run, 'dispatch.lock'))).toBe(false);
        expect(observed(fx)).toEqual({});
      }
    }
  },
);

it(
  '[AC-CT-06zzzzzzzzf#6] dispatch: a worktree of its own is dispatched as before, also through a link',
  LONG,
  () => {
    const fx = identityFixture('dispatch-own-worktree');
    const place = join(fx.root, 'elsewhere');
    gitIn(fx.main, ['worktree', 'move', fx.worktree, place]);
    symlinkSync(place, fx.worktree);
    const res = runScript('dispatch.sh', [TASK], fx.env);
    expect(res.status, res.stderr).toBe(0);
    expect(lastJsonLine(res.stdout)).toMatchObject({ action: 'dispatched', phase: 'test' });
    expect(waitForRun(fx)).toMatchObject({ exit_code: 0, worktree: place });
    // The delivery plan is asked first, then the claim, as before.
    expect(stubCalls(fx)[0]).toEqual(['plan', TASK, '--worktree', fx.worktree, '--json']);
    expect(stubCalls(fx)[1]?.slice(0, 2)).toEqual(['state', 'claim']);
    expect(trustedTaskState(fx)?.attempts['test']).toBe(2);
  },
);

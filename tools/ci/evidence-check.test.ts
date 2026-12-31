// evidence-check.ts against a fixture repository: an RV2 branch with and without a complete
// evidence file, an RV0 branch, and each field that must make the check fail.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  CI_REFUSED,
  LONGRUN_SOURCE_FILE,
  MONEY_PATHS,
  checkEarly,
  checkEvidence,
  engineProblem,
  evidenceProblems,
  expectedRedFiles,
  handoverPolicy,
  headTreeWithoutEvidence,
  longrunSourceProblems,
  redRequirement,
  renamesConfirmed,
  specTestReviewers,
} from './evidence-check.ts';
import type { HandoverPolicy, RedRequirement } from './evidence-check.ts';
import { loadProtected } from '../guard/lib/protected.ts';
import {
  MAPPING,
  MAPPING_MONEY,
  MAPPING_NEXT,
  MAPPING_TEST,
  MAPPING_TEXT,
  ORDERS,
  ORDERS_MONEY,
  ORDERS_NEXT,
  ORDERS_TEXT,
  UNION,
} from '../lib/mixed.test-kit.ts';
import { MONEY_PATHS as TASK_FILE_MONEY_PATHS, loadTask } from '../lib/task-file.ts';
import { mixedOnlyFiles, mixedOnlyNote, ruleTestsLeftOut } from '../guard/lib/red-check.ts';
import { loadRiskMap } from '../guard/lib/risk.ts';

const REPO = resolve(import.meta.dirname, '../..');
const SCRATCH = join(REPO, '.tmp', `ci-evidence-${process.pid}`);
const SPEC_REF = 'c'.repeat(40);

function git(cwd: string, args: string[]): string {
  const res = spawnSync(
    'git',
    [
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } },
  );
  if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

function write(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
}

let repo = '';
let base = '';
let specCommit = '';
let specTree = '';
/** Trusted root of the fixture: risk map and protected paths of this repository, plus a ledger of
 * B2-01a written under the default split of 2026-10-05 (tester codex, test_paths) and an empty
 * switch-baseline list, so the red run is required (CR2-05). */
let TRUSTED = '';
const FLOOR = 'test/spec/money/floor.test.ts';
const RED = { required: true, expected: [FLOOR] };
let headTree = '';
let moneyTree = '';

type Evidence = Record<string, unknown>;

/** A complete, correct evidence document for the head commit of `branch`. */
function evidence(extra: Evidence = {}): Evidence {
  return {
    task: 'B2-01a',
    spec_ref: SPEC_REF,
    spec_commit: specCommit,
    red_tests: ['money: rounds down'],
    runs: [
      {
        mode: 'container',
        script: 'red',
        exit_code: 0,
        commit: null,
        tree: specTree,
        prop_seed: 1,
        red_tests: [`${FLOOR} > floors`],
        expected: [FLOOR],
      },
      {
        mode: 'container',
        script: 'verify',
        exit_code: 0,
        commit: null,
        tree: headTree,
        prop_seed: 1,
      },
    ],
    reviews: [
      { reviewer: 'claude', engine: 'claude', verdict: 'pass', open_s0_s1: 0 },
      {
        reviewer: 'codex',
        engine: 'codex',
        model: 'gpt-6.3-astra',
        verdict: 'pass',
        open_s0_s1: 0,
        checklist_complete: true,
      },
    ],
    trees: { 'packages/money': moneyTree },
    longrun: { runs: 1000000, seed: 1, passed: true, tree: moneyTree },
    ...extra,
  };
}

/** Adds a commit on top of HEAD with the evidence file and returns its sha. */
function commitEvidence(doc: Evidence | string): string {
  write(repo, {
    'ops/evidence/B2-01a.json': typeof doc === 'string' ? doc : `${JSON.stringify(doc, null, 2)}\n`,
  });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '--allow-empty', '-m', 'evidence']);
  return git(repo, ['rev-parse', 'HEAD']);
}

beforeAll(() => {
  repo = join(SCRATCH, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  write(repo, {
    SPEC_REF: `${SPEC_REF}\n`,
    'packages/money/src/index.ts': 'export const a = 1;\n',
    'docs/README.md': '# docs\n',
    'test/spec/money/round.test.ts': 'it("rounds", () => {});\n',
  });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'base']);
  base = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['checkout', '-q', '-b', 'task/B2-01a']);
  // The rule-test commit, then the implementation.
  write(repo, { 'test/spec/money/floor.test.ts': 'it("floors", () => {});\n' });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'test(spec): floor']);
  specCommit = git(repo, ['rev-parse', 'HEAD']);
  specTree = git(repo, ['rev-parse', `${specCommit}^{tree}`]);
  TRUSTED = join(SCRATCH, 'trusted');
  for (const file of ['tools/guard/protected-paths.json', 'ops/risk-map.yaml']) {
    write(TRUSTED, { [file]: readFileSync(join(REPO, file), 'utf8') });
  }
  write(TRUSTED, {
    'tools/guard/legacy-tasks.json': JSON.stringify({ baseline: 'fixture', tasks: [] }),
    'ops/tasks/B2-01a.yaml': [
      'id: B2-01a',
      'repo: rebate-platform',
      'title: money fixture',
      'type: impl',
      'refs: []',
      'refs_hash: {}',
      'deps: []',
      'paths:',
      "  - 'packages/money/src/**'",
      'test_paths:',
      "  - 'test/spec/money/**'",
      'impl: claude',
      'tester: codex',
      'accept:',
      "  - 'pnpm verify'",
      'status: todo',
      'pr: null',
      '',
    ].join('\n'),
  });
  write(repo, { 'packages/money/src/index.ts': 'export const a = 2;\n' });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'impl (handover, Codex)']);
});

afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

function check(head: string, headRef = 'task/B2-01a') {
  return checkEvidence({ prDir: repo, base, head, headRef, trusted: TRUSTED });
}

it('an RV2 branch without an evidence file fails; with a complete one it passes', () => {
  const impl = git(repo, ['rev-parse', 'HEAD']);
  const missing = check(impl);
  expect(missing.ok).toBe(false);
  expect(missing.risk).toBe('RV2');
  expect(missing.problems.join('\n')).toContain('without ops/evidence/B2-01a.json');

  // The verification ran on the implementation tree; the evidence file is committed on top
  // and is excluded when the head tree is compared (it cannot describe itself).
  headTree = git(repo, ['rev-parse', `${impl}^{tree}`]);
  moneyTree = git(repo, ['rev-parse', `${impl}:packages/money`]);
  const head = commitEvidence(evidence());
  expect(headTreeWithoutEvidence(repo, head, 'ops/evidence/B2-01a.json')).toBe(headTree);
  expect(git(repo, ['rev-parse', `${head}^{tree}`])).not.toBe(headTree);

  const good = check(head);
  expect(good.problems).toEqual([]);
  expect(good).toMatchObject({ ok: true, risk: 'RV2', task: 'B2-01a' });

  // A branch name that is not task/<id> cannot be checked.
  const noTask = check(head, 'feature/x');
  expect(noTask.ok).toBe(false);
  expect(noTask.problems.join('\n')).toContain('task/<id>');
});

it('every field of the evidence can fail the check', () => {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  const problemsOf = (doc: unknown): string =>
    evidenceProblems(doc, { prDir: repo, head, task: 'B2-01a', cfg, red: RED }).join('\n');
  const otherTree = git(repo, ['rev-parse', `${base}^{tree}`]);
  const cases: [string, Evidence | string, RegExp][] = [
    ['task', evidence({ task: 'B2-02' }), /task: must be "B2-01a"/],
    ['spec_ref', evidence({ spec_ref: 'd'.repeat(40) }), /spec_ref: differs from SPEC_REF/],
    ['spec_commit not an ancestor', evidence({ spec_commit: 'e'.repeat(40) }), /not an ancestor/],
    [
      'host run',
      evidence({ runs: [{ mode: 'host', exit_code: 0, tree: headTree }] }),
      /host results are not accepted/,
    ],
    [
      'failed run',
      evidence({ runs: [{ mode: 'container', script: 'verify', exit_code: 1, tree: headTree }] }),
      /a listed container verify run must have exit code 0/,
    ],
    [
      'other tree',
      evidence({ runs: [{ mode: 'container', script: 'verify', exit_code: 0, tree: otherTree }] }),
      /a listed container verify run must have exit code 0/,
    ],
    ['runs not a list', evidence({ runs: 'ci' }), /runs: must be a list/],
    [
      'missing codex review',
      evidence({
        reviews: [{ reviewer: 'claude', engine: 'claude', verdict: 'pass', open_s0_s1: 0 }],
      }),
      /missing the codex review/,
    ],
    ['no reviews at all', evidence({ reviews: [] }), /reviews: missing the codex review/],
    [
      'open S0',
      evidence({
        reviews: [
          { reviewer: 'claude', engine: 'claude', verdict: 'pass', open_s0_s1: 1 },
          {
            reviewer: 'codex',
            engine: 'codex',
            model: 'gpt-6.3-astra',
            verdict: 'pass',
            open_s0_s1: 0,
            checklist_complete: true,
          },
        ],
      }),
      /reviews.claude.open_s0_s1: must be 0/,
    ],
    [
      'checklist',
      evidence({
        reviews: [
          { reviewer: 'claude', engine: 'claude', verdict: 'pass', open_s0_s1: 0 },
          {
            reviewer: 'codex',
            engine: 'codex',
            model: 'gpt-6.3-astra',
            verdict: 'pass',
            open_s0_s1: 0,
            checklist_complete: false,
          },
        ],
      }),
      /checklist_complete: must be true/,
    ],
    ['tree mismatch', evidence({ trees: { 'packages/money': otherTree } }), /recorded .* head has/],
    [
      'tree path missing',
      evidence({ trees: { 'packages/nope': moneyTree } }),
      /does not exist at the head/,
    ],
    [
      'longrun failed',
      evidence({ longrun: { passed: false, tree: moneyTree } }),
      /longrun.passed: must be true/,
    ],
    [
      'longrun tree',
      evidence({ longrun: { passed: true, tree: otherTree } }),
      /longrun.tree: must equal/,
    ],
    ['not an object', '[]', /not a JSON object/],
  ];
  for (const [name, doc, pattern] of cases) {
    const parsed = typeof doc === 'string' ? JSON.parse(doc) : doc;
    expect(problemsOf(parsed), name).toMatch(pattern);
  }
  expect(problemsOf(evidence())).toBe('');
});

it('[CR-09] after a handover the evidence names the handover commit and only the Claude review of it must pass', () => {
  const head = git(repo, ['rev-parse', 'HEAD']); // the evidence commit
  const impl = git(repo, ['rev-list', '--reverse', `${specCommit}..${head}`]).split('\n')[0]!;
  const cfg = loadProtected(REPO);
  const allowed: HandoverPolicy = {
    allowed: true,
    reason: 'task risk RV1',
    paths: ['packages/money/src/**'],
  };
  const problemsOf = (
    doc: unknown,
    opts: { handover?: HandoverPolicy | undefined; at?: string } = {},
  ): string => {
    const policy = 'handover' in opts ? opts.handover : allowed;
    return evidenceProblems(doc, {
      prDir: repo,
      head: opts.at ?? head,
      task: 'B2-01a',
      cfg,
      red: RED,
      ...(policy === undefined ? {} : { handover: policy }),
    }).join('\n');
  };
  const codexBefore = {
    reviewer: 'codex',
    engine: 'codex',
    model: 'gpt-6.3-astra',
    verdict: 'fail',
    open_s0_s1: 1,
    checklist_complete: true,
  };
  const claudePass = {
    reviewer: 'claude',
    engine: 'claude',
    verdict: 'pass',
    open_s0_s1: 0,
    checklist_complete: true,
    commit: impl,
  };
  const handover = {
    implementer: 'codex',
    commit: impl,
    note: 'Opus implementation rounds used up',
  };

  // Without a handover both reviews must pass.
  expect(problemsOf(evidence({ reviews: [claudePass, codexBefore] }))).toMatch(
    /reviews.codex.verdict: must be pass/,
  );
  // With a valid handover the earlier Codex review is not checked; the Claude review of the
  // handover commit (or of a later ancestor of the head) still is.
  for (const commit of [impl, head]) {
    expect(
      problemsOf(evidence({ handover, reviews: [{ ...claudePass, commit }, codexBefore] })),
    ).toBe('');
  }
  expect(problemsOf(evidence({ handover, reviews: [codexBefore] }))).toMatch(
    /reviews: missing the claude review of the handover implementation/,
  );
  // A Claude review not bound to the handover commit (none, or from before it) does not count.
  const unbound = {
    reviewer: 'claude',
    engine: 'claude',
    verdict: 'pass',
    open_s0_s1: 0,
    checklist_complete: true,
  };
  for (const review of [unbound, { ...claudePass, commit: specCommit }]) {
    expect(problemsOf(evidence({ handover, reviews: [review, codexBefore] }))).toMatch(
      /reviews: missing the claude review of the handover implementation/,
    );
  }
  expect(
    problemsOf(
      evidence({ handover, reviews: [{ ...claudePass, verdict: 'fail', open_s0_s1: 1 }] }),
    ),
  ).toMatch(/reviews.claude.verdict: must be pass[\s\S]*reviews.claude.open_s0_s1: must be 0/);
  // Every bound Claude review counts (a failing later round fails), spec-test reviews do not, and
  // the Claude review carries the funds checklist the Codex one carried.
  expect(
    problemsOf(
      evidence({
        handover,
        reviews: [claudePass, { ...claudePass, commit: head, verdict: 'fail' }, codexBefore],
      }),
    ),
  ).toMatch(/reviews.claude.verdict: must be pass/);
  expect(
    problemsOf(evidence({ handover, reviews: [{ ...claudePass, review_type: 'spec-test' }] })),
  ).toMatch(/reviews: missing the claude review of the handover implementation/);
  const noChecklist = { ...claudePass, checklist_complete: false };
  expect(problemsOf(evidence({ handover, reviews: [noChecklist, codexBefore] }))).toMatch(
    /reviews.claude.checklist_complete: must be true after a handover/,
  );

  // RV2 不换家: without an allowing policy the handover is refused and both reviews stay required.
  for (const policy of [
    undefined,
    { allowed: false, reason: 'the task ledger paths are RV2', paths: allowed.paths },
  ]) {
    const text = problemsOf(evidence({ handover, reviews: [claudePass, codexBefore] }), {
      handover: policy,
    });
    expect(text).toMatch(/handover: not allowed: .*RV2 不换家/);
    expect(text).toMatch(/reviews.codex.verdict: must be pass/);
  }

  // A commit mixing ledger and other paths, and a merge commit, on a side branch.
  git(repo, ['checkout', '-q', '-b', 'handover-shapes', head]);
  write(repo, {
    'packages/money/src/index.ts': 'export const a = 3;\n',
    'docs/README.md': '# x\n',
  });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'mixed']);
  const mixed = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['checkout', '-q', '-b', 'handover-side', impl]);
  write(repo, { 'packages/money/src/side.ts': 'export {};\n' });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'side']);
  git(repo, ['checkout', '-q', 'handover-shapes']);
  const side = git(repo, ['rev-parse', 'handover-side']);
  git(repo, ['merge', '-q', '--no-ff', '-m', 'merge', 'handover-side']);
  const merge = git(repo, ['rev-parse', 'HEAD']);
  write(repo, { 'packages/money/src/index.ts': 'export const a = 4;\n' });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'an Opus fix']);
  const unmarked = git(repo, ['rev-parse', 'HEAD']);
  const ledgerCommit = (ledger: string): string => {
    write(repo, {
      'packages/money/src/index.ts': `export const a = '${ledger}';\n`,
      [ledger]: 'id: x\n',
    });
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', `with ${ledger} (handover, Codex)`]);
    return git(repo, ['rev-parse', 'HEAD']);
  };
  const ownLedger = ledgerCommit('ops/tasks/B2-01a.yaml');
  const otherLedger = ledgerCommit('ops/tasks/B9-01a.yaml');
  git(repo, ['checkout', '-q', 'task/B2-01a']);

  // The handover commit may also change the task's own ledger file, no other one.
  const at = (commit: string): string =>
    problemsOf(
      evidence({ handover: { ...handover, commit }, reviews: [{ ...claudePass, commit }] }),
      { at: commit },
    );
  expect(at(ownLedger)).not.toMatch(/handover|reviews/);
  expect(at(otherLedger)).toMatch(
    /handover.commit: .* changes paths outside the task ledger: ops\/tasks\/B9-01a.yaml/,
  );

  // A Claude review of a commit off the head's history does not count; a change after the review
  // other than the task's evidence and ledger files fails.
  expect(problemsOf(evidence({ handover, reviews: [{ ...claudePass, commit: side }] }))).toMatch(
    /reviews: missing the claude review of the handover implementation/,
  );
  expect(problemsOf(evidence({ handover, reviews: [claudePass] }), { at: mixed })).toMatch(
    /reviews.claude.commit: changed after the Claude review .*: docs\/README.md, packages\/money\/src\/index.ts/,
  );

  // The handover commit must be a single-parent implementation commit after the rule-test commit
  // on the head, changing paths of the task ledger only; any defect falls back to both reviews.
  const cases: [unknown, RegExp][] = [
    [{ ...handover, commit: specCommit }, /handover.commit: .* is not after the rule-test commit/],
    [{ ...handover, commit: base }, /handover.commit: .* is not after the rule-test commit/],
    [
      { ...handover, commit: 'not-a-sha' },
      /handover.commit: must be the handover implementation commit id/,
    ],
    [{ ...handover, commit: 'f'.repeat(40) }, /handover.commit: .* is not an ancestor of the head/],
    [
      { ...handover, commit: head },
      /handover.commit: .* changes no implementation path of the task ledger/,
    ],
    [
      { ...handover, commit: mixed },
      /handover.commit: .* changes paths outside the task ledger: docs\/README.md/,
    ],
    [{ ...handover, commit: merge }, /handover.commit: .* must be a single-parent commit/],
    [{ ...handover, commit: unmarked }, /handover.commit: .* does not carry the handover marker/],
    [{ ...handover, implementer: 'claude' }, /handover.implementer: must be "codex"/],
    [{ ...handover, note: ' ' }, /handover.note: must say why/],
    ['codex', /handover: must be an object/],
  ];
  for (const [value, pattern] of cases) {
    const reviews = [{ ...claudePass, commit: unmarked }, codexBefore];
    const text = problemsOf(evidence({ handover: value, reviews }), { at: unmarked });
    expect(text, JSON.stringify(value)).toMatch(pattern);
    expect(text, JSON.stringify(value)).toMatch(/reviews.codex.verdict: must be pass/);
  }
});

it('[CR-09] checkEvidence refuses a handover on a money task and accepts one on an RV1 task', () => {
  // Money task (packages/money/src/**, RV2): a handover record never replaces the Codex review.
  const impl = git(repo, ['rev-list', '--reverse', `${specCommit}..task/B2-01a`]).split('\n')[0]!;
  git(repo, ['checkout', '-q', '-b', 'handover-money', 'task/B2-01a']);
  const moneyHead = commitEvidence(
    evidence({
      handover: { implementer: 'codex', commit: impl, note: 'rounds used up' },
      reviews: [
        {
          reviewer: 'claude',
          engine: 'claude',
          verdict: 'pass',
          open_s0_s1: 0,
          checklist_complete: true,
          commit: impl,
        },
      ],
    }),
  );
  git(repo, ['checkout', '-q', 'task/B2-01a']);
  const money = check(moneyHead);
  expect(money).toMatchObject({ ok: false, risk: 'RV2' });
  expect(money.problems.join('\n')).toMatch(/handover: not allowed: the task ledger paths are RV2/);
  expect(money.problems.join('\n')).toMatch(/missing the codex review/);

  // RV1 task (packages/evals/**): rule-test commit, Codex handover implementation, evidence.
  write(TRUSTED, {
    'ops/tasks/B3-01z.yaml': [
      'id: B3-01z',
      'repo: rebate-platform',
      'title: evals fixture',
      'type: impl',
      'refs: []',
      'refs_hash: {}',
      'deps: []',
      'paths:',
      "  - 'packages/evals/**'",
      'test_paths:',
      "  - 'test/spec/evals-z/**'",
      'impl: claude',
      'tester: codex',
      'accept:',
      "  - 'pnpm verify'",
      'status: todo',
      'pr: null',
      '',
    ].join('\n'),
  });
  const GATE = 'test/spec/evals-z/gate.test.ts';
  git(repo, ['checkout', '-q', '-b', 'task/B3-01z', base]);
  write(repo, { [GATE]: 'it("gates", () => {});\n' });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'test(spec): gate']);
  const spec = git(repo, ['rev-parse', 'HEAD']);
  write(repo, { 'packages/evals/src/index.ts': 'export const gate = 1;\n' });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'impl (handover, Codex)']);
  const handoverCommit = git(repo, ['rev-parse', 'HEAD']);
  const evalsTree = git(repo, ['rev-parse', 'HEAD:packages/evals']);
  const claude = {
    reviewer: 'claude',
    engine: 'claude',
    verdict: 'pass',
    open_s0_s1: 0,
    checklist_complete: true,
    commit: handoverCommit,
  };
  const doc = (reviews: unknown[]) => ({
    task: 'B3-01z',
    spec_ref: SPEC_REF,
    spec_commit: spec,
    red_tests: ['gates'],
    runs: [
      {
        mode: 'container',
        script: 'red',
        exit_code: 0,
        commit: null,
        tree: git(repo, ['rev-parse', `${spec}^{tree}`]),
        prop_seed: 1,
        red_tests: [`${GATE} > gates`],
        expected: [GATE],
      },
    ],
    reviews,
    handover: { implementer: 'codex', commit: handoverCommit, note: 'rounds used up' },
    trees: { 'packages/evals': evalsTree },
    longrun: { runs: 1000000, seed: 1, passed: true, tree: evalsTree },
  });
  const commitDoc = (value: unknown): string => {
    write(repo, { 'ops/evidence/B3-01z.json': `${JSON.stringify(value, null, 2)}\n` });
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'evidence']);
    return git(repo, ['rev-parse', 'HEAD']);
  };
  const codexFail = {
    reviewer: 'codex',
    engine: 'codex',
    model: 'gpt-6.3-astra',
    verdict: 'fail',
    open_s0_s1: 1,
  };
  const good = check(commitDoc(doc([claude, codexFail])), 'task/B3-01z');
  expect(good.problems).toEqual([]);
  // The rule tests make the pull request RV2, so the Claude review carries the checklist.
  expect(good).toMatchObject({ ok: true, risk: 'RV2', task: 'B3-01z' });
  const noChecklist = check(
    commitDoc(doc([{ ...claude, checklist_complete: false }, codexFail])),
    'task/B3-01z',
  );
  expect(noChecklist.problems.join('\n')).toMatch(/reviews.claude.checklist_complete/);
  git(repo, ['checkout', '-q', 'task/B2-01a']);

  // Variants on top of the handover commit, each with the same evidence.
  const variant = (name: string, files: Record<string, string>) => {
    git(repo, ['checkout', '-q', '-b', name, handoverCommit]);
    write(repo, files);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', name]);
    const head = commitDoc(doc([claude, codexFail]));
    git(repo, ['checkout', '-q', 'task/B2-01a']);
    return check(head, 'task/B3-01z').problems.join('\n');
  };
  // A money / attribution path changed (RV2 不换家) refuses the handover.
  const moneyVariant = variant('b3z-money', { 'packages/money/src/m.ts': 'export {};\n' });
  expect(moneyVariant).toMatch(
    /handover: not allowed: money \/ attribution implementation paths changed/,
  );
  expect(moneyVariant).toMatch(/reviews.codex.verdict: must be pass/);
  // So does any other RV2 path outside the rule tests, the task's own files and docs.
  expect(variant('b3z-db', { 'packages/db/src/x.ts': 'export {};\n' })).toMatch(
    /handover: not allowed: changed paths are RV2 \(packages\/db\/src\/x.ts\)/,
  );
  // A change after the bound Claude review fails.
  expect(
    variant('b3z-later', { 'packages/evals/src/index.ts': 'export const gate = 2;\n' }),
  ).toMatch(
    /reviews.claude.commit: changed after the Claude review .*: packages\/evals\/src\/index.ts/,
  );
  // Its paths come from the trusted root: the head rewriting them changes nothing.
  const rewritten = readFileSync(join(TRUSTED, 'ops/tasks/B3-01z.yaml'), 'utf8').replace(
    'packages/evals/**',
    'packages/db/**',
  );
  expect(variant('b3z-ledger', { 'ops/tasks/B3-01z.yaml': rewritten })).toBe('');
  // An unreadable ledger refuses the handover.
  const unreadable = handoverPolicy(
    { prDir: repo, base, head: handoverCommit, headRef: 'task/B3-01y', trusted: TRUSTED },
    'B3-01y',
    ['packages/evals/src/index.ts'],
    loadRiskMap(TRUSTED),
    loadProtected(TRUSTED),
  );
  expect(unreadable).toMatchObject({
    allowed: false,
    reason: 'ops/tasks/B3-01y.yaml could not be read',
  });
});

it('rule tests changed after the rule-test commit fail the check', () => {
  git(repo, ['checkout', '-q', '-b', 'task/B2-01b', 'task/B2-01a']);
  write(repo, { 'test/spec/money/floor.test.ts': 'it("floors differently", () => {});\n' });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'weaken the rule test']);
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  const problems = evidenceProblems(evidence(), {
    prDir: repo,
    head,
    task: 'B2-01a',
    cfg,
    red: RED,
  });
  expect(problems.join('\n')).toContain('rule tests changed after the rule-test commit');
  expect(problems.join('\n')).toContain('test/spec/money/floor.test.ts (M)');
  git(repo, ['checkout', '-q', 'task/B2-01a']);
});

it('an RV0 branch needs no evidence file', () => {
  git(repo, ['checkout', '-q', '-b', 'task/D0-01', base]);
  write(repo, { 'docs/README.md': '# docs, updated\n' });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'docs']);
  const head = git(repo, ['rev-parse', 'HEAD']);
  const report = check(head, 'task/D0-01');
  expect(report).toMatchObject({ ok: true, risk: 'RV0', task: 'D0-01', problems: [] });
  expect(report.notices.join('\n')).toContain('no evidence file required');
  git(repo, ['checkout', '-q', 'task/B2-01a']);
});

it('the CLI exits 1 on a failure and 2 on bad usage', () => {
  const script = join(REPO, 'tools/ci/evidence-check.ts');
  const head = git(repo, ['rev-parse', 'HEAD~1']); // the implementation commit, no evidence
  const failed = spawnSync(
    process.execPath,
    [script, '--pr', repo, '--base', base, '--head', head, '--head-ref', 'task/B2-01a', '--json'],
    { encoding: 'utf8' },
  );
  expect(failed.status).toBe(1);
  expect(JSON.parse(failed.stdout)).toMatchObject({ ok: false, risk: 'RV2' });
  const usage = spawnSync(process.execPath, [script, '--pr', repo], { encoding: 'utf8' });
  expect(usage.status).toBe(2);
});

/** A branch from the base with one commit writing `files`; returns its head. */
function branchFromBase(name: string, files: Record<string, string>): string {
  git(repo, ['checkout', '-q', '-b', name, base]);
  write(repo, files);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', name]);
  const head = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['checkout', '-q', 'task/B2-01a']);
  return head;
}

it('CT-06flow: a plain change of a task with new frontend tests needs no funds evidence; anything else keeps the full check', () => {
  const PAGE = 'apps/admin/src/pages/app-versions/CreateDialog.tsx';
  const FROZEN = 'test/spec/frontend/admin-app-versions/list.test.ts';
  const NEW_TEST = 'test/spec/frontend/admin-app-versions-create/create.test.ts';
  const OWN = 'ops/evidence/F1-10zz.json';
  const ledger = [
    'id: F1-10zz',
    'repo: rebate-platform',
    'title: plain page fixture',
    'type: impl',
    'refs: []',
    'refs_hash: {}',
    'deps: []',
    'paths:',
    "  - 'apps/admin/src/pages/app-versions/**'",
    "  - 'test/spec/frontend/admin-app-versions-create/**'",
    'impl: claude',
    'tester: none',
    'accept:',
    "  - 'pnpm verify'",
    'status: todo',
    'pr: null',
    '',
  ].join('\n');
  const LEDGER = 'ops/tasks/F1-10zz.yaml';
  const UNIT = 'apps/admin/src/pages/app-versions/model.test.ts';
  /** The same task with a rule-test author, as in-flight ledgers have it. */
  const withTester = ledger
    .replace('tester: none', 'tester: codex')
    .replace("  - 'test/spec", "test_paths:\n  - 'test/spec");
  const start = branchFromBase('plain-base', {
    [PAGE]: 'export const a = 1;\n',
    [UNIT]: "it('models', () => {});\n",
    [FROZEN]: "it('lists', () => {});\n",
    'ops/tasks/F1-10zz.yaml': ledger,
  });
  let n = 0;
  const run = (
    files: Record<string, string>,
    opts: { remove?: string[]; move?: [string, string]; task?: string } = {},
  ) => {
    git(repo, ['checkout', '-q', '-b', `plain-${n++}`, start]);
    if (opts.move !== undefined) {
      mkdirSync(dirname(join(repo, opts.move[1])), { recursive: true });
      git(repo, ['mv', ...opts.move]);
    }
    for (const file of opts.remove ?? []) git(repo, ['rm', '-q', file]);
    write(repo, files);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'plain']);
    const head = git(repo, ['rev-parse', 'HEAD']);
    git(repo, ['checkout', '-q', 'task/B2-01a']);
    return checkEvidence({
      prDir: repo,
      base: start,
      head,
      headRef: `task/${opts.task ?? 'F1-10zz'}`,
      trusted: TRUSTED,
    });
  };
  const page = { [PAGE]: 'export const a = 2;\n' };
  const added = { [NEW_TEST]: "it('creates', () => {});\n" };
  const ok = { ok: true, risk: 'RV1', problems: [] };

  expect(run({ ...page, ...added })).toMatchObject(ok);
  expect(run({ ...page, ...added, [OWN]: '{"task":"F1-10zz"}\n' })).toMatchObject(ok);
  // The evidence file, when there is one, is still this task's.
  for (const text of ['{"task":"F1-10ha"}\n', '[]\n', '{\n']) {
    expect(run({ ...page, ...added, [OWN]: text }).ok, text).toBe(false);
  }

  const strict: [string, ReturnType<typeof run>][] = [
    ['tests only', run(added)],
    ['evidence only', run({ [OWN]: '{"task":"F1-10zz"}\n' })],
    ['frozen test modified', run({ ...page, [FROZEN]: "it('lists less', () => {});\n" })],
    ['frozen test removed', run(page, { remove: [FROZEN] })],
    [
      'frozen test renamed',
      run(page, { move: [FROZEN, 'test/spec/frontend/admin-app-versions-create/list.test.ts'] }),
    ],
    ['page removed only', run(added, { remove: [PAGE] })],
    [
      'page moved only',
      run(added, { move: [PAGE, 'apps/admin/src/pages/dashboard/CreateDialog.tsx'] }),
    ],
    ['evidence of another task', run({ ...page, 'ops/evidence/F1-10ha.json': '{}\n' })],
    [
      'funds test',
      run({ ...page, 'test/spec/frontend/admin-withdrawals/x.test.ts': "it('x', () => {});\n" }),
    ],
    [
      'funds page',
      run({ ...page, ...added, 'apps/admin/src/pages/withdrawals/model.ts': 'export {};\n' }),
    ],
    [
      'sign-in page',
      run({ ...page, ...added, 'apps/admin/src/pages/login/LoginPage.tsx': 'export {};\n' }),
    ],
    ['money package', run({ ...page, 'packages/money/src/index.ts': 'export const a = 9;\n' })],
    ['tool', run({ ...page, 'tools/x.ts': 'export {};\n' })],
    ['no ledger', run({ ...page, ...added }, { task: 'F1-10zy' })],
    ['rule-test author', run({ ...page, ...added, [LEDGER]: withTester })],
    [
      'declared protected path',
      run({
        ...page,
        ...added,
        [LEDGER]: ledger.replace(
          'impl: claude',
          "protected_paths:\n  - 'turbo.json'\nimpl: claude",
        ),
      }),
    ],
    [
      'plain page outside the ledger',
      run({ ...page, ...added, 'apps/admin/src/pages/dashboard/model.ts': 'export {};\n' }),
    ],
    ['unit test removed', run({ ...page, ...added }, { remove: [UNIT] })],
    ['unit test only', run({ ...added, [UNIT]: "it('models more', () => {});\n" })],
  ];
  for (const [name, report] of strict) {
    expect(report, name).toMatchObject({ ok: false, risk: 'RV2' });
  }

  // Sensitive behaviour behind a plain path: no exemption, and the notice says why.
  const guarded = { [PAGE]: "export const a = checkPermission('content.page');\n" };
  const sensitive = run({ ...guarded, ...added });
  expect(sensitive).toMatchObject({ ok: false, risk: 'RV2' });
  expect(sensitive.notices.join('\n')).toContain('strict delivery');

  // A task without a rule-test author is refused for sensitive business by itself: without new rule
  // tests (the paths alone are RV1), beside other files, and whatever its new ledger declares.
  const REFUSED = '请改走严格独立写测流程';
  const LOGIN_CSS = 'apps/admin/src/pages/login/login.css';
  const css = { [LOGIN_CSS]: '.card { color: red; }\n' };
  const other = { 'apps/admin/src/layout/shell.ts': 'export {};\n' };
  const wide = ledger.replace('pages/app-versions/**', '**');
  const refused: [string, ReturnType<typeof run>, string][] = [
    ['permission', run(guarded), PAGE],
    ['amount', run({ [PAGE]: 'export const a = formatMoney(amountFen);\n' }), PAGE],
    ['consent', run({ [PAGE]: "export const a = '接受隐私协议';\n" }), PAGE],
    ['beside an unknown file', run({ ...guarded, ...other }), PAGE],
    ['beside a document', run({ ...guarded, 'docs/x.md': '# x\n' }), PAGE],
    ['sign-in style', run(css), LOGIN_CSS],
    ['sign-in style beside a plain page', run({ ...page, ...css }), LOGIN_CSS],
    [
      'sign-in selector in the shared style sheet',
      run({ 'apps/admin/src/styles/admin.css': '.login-form {\n  color: red;\n}\n' }),
      'apps/admin/src/styles/admin.css',
    ],
    ['ledger that is not plain', run({ ...guarded, [LEDGER]: wide }), PAGE],
  ];
  for (const [name, report, file] of refused) {
    expect(report.ok, name).toBe(false);
    const problem = report.problems.find((p) => p.includes(REFUSED));
    expect(problem, name).toContain(file);
  }
  expect(refused[0]?.[1].risk).toBe('RV2');

  // Plain behaviour, unknown application files, no ledger: as before.
  const passes: [string, ReturnType<typeof run>][] = [
    ['plain page', run(page)],
    ['plain page beside an unknown file', run({ ...page, ...other })],
    ['plain page, no ledger', run(page, { task: 'F1-10zy' })],
  ];
  for (const [name, report] of passes) expect(report, name).toMatchObject(ok);
  // A rule-test author or sensitive code without a ledger: RV1 paths, but the evidence is wanted.
  const wanted: [string, ReturnType<typeof run>][] = [
    ['rule-test author, plain page', run({ ...page, [LEDGER]: withTester })],
    ['rule-test author, sensitive page', run({ ...guarded, [LEDGER]: withTester })],
    ['sensitive page, no ledger', run(guarded, { task: 'F1-10zy' })],
  ];
  for (const [name, report] of wanted) {
    expect(report, name).toMatchObject({ ok: false, risk: 'RV2' });
    expect(report.problems.join('\n'), name).toContain('RV2 change without ops/evidence/');
    expect(report.problems.join('\n'), name).not.toContain(REFUSED);
  }
  // Tools are no application code, whatever they are named.
  const tool = run({ 'tools/withdrawals.ts': 'export const checkPermission = 1;\n' });
  expect(tool.problems.join('\n')).not.toContain(REFUSED);

  // The base has the ledger with a rule-test author: the head cannot drop the author.
  write(TRUSTED, { [LEDGER]: withTester });
  try {
    expect(run({ ...page, ...added })).toMatchObject({ ok: false, risk: 'RV2' });
    // An agreed plain task stays plain for plain changes only.
    write(TRUSTED, { [LEDGER]: ledger });
    expect(run(page)).toMatchObject(ok);
    expect(run({ ...page, ...added })).toMatchObject(ok);
    for (const files of [guarded, { ...guarded, ...added }]) {
      const agreed = run(files);
      expect(agreed).toMatchObject({ ok: false, risk: 'RV2' });
      expect(agreed.problems.join('\n')).toContain(REFUSED);
    }
    // Naming the author in the same pull request is the way out: then the full check applies.
    const upgraded = run({ ...guarded, [LEDGER]: withTester }).problems.join('\n');
    expect(upgraded).not.toContain(REFUSED);
    expect(upgraded).toContain(`without ${OWN}`);
    // One agreed as strict without an author keeps its flow: the evidence, no refusal.
    write(TRUSTED, { [LEDGER]: wide });
    const strictAgreed = run(guarded);
    expect(strictAgreed).toMatchObject({ ok: false, risk: 'RV2' });
    expect(strictAgreed.problems.join('\n')).not.toContain(REFUSED);
    expect(strictAgreed.problems.join('\n')).toContain(`without ${OWN}`);
  } finally {
    rmSync(join(TRUSTED, LEDGER));
  }
});

it('CT-06flow: an agreed rule-test author cannot be dropped, and sensitive code needs a task on any branch', () => {
  const ID = 'F1-10zx';
  const LEDGER = `ops/tasks/${ID}.yaml`;
  const PAGE = 'apps/admin/src/pages/messages/List.tsx';
  const UNIT = 'apps/admin/src/pages/messages/model.test.ts';
  const TESTS = 'test/spec/frontend/admin-messages-list/**';
  const MORE = 'test/spec/frontend/admin-messages-more/**';
  const ledgerOf = (
    tester: string,
    testPaths: string[],
    opts: { status?: string; declared?: string } = {},
  ): string =>
    [
      `id: ${ID}`,
      'repo: rebate-platform',
      'title: agreed page fixture',
      'type: impl',
      'refs: []',
      'refs_hash: {}',
      'deps: []',
      'paths:',
      "  - 'apps/admin/src/pages/messages/**'",
      ...(testPaths.length === 0 ? [] : ['test_paths:', ...testPaths.map((p) => `  - '${p}'`)]),
      ...(opts.declared === undefined ? [] : ['protected_paths:', `  - '${opts.declared}'`]),
      'impl: claude',
      `tester: ${tester}`,
      'accept:',
      "  - 'pnpm verify'",
      `status: ${opts.status ?? 'todo'}`,
      'pr: null',
      '',
    ].join('\n');
  const agreed = ledgerOf('codex', [TESTS, MORE]);
  const plain = ledgerOf('none', []);
  let n = 0;
  const run = (files: Record<string, string>, headRef = `task/${ID}`) =>
    checkEvidence({
      prDir: repo,
      base,
      head: branchFromBase(`agreed-${n++}`, files),
      headRef,
      trusted: TRUSTED,
    });
  const page = { [PAGE]: 'export const a = 2;\n' };
  const pass = { ok: true, problems: [] };
  const DOWN = '台账降档';

  write(TRUSTED, { [LEDGER]: agreed });
  try {
    // The reported hole: the author and the tests dropped, only a plain RV1 page changed, no JSON.
    const dropped = run({ ...page, [LEDGER]: plain });
    expect(dropped).toMatchObject({ ok: false, risk: 'RV2' });
    expect(dropped.problems.join('\n')).toContain(DOWN);
    expect(dropped.problems.join('\n')).toContain(`without ops/evidence/${ID}.json`);
    // The ledger left alone, or broken so that it cannot be read: the page still needs the evidence.
    for (const files of [page, { ...page, [LEDGER]: 'id: x\n' }]) {
      expect(run(files)).toMatchObject({ ok: false, risk: 'RV2' });
    }
    // Ledgers only, on any branch: it would lower the base of the next pull request.
    for (const headRef of [`task/${ID}`, 'chore/ledger']) {
      const lowered = run({ [LEDGER]: plain }, headRef);
      expect(lowered, headRef).toMatchObject({ ok: false, risk: 'RV0' });
      expect(lowered.problems.join('\n'), headRef).toContain('tester: codex → none');
    }
    const fewer = run({ [LEDGER]: ledgerOf('codex', [TESTS]) }).problems.join('\n');
    expect(fewer).toContain(MORE);
    expect(fewer).not.toContain(TESTS);
    // A directory narrowed to a part of itself is no move, however many entries replace it.
    const inside = (name: string): string => MORE.replace('**', name);
    const narrowed: string[][] = [
      [inside('login.test.ts')],
      [inside('login/**')],
      [inside('login.test.ts'), inside('list.test.ts')],
      [inside('login.test.ts'), 'test/spec/frontend/admin-messages-new/**'],
    ];
    for (const paths of narrowed) {
      const report = run({ [LEDGER]: ledgerOf('codex', [TESTS, ...paths]) });
      expect(report.ok, paths.join()).toBe(false);
      expect(report.problems.join('\n'), paths.join()).toContain(`test_paths：${MORE}）`);
    }

    // No downgrade: a status, another author, moved or merged tests, documents, a unit test.
    const fine: [string, Record<string, string>][] = [
      ['done', { [LEDGER]: ledgerOf('codex', [TESTS, MORE], { status: 'done' }) }],
      ['void', { [LEDGER]: ledgerOf('codex', [TESTS, MORE], { status: 'void' }) }],
      ['another author', { [LEDGER]: ledgerOf('claude-independent', [TESTS, MORE]) }],
      [
        'moved tests',
        { [LEDGER]: ledgerOf('codex', [TESTS, 'test/spec/frontend/admin-messages-new/**']) },
      ],
      ['merged tests', { [LEDGER]: ledgerOf('codex', ['test/spec/frontend/**']) }],
      [
        'more tests',
        { [LEDGER]: ledgerOf('codex', [TESTS, MORE, MORE.replace('**', 'login.test.ts')]) },
      ],
      ['new ledger', { 'ops/tasks/F1-10zw.yaml': plain.replace(ID, 'F1-10zw') }],
      ['document', { 'docs/note.md': '# note\n' }],
      ['unit test', { [UNIT]: "it('models', () => {});\n" }],
    ];
    for (const [name, files] of fine) expect(run(files), name).toMatchObject(pass);

    // A strict ledger without an author: dropping what it declared is a downgrade too.
    write(TRUSTED, { [LEDGER]: ledgerOf('none', [], { declared: 'turbo.json' }) });
    expect(run({ [LEDGER]: plain }).problems.join('\n')).toContain('把严格台账改成了普通台账');

    // A legacy ledger keeps what it had: no evidence for an RV1 page.
    write(TRUSTED, {
      [LEDGER]: ledgerOf('claude', []),
      'tools/guard/legacy-tasks.json': JSON.stringify({ baseline: 'fixture', tasks: [ID] }),
    });
    expect(run(page)).toMatchObject({ ...pass, risk: 'RV1' });
  } finally {
    rmSync(join(TRUSTED, LEDGER));
    write(TRUSTED, {
      'tools/guard/legacy-tasks.json': JSON.stringify({ baseline: 'fixture', tasks: [] }),
    });
  }

  // No task branch: plain pages, unit tests and generated files pass, sensitive code does not.
  const RISK = 'apps/api/src/modules/risk/application';
  for (const files of [
    page,
    { [`${RISK}/rules.test.ts`]: "it('x', () => {});\n" },
    { [`${RISK}/min-version-routes.gen.ts`]: 'export {};\n' },
  ]) {
    expect(run(files, 'fix/page'), Object.keys(files)[0]).toMatchObject({ ...pass, risk: 'RV1' });
  }
  const sensitive: Record<string, string>[] = [
    { [PAGE]: "export const a = checkPermission('content.page');\n" },
    { [PAGE]: 'export const a = formatMoney(amountFen);\n' },
    { [`${RISK}/rules.ts`]: 'export {};\n' },
    // A new rule test beside it does not make it a light change.
    {
      [PAGE]: 'export const a = formatMoney(amountFen);\n',
      'test/spec/money/beside.test.ts': "it('x', () => {});\n",
    },
  ];
  for (const files of sensitive) {
    const report = run(files, 'fix/page');
    expect(report, Object.keys(files)[0]).toMatchObject({ ok: false, risk: 'RV2', waived: false });
    expect(report.problems.join('\n')).toContain('the branch must be task/<id>');
  }
});

it('CT-06flow: a proven display change of a mixed file needs no funds evidence; anything beside it does', () => {
  const ID = 'B1-90zz';
  const LEDGER = `ops/tasks/${ID}.yaml`;
  const OLD_TEST = `${UNION}/goods.test.ts`;
  const ledgerOf = (tester: string, paths: string[]): string =>
    [
      `id: ${ID}`,
      'repo: rebate-platform',
      'title: display fixture',
      'type: impl',
      'refs: []',
      'refs_hash: {}',
      'deps: []',
      'paths:',
      ...paths.map((p) => `  - '${p}'`),
      ...(tester === 'none' ? [] : ['test_paths:', "  - 'test/spec/union/**'"]),
      'impl: claude',
      `tester: ${tester}`,
      'accept:',
      "  - 'pnpm verify'",
      'status: todo',
      'pr: null',
      '',
    ].join('\n');
  const paths = [MAPPING, OLD_TEST, MAPPING_TEST, ORDERS];
  const ledger = ledgerOf('none', paths);
  const start = branchFromBase('display-base', {
    [MAPPING]: MAPPING_TEXT,
    [OLD_TEST]: "it('maps', () => {});\n",
    [ORDERS]: ORDERS_TEXT,
  });
  let n = 0;
  const run = (files: Record<string, string>, headRef = `task/${ID}`) => {
    git(repo, ['checkout', '-q', '-b', `display-${n++}`, start]);
    write(repo, files);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'display']);
    const head = git(repo, ['rev-parse', 'HEAD']);
    git(repo, ['checkout', '-q', 'task/B2-01a']);
    return checkEvidence({ prDir: repo, base: start, head, headRef, trusted: TRUSTED });
  };
  const mapping = { [MAPPING]: MAPPING_NEXT, [LEDGER]: ledger };
  const added = { [MAPPING_TEST]: "it('reads', () => {});\n" };
  const ok = { ok: true, risk: 'RV1', problems: [] };

  expect(run(mapping)).toMatchObject(ok);
  expect(run({ ...mapping, ...added })).toMatchObject(ok);
  expect(run({ [ORDERS]: ORDERS_NEXT, [LEDGER]: ledger })).toMatchObject(ok);

  const strict: [string, ReturnType<typeof run>][] = [
    ['money beside it', run({ ...mapping, [MAPPING]: MAPPING_MONEY })],
    ['an existing test changed', run({ ...mapping, [OLD_TEST]: "it('less', () => {});\n" })],
    ['only a test', run({ ...added, [LEDGER]: ledger })],
    ['another union file', run({ ...mapping, [`${UNION}/orders.ts`]: 'export {};\n' })],
    ['a new union rule test', run({ ...mapping, 'test/spec/union/x.test.ts': '// x\n' })],
    ['a rule-test author', run({ ...mapping, [LEDGER]: ledgerOf('codex', paths) })],
    ['a wide ledger', run({ ...mapping, [LEDGER]: ledgerOf('none', [`${UNION}/**`]) })],
    ['no task', run(mapping, 'fix/image')],
    ['a funds text', run({ [ORDERS]: ORDERS_MONEY, [LEDGER]: ledger })],
  ];
  for (const [name, report] of strict) {
    expect(report, name).toMatchObject({ ok: false, risk: 'RV2' });
  }

  // What the trusted root agreed is not lowered by the head's ledger.
  try {
    for (const agreed of [ledgerOf('codex', paths), ledgerOf('none', [`${UNION}/**`])]) {
      write(TRUSTED, { [LEDGER]: agreed });
      expect(run(mapping)).toMatchObject({ ok: false, risk: 'RV2' });
    }
  } finally {
    rmSync(join(TRUSTED, LEDGER));
  }

  // A mixed file that becomes a protected path keeps the full check.
  const GATES = 'tools/guard/protected-paths.json';
  const gates = readFileSync(join(TRUSTED, GATES), 'utf8');
  try {
    write(TRUSTED, {
      [GATES]: JSON.stringify({ ...loadProtected(TRUSTED), class3_gates: [MAPPING] }),
    });
    expect(run(mapping)).toMatchObject({ ok: false, risk: 'RV2' });
  } finally {
    write(TRUSTED, { [GATES]: gates });
  }
});

it('light changes: a non-task RV2 branch needs no evidence only for new rule tests, appended approvals or a moved SPEC_REF', () => {
  const check = (name: string, files: Record<string, string>) =>
    checkEvidence({
      prDir: repo,
      base,
      head: branchFromBase(name, files),
      headRef: name,
      trusted: TRUSTED,
    });
  const added = check('test/more', { 'test/spec/money/more.test.ts': "it('more', () => {});\n" });
  expect(added).toMatchObject({ ok: true, risk: 'RV2', task: null, waived: true });
  expect(check('chore/spec-ref', { SPEC_REF: `${'a'.repeat(40)}\n` })).toMatchObject({
    ok: true,
    waived: true,
  });
  expect(check('chore/spec-ref-bad', { SPEC_REF: 'main\n' })).toMatchObject({ ok: false });
  // A gate file, a module without a risk entry, a migration, a shared double: a task branch.
  for (const file of [
    'tools/guard/new-guard.ts',
    'apps/api/src/modules/growth/index.ts',
    'db/migrations/0002_x.sql',
    'packages/testing/src/new.ts',
  ]) {
    const report = check(`chore/${file.replace(/[^a-z]/g, '-')}`, {
      [file]: '-- x\n',
      'test/spec/money/more.test.ts': "it('more', () => {});\n",
    });
    expect(report, file).toMatchObject({ ok: false, waived: false });
    expect(report.problems.join('\n'), file).toContain('the branch must be task/<id>');
    expect(report.notices.join('\n'), file).toContain(`needs a task: ${file}`);
  }
});

it('light changes: ops/approvals.yaml may only gain entries at its end', () => {
  const FILE = 'ops/approvals.yaml';
  const start = branchFromBase('approvals-base', { [FILE]: 'approvals:\n  - id: 1\n' });
  const check = (name: string, text: string) => {
    git(repo, ['checkout', '-q', '-b', name, start]);
    write(repo, { [FILE]: text });
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', name]);
    const head = git(repo, ['rev-parse', 'HEAD']);
    git(repo, ['checkout', '-q', 'task/B2-01a']);
    return checkEvidence({ prDir: repo, base: start, head, headRef: name, trusted: TRUSTED });
  };
  const appended = check('chore/append', 'approvals:\n  - id: 1\n  - id: 2\n');
  expect(appended).toMatchObject({ ok: true, waived: true });
  const edited = check('chore/edit', 'approvals:\n  - id: 3\n  - id: 2\n');
  expect(edited).toMatchObject({ ok: false, waived: false });
  expect(edited.notices.join('\n')).toContain('ops/approvals.yaml changes entries that exist');
});

it('light changes: money / attribution paths and task branches always need the evidence file', () => {
  const cases: [string, Record<string, string>][] = [
    ['chore/money', { 'packages/money/src/index.ts': 'export const a = 3;\n' }],
    ['chore/domain', { 'packages/domain/src/period.ts': 'export {};\n' }],
    ['chore/ledger', { 'apps/api/src/modules/ledger/post.ts': 'export {};\n' }],
    ['chore/union', { 'apps/api/src/modules/union/adapter.ts': 'export {};\n' }],
    ['chore/migration', { 'db/migrations/0002_x.sql': 'select 1;\n' }],
  ];
  for (const [branch, files] of cases) {
    const head = branchFromBase(branch, files);
    const report = checkEvidence({ prDir: repo, base, head, headRef: branch, trusted: TRUSTED });
    expect(report, branch).toMatchObject({ ok: false, waived: false });
    expect(report.money_paths, branch).toEqual(Object.keys(files));
  }
  const head = git(repo, ['rev-parse', 'task/B2-01a~1']); // the implementation, no evidence
  const input = { prDir: repo, base, head, headRef: 'task/B2-01a', trusted: TRUSTED };
  const report = checkEvidence(input);
  expect(report).toMatchObject({ ok: false, task: 'B2-01a', waived: false });
  expect(report.problems.join('\n')).toContain('without ops/evidence/B2-01a.json');
});

it('[CR-02] a verify:fast record never stands in for the full verification', () => {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  const problemsOf = (doc: unknown): string =>
    evidenceProblems(doc, { prDir: repo, head, task: 'B2-01a', cfg, red: RED }).join('\n');
  // Fast passed on the very tree, the full verification never ran: refused.
  const fastOnly = problemsOf(
    evidence({
      runs: [{ mode: 'container', script: 'verify:fast', exit_code: 0, tree: headTree }],
    }),
  );
  expect(fastOnly).toContain("verify:fast is the implementer's own check");
  // Fast passed, a listed full verification failed: refused.
  expect(
    problemsOf(
      evidence({
        runs: [
          { mode: 'container', script: 'verify:fast', exit_code: 0, tree: headTree },
          { mode: 'container', script: 'verify', exit_code: 1, tree: headTree },
        ],
      }),
    ),
  ).toContain('a listed container verify run must have exit code 0');
  // A record without a script cannot prove which one ran.
  expect(
    problemsOf(evidence({ runs: [{ mode: 'container', exit_code: 0, tree: headTree }] })),
  ).toContain('must be verify or red');
});

it('[CR2-06] CI records are refused until the CI evidence archive is connected', () => {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  const ci = {
    mode: 'ci',
    phase: 'green',
    run_id: 102,
    run_url: 'https://github.com/o/r/actions/runs/102',
    run_attempt: 1,
    workflow: 'browser',
    job: 'playwright',
    commit: head,
    tree: headTree,
    report_sha256: 'a'.repeat(64),
    spec_commit: specCommit,
    conclusion: 'success',
    skipped: 0,
    exit_code: 0,
  };
  const doc = evidence();
  const problems = evidenceProblems(
    { ...doc, runs: [...(doc['runs'] as Evidence[]), ci] },
    { prDir: repo, head, task: 'B2-01a', cfg, red: RED },
  );
  expect(problems).toEqual([`runs[2].mode: ${CI_REFUSED}`]);
  expect(CI_REFUSED).toContain('CI 证据归档未接入，暂不接受');
});

it('[CR2-05] a task whose rule tests Codex writes needs a valid red run covering its new rule tests', () => {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  const problemsOf = (runs: Evidence[], red = RED): string =>
    evidenceProblems(evidence({ runs }), { prDir: repo, head, task: 'B2-01a', cfg, red }).join(
      '\n',
    );
  const [redRun, verifyRun] = evidence()['runs'] as [Evidence, Evidence];
  expect(problemsOf([redRun, verifyRun])).toBe('');
  // The red run left out: "never red, straight to green" is refused.
  expect(problemsOf([verifyRun])).toContain('no valid red run');
  // A red run that failed red-check, ran on another tree, or skipped a new rule-test file.
  expect(problemsOf([{ ...redRun, exit_code: 1 }, verifyRun])).toContain('red-check passed');
  expect(problemsOf([{ ...redRun, tree: headTree }, verifyRun])).toContain(
    'must have run on the spec_commit tree',
  );
  expect(problemsOf([{ ...redRun, expected: [] }, verifyRun])).toContain(`does not cover ${FLOOR}`);
  expect(
    problemsOf([{ ...redRun, red_tests: ['test/spec/money/round.test.ts > rounds'] }, verifyRun]),
  ).toContain(`no red test of ${FLOOR}`);
  // Required, but the task added no rule-test file at all.
  expect(problemsOf([redRun, verifyRun], { required: true, expected: [] })).toContain(
    'the task added no rule-test file',
  );
  // Not required for a ledger of the switch baseline.
  expect(problemsOf([verifyRun], { required: false, expected: [] })).toBe('');
});

it('[CR2-05] the requirement comes from the trusted ledger and the switch-baseline list', () => {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const text = JSON.stringify({ task: 'B2-01a', spec_commit: specCommit });
  const input = { prDir: repo, base, head, headRef: 'task/B2-01a', trusted: TRUSTED };
  expect(redRequirement(input, 'B2-01a', base, text)).toEqual({
    required: true,
    expected: [FLOOR],
  });
  // The real repository lists B2-01a among the switch-baseline ledgers (written by Claude).
  expect(redRequirement({ ...input, trusted: REPO }, 'B2-01a', base, text)).toEqual({
    required: false,
    expected: [],
  });
  // CR3-03: a new task with tester: claude is not exempt; only tester none or a legacy ledger.
  const claudeTrusted = join(SCRATCH, 'trusted-claude-tester');
  for (const file of [
    'tools/guard/protected-paths.json',
    'ops/risk-map.yaml',
    'tools/guard/legacy-tasks.json',
  ]) {
    write(claudeTrusted, { [file]: readFileSync(join(TRUSTED, file), 'utf8') });
  }
  write(claudeTrusted, {
    'ops/tasks/B2-01a.yaml': readFileSync(join(TRUSTED, 'ops/tasks/B2-01a.yaml'), 'utf8')
      .replace('impl: claude', 'impl: codex')
      .replace('tester: codex', 'tester: claude'),
  });
  expect(redRequirement({ ...input, trusted: claudeTrusted }, 'B2-01a', base, text)).toEqual({
    required: true,
    expected: [FLOOR],
  });
  // An unreadable ledger requires the red run with nothing to cover: fails closed.
  expect(redRequirement(input, 'B9-99', base, text)).toEqual({ required: true, expected: [] });
  // The full check: evidence without the red run fails.
  const doc = evidence();
  const runs = doc['runs'] as Evidence[];
  const noRed = commitEvidence({ ...doc, runs: runs.slice(1) });
  expect(check(noRed).problems.join('\n')).toContain('no valid red run');
});

it("[CT-06r] declared red exemptions need the rule-test reviewer's confirmation in spec_test_review", () => {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  const declared = (tester: 'codex' | 'claude', count = 2) => ({
    ...RED,
    declared: { count, tester },
  });
  const problemsOf = (doc: Evidence, red: RedRequirement = declared('codex')): string =>
    evidenceProblems(doc, { prDir: repo, head, task: 'B2-01a', cfg, red }).join('\n');
  const want =
    'the ledger declares 2 red exemption(s) (red_exempt, CT-06r): the rule-test reviewer (claude) must confirm them in spec_test_review (reviewer claude, last_verdict pass, red_exempt_confirmed true)';
  const confirmed = {
    reviewer: 'claude',
    engine: 'claude',
    rounds: 1,
    last_verdict: 'pass',
    red_exempt_confirmed: true,
    note: 'the 2 declared structural tests are no weakening',
  };
  // Confirmed by the side that did not write the rule tests: fine.
  expect(problemsOf(evidence({ spec_test_review: confirmed }))).toBe('');
  // No review record, the wrong reviewer, a verdict other than pass, not confirmed or not true.
  expect(problemsOf(evidence())).toBe(`spec_test_review: ${want}`);
  expect(problemsOf(evidence({ spec_test_review: 'pass' }))).toBe(`spec_test_review: ${want}`);
  expect(
    problemsOf(
      evidence({
        spec_test_review: {
          ...confirmed,
          reviewer: 'codex',
          engine: 'codex',
          model: 'gpt-6.3-astra',
        },
      }),
    ),
  ).toBe(`spec_test_review.reviewer: ${want}`);
  expect(problemsOf(evidence({ spec_test_review: { ...confirmed, last_verdict: 'fail' } }))).toBe(
    `spec_test_review.last_verdict: ${want}`,
  );
  expect(
    problemsOf(evidence({ spec_test_review: { ...confirmed, red_exempt_confirmed: 'yes' } })),
  ).toBe(`spec_test_review.red_exempt_confirmed: ${want}`);
  const unconfirmed = { ...confirmed, red_exempt_confirmed: undefined };
  expect(problemsOf(evidence({ spec_test_review: unconfirmed }))).toBe(
    `spec_test_review.red_exempt_confirmed: ${want}`,
  );
  // Claude wrote the rule tests: Codex is the reviewer who confirms.
  expect(
    problemsOf(
      evidence({
        spec_test_review: {
          ...confirmed,
          reviewer: 'codex',
          engine: 'codex',
          model: 'gpt-6.3-astra',
        },
      }),
      declared('claude'),
    ),
  ).toBe('');
  // Nothing declared, or the red run not required: no confirmation asked for.
  expect(problemsOf(evidence(), declared('codex', 0))).toBe('');
  expect(problemsOf(evidence(), RED)).toBe('');
  expect(
    problemsOf(evidence({ runs: [] }), {
      required: false,
      expected: [],
      declared: { count: 2, tester: 'codex' },
    }),
  ).toBe('');

  // The requirement reads the declarations from the trusted ledger.
  const declaredTrusted = join(SCRATCH, 'trusted-declared');
  for (const file of [
    'tools/guard/protected-paths.json',
    'ops/risk-map.yaml',
    'tools/guard/legacy-tasks.json',
  ]) {
    write(declaredTrusted, { [file]: readFileSync(join(TRUSTED, file), 'utf8') });
  }
  write(declaredTrusted, {
    'ops/tasks/B2-01a.yaml': `${readFileSync(join(TRUSTED, 'ops/tasks/B2-01a.yaml'), 'utf8').trimEnd()}
red_exempt:
  - file: ${FLOOR}
    test: 'floors the format'
    reason: structural, holds for the old data too
`,
  });
  const text = JSON.stringify({ task: 'B2-01a', spec_commit: specCommit });
  const input = { prDir: repo, base, head, headRef: 'task/B2-01a', trusted: declaredTrusted };
  expect(redRequirement(input, 'B2-01a', base, text)).toEqual({
    required: true,
    expected: [FLOOR],
    declared: { count: 1, tester: 'codex' },
  });
  expect(redRequirement({ ...input, trusted: TRUSTED }, 'B2-01a', base, text)).toEqual(RED);
  // The full check: the declared exemption without the confirmation fails, with it passes.
  const branch = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const run = (doc: Evidence) =>
    checkEvidence({ ...input, head: commitEvidence(doc) }).problems.join('\n');
  expect(run(evidence())).toContain('spec_test_review: the ledger declares 1 red exemption(s)');
  expect(run(evidence({ spec_test_review: confirmed }))).toBe('');
  git(repo, ['reset', '-q', '--hard', head]);
  expect(git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe(branch);
});

it('[CT-06zzzc] a ledger with red_exempt_outside needs the same confirmation (red_exempt_confirmed)', () => {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  const problemsOf = (doc: Evidence, red: RedRequirement): string =>
    evidenceProblems(doc, { prDir: repo, head, task: 'B2-01a', cfg, red }).join('\n');
  const red = { ...RED, declared: { count: 2, tester: 'codex' as const, outside: 1 } };
  const want =
    'the ledger declares 2 red exemption(s) (red_exempt, CT-06r) and 1 file(s) whose code outside the tests changed (red_exempt_outside, CT-06zzzc): the rule-test reviewer (claude) must confirm them in spec_test_review (reviewer claude, last_verdict pass, red_exempt_confirmed true)';
  const confirmed = {
    reviewer: 'claude',
    engine: 'claude',
    rounds: 1,
    last_verdict: 'pass',
    red_exempt_confirmed: true,
    note: 'the listed lines outside the tests only follow the contract',
  };
  expect(problemsOf(evidence(), red)).toBe(`spec_test_review: ${want}`);
  expect(
    problemsOf(
      evidence({ spec_test_review: { ...confirmed, red_exempt_confirmed: undefined } }),
      red,
    ),
  ).toBe(`spec_test_review.red_exempt_confirmed: ${want}`);
  expect(problemsOf(evidence({ spec_test_review: confirmed }), red)).toBe('');
  // Even with no red_exempt entry counted, the listing alone asks for the confirmation.
  expect(
    problemsOf(evidence(), { ...RED, declared: { count: 0, tester: 'codex', outside: 1 } }),
  ).toContain('spec_test_review: the ledger declares 0 red exemption(s)');

  // The requirement reads the section from the trusted ledger.
  const trusted = join(SCRATCH, 'trusted-outside');
  for (const file of [
    'tools/guard/protected-paths.json',
    'ops/risk-map.yaml',
    'tools/guard/legacy-tasks.json',
  ]) {
    write(trusted, { [file]: readFileSync(join(TRUSTED, file), 'utf8') });
  }
  write(trusted, {
    'ops/tasks/B2-01a.yaml': `${readFileSync(join(TRUSTED, 'ops/tasks/B2-01a.yaml'), 'utf8').trimEnd()}
red_exempt:
  - file: ${FLOOR}
    test: 'floors the format'
    reason: structural, holds for the old data too
red_exempt_outside:
  - file: ${FLOOR}
    reason: an import added for the new contract
`,
  });
  const text = JSON.stringify({ task: 'B2-01a', spec_commit: specCommit });
  const input = { prDir: repo, base, head, headRef: 'task/B2-01a', trusted };
  expect(redRequirement(input, 'B2-01a', base, text)).toEqual({
    required: true,
    expected: [FLOOR],
    declared: { count: 1, tester: 'codex', outside: 1 },
  });
});

it('[CT-06zzze] a ledger with red_exempt_rows needs red_exempt_rows_confirmed from the rule-test reviewer', () => {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  const problemsOf = (doc: Evidence, red: RedRequirement): string =>
    evidenceProblems(doc, { prDir: repo, head, task: 'B2-01a', cfg, red }).join('\n');
  const red = { ...RED, rows: { count: 3, tester: 'codex' as const } };
  const want =
    'the ledger declares 3 kept row(s) of split .each tables (red_exempt_rows, CT-06zzze): the rule-test reviewer (claude) must confirm them one by one in spec_test_review (reviewer claude, last_verdict pass, red_exempt_rows_confirmed true)';
  const confirmed = {
    reviewer: 'claude',
    engine: 'claude',
    rounds: 1,
    last_verdict: 'pass',
    red_exempt_rows_confirmed: true,
    note: 'the kept rows are the base cases; the moved rows are red in their new tests',
  };
  expect(problemsOf(evidence({ spec_test_review: confirmed }), red)).toBe('');
  expect(problemsOf(evidence(), red)).toBe(`spec_test_review: ${want}`);
  // red_exempt_confirmed does not stand in for it, nor a value other than true.
  for (const value of [undefined, 'yes', 1]) {
    expect(
      problemsOf(
        evidence({
          spec_test_review: {
            ...confirmed,
            red_exempt_rows_confirmed: value,
            red_exempt_confirmed: true,
          },
        }),
        red,
      ),
    ).toBe(`spec_test_review.red_exempt_rows_confirmed: ${want}`);
  }
  // The rule-test author cannot confirm them; nor a verdict other than pass.
  expect(
    problemsOf(
      evidence({
        spec_test_review: {
          ...confirmed,
          reviewer: 'codex',
          engine: 'codex',
          model: 'gpt-6.3-astra',
        },
      }),
      red,
    ),
  ).toContain(`spec_test_review.reviewer: ${want}`);
  expect(
    problemsOf(evidence({ spec_test_review: { ...confirmed, last_verdict: 'fail' } }), red),
  ).toBe(`spec_test_review.last_verdict: ${want}`);
  // With red_exempt too, both confirmations are needed.
  const both = { ...red, declared: { count: 1, tester: 'codex' as const } };
  expect(problemsOf(evidence({ spec_test_review: confirmed }), both)).toContain(
    'spec_test_review.red_exempt_confirmed: the ledger declares 1 red exemption(s)',
  );
  expect(
    problemsOf(evidence({ spec_test_review: { ...confirmed, red_exempt_confirmed: true } }), both),
  ).toBe('');
  // Without rows nothing more is asked.
  expect(problemsOf(evidence(), RED)).toBe('');

  // The requirement reads the section from the trusted ledger.
  const trusted = join(SCRATCH, 'trusted-rows');
  for (const file of [
    'tools/guard/protected-paths.json',
    'ops/risk-map.yaml',
    'tools/guard/legacy-tasks.json',
  ]) {
    write(trusted, { [file]: readFileSync(join(TRUSTED, file), 'utf8') });
  }
  write(trusted, {
    'ops/tasks/B2-01a.yaml': `${readFileSync(join(TRUSTED, 'ops/tasks/B2-01a.yaml'), 'utf8').trimEnd()}
red_exempt_rows:
  - file: ${FLOOR}
    test: 'floors 1'
    reason: the kept rows are the base cases
  - file: ${FLOOR}
    test: 'floors 2'
    reason: the kept rows are the base cases
`,
  });
  const text = JSON.stringify({ task: 'B2-01a', spec_commit: specCommit });
  const input = { prDir: repo, base, head, headRef: 'task/B2-01a', trusted };
  expect(redRequirement(input, 'B2-01a', base, text)).toEqual({
    required: true,
    expected: [FLOOR],
    rows: { count: 2, tester: 'codex' },
  });
});

it('[CT-06zzzd] a file listed in red_exempt_outside whose every test is unchanged and declared is left out of the expected list; the confirmation is still required', () => {
  const ETAG = 'test/spec/money/etag.test.ts';
  const source = (extra: string, body = 'expect(1).toBe(1);'): string =>
    [
      "import { expect, it } from 'vitest';",
      extra,
      "it('[AC-1] a', () => { expect(2).toBe(2); });",
      `it('[AC-2] b', () => { ${body} });`,
      '',
    ].join('\n');
  git(repo, ['checkout', '-q', '-b', 'ct06zzzd-base', base]);
  write(repo, { [ETAG]: source('') });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'ct06zzzd-base']);
  const frozen = git(repo, ['rev-parse', 'HEAD']);
  const spec = (extra: string, body?: string): string => {
    git(repo, ['checkout', '-q', '-B', 'ct06zzzd-spec', frozen]);
    write(repo, { [ETAG]: source(extra, body) });
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'ct06zzzd-spec']);
    const sha = git(repo, ['rev-parse', 'HEAD']);
    git(repo, ['checkout', '-q', 'task/B2-01a']);
    return sha;
  };
  const importOnly = spec("import { sign } from './sign.ts';");
  const alsoChanged = spec("import { sign } from './sign.ts';", 'expect(sign(1)).toBe(1);');
  const trustedWith = (name: string, sections: string): string => {
    const dir = join(SCRATCH, name);
    for (const file of [
      'tools/guard/protected-paths.json',
      'ops/risk-map.yaml',
      'tools/guard/legacy-tasks.json',
    ]) {
      write(dir, { [file]: readFileSync(join(TRUSTED, file), 'utf8') });
    }
    write(dir, {
      'ops/tasks/B2-01a.yaml': `${readFileSync(join(TRUSTED, 'ops/tasks/B2-01a.yaml'), 'utf8').trimEnd()}
${sections}`,
    });
    return dir;
  };
  const exempt = `red_exempt:
  - file: ${ETAG}
    test: '[AC-1] a'
    reason: structural, holds for the old data too
  - file: ${ETAG}
    test: '[AC-2] b'
    reason: structural, holds for the old data too
`;
  const outside = `red_exempt_outside:
  - file: ${ETAG}
    reason: an import for the contract type only
`;
  const listed = trustedWith('trusted-ct06zzzd', exempt + outside);
  const notListed = trustedWith('trusted-ct06zzzd-not', exempt);
  const req = (head: string, trusted: string) =>
    redRequirement(
      { prDir: repo, base: frozen, head, headRef: 'task/B2-01a', trusted },
      'B2-01a',
      frozen,
      JSON.stringify({ task: 'B2-01a', spec_commit: head }),
    );
  // Listed, every test unchanged and declared: left out; the confirmation is still asked for.
  const left = req(importOnly, listed);
  expect(left).toEqual({
    required: true,
    expected: [],
    declared: { count: 2, tester: 'codex', outside: 1 },
  });
  // Not listed: expected as before (and red-check fails it: every test declared).
  expect(req(importOnly, notListed)).toEqual({
    required: true,
    expected: [ETAG],
    declared: { count: 2, tester: 'codex' },
  });
  // Listed, but a test changed: expected as before (the changed test must be red).
  expect(req(alsoChanged, listed)).toMatchObject({ expected: [ETAG] });
  // The coverage rule is unchanged: with the file left out the evidence passes once confirmed.
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  const problemsOf = (doc: Evidence): string =>
    // The task's other rule-test file (FLOOR) still needs its red test.
    evidenceProblems(doc, {
      prDir: repo,
      head,
      task: 'B2-01a',
      cfg,
      red: { ...left, expected: [...left.expected, FLOOR] },
    }).join('\n');
  const confirmed = {
    reviewer: 'claude',
    engine: 'claude',
    rounds: 1,
    last_verdict: 'pass',
    red_exempt_confirmed: true,
    note: 'import only; every test unchanged and declared',
  };
  expect(problemsOf(evidence({ spec_test_review: confirmed }))).toBe('');
  expect(problemsOf(evidence())).toContain(
    'spec_test_review: the ledger declares 2 red exemption(s)',
  );
  // The file kept in the list without a red test: the coverage rule still catches it.
  expect(
    evidenceProblems(evidence({ spec_test_review: confirmed }), {
      prDir: repo,
      head,
      task: 'B2-01a',
      cfg,
      red: { ...left, expected: [FLOOR, ETAG] },
    }).join('\n'),
  ).toContain(`does not cover ${ETAG}, a rule-test file the task added`);
});

it('[legacy flow] a legacy ledger needs no red run and no test_paths, but still the full container verify', () => {
  // A B1-01s-shape ledger: Codex implements, Claude wrote the rule tests, no test_paths; listed
  // on the trusted legacy list.
  const legacyTrusted = join(SCRATCH, 'trusted-legacy');
  for (const file of ['tools/guard/protected-paths.json', 'ops/risk-map.yaml']) {
    write(legacyTrusted, { [file]: readFileSync(join(REPO, file), 'utf8') });
  }
  write(legacyTrusted, {
    'tools/guard/legacy-tasks.json': JSON.stringify({ baseline: 'fixture', tasks: ['B2-01a'] }),
    'ops/tasks/B2-01a.yaml': readFileSync(join(TRUSTED, 'ops/tasks/B2-01a.yaml'), 'utf8')
      .replace('impl: claude', 'impl: codex')
      .replace('tester: codex', 'tester: claude')
      .replace("test_paths:\n  - 'test/spec/money/**'\n", ''),
  });
  const doc = evidence();
  const runs = doc['runs'] as Evidence[];
  const head = commitEvidence({ ...doc, runs: runs.slice(1) });
  const input = { prDir: repo, base, head, headRef: 'task/B2-01a', trusted: legacyTrusted };
  expect(checkEvidence(input).problems).toEqual([]);
  // The required CI checks are the full verification (ops/approvals.yaml id 21): no container
  // verify run is needed, an empty run list passes for a ledger without a red-run requirement.
  const noVerify = commitEvidence({ ...doc, runs: runs.slice(0, 1) });
  expect(checkEvidence({ ...input, head: noVerify }).problems).toEqual([]);
  const noRuns = commitEvidence({ ...doc, runs: [] });
  expect(checkEvidence({ ...input, head: noRuns }).problems).toEqual([]);
});

it('[approvals 27] the side that did not implement reviews; the other entry is optional', () => {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  const problemsOf = (doc: unknown, implementer?: 'claude' | 'codex' | 'unknown'): string =>
    evidenceProblems(doc, {
      prDir: repo,
      head,
      task: 'B2-01a',
      cfg,
      red: RED,
      ...(implementer === undefined ? {} : { implementer }),
    }).join('\n');
  const codexPass = {
    reviewer: 'codex',
    engine: 'codex',
    model: 'gpt-6.3-astra',
    verdict: 'pass',
    open_s0_s1: 0,
    checklist_complete: true,
  };
  const claudePass = { reviewer: 'claude', engine: 'claude', verdict: 'pass', open_s0_s1: 0 };
  // Opus implemented (absent or explicit claude): the Codex review alone is enough.
  expect(problemsOf(evidence({ reviews: [codexPass] }))).toBe('');
  expect(problemsOf(evidence({ reviews: [codexPass] }), 'claude')).toBe('');
  // A missing or failing Codex review still fails.
  expect(problemsOf(evidence({ reviews: [claudePass] }))).toMatch(/missing the codex review/);
  expect(problemsOf(evidence({ reviews: [{ ...codexPass, open_s0_s1: 1 }] }))).toMatch(
    /reviews.codex.open_s0_s1: must be 0/,
  );
  expect(problemsOf(evidence({ reviews: [{ ...codexPass, checklist_complete: false }] }))).toMatch(
    /reviews.codex.checklist_complete: must be true/,
  );
  // A Claude entry that is present is still validated.
  expect(
    problemsOf(evidence({ reviews: [{ ...claudePass, verdict: 'fail' }, codexPass] })),
  ).toMatch(/reviews.claude.verdict: must be pass/);
  // Codex implemented: the Claude review is required, the Codex one optional (checked if present).
  expect(problemsOf(evidence({ reviews: [codexPass] }), 'codex')).toMatch(
    /reviews: missing the claude review \(implementer: codex/,
  );
  expect(problemsOf(evidence({ reviews: [claudePass] }), 'codex')).toBe('');
  expect(
    problemsOf(evidence({ reviews: [claudePass, { ...codexPass, verdict: 'fail' }] }), 'codex'),
  ).toMatch(/reviews.codex.verdict: must be pass/);
  // Unknown implementer (ledger unreadable): both are required.
  expect(problemsOf(evidence({ reviews: [codexPass] }), 'unknown')).toMatch(
    /missing the claude review/,
  );
  expect(problemsOf(evidence({ reviews: [claudePass] }), 'unknown')).toMatch(
    /missing the codex review/,
  );
  expect(problemsOf(evidence({ reviews: [claudePass, codexPass] }), 'unknown')).toBe('');

  // A handover commit on the head without a handover record: Codex implemented although the
  // ledger says claude, so the Claude review stays required (Codex review CR-27-01). The fixture's
  // implementation commit carries the handover marker.
  const onlyCodex = commitEvidence(evidence({ reviews: [codexPass] }));
  expect(check(onlyCodex).problems.join('\n')).toMatch(
    /missing the claude review \(\w+ carries the handover marker/,
  );
  // Through checkEvidence the implementer comes from the trusted ledger: the same implementation
  // committed without the marker passes with the Codex review alone.
  const branchBack = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  git(repo, ['checkout', '-q', '-b', 'approvals-27-plain', specCommit]);
  write(repo, { 'packages/money/src/index.ts': 'export const a = 2;\n' });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'impl']);
  const plain = commitEvidence(evidence({ reviews: [codexPass] }));
  expect(check(plain).problems).toEqual([]);
  const codexTrusted = join(SCRATCH, 'trusted-codex-impl');
  for (const file of [
    'tools/guard/protected-paths.json',
    'ops/risk-map.yaml',
    'tools/guard/legacy-tasks.json',
  ]) {
    write(codexTrusted, { [file]: readFileSync(join(TRUSTED, file), 'utf8') });
  }
  write(codexTrusted, {
    'ops/tasks/B2-01a.yaml': readFileSync(join(TRUSTED, 'ops/tasks/B2-01a.yaml'), 'utf8')
      .replace('impl: claude', 'impl: codex')
      .replace('tester: codex', 'tester: claude'),
  });
  const input = {
    prDir: repo,
    base,
    head: plain,
    headRef: 'task/B2-01a',
    trusted: codexTrusted,
  };
  expect(checkEvidence(input).problems.join('\n')).toMatch(/missing the claude review/);
  const onlyClaude = commitEvidence(evidence({ reviews: [claudePass] }));
  expect(checkEvidence({ ...input, head: onlyClaude }).problems).toEqual([]);
  git(repo, ['checkout', '-q', branchBack]);
});

it('[approvals 36] an independent Claude review stands in for the missing side, recorded under its own engine', () => {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  const problemsOf = (doc: unknown, implementer?: 'claude' | 'codex' | 'unknown'): string =>
    evidenceProblems(doc, {
      prDir: repo,
      head,
      task: 'B2-01a',
      cfg,
      red: RED,
      ...(implementer === undefined ? {} : { implementer }),
    }).join('\n');
  const independent = {
    reviewer: 'claude-independent',
    engine: 'claude-independent',
    model: 'claude-opus-5-5',
    verdict: 'pass',
    open_s0_s1: 0,
    checklist_complete: true,
  };
  const codexPass = {
    reviewer: 'codex',
    engine: 'codex',
    model: 'gpt-6.3-astra',
    verdict: 'pass',
    open_s0_s1: 0,
    checklist_complete: true,
  };
  const claudePass = { reviewer: 'claude', engine: 'claude', verdict: 'pass', open_s0_s1: 0 };
  // Opus implemented and Codex was not available: the independent Claude review is enough.
  expect(problemsOf(evidence({ reviews: [independent] }))).toBe('');
  expect(problemsOf(evidence({ reviews: [independent] }), 'claude')).toBe('');
  // Codex implemented: it stands in for the Claude review as well.
  expect(problemsOf(evidence({ reviews: [independent] }), 'codex')).toBe('');
  // Ledger unreadable: one side of its own is still needed besides one stand-in.
  expect(problemsOf(evidence({ reviews: [claudePass, independent] }), 'unknown')).toBe('');
  expect(problemsOf(evidence({ reviews: [codexPass, independent] }), 'unknown')).toBe('');
  expect(problemsOf(evidence({ reviews: [independent] }), 'unknown')).toMatch(
    /missing the codex review/,
  );
  expect(problemsOf(evidence({ reviews: [independent, { ...independent }] }), 'unknown')).toMatch(
    /both sides are independent Claude entries/,
  );
  // The same conditions as a Codex entry: pass, no open S0 / S1, the funds checklist complete.
  expect(problemsOf(evidence({ reviews: [{ ...independent, verdict: 'fail' }] }))).toMatch(
    /reviews.claude-independent.verdict: must be pass/,
  );
  expect(problemsOf(evidence({ reviews: [{ ...independent, open_s0_s1: 1 }] }))).toMatch(
    /reviews.claude-independent.open_s0_s1: must be 0/,
  );
  expect(
    problemsOf(evidence({ reviews: [{ ...independent, checklist_complete: false }] })),
  ).toMatch(/reviews.claude-independent.checklist_complete: must be true/);
  // An extra independent entry next to a passing Codex review is checked all the same.
  expect(
    problemsOf(evidence({ reviews: [codexPass, { ...independent, verdict: 'fail' }] })),
  ).toMatch(/reviews.claude-independent.verdict: must be pass/);
  // No stand-in, no review: the message says how to record one.
  expect(problemsOf(evidence({ reviews: [] }))).toMatch(
    /missing the codex review[\s\S]*reviewer "claude-independent"/,
  );
});

it('[D10-3108] a spec-test entry neither fills a required code review nor stands in for one', () => {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  const problemsOf = (doc: unknown, implementer: 'claude' | 'codex' | 'unknown'): string =>
    evidenceProblems(doc, { prDir: repo, head, task: 'B2-01a', cfg, red: RED, implementer }).join(
      '\n',
    );
  const independent = {
    reviewer: 'claude-independent',
    engine: 'claude-independent',
    model: 'claude-opus-5-5',
    verdict: 'pass',
    open_s0_s1: 0,
    checklist_complete: true,
  };
  const codexPass = {
    reviewer: 'codex',
    engine: 'codex',
    model: 'gpt-6.3-astra',
    verdict: 'pass',
    open_s0_s1: 0,
    checklist_complete: true,
  };
  const claudePass = { reviewer: 'claude', engine: 'claude', verdict: 'pass', open_s0_s1: 0 };
  const spec = <T extends object>(entry: T): T & { review_type: string } => ({
    ...entry,
    review_type: 'spec-test',
  });
  // Ledger unreadable (both sides required): a spec-test entry does not fill either side.
  expect(
    problemsOf(
      evidence({ reviews: [{ ...codexPass, review_type: 'money' }, spec(claudePass)] }),
      'unknown',
    ),
  ).toMatch(/missing the claude review/);
  expect(problemsOf(evidence({ reviews: [claudePass, spec(codexPass)] }), 'unknown')).toMatch(
    /missing the codex review/,
  );
  expect(problemsOf(evidence({ reviews: [claudePass, spec(independent)] }), 'unknown')).toMatch(
    /missing the codex review/,
  );
  // A code review next to a spec-test entry of the same reviewer still counts.
  expect(
    problemsOf(evidence({ reviews: [spec(claudePass), claudePass, codexPass] }), 'unknown'),
  ).toBe('');
  expect(
    problemsOf(evidence({ reviews: [claudePass, independent, spec(independent)] }), 'unknown'),
  ).toBe('');
  // An entry without review_type is a code review, as before.
  expect(problemsOf(evidence({ reviews: [independent] }), 'codex')).toBe('');
  // One side each: the spec-test entry of the required side, or of an independent Claude, is not enough.
  expect(problemsOf(evidence({ reviews: [spec(codexPass)] }), 'claude')).toMatch(
    /missing the codex review/,
  );
  expect(problemsOf(evidence({ reviews: [spec(claudePass)] }), 'codex')).toMatch(
    /missing the claude review/,
  );
  expect(problemsOf(evidence({ reviews: [spec(independent)] }), 'codex')).toMatch(
    /missing the claude review/,
  );
  // The required side's spec-test entry is still checked next to its code review, in either order.
  const failing = { verdict: 'fail', open_s0_s1: 1 };
  const codexFailing = problemsOf(
    evidence({
      reviews: [spec({ ...codexPass, ...failing }), { ...codexPass, review_type: 'money' }],
    }),
    'claude',
  );
  expect(codexFailing).toMatch(/reviews.codex.verdict: must be pass/);
  expect(codexFailing).toMatch(/reviews.codex.open_s0_s1: must be 0/);
  expect(
    problemsOf(
      evidence({ reviews: [codexPass, spec({ ...codexPass, checklist_complete: false })] }),
      'claude',
    ),
  ).toBe('');
  expect(
    problemsOf(evidence({ reviews: [spec({ ...claudePass, ...failing }), claudePass] }), 'codex'),
  ).toMatch(/reviews.claude.verdict: must be pass/);
  // A failing code review behind a passing spec-test entry is checked too.
  expect(
    problemsOf(evidence({ reviews: [spec(codexPass), { ...codexPass, ...failing }] }), 'claude'),
  ).toMatch(/reviews.codex.verdict: must be pass/);
  // The non-required side's first entry is checked as before, spec-test or not.
  expect(
    problemsOf(evidence({ reviews: [codexPass, spec({ ...claudePass, ...failing })] }), 'claude'),
  ).toMatch(/reviews.claude.verdict: must be pass/);
  // A failing spec-test entry of an independent Claude is still checked.
  expect(
    problemsOf(
      evidence({ reviews: [codexPass, spec({ ...independent, verdict: 'fail' })] }),
      'claude',
    ),
  ).toMatch(/reviews.claude-independent.verdict: must be pass/);
});

it("[approvals 36] an independent Claude review is never filed as Codex's: engine and model are bound to the reviewer", () => {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  const problemsOf = (doc: unknown): string =>
    evidenceProblems(doc, { prDir: repo, head, task: 'B2-01a', cfg, red: RED }).join('\n');
  const codexPass = {
    reviewer: 'codex',
    engine: 'codex',
    model: 'gpt-6.3-astra',
    verdict: 'pass',
    open_s0_s1: 0,
    checklist_complete: true,
  };
  expect(problemsOf(evidence({ reviews: [codexPass] }))).toBe('');
  // #1046 r1 S2: every entry names its engine; a codex entry without one is refused.
  const noEngine: Evidence = { ...codexPass };
  delete noEngine['engine'];
  expect(problemsOf(evidence({ reviews: [noEngine] }))).toMatch(
    /reviews.codex.engine: must be "codex" \(every review entry names the engine/,
  );
  // A Claude review recorded as Codex's is refused, by its engine or by its model.
  expect(
    problemsOf(evidence({ reviews: [{ ...codexPass, engine: 'claude-independent' }] })),
  ).toMatch(/reviews.codex.engine: engine claude-independent does not match reviewer "codex"/);
  expect(problemsOf(evidence({ reviews: [{ ...codexPass, model: 'claude-opus-5-5' }] }))).toMatch(
    /reviews.codex.engine: engine codex runs a Codex model: the entry must say the model that ran, "gpt-…"/,
  );
  const noModel: Evidence = { ...codexPass };
  delete noModel['model'];
  expect(problemsOf(evidence({ reviews: [noModel] }))).toMatch(/engine codex runs a Codex model/);
  expect(problemsOf(evidence({ reviews: [{ ...codexPass, engine: 'gpt' }] }))).toMatch(
    /reviews.codex.engine: must be one of codex, claude, claude-independent/,
  );
  // An independent Claude entry: its own engine and the Claude model that ran.
  const independent = {
    ...codexPass,
    reviewer: 'claude-independent',
    engine: 'claude-independent',
    model: 'claude-opus-5-5',
  };
  expect(problemsOf(evidence({ reviews: [independent] }))).toBe('');
  expect(problemsOf(evidence({ reviews: [{ ...independent, model: 'gpt-6.3-astra' }] }))).toMatch(
    /reviews.claude-independent.engine: engine claude-independent runs a Claude model/,
  );
  // approvals 300: no Codex version is fixed. Any gpt-… name passes on a codex entry, and only there.
  for (const model of ['gpt-6-astra', 'gpt-6.2-sol', 'gpt-6.3', 'gpt-7-future']) {
    expect(problemsOf(evidence({ reviews: [{ ...codexPass, model }] })), model).toBe('');
    expect(problemsOf(evidence({ reviews: [{ ...independent, model }] })), model).toMatch(
      /reviews.claude-independent.engine: engine claude-independent runs a Claude model/,
    );
  }
  // approvals 299: no Claude version is fixed. Any claude-… name passes on this entry (and only
  // on this one); a missing, empty, non-string or other name is refused.
  for (const model of ['claude-opus-5-5', 'claude-opus-5-6', 'claude-opus-5-6[1m]']) {
    expect(problemsOf(evidence({ reviews: [{ ...independent, model }] })), model).toBe('');
    expect(problemsOf(evidence({ reviews: [{ ...codexPass, model }] })), model).toMatch(
      /reviews.codex.engine: engine codex runs a Codex model: the entry must say the model that ran, "gpt-…"/,
    );
  }
  for (const model of [
    ...[
      '',
      ' ',
      'gpt',
      'gpt-',
      'codex',
      'opus',
      'GPT-6.3-ASTRA',
      ' gpt-6.3-astra',
      'gpt-6.3 astra',
    ],
    ...['claude-independent', null, 0, true, ['gpt-6.3-astra'], { model: 'gpt-6.3-astra' }],
  ]) {
    expect(
      problemsOf(evidence({ reviews: [{ ...codexPass, model }] })),
      JSON.stringify(model),
    ).toMatch(/reviews.codex.engine: engine codex runs a Codex model/);
  }
  const unnamed: Evidence = { ...independent };
  delete unnamed['model'];
  const refused: Evidence[] = [
    unnamed,
    ...[
      '',
      ' ',
      'opus',
      'claude',
      'claude-',
      'claude-independent',
      'Claude-Opus-5-6',
      ' claude-opus-5-6',
    ].map((model) => ({ ...independent, model })),
    ...[null, 0, true, ['claude-opus-5-6'], { model: 'claude-opus-5-6' }].map((model) => ({
      ...independent,
      model,
    })),
  ];
  for (const review of refused) {
    expect(problemsOf(evidence({ reviews: [review] })), JSON.stringify(review['model'])).toMatch(
      /reviews.claude-independent.engine: engine claude-independent runs a Claude model/,
    );
  }
  expect(problemsOf(evidence({ reviews: [{ ...independent, engine: 'codex' }] }))).toMatch(
    /reviews.claude-independent.engine: engine codex does not match/,
  );
  // The orchestrator's Claude subagent: engine claude, no model bound.
  expect(engineProblem({ reviewer: 'claude', engine: 'claude' })).toBeNull();
  expect(engineProblem({ reviewer: 'claude' })).toMatch(/must be "claude"/);
});

it('[approvals 36] rule-test reviewers: an independent Claude context confirms red exemptions for any author', () => {
  expect(specTestReviewers('codex')).toEqual(['claude', 'claude-independent']);
  expect(specTestReviewers('claude')).toEqual(['codex', 'claude-independent']);
  // D10-896 ① / D10-1080 / CT-06zzzzm：独立 Claude 写的规则测试，Codex 的确认也认，跨引擎优先（D10-848 作废）
  expect(specTestReviewers('claude-independent')).toEqual([
    'codex',
    'claude-independent',
    'claude',
  ]);
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  const problemsOf = (doc: Evidence, tester: 'codex' | 'claude' | 'claude-independent'): string =>
    evidenceProblems(doc, {
      prDir: repo,
      head,
      task: 'B2-01a',
      cfg,
      red: { ...RED, declared: { count: 1, tester } },
    }).join('\n');
  const confirmed = {
    reviewer: 'claude-independent',
    engine: 'claude-independent',
    model: 'claude-opus-5-5',
    rounds: 1,
    last_verdict: 'pass',
    red_exempt_confirmed: true,
  };
  for (const tester of ['codex', 'claude', 'claude-independent'] as const) {
    expect(problemsOf(evidence({ spec_test_review: confirmed }), tester), tester).toBe('');
  }
  // Tests of an independent Claude call: the orchestrator's Claude may confirm.
  expect(
    problemsOf(
      evidence({ spec_test_review: { ...confirmed, reviewer: 'claude', engine: 'claude' } }),
      'claude-independent',
    ),
  ).toBe('');
  // D10-896 ① / D10-1080 / CT-06zzzzm：独立 Claude 写的规则测试，Codex 的确认也认，跨引擎优先（D10-848 作废）
  expect(
    problemsOf(
      evidence({
        spec_test_review: {
          ...confirmed,
          reviewer: 'codex',
          engine: 'codex',
          model: 'gpt-6.3-astra',
        },
      }),
      'claude-independent',
    ),
  ).toBe('');
  // Missing confirmation: the message names the cross-engine side (codex) first.
  expect(problemsOf(evidence(), 'claude-independent')).toMatch(
    /^spec_test_review: .*the rule-test reviewer \(codex\) .*\(reviewer codex, /,
  );
  // The engine of the confirmation must match its reviewer too.
  expect(
    problemsOf(evidence({ spec_test_review: { ...confirmed, reviewer: 'claude' } }), 'codex'),
  ).toMatch(/spec_test_review.engine: engine claude-independent does not match reviewer "claude"/);
});

// D10-896 ① / D10-1080 / CT-06zzzzm：独立 Claude 写的规则测试，Codex 的确认也认，跨引擎优先（D10-848 作废）。
// Codex / Claude 写的规则测试评审方不变；engineProblem 不变。
const CT06ZZZZM_CODEX = {
  reviewer: 'codex',
  engine: 'codex',
  model: 'gpt-6.3-astra',
  rounds: 1,
  last_verdict: 'pass',
} as const;

function ct06zzzzmProblems(doc: Evidence, red: RedRequirement): string {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  return evidenceProblems(doc, { prDir: repo, head, task: 'B2-01a', cfg, red }).join('\n');
}

it('[CT-06zzzzm] specTestReviewers: independent Claude tests list Codex first, then independent Claude, then Claude; the other testers unchanged', () => {
  expect(specTestReviewers('claude-independent')).toEqual([
    'codex',
    'claude-independent',
    'claude',
  ]);
  expect(specTestReviewers('codex')).toEqual(['claude', 'claude-independent']);
  expect(specTestReviewers('claude')).toEqual(['codex', 'claude-independent']);
});

it('[CT-06zzzzm] red_exempt of independent Claude tests: a Codex confirmation passes, and the missing one names codex', () => {
  const red: RedRequirement = { ...RED, declared: { count: 1, tester: 'claude-independent' } };
  const confirmed = { ...CT06ZZZZM_CODEX, red_exempt_confirmed: true };
  expect(ct06zzzzmProblems(evidence({ spec_test_review: confirmed }), red)).toBe('');
  // With red_exempt_outside as well (CT-06zzzc): the same confirmation.
  const outside: RedRequirement = {
    ...RED,
    declared: { count: 2, tester: 'claude-independent', outside: 1 },
  };
  expect(ct06zzzzmProblems(evidence({ spec_test_review: confirmed }), outside)).toBe('');
  // The independent Claude call and the orchestrator's Claude still confirm too.
  const independent = {
    ...confirmed,
    reviewer: 'claude-independent',
    engine: 'claude-independent',
    model: 'claude-opus-5-5',
  };
  expect(ct06zzzzmProblems(evidence({ spec_test_review: independent }), red)).toBe('');
  const claude: Evidence = { ...confirmed, reviewer: 'claude', engine: 'claude' };
  delete claude['model'];
  expect(ct06zzzzmProblems(evidence({ spec_test_review: claude }), red)).toBe('');
  // Missing: the usual side named in the message is codex.
  const want =
    'the ledger declares 1 red exemption(s) (red_exempt, CT-06r): the rule-test reviewer (codex) must confirm them in spec_test_review (reviewer codex, last_verdict pass, red_exempt_confirmed true)';
  expect(ct06zzzzmProblems(evidence(), red)).toBe(`spec_test_review: ${want}`);
  // A Codex confirmation with one field wrong fails on that field only.
  expect(
    ct06zzzzmProblems(evidence({ spec_test_review: { ...confirmed, last_verdict: 'fail' } }), red),
  ).toBe(`spec_test_review.last_verdict: ${want}`);
  expect(
    ct06zzzzmProblems(
      evidence({ spec_test_review: { ...confirmed, red_exempt_confirmed: 'yes' } }),
      red,
    ),
  ).toBe(`spec_test_review.red_exempt_confirmed: ${want}`);
  expect(
    ct06zzzzmProblems(
      evidence({ spec_test_review: { ...confirmed, model: 'claude-opus-5-5' } }),
      red,
    ),
  ).toBe(
    'spec_test_review.engine: engine codex runs a Codex model: the entry must say the model that ran, "gpt-…" (`model` in the run\'s meta.json; ops/approvals.yaml id 300) (got "claude-opus-5-5")',
  );
});

it('[CT-06zzzzm] red_exempt_rows of independent Claude tests: a Codex confirmation passes, and the missing one names codex', () => {
  const red: RedRequirement = { ...RED, rows: { count: 3, tester: 'claude-independent' } };
  const confirmed = { ...CT06ZZZZM_CODEX, red_exempt_rows_confirmed: true };
  expect(ct06zzzzmProblems(evidence({ spec_test_review: confirmed }), red)).toBe('');
  const want =
    'the ledger declares 3 kept row(s) of split .each tables (red_exempt_rows, CT-06zzze): the rule-test reviewer (codex) must confirm them one by one in spec_test_review (reviewer codex, last_verdict pass, red_exempt_rows_confirmed true)';
  expect(ct06zzzzmProblems(evidence(), red)).toBe(`spec_test_review: ${want}`);
  expect(
    ct06zzzzmProblems(
      evidence({ spec_test_review: { ...confirmed, red_exempt_rows_confirmed: undefined } }),
      red,
    ),
  ).toBe(`spec_test_review.red_exempt_rows_confirmed: ${want}`);
});

it('[CT-06zzzzm] renames of independent Claude tests: a Codex confirmation passes, and the missing one names codex', () => {
  const pairs = [{ from: "'freeze-expiry'", to: "'freeze_expiry'" }];
  const LEFT = 'test/spec/money/scheduling.test.ts';
  const red: RedRequirement = {
    ...RED,
    renames: { hit: pairs, left_out: [LEFT], tester: 'claude-independent' },
  };
  const confirmed = { ...CT06ZZZZM_CODEX, renames_confirmed: { pairs, left_out: [LEFT] } };
  expect(ct06zzzzmProblems(evidence({ spec_test_review: confirmed }), red)).toBe('');
  const want = `the ledger's renames hit 1 pair(s) and leave 1 file(s) out of the expected list (renames, CT-06zxc): the rule-test reviewer (codex) must confirm them in spec_test_review (reviewer codex, last_verdict pass, renames_confirmed { pairs: ${JSON.stringify(pairs)}, left_out: ${JSON.stringify([LEFT])} })`;
  expect(ct06zzzzmProblems(evidence(), red)).toBe(`spec_test_review: ${want}`);
  expect(
    ct06zzzzmProblems(
      evidence({ spec_test_review: { ...confirmed, renames_confirmed: true } }),
      red,
    ),
  ).toBe(`spec_test_review.renames_confirmed: ${want}`);
});

it('[CT-06zzzzm] expected_values of independent Claude tests: a Codex confirmation passes, and the missing one names codex', () => {
  const entries = [
    {
      file: 'test/spec/payment/result/notify.int.test.ts',
      helper: 'onlyAnomaly',
      from: '    diff_fen: AMOUNT,',
      to: '    diff_fen: -AMOUNT,',
    },
  ];
  const red: RedRequirement = {
    ...RED,
    expectedValues: { hit: entries, tester: 'claude-independent' },
  };
  const confirmed = { ...CT06ZZZZM_CODEX, expected_values_confirmed: { entries } };
  expect(ct06zzzzmProblems(evidence({ spec_test_review: confirmed }), red)).toBe('');
  const want = `the ledger's expected_values apply 1 entry (CT-06zxe, D10-371): the rule-test reviewer (codex) must confirm them in spec_test_review (reviewer codex, last_verdict pass, expected_values_confirmed { entries: ${JSON.stringify(entries)} })`;
  expect(ct06zzzzmProblems(evidence(), red)).toBe(`spec_test_review: ${want}`);
  expect(
    ct06zzzzmProblems(
      evidence({ spec_test_review: { ...confirmed, expected_values_confirmed: true } }),
      red,
    ),
  ).toBe(`spec_test_review.expected_values_confirmed: ${want}`);
});

it('[CT-06zzzzm] no loosening: a Codex confirmation of independent Claude tests still needs its engine, model, pass and the confirmation; no author confirms its own tests', () => {
  const declared = (tester: 'codex' | 'claude' | 'claude-independent'): RedRequirement => ({
    ...RED,
    declared: { count: 1, tester },
  });
  const confirmed = { ...CT06ZZZZM_CODEX, red_exempt_confirmed: true };
  const ci = declared('claude-independent');
  // An independent Claude review filed as Codex's: refused by its engine or by its model.
  expect(
    ct06zzzzmProblems(
      evidence({ spec_test_review: { ...confirmed, engine: 'claude-independent' } }),
      ci,
    ),
  ).toMatch(/spec_test_review\.engine: engine claude-independent does not match reviewer "codex"/);
  expect(
    ct06zzzzmProblems(
      evidence({ spec_test_review: { ...confirmed, model: 'claude-opus-5-5' } }),
      ci,
    ),
  ).toMatch(/spec_test_review\.engine: engine codex runs a Codex model/);
  const noModel: Evidence = { ...confirmed };
  delete noModel['model'];
  expect(ct06zzzzmProblems(evidence({ spec_test_review: noModel }), ci)).toMatch(
    /spec_test_review\.engine: engine codex runs a Codex model: .*\(got undefined\)/,
  );
  const noEngine: Evidence = { ...confirmed };
  delete noEngine['engine'];
  expect(ct06zzzzmProblems(evidence({ spec_test_review: noEngine }), ci)).toMatch(
    /spec_test_review\.engine: must be "codex"/,
  );
  // A verdict other than pass, a confirmation other than true.
  for (const verdict of ['fail', 'pass_with_notes', undefined]) {
    expect(
      ct06zzzzmProblems(
        evidence({ spec_test_review: { ...confirmed, last_verdict: verdict } }),
        ci,
      ),
      String(verdict),
    ).toMatch(/spec_test_review\.last_verdict: /);
  }
  for (const value of [undefined, false, 'true', 1]) {
    expect(
      ct06zzzzmProblems(
        evidence({ spec_test_review: { ...confirmed, red_exempt_confirmed: value } }),
        ci,
      ),
      String(value),
    ).toMatch(/spec_test_review\.red_exempt_confirmed: /);
  }
  // Codex wrote the rule tests: its own confirmation is refused, the message names claude.
  expect(ct06zzzzmProblems(evidence({ spec_test_review: confirmed }), declared('codex'))).toBe(
    'spec_test_review.reviewer: the ledger declares 1 red exemption(s) (red_exempt, CT-06r): the rule-test reviewer (claude) must confirm them in spec_test_review (reviewer claude, last_verdict pass, red_exempt_confirmed true)',
  );
  expect(
    ct06zzzzmProblems(
      evidence({ spec_test_review: { ...CT06ZZZZM_CODEX, red_exempt_rows_confirmed: true } }),
      { ...RED, rows: { count: 1, tester: 'codex' } },
    ),
  ).toMatch(/^spec_test_review\.reviewer: .*the rule-test reviewer \(claude\)/);
  // Claude wrote the rule tests: its own confirmation is refused, the message names codex.
  const claude: Evidence = { ...confirmed, reviewer: 'claude', engine: 'claude' };
  delete claude['model'];
  expect(ct06zzzzmProblems(evidence({ spec_test_review: claude }), declared('claude'))).toBe(
    'spec_test_review.reviewer: the ledger declares 1 red exemption(s) (red_exempt, CT-06r): the rule-test reviewer (codex) must confirm them in spec_test_review (reviewer codex, last_verdict pass, red_exempt_confirmed true)',
  );
  expect(
    ct06zzzzmProblems(
      evidence({
        spec_test_review: {
          ...claude,
          red_exempt_confirmed: undefined,
          red_exempt_rows_confirmed: true,
        },
      }),
      { ...RED, rows: { count: 1, tester: 'claude' } },
    ),
  ).toMatch(/^spec_test_review\.reviewer: .*the rule-test reviewer \(codex\)/);
  // A reviewer outside the list is refused for independent Claude tests as well.
  expect(
    ct06zzzzmProblems(
      evidence({ spec_test_review: { ...confirmed, reviewer: 'gpt', engine: 'gpt' } }),
      ci,
    ),
  ).toMatch(/spec_test_review\.reviewer: /);
});

it('[approvals 36] after a handover an independent Claude review of the handover commit counts as the Claude review', () => {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const impl = git(repo, ['rev-list', '--reverse', `${specCommit}..${head}`]).split('\n')[0]!;
  const cfg = loadProtected(REPO);
  const handover = {
    implementer: 'codex',
    commit: impl,
    note: 'Opus implementation rounds used up',
  };
  const problemsOf = (reviews: unknown[]): string =>
    evidenceProblems(evidence({ handover, reviews }), {
      prDir: repo,
      head,
      task: 'B2-01a',
      cfg,
      red: RED,
      handover: { allowed: true, reason: 'task risk RV1', paths: ['packages/money/src/**'] },
    }).join('\n');
  const bound = {
    reviewer: 'claude-independent',
    engine: 'claude-independent',
    model: 'claude-opus-5-5',
    verdict: 'pass',
    open_s0_s1: 0,
    checklist_complete: true,
    commit: impl,
  };
  expect(problemsOf([bound])).toBe('');
  expect(problemsOf([{ ...bound, verdict: 'fail' }])).toMatch(
    /reviews.claude.verdict: must be pass/,
  );
  expect(problemsOf([{ ...bound, engine: 'codex' }])).toMatch(/reviews.claude.engine/);
  expect(problemsOf([{ ...bound, commit: specCommit }])).toMatch(
    /missing the claude review of the handover implementation/,
  );
});

it('[approvals 32] a pure migration rename hotfix needs no task branch and no evidence; anything more is refused', () => {
  const back = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const UP = '-- Up Migration\n';
  // Main after two lines both merged a 0002 (the 0025 / 0031 collisions of 2026-10-09 / -16).
  git(repo, ['checkout', '-q', '-b', 'mig-main', base]);
  write(repo, {
    'db/migrations/0001_init.sql': `${UP}create table app.a (id int);\n`,
    'db/migrations/0002_favorites.sql': `${UP}create table app.f (id int);\n`,
    'db/migrations/0002_commission-rules.sql': `${UP}create table app.c (id int);\n`,
    'db/schema.sql': '-- applied: 0001_init.sql, 0002_commission-rules.sql, 0002_favorites.sql\n',
    'docs/migrations.md': 'see db/migrations/0002_favorites.sql\n',
    'tools/x.ts': "export const file = '0002_favorites.sql';\n",
  });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'collision']);
  const mainHead = git(repo, ['rev-parse', 'HEAD']);

  /** A branch from mig-main: `mv` renames (git mv), then `files` written, then `rm` removed. */
  const hotfix = (
    name: string,
    change: { mv?: [string, string][]; files?: Record<string, string>; rm?: string[] },
  ): string => {
    git(repo, ['checkout', '-q', '-B', `${name}-work`, mainHead]);
    for (const [from, to] of change.mv ?? []) git(repo, ['mv', from, to]);
    write(repo, change.files ?? {});
    for (const path of change.rm ?? []) git(repo, ['rm', '-q', path]);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '--allow-empty', '-m', name]);
    return git(repo, ['rev-parse', 'HEAD']);
  };
  const run = (head: string, headRef = 'fix/migration-0002-collision') =>
    checkEvidence({ prDir: repo, base: mainHead, head, headRef, trusted: TRUSTED });
  const MV: [string, string] = [
    'db/migrations/0002_favorites.sql',
    'db/migrations/0003_favorites.sql',
  ];
  const REFS = {
    'db/schema.sql': '-- applied: 0001_init.sql, 0002_commission-rules.sql, 0003_favorites.sql\n',
    'docs/migrations.md': 'see db/migrations/0003_favorites.sql\n',
  };

  // Positive: the rename alone, and the rename with its file-name references updated.
  const plain = hotfix('plain', { mv: [MV] });
  const plainReport = run(plain);
  expect(plainReport.problems).toEqual([]);
  expect(plainReport).toMatchObject({ ok: true, risk: 'RV2', task: null, migration_rename: true });
  expect(plainReport.notices.join('\n')).toContain('pure migration rename hotfix');
  const withRefs = hotfix('refs', { mv: [MV], files: REFS });
  expect(run(withRefs)).toMatchObject({ ok: true, migration_rename: true });

  const refused = (head: string, needle: string, headRef?: string): void => {
    const report = run(head, headRef);
    expect(report, needle).toMatchObject({ ok: false, migration_rename: false });
    expect(report.notices.join('\n'), needle).toContain(needle);
  };
  // The branch name does not match: the normal rule (task branch / money path) applies.
  const wrongBranch = run(plain, 'fix/migration-0031-renames');
  expect(wrongBranch).toMatchObject({ ok: false, migration_rename: false });
  expect(wrongBranch.problems.join('\n')).toContain('task/<id>');
  refused(plain, 'no two migrations numbered 0005', 'fix/migration-0005-collision');
  // The SQL content changed along with the rename: no longer an exact rename (a deletion and an
  // addition under -M100%).
  refused(
    hotfix('edited', {
      mv: [MV],
      files: { 'db/migrations/0003_favorites.sql': `${UP}create table app.f (id bigint);\n` },
    }),
    'db/migrations/0003_favorites.sql (A): a migration may only be renamed',
  );
  // A migration added, or deleted.
  refused(
    hotfix('added', { mv: [MV], files: { 'db/migrations/0004_more.sql': `${UP}select 1;\n` } }),
    'db/migrations/0004_more.sql (A): a migration may only be renamed',
  );
  refused(
    hotfix('deleted', { rm: ['db/migrations/0002_favorites.sql'] }),
    'db/migrations/0002_favorites.sql (D)',
  );
  // An existing migration edited in place.
  refused(
    hotfix('in-place', {
      mv: [MV],
      files: { 'db/migrations/0001_init.sql': `${UP}create table app.a (id bigint);\n` },
    }),
    'db/migrations/0001_init.sql (M)',
  );
  // Still a duplicate, or a gap, after the rename.
  refused(
    hotfix('still-dup', {
      mv: [['db/migrations/0002_favorites.sql', 'db/migrations/0001_favorites.sql']],
    }),
    'without a duplicate or a gap (0001, 0001, 0002)',
  );
  refused(
    hotfix('gap', {
      mv: [['db/migrations/0002_favorites.sql', 'db/migrations/0004_favorites.sql']],
    }),
    'without a duplicate or a gap (0001, 0002, 0004)',
  );
  // A migration of another number renamed, or a malformed new name.
  refused(
    hotfix('other', { mv: [['db/migrations/0001_init.sql', 'db/migrations/0003_init.sql']] }),
    'only a migration numbered 0002 may be renamed',
  );
  refused(
    hotfix('bad-name', {
      mv: [['db/migrations/0002_favorites.sql', 'db/migrations/0003_Fav.sql']],
    }),
    'the new name is not db/migrations/NNNN_kebab-name.sql',
  );
  // Another code path changed, even only by the file name; a reference file changed beyond the name.
  refused(
    hotfix('code', {
      mv: [MV],
      files: { 'tools/x.ts': "export const file = '0003_favorites.sql';\n", 'tools/y.ts': '' },
    }),
    'tools/y.ts (A): only migration renames and file-name references may change',
  );
  refused(
    hotfix('docs-extra', {
      mv: [MV],
      files: { 'docs/migrations.md': 'see db/migrations/0003_favorites.sql (moved)\n' },
    }),
    'docs/migrations.md: changes other than replacing the renamed file names',
  );
  refused(
    hotfix('money', {
      mv: [MV],
      files: { 'packages/money/src/index.ts': 'export const a = 9;\n' },
    }),
    'packages/money/src/index.ts',
  );
  refused(hotfix('nothing', {}), 'no migration was renamed');
  git(repo, ['checkout', '-q', back]);
});

it('[CT-06zxc] a rule-test file that differs from its base only by the ledger renames is not expected', () => {
  const ROUND = 'test/spec/money/round.test.ts';
  const renamedTrusted = join(SCRATCH, 'trusted-renames');
  for (const file of [
    'tools/guard/protected-paths.json',
    'ops/risk-map.yaml',
    'tools/guard/legacy-tasks.json',
  ]) {
    write(renamedTrusted, { [file]: readFileSync(join(TRUSTED, file), 'utf8') });
  }
  write(renamedTrusted, {
    'ops/tasks/B2-01a.yaml': `${readFileSync(join(TRUSTED, 'ops/tasks/B2-01a.yaml'), 'utf8').trimEnd()}
renames:
  - from: '"rounds"'
    to: '"rounds_half_up"'
`,
  });
  const onlyRenamed = branchFromBase('ct06zxc-renamed', {
    [ROUND]: 'it("rounds_half_up", () => {});\n',
    [FLOOR]: 'it("floors", () => {});\n',
  });
  const alsoChanged = branchFromBase('ct06zxc-changed', {
    [ROUND]: 'it("rounds_half_up", () => { expect(1).toBe(1); });\n',
    [FLOOR]: 'it("floors", () => {});\n',
  });
  const head = git(repo, ['rev-parse', 'HEAD']);
  const req = (spec: string, trusted: string) =>
    redRequirement(
      { prDir: repo, base, head, headRef: 'task/B2-01a', trusted },
      'B2-01a',
      base,
      JSON.stringify({ task: 'B2-01a', spec_commit: spec }),
    );
  const pair = { from: '"rounds"', to: '"rounds_half_up"' };
  // Renamed only: left out, as red-check leaves it out of the red run; the rename is to confirm.
  expect(req(onlyRenamed, renamedTrusted)).toEqual({
    ...RED,
    renames: { hit: [pair], left_out: [ROUND], tester: 'codex' },
  });
  // Without the declaration: expected as before, nothing to confirm.
  expect(req(onlyRenamed, TRUSTED)).toEqual({ required: true, expected: [FLOOR, ROUND] });
  // Another change next to the rename: expected as before, the rename that hit still to confirm.
  expect(req(alsoChanged, renamedTrusted)).toEqual({
    required: true,
    expected: [FLOOR, ROUND],
    renames: { hit: [pair], left_out: [], tester: 'codex' },
  });
  // A declared rename that hits no rule-test file of the task: nothing to confirm.
  const missTrusted = join(SCRATCH, 'trusted-renames-miss');
  for (const file of [
    'tools/guard/protected-paths.json',
    'ops/risk-map.yaml',
    'tools/guard/legacy-tasks.json',
  ]) {
    write(missTrusted, { [file]: readFileSync(join(TRUSTED, file), 'utf8') });
  }
  write(missTrusted, {
    'ops/tasks/B2-01a.yaml': `${readFileSync(join(TRUSTED, 'ops/tasks/B2-01a.yaml'), 'utf8').trimEnd()}
renames:
  - from: '"never-there"'
    to: '"never_there"'
`,
  });
  expect(req(onlyRenamed, missTrusted)).toEqual({ required: true, expected: [FLOOR, ROUND] });
});

it('[CT-06zxe] registered expected values that apply to a rule-test file are to confirm; the expected list is unchanged', () => {
  const ANOMALY = 'test/spec/money/anomaly.test.ts';
  const source = (sign: string): string =>
    [
      "import { expect, it } from 'vitest';",
      'const AMOUNT = 500n;',
      'function onlyAnomaly(diff: bigint) {',
      `  expect(diff).toBe(${sign}AMOUNT);`,
      '}',
      "it('[AC-1] calls it', () => { onlyAnomaly(-AMOUNT); });",
      "it('[AC-2] does not', () => { expect(1).toBe(1); });",
      '',
    ].join('\n');
  // The frozen file at its own base commit, then the rule-test commit that changes the value.
  git(repo, ['checkout', '-q', '-b', 'ct06zxe-base', base]);
  write(repo, { [ANOMALY]: source('') });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'ct06zxe-base']);
  const frozen = git(repo, ['rev-parse', 'HEAD']);
  write(repo, { [ANOMALY]: source('-') });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'ct06zxe-spec']);
  const spec = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['checkout', '-q', 'task/B2-01a']);
  const entry = {
    file: ANOMALY,
    helper: 'onlyAnomaly',
    from: '  expect(diff).toBe(AMOUNT);',
    to: '  expect(diff).toBe(-AMOUNT);',
  };
  const trustedWith = (name: string, entries: string): string => {
    const dir = join(SCRATCH, name);
    for (const file of [
      'tools/guard/protected-paths.json',
      'ops/risk-map.yaml',
      'tools/guard/legacy-tasks.json',
    ]) {
      write(dir, { [file]: readFileSync(join(TRUSTED, file), 'utf8') });
    }
    write(dir, {
      'ops/tasks/B2-01a.yaml': `${readFileSync(join(TRUSTED, 'ops/tasks/B2-01a.yaml'), 'utf8').trimEnd()}
expected_values:${entries}
`,
    });
    return dir;
  };
  const yaml = (e: typeof entry): string =>
    `\n  - file: ${e.file}\n    helper: ${e.helper}\n    from: '${e.from}'\n    to: '${e.to}'`;
  const req = (trusted: string) =>
    redRequirement(
      { prDir: repo, base: frozen, head: spec, headRef: 'task/B2-01a', trusted },
      'B2-01a',
      frozen,
      JSON.stringify({ task: 'B2-01a', spec_commit: spec }),
    );
  // The entry applies: still expected (its caller must be red), the entry is to confirm.
  expect(req(trustedWith('trusted-values', yaml(entry)))).toEqual({
    required: true,
    expected: [ANOMALY],
    expectedValues: { hit: [entry], tester: 'codex' },
  });
  // Without the field, or with an entry that does not apply: nothing to confirm.
  expect(req(TRUSTED)).toEqual({ required: true, expected: [ANOMALY] });
  expect(req(trustedWith('trusted-values-miss', yaml({ ...entry, helper: 'nope' })))).toEqual({
    required: true,
    expected: [ANOMALY],
  });
});

it("[CT-06zxe] registered expected values that apply need the rule-test reviewer's confirmation, entry by entry", () => {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  const entries = [
    {
      file: 'test/spec/payment/result/notify.int.test.ts',
      helper: 'onlyAnomaly',
      from: '    diff_fen: AMOUNT,',
      to: '    diff_fen: -AMOUNT,',
    },
    {
      file: 'test/spec/payment/result/closed-query.int.test.ts',
      helper: 'onlyAnomaly',
      from: '    diff_fen: order.amount_fen,',
      to: '    diff_fen: -order.amount_fen,',
    },
  ];
  const registered = (tester: 'codex' | 'claude' = 'codex'): RedRequirement => ({
    ...RED,
    expectedValues: { hit: entries, tester },
  });
  const problemsOf = (doc: Evidence, red: RedRequirement = registered()): string =>
    evidenceProblems(doc, { prDir: repo, head, task: 'B2-01a', cfg, red }).join('\n');
  const want = `the ledger's expected_values apply 2 entries (CT-06zxe, D10-371): the rule-test reviewer (claude) must confirm them in spec_test_review (reviewer claude, last_verdict pass, expected_values_confirmed { entries: ${JSON.stringify(entries)} })`;
  const confirmed = {
    reviewer: 'claude',
    engine: 'claude',
    rounds: 1,
    last_verdict: 'pass',
    expected_values_confirmed: { entries },
  };
  expect(problemsOf(evidence({ spec_test_review: confirmed }))).toBe('');
  // Missing review or field, the wrong reviewer, a verdict other than pass.
  expect(problemsOf(evidence())).toBe(`spec_test_review: ${want}`);
  expect(
    problemsOf(
      evidence({ spec_test_review: { ...confirmed, expected_values_confirmed: undefined } }),
    ),
  ).toBe(`spec_test_review.expected_values_confirmed: ${want}`);
  expect(
    problemsOf(
      evidence({
        spec_test_review: {
          ...confirmed,
          reviewer: 'codex',
          engine: 'codex',
          model: 'gpt-6.3-astra',
        },
      }),
    ),
  ).toBe(`spec_test_review.reviewer: ${want}`);
  expect(problemsOf(evidence({ spec_test_review: { ...confirmed, last_verdict: 'fail' } }))).toBe(
    `spec_test_review.last_verdict: ${want}`,
  );
  // Not exactly the entries: true alone, one missing, swapped, changed, an extra key.
  for (const bad of [
    true,
    { entries: entries.slice(0, 1) },
    { entries: [...entries].reverse() },
    { entries: [entries[0], { ...entries[1], to: '    diff_fen: order.amount_fen,' }] },
    { entries, note: 'x' },
    { entries: [{ ...entries[0], tests: [] }, entries[1]] },
  ]) {
    expect(
      problemsOf(evidence({ spec_test_review: { ...confirmed, expected_values_confirmed: bad } })),
      JSON.stringify(bad),
    ).toBe(`spec_test_review.expected_values_confirmed: ${want}`);
  }
  // Claude wrote the rule tests: Codex confirms.
  expect(
    problemsOf(
      evidence({
        spec_test_review: {
          ...confirmed,
          reviewer: 'codex',
          engine: 'codex',
          model: 'gpt-6.3-astra',
        },
      }),
      registered('claude'),
    ),
  ).toBe('');
  // None applies, or the red run not required: nothing asked for.
  expect(problemsOf(evidence(), RED)).toBe('');
  expect(
    problemsOf(evidence({ runs: [] }), {
      required: false,
      expected: [],
      expectedValues: { hit: entries, tester: 'codex' },
    }),
  ).toBe('');
});

it("[CT-06zxc] renames that hit need the rule-test reviewer's confirmation, pair by pair and file by file", () => {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const cfg = loadProtected(REPO);
  const pairs = [
    { from: "'freeze-expiry'", to: "'freeze_expiry'" },
    { from: "'daily-alerts'", to: "'daily_alerts'" },
  ];
  const LEFT = 'test/spec/money/scheduling.test.ts';
  const renamed = (tester: 'codex' | 'claude' = 'codex'): RedRequirement => ({
    ...RED,
    renames: { hit: pairs, left_out: [LEFT], tester },
  });
  const problemsOf = (doc: Evidence, red: RedRequirement = renamed()): string =>
    evidenceProblems(doc, { prDir: repo, head, task: 'B2-01a', cfg, red }).join('\n');
  const want = `the ledger's renames hit 2 pair(s) and leave 1 file(s) out of the expected list (renames, CT-06zxc): the rule-test reviewer (claude) must confirm them in spec_test_review (reviewer claude, last_verdict pass, renames_confirmed { pairs: ${JSON.stringify(pairs)}, left_out: ${JSON.stringify([LEFT])} })`;
  const confirmed = {
    reviewer: 'claude',
    engine: 'claude',
    rounds: 1,
    last_verdict: 'pass',
    renames_confirmed: { pairs, left_out: [LEFT] },
  };
  expect(problemsOf(evidence({ spec_test_review: confirmed }))).toBe('');
  // Missing review or field, the wrong reviewer, a verdict other than pass.
  expect(problemsOf(evidence())).toBe(`spec_test_review: ${want}`);
  expect(
    problemsOf(evidence({ spec_test_review: { ...confirmed, renames_confirmed: undefined } })),
  ).toBe(`spec_test_review.renames_confirmed: ${want}`);
  expect(
    problemsOf(
      evidence({
        spec_test_review: {
          ...confirmed,
          reviewer: 'codex',
          engine: 'codex',
          model: 'gpt-6.3-astra',
        },
      }),
    ),
  ).toBe(`spec_test_review.reviewer: ${want}`);
  expect(problemsOf(evidence({ spec_test_review: { ...confirmed, last_verdict: 'fail' } }))).toBe(
    `spec_test_review.last_verdict: ${want}`,
  );
  // Not exactly the pairs and files: true alone, a pair missing, swapped, changed, a file missing.
  for (const bad of [
    true,
    { pairs, left_out: [] },
    { pairs: pairs.slice(0, 1), left_out: [LEFT] },
    { pairs: [...pairs].reverse(), left_out: [LEFT] },
    { pairs: [pairs[0], { ...pairs[1], to: "'daily_alert'" }], left_out: [LEFT] },
    { pairs, left_out: [LEFT, FLOOR] },
    { pairs, left_out: [LEFT], note: 'x' },
    { pairs: [{ ...pairs[0], note: 'x' }, pairs[1]], left_out: [LEFT] },
  ]) {
    expect(
      problemsOf(evidence({ spec_test_review: { ...confirmed, renames_confirmed: bad } })),
      JSON.stringify(bad),
    ).toBe(`spec_test_review.renames_confirmed: ${want}`);
  }
  // Claude wrote the rule tests: Codex confirms.
  expect(
    problemsOf(
      evidence({
        spec_test_review: {
          ...confirmed,
          reviewer: 'codex',
          engine: 'codex',
          model: 'gpt-6.3-astra',
        },
      }),
      renamed('claude'),
    ),
  ).toBe('');
  // No renames hit, or the red run not required: nothing asked for.
  expect(problemsOf(evidence(), RED)).toBe('');
  expect(
    problemsOf(evidence({ runs: [] }), {
      required: false,
      expected: [],
      renames: { hit: pairs, left_out: [LEFT], tester: 'codex' },
    }),
  ).toBe('');
});

it('[CT-06zzzzl] renames_confirmed: pairs with ${…} placeholders count only character for character', () => {
  const pairs = [
    { from: '`biz:${BIZ}:${order.biz_ref}`', to: '`biz:${order.app_id}:${BIZ}:${order.biz_ref}`' },
  ];
  const LEFT = 'test/spec/payment/biz-key.test.ts';
  // The reviewer's record, written out by hand (not the same objects): confirmed.
  expect(
    renamesConfirmed(
      {
        pairs: [
          {
            from: '`biz:${BIZ}:${order.biz_ref}`',
            to: '`biz:${order.app_id}:${BIZ}:${order.biz_ref}`',
          },
        ],
        left_out: [LEFT],
      },
      pairs,
      [LEFT],
    ),
  ).toBe(true);
  // Anything but the very text: no backticks, another member or spacing, the evaluated key.
  for (const to of [
    'biz:${order.app_id}:${BIZ}:${order.biz_ref}',
    '`biz:${order.appId}:${BIZ}:${order.biz_ref}`',
    '`biz:${ order.app_id }:${BIZ}:${order.biz_ref}`',
    '`biz:app1:pay:r1`',
    "'biz:${order.app_id}:${BIZ}:${order.biz_ref}'",
  ]) {
    expect(
      renamesConfirmed({ pairs: [{ from: pairs[0]?.from, to }], left_out: [LEFT] }, pairs, [LEFT]),
      to,
    ).toBe(false);
  }
  expect(
    renamesConfirmed(
      { pairs: [{ from: '`biz:${BIZ}:${order.bizRef}`', to: pairs[0]?.to }], left_out: [LEFT] },
      pairs,
      [LEFT],
    ),
  ).toBe(false);
});

// CT-06zzzg (D10-701, after B2-09v and FU-B209R-FLAKE): a ledger's modify_existing lets a change
// of frozen tests after spec_commit through, with the owner's label, inside the declared blocks
// only, with each block's record.
const MOD_FILE = 'test/spec/payout/late/worker.int.test.ts';
const MOD_TEST = '[AC-B2-09t#35] late callback';
const modTest = (title: string, body: string): string =>
  `it('${title}', async () => {\n  ${body}\n});`;
const MOD_OLD = modTest(MOD_TEST, 'await waitFor(60_000);');
const MOD_NEW = modTest(MOD_TEST, "f.send = () => expect.fail('sent');");
const modSource = (block: string, opts: { extra?: string; other?: string } = {}): string =>
  [
    "import { expect, it } from 'vitest';",
    ...(opts.extra === undefined ? [] : [opts.extra]),
    modTest('[AC-B2-09t#34] first', opts.other ?? 'expect(1).toBe(1);'),
    block,
    modTest('[AC-B2-09t#36] last', 'expect(3).toBe(3);'),
    '',
  ].join('\n');

let modRepo = '';
let modBase = '';
const modLedger = (reason: 'tighten_only' | 'flake_fix' | null): string =>
  [
    'id: B2-09v',
    'repo: rebate-platform',
    'title: tighten a frozen test',
    'type: test-change',
    'refs: []',
    'refs_hash: {}',
    'deps: []',
    'paths:',
    `  - '${MOD_FILE}'`,
    'impl: claude',
    'tester: none',
    'accept:',
    "  - 'pnpm verify'",
    'status: todo',
    ...(reason === null
      ? []
      : [
          'modify_existing:',
          `  - file: ${MOD_FILE}`,
          `    test: '${MOD_TEST}'`,
          `    reason: ${reason}`,
          '    ruling: D10-701',
          "    note: 'the expectation is unchanged; a wrong implementation now fails by assertion'",
        ]),
    '',
  ].join('\n');
const modTrusted = (name: string, reason: 'tighten_only' | 'flake_fix' | null): string => {
  const dir = join(SCRATCH, name);
  for (const file of ['tools/guard/protected-paths.json', 'ops/risk-map.yaml']) {
    write(dir, { [file]: readFileSync(join(REPO, file), 'utf8') });
  }
  write(dir, {
    'tools/guard/legacy-tasks.json': JSON.stringify({ baseline: 'fixture', tasks: [] }),
    'ops/tasks/B2-09v.yaml': modLedger(reason),
  });
  return dir;
};

/** A task branch from the base whose test file is `content`, plus its evidence; the head. */
function modBranch(name: string, content: string | null, doc: (tree: string) => Evidence): string {
  git(modRepo, ['checkout', '-q', '-B', name, modBase]);
  if (content === null) rmSync(join(modRepo, MOD_FILE));
  else write(modRepo, { [MOD_FILE]: content });
  git(modRepo, ['add', '-A']);
  git(modRepo, ['commit', '-q', '--allow-empty', '-m', `test: ${name}`]);
  const tree = git(modRepo, ['rev-parse', 'HEAD:test/spec']);
  write(modRepo, { 'ops/evidence/B2-09v.json': `${JSON.stringify(doc(tree), null, 2)}\n` });
  git(modRepo, ['add', '-A']);
  git(modRepo, ['commit', '-q', '-m', 'evidence']);
  return git(modRepo, ['rev-parse', 'HEAD']);
}

const MUTATION = [{ mutant: 'wait for the already-reported state first', result: 'killed' }];
const LOOPS = { runs: 20, all_green: true, where: 'local container' };
const modRecord = (extra: Evidence = {}): Evidence => ({
  file: MOD_FILE,
  test: MOD_TEST,
  reason: 'tighten_only',
  before: MOD_OLD,
  after: MOD_NEW,
  mutation: MUTATION,
  ...extra,
});
const modEvidence =
  (records: unknown = [modRecord()]) =>
  (tree: string): Evidence => ({
    task: 'B2-09v',
    spec_ref: SPEC_REF,
    spec_commit: modBase,
    runs: [],
    reviews: [
      {
        reviewer: 'codex',
        engine: 'codex',
        model: 'gpt-6.3-astra',
        verdict: 'pass',
        open_s0_s1: 0,
        checklist_complete: true,
      },
    ],
    trees: { 'test/spec': tree },
    longrun: { runs: 1000000, seed: 1, passed: true, tree },
    ...(records === 'omit' ? {} : { modify_existing: records }),
  });

const modCheck = (head: string, trusted: string) =>
  checkEvidence({
    prDir: modRepo,
    base: modBase,
    head,
    headRef: 'task/B2-09v',
    trusted,
  });

it('[CT-06zzzg] with every change inside the declared block, the frozen test may change after spec_commit', () => {
  modRepo = join(SCRATCH, 'modify-repo');
  mkdirSync(modRepo, { recursive: true });
  git(modRepo, ['init', '-q', '-b', 'main']);
  write(modRepo, {
    SPEC_REF: `${SPEC_REF}\n`,
    [MOD_FILE]: modSource(MOD_OLD),
    'test/spec/payout/other.test.ts': "it('other', () => {});\n",
  });
  git(modRepo, ['add', '-A']);
  git(modRepo, ['commit', '-q', '-m', 'base']);
  modBase = git(modRepo, ['rev-parse', 'HEAD']);
  const trusted = modTrusted('trusted-modify', 'tighten_only');
  const head = modBranch('mod-good', modSource(MOD_NEW), modEvidence());
  const ok = modCheck(head, trusted);
  expect(ok.problems).toEqual([]);
  expect(ok).toMatchObject({ ok: true, risk: 'RV2', task: 'B2-09v', approval_wanted: true });
  // Without modify_existing in the trusted ledger the same change is refused as before (and a
  // record without a ledger entry too).
  const plain = modCheck(head, modTrusted('trusted-modify-none', null));
  expect(plain.ok).toBe(false);
  expect(plain.approval_wanted).toBe(false);
  expect(plain.problems.join('\n')).toContain(
    `spec_commit: rule tests changed after the rule-test commit: ${MOD_FILE} (M)`,
  );
  expect(plain.problems.join('\n')).toContain(
    'modify_existing: the task ledger declares no modify_existing: a record without a ledger entry is refused',
  );
});

it('a change outside the declared block is refused before spec_commit too, unless protected_paths names the file', () => {
  // The undeclared test is gutted in the rule-test commit itself: spec_commit is the head's parent.
  git(modRepo, ['checkout', '-q', '-b', 'mod-early', modBase]);
  write(modRepo, { [MOD_FILE]: modSource(MOD_NEW, { other: 'expect(2).toBe(2);' }) });
  git(modRepo, ['commit', '-q', '-am', 'rule tests']);
  const spec = git(modRepo, ['rev-parse', 'HEAD']);
  const tree = git(modRepo, ['rev-parse', 'HEAD:test/spec']);
  write(modRepo, {
    'ops/evidence/B2-09v.json': JSON.stringify({ ...modEvidence()(tree), spec_commit: spec }),
  });
  git(modRepo, ['add', '-A']);
  git(modRepo, ['commit', '-q', '-m', 'evidence']);
  const head = git(modRepo, ['rev-parse', 'HEAD']);
  const dir = modTrusted('trusted-modify-early', 'tighten_only');
  expect(modCheck(head, dir).problems.join('\n')).toMatch(
    new RegExp(`${MOD_FILE}: .*changed outside the declared blocks: test block 1`),
  );
  const ledgerFile = join(dir, 'ops/tasks/B2-09v.yaml');
  const text = readFileSync(ledgerFile, 'utf8');
  writeFileSync(ledgerFile, `${text.trimEnd()}\nprotected_paths:\n  - ${MOD_FILE}\n`);
  expect(modCheck(head, dir).problems).toEqual([]);
});

it('[CT-06zzzg] a change outside the declared block (an import, a helper, another test, a removed test) or the block removed stays refused', () => {
  const trusted = modTrusted('trusted-modify', 'tighten_only');
  const cases: [string, string | null, RegExp][] = [
    [
      'mod-import',
      modSource(MOD_NEW, { extra: "import { x } from './x.ts';" }),
      /changed outside the declared blocks: code outside the tests changed/,
    ],
    [
      'mod-helper',
      modSource(MOD_NEW, { extra: 'const k = 1;' }),
      /changed outside the declared blocks: code outside the tests changed/,
    ],
    [
      'mod-other',
      modSource(MOD_NEW, { other: 'expect(2).toBe(2);' }),
      /changed outside the declared blocks: test block 1 .* is not declared and differs from the base/,
    ],
    [
      'mod-removed-other',
      modSource(MOD_NEW).replace(modTest('[AC-B2-09t#36] last', 'expect(3).toBe(3);'), ''),
      /changed outside the declared blocks: the file has 2 test block\(s\), at the base 3/,
    ],
    [
      'mod-removed',
      modSource(''),
      /the test is gone at the head \(removed or renamed: a removal is not a change of a frozen test\)/,
    ],
    ['mod-file-removed', null, /\(D\) \[declared in modify_existing, but removed or renamed\]/],
  ];
  for (const [name, content, want] of cases) {
    const head = modBranch(name, content, modEvidence());
    const report = modCheck(head, trusted);
    expect(report.ok, name).toBe(false);
    expect(report.problems.join('\n'), name).toMatch(want);
  }
});

it('[CT-06zzzg] the evidence records each declared block before and after, character for character, one record per entry', () => {
  const trusted = modTrusted('trusted-modify', 'tighten_only');
  const cases: [string, unknown, RegExp][] = [
    [
      'before',
      [modRecord({ before: MOD_NEW })],
      /modify_existing\[0\]\.before: must be the block's text at the merge base/,
    ],
    [
      'after',
      [modRecord({ after: `${MOD_NEW} ` })],
      /modify_existing\[0\]\.after: must be the block's text at the head/,
    ],
    ['file', [modRecord({ file: 'test/spec/x.test.ts' })], /modify_existing\[0\]\.file: must be/],
    ['test', [modRecord({ test: '[AC-1] x' })], /modify_existing\[0\]\.test: must be/],
    [
      'reason',
      [modRecord({ reason: 'flake_fix' })],
      /modify_existing\[0\]\.reason: must be "tighten_only"/,
    ],
    ['missing', 'omit', /modify_existing: must list one record per ledger entry \(1\)/],
    ['none', [], /modify_existing: 0 record\(s\), the ledger declares 1/],
    ['two', [modRecord(), modRecord()], /modify_existing: 2 record\(s\), the ledger declares 1/],
    [
      'no mutation',
      [modRecord({ mutation: undefined })],
      /modify_existing\[0\]\.mutation: a tighten_only record lists at least one/,
    ],
    ['empty mutation', [modRecord({ mutation: [] })], /modify_existing\[0\]\.mutation/],
    [
      'survived',
      [modRecord({ mutation: [{ mutant: 'x', result: 'survived' }] })],
      /modify_existing\[0\]\.mutation/,
    ],
    [
      'loops on tighten_only',
      [modRecord({ loops: LOOPS })],
      /modify_existing\[0\]\.loops: unknown field/,
    ],
  ];
  for (const [name, records, want] of cases) {
    const doc = modEvidence(records);
    const head = modBranch(`mod-rec-${name.replace(/ /g, '-')}`, modSource(MOD_NEW), (tree) => {
      const d = doc(tree);
      if (Array.isArray(d['modify_existing'])) {
        d['modify_existing'] = (d['modify_existing'] as Evidence[]).map((r) =>
          Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined)),
        );
      }
      return d;
    });
    const report = modCheck(head, trusted);
    expect(report.ok, name).toBe(false);
    expect(report.problems.join('\n'), name).toMatch(want);
  }
  // The declared block unchanged since the merge base: the entry is redundant.
  const same = modBranch(
    'mod-rec-same',
    modSource(MOD_OLD),
    modEvidence([modRecord({ after: MOD_OLD })]),
  );
  expect(modCheck(same, trusted).problems.join('\n')).toContain(
    "modify_existing[0]: the declared block is the merge base's: the entry is redundant",
  );
});

it('[CT-06zzzg] a flake_fix record needs loops: at least 20 runs, all green, where they ran', () => {
  const trusted = modTrusted('trusted-modify-flake', 'flake_fix');
  const flake = (extra: Evidence): Evidence[] => [
    Object.fromEntries(
      Object.entries(
        modRecord({ reason: 'flake_fix', mutation: undefined, loops: LOOPS, ...extra }),
      ).filter(([, v]) => v !== undefined),
    ),
  ];
  const good = modBranch('mod-flake-good', modSource(MOD_NEW), modEvidence(flake({})));
  expect(modCheck(good, trusted).problems).toEqual([]);
  const cases: [string, Evidence][] = [
    ['19 runs', { loops: { ...LOOPS, runs: 19 } }],
    ['not all green', { loops: { ...LOOPS, all_green: false } }],
    ['no where', { loops: { runs: 20, all_green: true } }],
    ['fractional', { loops: { ...LOOPS, runs: 20.5 } }],
    ['no loops', { loops: undefined }],
  ];
  for (const [name, extra] of cases) {
    const head = modBranch(
      `mod-flake-${name.replace(/ /g, '-')}`,
      modSource(MOD_NEW),
      modEvidence(flake(extra)),
    );
    expect(modCheck(head, trusted).problems.join('\n'), name).toContain(
      'modify_existing[0].loops: a flake_fix record says { runs: an integer ≥ 20, all_green: true',
    );
  }
  const mutation = modBranch(
    'mod-flake-mutation',
    modSource(MOD_NEW),
    modEvidence(flake({ mutation: MUTATION })),
  );
  expect(modCheck(mutation, trusted).problems.join('\n')).toContain(
    'modify_existing[0].mutation: unknown field for a flake_fix record',
  );
});

it('[CT-06zzzg] a rule-test file whose every change lies in its declared blocks is not expected; with a new test it stays expected', () => {
  // A ledger with a rule-test author (test_paths): the red run is required.
  const dir = modTrusted('trusted-modify-codex', 'tighten_only');
  write(dir, {
    'ops/tasks/B2-09v.yaml': modLedger('tighten_only')
      .replace(
        `paths:\n  - '${MOD_FILE}'`,
        "paths:\n  - 'apps/api/src/**'\ntest_paths:\n  - 'test/spec/payout/**'",
      )
      .replace('tester: none', 'tester: codex'),
  });
  const req = (spec: string) =>
    redRequirement(
      { prDir: modRepo, base: modBase, head: spec, headRef: 'task/B2-09v', trusted: dir },
      'B2-09v',
      modBase,
      JSON.stringify({ task: 'B2-09v', spec_commit: spec }),
    );
  const only = modBranch('mod-req-only', modSource(MOD_NEW), modEvidence());
  expect(req(only)).toEqual({ required: true, expected: [] });
  const added = modBranch(
    'mod-req-added',
    modSource(MOD_NEW).replace(
      "it('[AC-B2-09t#36] last'",
      "it('[AC-B2-09t#37] new', async () => {\n  expect(4).toBe(4);\n});\nit('[AC-B2-09t#36] last'",
    ),
    modEvidence(),
  );
  expect(req(added)).toEqual({ required: true, expected: [MOD_FILE] });
  // The declared block the base's: stays expected (red-check then calls the entry redundant).
  const same = modBranch(
    'mod-req-same',
    modSource(MOD_OLD, { other: 'expect(2).toBe(2);' }),
    modEvidence(),
  );
  expect(req(same)).toEqual({ required: true, expected: [MOD_FILE] });
});

it('[CT-06zzzg] a ledger at the PR head applies its modify_existing (规划/11 §7.3 row 26): the file is left out, the record is still wanted', () => {
  // The trusted root has no B2-09v ledger; the head adds one with modify_existing.
  const dir = join(SCRATCH, 'trusted-modify-absent');
  for (const file of ['tools/guard/protected-paths.json', 'ops/risk-map.yaml']) {
    write(dir, { [file]: readFileSync(join(REPO, file), 'utf8') });
  }
  write(dir, {
    'tools/guard/legacy-tasks.json': JSON.stringify({ baseline: 'fixture', tasks: [] }),
  });
  const headLedger = modLedger('tighten_only')
    .replace(
      `paths:\n  - '${MOD_FILE}'`,
      "paths:\n  - 'apps/api/src/**'\ntest_paths:\n  - 'test/spec/payout/**'",
    )
    .replace('tester: none', 'tester: codex');
  const B = 'test/spec/payout/b.test.ts';
  git(modRepo, ['checkout', '-q', '-B', 'mod-s2', modBase]);
  write(modRepo, {
    'ops/tasks/B2-09v.yaml': headLedger,
    [MOD_FILE]: modSource(MOD_NEW),
    [B]: "import { expect, it } from 'vitest';\nit('[AC-B] b', () => { expect(1).toBe(2); });\n",
  });
  git(modRepo, ['add', '-A']);
  git(modRepo, ['commit', '-q', '-m', 'test(spec): A changed, B added']);
  const spec = git(modRepo, ['rev-parse', 'HEAD']);
  const specTree = git(modRepo, ['rev-parse', `${spec}^{tree}`]);
  const tree = git(modRepo, ['rev-parse', 'HEAD:test/spec']);
  const doc = {
    ...modEvidence('omit')(tree),
    spec_commit: spec,
    runs: [
      {
        mode: 'container',
        script: 'red',
        exit_code: 0,
        commit: null,
        tree: specTree,
        prop_seed: 1,
        red_tests: [`${B} > [AC-B] b`],
        expected: [B],
      },
    ],
  };
  const text = JSON.stringify(doc);
  // A is left out: every change of it lies in the block the ledger declares.
  expect(
    redRequirement(
      { prDir: modRepo, base: modBase, head: spec, headRef: 'task/B2-09v', trusted: dir },
      'B2-09v',
      modBase,
      text,
    ),
  ).toEqual({ required: true, expected: [B] });
  write(modRepo, { 'ops/evidence/B2-09v.json': `${JSON.stringify(doc, null, 2)}\n` });
  git(modRepo, ['add', '-A']);
  git(modRepo, ['commit', '-q', '-m', 'evidence']);
  const head = git(modRepo, ['rev-parse', 'HEAD']);
  const report = modCheck(head, dir);
  expect(report).toMatchObject({ ok: false, approval_wanted: true });
  expect(report.problems.join('\n')).toMatch(/modify_existing/);
  expect(report.problems.join('\n')).not.toContain('does not cover');
});

// CT-06zzzzzr (D10-2125; spec-test r1 S2 out of scope): redRequirement takes its expected list
// from expectedRedFiles, the function that calls red-check's ruleTestsLeftOut: a file with both
// kinds of declared change (an import outside the tests listed in red_exempt_outside, the
// declared block changed, the other tests unchanged and red_exempt) is left out by both alike.
it('[CT-06zzzzzr] redRequirement leaves out a file with both kinds of declared change, file for file as ruleTestsLeftOut; an undeclared unchanged test keeps it expected', () => {
  const exempt = (tests: readonly string[]): string[] => [
    'red_exempt:',
    ...tests.flatMap((t) => [
      `  - file: ${MOD_FILE}`,
      `    test: '${t}'`,
      '    reason: unchanged frozen test, green on the old code by construction',
    ]),
    'red_exempt_outside:',
    `  - file: ${MOD_FILE}`,
    '    reason: imports the helper the rewritten block calls',
  ];
  const ledgerWith = (name: string, tests: readonly string[]): string => {
    const dir = modTrusted(name, 'tighten_only');
    write(dir, {
      'ops/tasks/B2-09v.yaml': `${modLedger('tighten_only')
        .replace(
          `paths:\n  - '${MOD_FILE}'`,
          "paths:\n  - 'apps/api/src/**'\ntest_paths:\n  - 'test/spec/payout/**'",
        )
        .replace('tester: none', 'tester: codex')
        .trimEnd()}\n${exempt(tests).join('\n')}\n`,
    });
    return dir;
  };
  const both = ledgerWith('trusted-ct06zzzzzr', ['[AC-B2-09t#34] first', '[AC-B2-09t#36] last']);
  const short = ledgerWith('trusted-ct06zzzzzr-short', ['[AC-B2-09t#34] first']);
  const spec = modBranch(
    'mod-ct06zzzzzr',
    modSource(MOD_NEW, { extra: "import { send } from './send.ts';" }),
    modEvidence(),
  );
  const req = (trusted: string) =>
    redRequirement(
      { prDir: modRepo, base: modBase, head: spec, headRef: 'task/B2-09v', trusted },
      'B2-09v',
      modBase,
      JSON.stringify({ task: 'B2-09v', spec_commit: spec }),
    );
  const show = (ref: string) => (p: string) => {
    const res = spawnSync('git', ['show', `${ref}:${p}`], { cwd: modRepo, encoding: 'utf8' });
    return res.status === 0 ? res.stdout : null;
  };
  const read = { base: show(modBase), head: show(spec) };
  const ledgerOf = (trusted: string) => loadTask('B2-09v', trusted);
  for (const [trusted, want] of [
    [both, [] as string[]],
    [short, [MOD_FILE]],
  ] as const) {
    const t = ledgerOf(trusted);
    const red = ruleTestsLeftOut([MOD_FILE], read, t);
    expect(red.expected).toEqual(want);
    expect(expectedRedFiles([MOD_FILE], read, t, t.modify_existing)).toEqual(want);
    expect(req(trusted).expected).toEqual(want);
  }
  // red-check's note for the file left out is mixedOnlyNote's.
  const t = ledgerOf(both);
  expect(ruleTestsLeftOut([MOD_FILE], read, t).notes).toEqual(
    mixedOnlyFiles(
      [MOD_FILE],
      read,
      t.renames,
      t.expected_values,
      t.red_exempt_outside,
      t.red_exempt,
      t.modify_existing,
    ).map(mixedOnlyNote),
  );
});

// CT-06zzzk (D10-738 A, after B2-04zx): rows of .each tables declared by their expanded titles.
it('[CT-06zzzk] the B2-04zx shape: every row of both .each tables declared, only the callbacks changed — the class 1 change passes; a row left out or a record without its row is refused', () => {
  const FILE = 'test/spec/orders/x/success-after-closed.int.test.ts';
  const inline = (body: string): string =>
    [
      "it.each(['14', '15'] as const)(",
      "  '[AC-B1-04zza#45] 先处理中、再 %s，同一维权单号后来 13',",
      '  async (code) => {',
      `    ${body}`,
      '  },',
      ');',
    ].join('\n');
  const named = (body: string): string =>
    [
      'it.each(GUARDS)(',
      "  '[AC-B1-04zza#46] $label（入账后订单）：duplicate',",
      '  async ({ seed }) => {',
      `    ${body}`,
      '  },',
      '  TIMEOUT,',
      ');',
    ].join('\n');
  const GUARDS = [
    'const GUARDS: readonly GuardCase[] = [',
    "  { label: 'ADMIN 源 FAILED 之后联盟报成功', seed: seedAdminFailed },",
    "  { label: '导入源 FAILED 之后联盟报成功', seed: seedImportFailed },",
    '];',
  ].join('\n');
  const OLD = 'const h = await harness(p.db);';
  const NEW = 'const h = await harness(p.db, { audit: await auditPort() });';
  const source = (body: string): string =>
    [
      "import { expect, it } from 'vitest';",
      'const TIMEOUT = 30_000;',
      inline(body),
      GUARDS,
      named(body),
      '',
    ].join('\n');
  const TESTS = [
    '[AC-B1-04zza#45] 先处理中、再 14，同一维权单号后来 13',
    '[AC-B1-04zza#45] 先处理中、再 15，同一维权单号后来 13',
    '[AC-B1-04zza#46] ADMIN 源 FAILED 之后联盟报成功（入账后订单）：duplicate',
    '[AC-B1-04zza#46] 导入源 FAILED 之后联盟报成功（入账后订单）：duplicate',
  ];
  const ROWS = [
    "'14'",
    "'15'",
    "{ label: 'ADMIN 源 FAILED 之后联盟报成功', seed: seedAdminFailed }",
    "{ label: '导入源 FAILED 之后联盟报成功', seed: seedImportFailed }",
  ];
  const record = (i: number, extra: Evidence = {}): Evidence => {
    const block = i < 2 ? inline : named;
    const tag = `\n// .each row ${(i % 2) + 1} of 2: ${ROWS[i] as string}`;
    return {
      file: FILE,
      test: TESTS[i],
      reason: 'tighten_only',
      before: `${block(OLD)}${tag}`,
      after: `${block(NEW)}${tag}`,
      mutation: [{ mutant: 'settlement writes the audit table itself', result: 'killed' }],
      ...extra,
    };
  };
  const repo = join(SCRATCH, 'each-repo');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  write(repo, { SPEC_REF: `${SPEC_REF}\n`, [FILE]: source(OLD) });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'base']);
  const base = git(repo, ['rev-parse', 'HEAD']);
  const trusted = (count: number): string => {
    const dir = join(SCRATCH, `trusted-each-${count}`);
    for (const f of ['tools/guard/protected-paths.json', 'ops/risk-map.yaml']) {
      write(dir, { [f]: readFileSync(join(REPO, f), 'utf8') });
    }
    write(dir, {
      'tools/guard/legacy-tasks.json': JSON.stringify({ baseline: 'fixture', tasks: [] }),
      'ops/tasks/B2-04zx.yaml': [
        'id: B2-04zx',
        'repo: rebate-platform',
        'title: audit port injected inside the frozen blocks',
        'type: test-change',
        'refs: []',
        'refs_hash: {}',
        'deps: []',
        'paths:',
        `  - '${FILE}'`,
        'impl: claude',
        'tester: none',
        'accept:',
        "  - 'pnpm verify'",
        'status: todo',
        'modify_existing:',
        ...TESTS.slice(0, count).flatMap((t) => [
          `  - file: '${FILE}'`,
          `    test: '${t}'`,
          '    reason: tighten_only',
          '    ruling: D10-723',
          "    note: 'the audit port is injected inside the block only'",
        ]),
        '',
      ].join('\n'),
    });
    return dir;
  };
  const branch = (name: string, records: Evidence[]): string => {
    git(repo, ['checkout', '-q', '-B', name, base]);
    write(repo, { [FILE]: source(NEW) });
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', name]);
    const tree = git(repo, ['rev-parse', 'HEAD:test/spec']);
    const doc = {
      task: 'B2-04zx',
      spec_ref: SPEC_REF,
      spec_commit: base,
      runs: [],
      reviews: [
        {
          reviewer: 'codex',
          engine: 'codex',
          model: 'gpt-6.3-astra',
          verdict: 'pass',
          open_s0_s1: 0,
          checklist_complete: true,
        },
      ],
      trees: { 'test/spec': tree },
      longrun: { runs: 1000000, seed: 1, passed: true, tree },
      modify_existing: records,
    };
    write(repo, { 'ops/evidence/B2-04zx.json': `${JSON.stringify(doc, null, 2)}\n` });
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'evidence']);
    return git(repo, ['rev-parse', 'HEAD']);
  };
  const check = (head: string, dir: string) =>
    checkEvidence({
      prDir: repo,
      base,
      head,
      headRef: 'task/B2-04zx',
      trusted: dir,
    });
  const all = [0, 1, 2, 3].map((i) => record(i));
  const good = branch('each-good', all);
  expect(check(good, trusted(4)).problems).toEqual([]);
  // One row of GUARDS not declared: the shared callback changed, so neither row applies.
  const partial = branch('each-partial', all.slice(0, 3));
  const text = check(partial, trusted(3)).problems.join('\n');
  expect(text).toContain('every row of the table must be declared (1 of 2 are)');
  expect(text).toContain(`spec_commit: rule tests changed after the rule-test commit: ${FILE} (M)`);
  // A record whose after lacks the row: not the block's text plus the row.
  const bad = branch('each-bad', [...all.slice(0, 3), record(3, { after: named(NEW) })]);
  expect(check(bad, trusted(4)).problems.join('\n')).toContain(
    "modify_existing[3].after: must be the block's text at the head, character for character",
  );
});

// CT-06zzzzr (FU-MODIFY-EXISTING-RETITLE, D10-1278 ②, after B3-16a): a modify_existing entry with
// `retitle_to` renames its test; the evidence record repeats retitle_to as the ledger has it, and
// before / after are the blocks of the old name at the merge base and the new name at the head.
const EV_NEW_TITLE = '[AC-B2-09t#35] late callback, never resent';
const EV_RETITLED = modTest(EV_NEW_TITLE, "f.send = () => expect.fail('sent');");
const evTrusted = (name: string): string => {
  const dir = modTrusted(name, 'tighten_only');
  write(dir, {
    'ops/tasks/B2-09v.yaml': modLedger('tighten_only').replace(
      `    test: '${MOD_TEST}'\n`,
      `    test: '${MOD_TEST}'\n    retitle_to: '${EV_NEW_TITLE}'\n`,
    ),
  });
  return dir;
};
const evRecord = (extra: Evidence = {}): Evidence =>
  modRecord({ retitle_to: EV_NEW_TITLE, after: EV_RETITLED, ...extra });

it('[CT-06zzzzr] a renamed frozen test: the record carrying the ledger retitle_to and the blocks of the old name at the base and the new at the head, the change after spec_commit passes', () => {
  const trusted = evTrusted('trusted-retitle');
  expect(readFileSync(join(trusted, 'ops/tasks/B2-09v.yaml'), 'utf8')).toContain(
    `retitle_to: '${EV_NEW_TITLE}'`,
  );
  const head = modBranch('retitle-good', modSource(EV_RETITLED), modEvidence([evRecord()]));
  const ok = modCheck(head, trusted);
  expect(ok.problems).toEqual([]);
  expect(ok).toMatchObject({ ok: true, task: 'B2-09v', approval_wanted: true });
  // before / after are checked by the new name at the head: the old-titled text is not the head's.
  const oldAfter = modBranch(
    'retitle-old-after',
    modSource(EV_RETITLED),
    modEvidence([evRecord({ after: MOD_NEW })]),
  );
  expect(modCheck(oldAfter, trusted).problems.join('\n')).toContain(
    "modify_existing[0].after: must be the block's text at the head, character for character",
  );
  const newBefore = modBranch(
    'retitle-new-before',
    modSource(EV_RETITLED),
    modEvidence([evRecord({ before: modTest(EV_NEW_TITLE, 'await waitFor(60_000);') })]),
  );
  expect(modCheck(newBefore, trusted).problems.join('\n')).toContain(
    "modify_existing[0].before: must be the block's text at the merge base, character for character",
  );
  // The record's test stays the ledger's (old) name.
  const newTest = modBranch(
    'retitle-new-test',
    modSource(EV_RETITLED),
    modEvidence([evRecord({ test: EV_NEW_TITLE })]),
  );
  expect(modCheck(newTest, trusted).problems.join('\n')).toContain(
    `modify_existing[0].test: must be "${MOD_TEST}" (ledger order)`,
  );
});

it('[CT-06zzzzr] the record retitle_to must be the ledger value, character for character: missing or different is refused; without a ledger retitle_to it may not appear', () => {
  const trusted = evTrusted('trusted-retitle');
  const want = `modify_existing[0].retitle_to: must be "${EV_NEW_TITLE}" (ledger)`;
  const missing = modBranch(
    'retitle-missing',
    modSource(EV_RETITLED),
    modEvidence([
      Object.fromEntries(Object.entries(evRecord()).filter(([k]) => k !== 'retitle_to')),
    ]),
  );
  const m = modCheck(missing, trusted);
  expect(m.ok).toBe(false);
  expect(m.problems.join('\n')).toContain(want);
  const cases: [string, unknown][] = [
    ['other', '[AC-B2-09t#35] late callback, never sent'],
    ['spaced', `${EV_NEW_TITLE} `],
    ['empty', ''],
    ['number', 35],
  ];
  for (const [name, value] of cases) {
    const head = modBranch(
      `retitle-${name}`,
      modSource(EV_RETITLED),
      modEvidence([evRecord({ retitle_to: value })]),
    );
    const report = modCheck(head, trusted);
    expect(report.ok, name).toBe(false);
    expect(report.problems.join('\n'), name).toContain(want);
  }
  // The ledger has no retitle_to (a plain change in place): a record with one is refused.
  const plain = modBranch(
    'retitle-not-in-ledger',
    modSource(MOD_NEW),
    modEvidence([modRecord({ retitle_to: EV_NEW_TITLE })]),
  );
  const p = modCheck(plain, modTrusted('trusted-modify', 'tighten_only'));
  expect(p.ok).toBe(false);
  expect(p.problems.join('\n')).toMatch(/modify_existing\[0\]\.retitle_to: /);
});

it('[CT-06zzzzr] a ledger rename the head did not make (old title kept, or the old block kept beside a copy) stays refused after spec_commit', () => {
  const trusted = evTrusted('trusted-retitle');
  // Changed in place under the old title.
  const kept = modBranch(
    'retitle-kept-old',
    modSource(MOD_NEW),
    modEvidence([evRecord({ after: MOD_NEW })]),
  );
  const k = modCheck(kept, trusted);
  expect(k.ok).toBe(false);
  expect(k.problems.join('\n')).toContain(
    `spec_commit: rule tests changed after the rule-test commit: ${MOD_FILE} (M) [declared in modify_existing, but`,
  );
  expect(k.problems.join('\n')).toContain(
    'modify_existing[0]: the declared block cannot be located',
  );
  // The old block kept, the renamed one added beside it.
  const copied = modBranch(
    'retitle-copied',
    modSource(`${MOD_OLD}\n${EV_RETITLED}`),
    modEvidence([evRecord()]),
  );
  const c = modCheck(copied, trusted);
  expect(c.ok).toBe(false);
  expect(c.problems.join('\n')).toContain(
    `spec_commit: rule tests changed after the rule-test commit: ${MOD_FILE} (M) [declared in modify_existing, but`,
  );
  // The positive control: the plain rename passes with the same ledger.
  const good = modBranch('retitle-good-2', modSource(EV_RETITLED), modEvidence([evRecord()]));
  expect(modCheck(good, trusted).problems).toEqual([]);
});

// CT-06zzzzw (FU-MODIFY-EXISTING-RULE-CHANGE, D10-1299 ③, after B3-08zc): a frozen test changed
// because its BR changed is declared with reason rule_change and br; its record carries the same
// br, in the same order, and a non-empty `mutation` (the reverse check: the implementation put
// back to the old rule turns the test red), never `loops`.
const RW_BR = ['BR-PAY-09', 'BR-PAY-11a'];
const rwLedger = (br: string[] = RW_BR): string =>
  modLedger('tighten_only')
    .replace(
      'refs: []\nrefs_hash: {}\n',
      `refs: [${br.join(', ')}]\nrefs_hash:\n${br.map((id, i) => `  ${id}: ${'0123456789abcdef'.slice(i, i + 12)}`).join('\n')}\n`,
    )
    .replace('    reason: tighten_only\n', `    reason: rule_change\n    br: [${br.join(', ')}]\n`)
    .replace('    ruling: D10-701\n', '    ruling: D10-1297\n');
const rwTrusted = (name: string): string => {
  const dir = modTrusted(name, 'tighten_only');
  write(dir, { 'ops/tasks/B2-09v.yaml': rwLedger() });
  return dir;
};
const REVERSE = [
  { mutant: 'the implementation put back to the old rule (BR-PAY-09 before)', result: 'killed' },
];
const rwRecord = (extra: Evidence = {}): Evidence =>
  Object.fromEntries(
    Object.entries(
      modRecord({ reason: 'rule_change', br: [...RW_BR], mutation: REVERSE, ...extra }),
    ).filter(([, v]) => v !== undefined),
  );

it('[CT-06zzzzw] a rule_change record with a non-empty mutation and the ledger br passes after spec_commit', () => {
  const trusted = rwTrusted('trusted-rule-change');
  const ledger = readFileSync(join(trusted, 'ops/tasks/B2-09v.yaml'), 'utf8');
  expect(ledger).toContain('    reason: rule_change\n    br: [BR-PAY-09, BR-PAY-11a]\n');
  const head = modBranch('rw-good', modSource(MOD_NEW), modEvidence([rwRecord()]));
  const ok = modCheck(head, trusted);
  expect(ok.problems).toEqual([]);
  expect(ok).toMatchObject({ ok: true, risk: 'RV2', task: 'B2-09v', approval_wanted: true });
  // A note is allowed as for the other reasons.
  const noted = modBranch(
    'rw-good-note',
    modSource(MOD_NEW),
    modEvidence([rwRecord({ note: 'old rule put back: the test turns red' })]),
  );
  expect(modCheck(noted, trusted).problems).toEqual([]);
});

it('[CT-06zzzzw] a rule_change record is refused without a non-empty mutation, with a br other than the ledger, with loops, or under another reason', () => {
  const trusted = rwTrusted('trusted-rule-change');
  const cases: [string, Evidence, RegExp][] = [
    ['no mutation', { mutation: undefined }, /modify_existing\[0\]\.mutation: /],
    ['empty mutation', { mutation: [] }, /modify_existing\[0\]\.mutation: /],
    [
      'survived',
      { mutation: [{ mutant: 'old rule', result: 'survived' }] },
      /modify_existing\[0\]\.mutation: /,
    ],
    [
      'blank mutant',
      { mutation: [{ mutant: ' ', result: 'killed' }] },
      /modify_existing\[0\]\.mutation: /,
    ],
    ['mutation not a list', { mutation: REVERSE[0] }, /modify_existing\[0\]\.mutation: /],
    ['no br', { br: undefined }, /modify_existing\[0\]\.br: /],
    ['br reordered', { br: ['BR-PAY-11a', 'BR-PAY-09'] }, /modify_existing\[0\]\.br: /],
    ['br one missing', { br: ['BR-PAY-09'] }, /modify_existing\[0\]\.br: /],
    ['br one extra', { br: [...RW_BR, 'BR-PAY-12'] }, /modify_existing\[0\]\.br: /],
    ['br written otherwise', { br: ['BR-PAY-9', 'BR-PAY-11a'] }, /modify_existing\[0\]\.br: /],
    ['br a string', { br: 'BR-PAY-09, BR-PAY-11a' }, /modify_existing\[0\]\.br: /],
    ['br empty', { br: [] }, /modify_existing\[0\]\.br: /],
    ['loops', { loops: LOOPS }, /modify_existing\[0\]\.loops: unknown field/],
    [
      'loops instead of mutation',
      { loops: LOOPS, mutation: undefined },
      /modify_existing\[0\]\.(loops|mutation): /,
    ],
    [
      'reason tighten_only',
      { reason: 'tighten_only' },
      /modify_existing\[0\]\.reason: must be "rule_change"/,
    ],
  ];
  for (const [name, extra, want] of cases) {
    const head = modBranch(
      `rw-rec-${name.replace(/ /g, '-')}`,
      modSource(MOD_NEW),
      modEvidence([rwRecord(extra)]),
    );
    const report = modCheck(head, trusted);
    expect(report.ok, name).toBe(false);
    expect(report.problems.join('\n'), name).toMatch(want);
  }
  // loops on a rule_change record is refused even next to a good mutation and br (the only fault).
  const loops = modBranch(
    'rw-loops-only',
    modSource(MOD_NEW),
    modEvidence([rwRecord({ loops: LOOPS })]),
  );
  expect(modCheck(loops, trusted).problems).toEqual([
    expect.stringMatching(
      /^ops\/evidence\/B2-09v\.json: modify_existing\[0\]\.loops: unknown field/,
    ),
  ]);
});

it('[CT-06zzzzw] tighten_only and flake_fix records may not carry br (unknown field)', () => {
  const tight = modBranch(
    'rw-tight-br',
    modSource(MOD_NEW),
    modEvidence([modRecord({ br: ['BR-PAY-09'] })]),
  );
  const t = modCheck(tight, modTrusted('trusted-modify', 'tighten_only'));
  expect(t.ok).toBe(false);
  expect(t.problems.join('\n')).toMatch(/modify_existing\[0\]\.br: unknown field/);
  const flake = modBranch(
    'rw-flake-br',
    modSource(MOD_NEW),
    modEvidence([
      Object.fromEntries(
        Object.entries(
          modRecord({ reason: 'flake_fix', mutation: undefined, loops: LOOPS, br: ['BR-PAY-09'] }),
        ).filter(([, v]) => v !== undefined),
      ),
    ]),
  );
  const f = modCheck(flake, modTrusted('trusted-modify-flake', 'flake_fix'));
  expect(f.ok).toBe(false);
  expect(f.problems.join('\n')).toMatch(/modify_existing\[0\]\.br: unknown field/);
});

// CT-06zzzzzzzt (D10-3873 / D10-3874): a rule_change record may carry removal_check instead of
// mutation, for a block that only removes whole statements (tools/guard/lib/removal-only.ts):
// the head block below drops the base block's only statement and adds `void waitFor;` (left out
// by the judgement); the record's note is required.
const RM_NEW = modTest(MOD_TEST, 'void waitFor;');
const REMOVAL_CHECK = {
  control: 'the block put back to the merge base, the implementation kept at the head',
  run: 'tests/39',
  tree: 'b'.repeat(40),
  result: 'red',
};
const rmRecord = (extra: Evidence = {}): Evidence =>
  rwRecord({
    after: RM_NEW,
    mutation: undefined,
    removal_check: REMOVAL_CHECK,
    note: 'the wait is no longer part of the rule; the merge-base block is red on the head',
    ...extra,
  });

it('[AC-CT-06zzzzzzzt-UNIT#14] a rule_change record with a removal_check on a block that only removes passes; both records, neither, a bad field or no note is refused', () => {
  const trusted = rwTrusted('trusted-removal-check');
  const head = modBranch('rm-good', modSource(RM_NEW), modEvidence([rmRecord()]));
  const ok = modCheck(head, trusted);
  expect(ok.problems).toEqual([]);
  expect(ok).toMatchObject({ ok: true, risk: 'RV2', task: 'B2-09v', approval_wanted: true });
  const cases: [string, Evidence, RegExp][] = [
    ['both', { mutation: REVERSE }, /modify_existing\[0\]: [^\n]*both are given/],
    [
      'neither',
      { removal_check: undefined },
      /modify_existing\[0\]\.mutation: [^\n]*removal_check[^\n]*neither is given/,
    ],
    [
      'result killed',
      { removal_check: { ...REMOVAL_CHECK, result: 'killed' } },
      /modify_existing\[0\]\.removal_check\.result: /,
    ],
    [
      'run without its kind',
      { removal_check: { ...REMOVAL_CHECK, run: '39' } },
      /modify_existing\[0\]\.removal_check\.run: /,
    ],
    [
      'run of no kind of the test machine',
      { removal_check: { ...REMOVAL_CHECK, run: 'logs/39' } },
      /modify_existing\[0\]\.removal_check\.run: /,
    ],
    [
      'tree in upper case',
      { removal_check: { ...REMOVAL_CHECK, tree: 'B'.repeat(40) } },
      /modify_existing\[0\]\.removal_check\.tree: /,
    ],
    [
      'blank control',
      { removal_check: { ...REMOVAL_CHECK, control: ' ' } },
      /modify_existing\[0\]\.removal_check\.control: /,
    ],
    [
      'extra field',
      { removal_check: { ...REMOVAL_CHECK, mutant: 'x' } },
      /modify_existing\[0\]\.removal_check\.mutant: unknown field/,
    ],
    [
      'not an object',
      { removal_check: 'red' },
      /modify_existing\[0\]\.removal_check: must be an object/,
    ],
    ['no note', { note: undefined }, /modify_existing\[0\]\.note: /],
    ['blank note', { note: ' ' }, /modify_existing\[0\]\.note: /],
  ];
  for (const [name, extra, want] of cases) {
    const branch = modBranch(
      `rm-rec-${name.replace(/ /g, '-')}`,
      modSource(RM_NEW),
      modEvidence([rmRecord(extra)]),
    );
    const report = modCheck(branch, trusted);
    expect(report.ok, name).toBe(false);
    expect(report.problems.join('\n'), name).toMatch(want);
  }
});

it('[AC-CT-06zzzzzzzt-UNIT#15] removal_check on a block that adds a statement is refused naming it; mutation stays the way for such a block', () => {
  const trusted = rwTrusted('trusted-removal-check-adds');
  const head = modBranch(
    'rm-adds',
    modSource(MOD_NEW),
    modEvidence([rmRecord({ after: MOD_NEW })]),
  );
  const report = modCheck(head, trusted);
  expect(report.ok).toBe(false);
  expect(report.problems.join('\n')).toMatch(
    /modify_existing\[0\]\.removal_check: the block does not only remove whole statements \(such a block needs mutation killed\): [^\n]*: f \. send = \( \) => expect \. fail \( 'sent' \) ;/,
  );
  const mutated = modBranch('rm-adds-mutation', modSource(MOD_NEW), modEvidence([rwRecord()]));
  expect(modCheck(mutated, trusted).problems).toEqual([]);
});

it('[AC-CT-06zzzzzzzt-UNIT#16] a tighten_only record may not carry removal_check', () => {
  const head = modBranch(
    'rm-tighten',
    modSource(MOD_NEW),
    modEvidence([modRecord({ removal_check: REMOVAL_CHECK })]),
  );
  const report = modCheck(head, modTrusted('trusted-modify', 'tighten_only'));
  expect(report.ok).toBe(false);
  expect(report.problems.join('\n')).toMatch(
    /modify_existing\[0\]\.removal_check: unknown field for a tighten_only record: removal_check is only allowed on a rule_change record/,
  );
});

// CT-06zzzzzb (D10-1356 ②): a trusted ledger whose rule_change br names an id outside its refs is
// refused by parseTaskFile, so evidence-check cannot read it: as for any unreadable trusted ledger
// (readLedger) no modify_existing applies, the change of the frozen test is refused and the
// record has no ledger entry.
it('[CT-06zzzzzb] a trusted ledger whose rule_change br is not in its refs cannot be read: the declared change does not apply', () => {
  const trusted = rwTrusted('trusted-rule-change-br-outside');
  const outside = rwLedger()
    .replace('refs: [BR-PAY-09, BR-PAY-11a]\n', 'refs: [BR-PAY-09]\n')
    .replace('  BR-PAY-11a: 123456789abc\n', '');
  expect(outside).toContain('refs: [BR-PAY-09]\nrefs_hash:\n  BR-PAY-09: 0123456789ab\ndeps:');
  expect(outside).toContain('    br: [BR-PAY-09, BR-PAY-11a]\n');
  write(trusted, { 'ops/tasks/B2-09v.yaml': outside });
  const head = modBranch('rw-br-outside', modSource(MOD_NEW), modEvidence([rwRecord()]));
  const report = modCheck(head, trusted);
  expect(report.ok).toBe(false);
  expect(report.approval_wanted).toBe(false);
  const text = report.problems.join('\n');
  expect(text).toContain(
    `spec_commit: rule tests changed after the rule-test commit: ${MOD_FILE} (M)`,
  );
  expect(text).not.toContain('[declared in modify_existing');
  expect(text).toContain(
    'modify_existing: the task ledger declares no modify_existing: a record without a ledger entry is refused',
  );
  // The positive control: the same head with the ledger's refs naming both ids passes.
  const good = rwTrusted('trusted-rule-change-br-inside');
  expect(modCheck(head, good).problems).toEqual([]);
});

// CT-06zzzzzb (D10-1356 ③): a rule_change record's before / after are held to the blocks at the
// merge base and the head character for character, as for the other reasons.
it('[CT-06zzzzzb] a rule_change record whose before or after differs from the actual block is refused', () => {
  const trusted = rwTrusted('trusted-rule-change');
  const cases: [string, Evidence, RegExp][] = [
    [
      'before is the head block',
      { before: MOD_NEW },
      /modify_existing\[0\]\.before: must be the block's text at the merge base/,
    ],
    [
      'before with a trailing space',
      { before: `${MOD_OLD} ` },
      /modify_existing\[0\]\.before: must be the block's text at the merge base/,
    ],
    [
      'after is the base block',
      { after: MOD_OLD },
      /modify_existing\[0\]\.after: must be the block's text at the head/,
    ],
    [
      'after with a trailing space',
      { after: `${MOD_NEW} ` },
      /modify_existing\[0\]\.after: must be the block's text at the head/,
    ],
    [
      'before and after swapped',
      { before: MOD_NEW, after: MOD_OLD },
      /modify_existing\[0\]\.(before|after): must be the block's text at the (merge base|head)/,
    ],
  ];
  for (const [name, extra, want] of cases) {
    const head = modBranch(
      `rw-ba-${name.replace(/ /g, '-')}`,
      modSource(MOD_NEW),
      modEvidence([rwRecord(extra)]),
    );
    const report = modCheck(head, trusted);
    expect(report.ok, name).toBe(false);
    expect(report.problems.join('\n'), name).toMatch(want);
  }
  // The only fault of a record whose after is off by one space: the after text.
  const off = modBranch(
    'rw-ba-only',
    modSource(MOD_NEW),
    modEvidence([rwRecord({ after: `${MOD_NEW} ` })]),
  );
  expect(modCheck(off, trusted).problems).toEqual([
    expect.stringMatching(
      /^ops\/evidence\/B2-09v\.json: modify_existing\[0\]\.after: must be the block's text at the head/,
    ),
  ]);
});

// CT-06zzzzzh (D10-1580 ②c, D10-1597): a frozen test that pins an overturned orchestrator ruling
// is declared with reason ruling_correction (overturned, ruling, basis; no br). Its record needs
// what a rule_change record needs (before / after character for character, the reverse check in
// `mutation`) and overturned and basis exactly as the ledger's; br and loops are refused. The file
// here is no money or attribution test (test/spec/db/events), which parseTaskFile would refuse.
const RC_FILE = 'test/spec/db/events/storage.int.test.ts';
const RC_BASIS = '规划/02 §12.3';
let rcRepo = '';
let rcBase = '';
const rcLedger = (file: string = RC_FILE): string =>
  modLedger('tighten_only')
    .split(MOD_FILE)
    .join(file)
    .replace(
      '    reason: tighten_only\n',
      `    reason: ruling_correction\n    overturned: D10-1488\n    basis: '${RC_BASIS}'\n`,
    )
    .replace('    ruling: D10-701\n', '    ruling: D10-1519\n');
const rcTrusted = (name: string, ledger: string = rcLedger()): string => {
  const dir = modTrusted(name, 'tighten_only');
  write(dir, { 'ops/tasks/B2-09v.yaml': ledger });
  return dir;
};
/** The fixture repository of these tests: RC_FILE at the base holds MOD_OLD (once). */
function rcInit(): void {
  if (rcRepo !== '') return;
  rcRepo = join(SCRATCH, 'ruling-correction-repo');
  mkdirSync(rcRepo, { recursive: true });
  git(rcRepo, ['init', '-q', '-b', 'main']);
  write(rcRepo, { SPEC_REF: `${SPEC_REF}\n`, [RC_FILE]: modSource(MOD_OLD) });
  git(rcRepo, ['add', '-A']);
  git(rcRepo, ['commit', '-q', '-m', 'base']);
  rcBase = git(rcRepo, ['rev-parse', 'HEAD']);
}
/** A task branch of rcRepo whose RC_FILE is `content`, plus its evidence; the head. */
function rcBranch(name: string, content: string, records: unknown[]): string {
  rcInit();
  git(rcRepo, ['checkout', '-q', '-B', name, rcBase]);
  write(rcRepo, { [RC_FILE]: content });
  git(rcRepo, ['add', '-A']);
  git(rcRepo, ['commit', '-q', '--allow-empty', '-m', `test: ${name}`]);
  const tree = git(rcRepo, ['rev-parse', 'HEAD:test/spec']);
  const doc = { ...modEvidence(records)(tree), spec_commit: rcBase };
  write(rcRepo, { 'ops/evidence/B2-09v.json': `${JSON.stringify(doc, null, 2)}\n` });
  git(rcRepo, ['add', '-A']);
  git(rcRepo, ['commit', '-q', '-m', 'evidence']);
  return git(rcRepo, ['rev-parse', 'HEAD']);
}
const rcCheck = (head: string, trusted: string) =>
  checkEvidence({
    prDir: rcRepo,
    base: rcBase,
    head,
    headRef: 'task/B2-09v',
    trusted,
  });
const rcRecord = (extra: Evidence = {}): Evidence =>
  Object.fromEntries(
    Object.entries(
      modRecord({
        file: RC_FILE,
        reason: 'ruling_correction',
        overturned: 'D10-1488',
        basis: RC_BASIS,
        mutation: REVERSE,
        ...extra,
      }),
    ).filter(([, v]) => v !== undefined),
  );

it('[CT-06zzzzzh] MONEY_PATHS is still exported by evidence-check: the one list of tools/lib/task-file.ts', () => {
  expect(MONEY_PATHS).toBe(TASK_FILE_MONEY_PATHS);
  expect(MONEY_PATHS).toContain('db/migrations/**');
  expect(MONEY_PATHS).toContain('packages/money/src/**');
});

it('[CT-06zzzzzh] a ruling_correction record with mutation and the ledger overturned and basis passes after spec_commit', () => {
  const trusted = rcTrusted('trusted-ruling-correction');
  const ledger = readFileSync(join(trusted, 'ops/tasks/B2-09v.yaml'), 'utf8');
  expect(ledger).toContain(
    `    reason: ruling_correction\n    overturned: D10-1488\n    basis: '${RC_BASIS}'\n    ruling: D10-1519\n`,
  );
  const head = rcBranch('rc-good', modSource(MOD_NEW), [rcRecord()]);
  const ok = rcCheck(head, trusted);
  expect(ok.problems).toEqual([]);
  expect(ok).toMatchObject({ ok: true, risk: 'RV2', task: 'B2-09v', approval_wanted: true });
  const noted = rcBranch('rc-good-note', modSource(MOD_NEW), [
    rcRecord({ note: 'the later ruling put back to the old one: the test turns red' }),
  ]);
  expect(rcCheck(noted, trusted).problems).toEqual([]);
});

it('[CT-06zzzzzh] a ruling_correction record is refused without a killed mutant, with overturned or basis missing or not the ledger, with br or loops, under another reason, or with before / after off', () => {
  const trusted = rcTrusted('trusted-ruling-correction');
  const cases: [string, Evidence, RegExp][] = [
    [
      'no mutation',
      { mutation: undefined },
      /modify_existing\[0\]\.mutation: a ruling_correction record/,
    ],
    ['empty mutation', { mutation: [] }, /modify_existing\[0\]\.mutation: /],
    [
      'survived',
      { mutation: [{ mutant: 'old ruling', result: 'survived' }] },
      /modify_existing\[0\]\.mutation: /,
    ],
    [
      'no overturned',
      { overturned: undefined },
      /modify_existing\[0\]\.overturned: must be "D10-1488"/,
    ],
    ['overturned other', { overturned: 'D10-1487' }, /modify_existing\[0\]\.overturned: /],
    ['overturned is ruling', { overturned: 'D10-1519' }, /modify_existing\[0\]\.overturned: /],
    ['no basis', { basis: undefined }, /modify_existing\[0\]\.basis: must be "规划\/02 §12\.3"/],
    ['basis other', { basis: '规划/02 §12.4' }, /modify_existing\[0\]\.basis: /],
    ['basis with a space', { basis: `${RC_BASIS} ` }, /modify_existing\[0\]\.basis: /],
    ['br', { br: ['BR-FUND-16'] }, /modify_existing\[0\]\.br: unknown field/],
    ['loops', { loops: LOOPS }, /modify_existing\[0\]\.loops: unknown field/],
    [
      'reason rule_change',
      { reason: 'rule_change' },
      /modify_existing\[0\]\.reason: must be "ruling_correction"/,
    ],
    [
      'before is the head block',
      { before: MOD_NEW },
      /modify_existing\[0\]\.before: must be the block's text at the merge base/,
    ],
    [
      'after with a trailing space',
      { after: `${MOD_NEW} ` },
      /modify_existing\[0\]\.after: must be the block's text at the head/,
    ],
  ];
  for (const [name, extra, want] of cases) {
    const head = rcBranch(`rc-rec-${name.replace(/ /g, '-')}`, modSource(MOD_NEW), [
      rcRecord(extra),
    ]);
    const report = rcCheck(head, trusted);
    expect(report.ok, name).toBe(false);
    expect(report.problems.join('\n'), name).toMatch(want);
  }
  // The only fault of a record whose basis is off: the basis.
  const off = rcBranch('rc-basis-only', modSource(MOD_NEW), [rcRecord({ basis: '规划/04 §3' })]);
  expect(rcCheck(off, trusted).problems).toEqual([
    expect.stringMatching(/^ops\/evidence\/B2-09v\.json: modify_existing\[0\]\.basis: must be /),
  ]);
});

it('[CT-06zzzzzh] tighten_only and rule_change records may not carry overturned or basis (unknown field)', () => {
  for (const key of ['overturned', 'basis'] as const) {
    const value = key === 'overturned' ? 'D10-1488' : RC_BASIS;
    const tight = modBranch(
      `rc-tight-${key}`,
      modSource(MOD_NEW),
      modEvidence([modRecord({ [key]: value })]),
    );
    const t = modCheck(tight, modTrusted('trusted-modify', 'tighten_only'));
    expect(t.ok, key).toBe(false);
    expect(t.problems.join('\n'), key).toContain(`modify_existing[0].${key}: unknown field`);
    const rw = modBranch(
      `rc-rw-${key}`,
      modSource(MOD_NEW),
      modEvidence([rwRecord({ [key]: value })]),
    );
    const r = modCheck(rw, rwTrusted('trusted-rule-change'));
    expect(r.ok, key).toBe(false);
    expect(r.problems.join('\n'), key).toContain(`modify_existing[0].${key}: unknown field`);
  }
});

it('[CT-06zzzzzh] a trusted ledger whose ruling_correction entry names a money or attribution test cannot be read: the declared change does not apply', () => {
  // MOD_FILE is test/spec/payout/…: a ruling_correction on it is refused by parseTaskFile.
  const trusted = rcTrusted('trusted-ruling-correction-money', rcLedger(MOD_FILE));
  const head = modBranch(
    'rc-money',
    modSource(MOD_NEW),
    modEvidence([rcRecord({ file: MOD_FILE })]),
  );
  const report = modCheck(head, trusted);
  expect(report.ok).toBe(false);
  expect(report.approval_wanted).toBe(false);
  const text = report.problems.join('\n');
  expect(text).toContain(
    `spec_commit: rule tests changed after the rule-test commit: ${MOD_FILE} (M)`,
  );
  expect(text).not.toContain('[declared in modify_existing');
  expect(text).toContain(
    'modify_existing: the task ledger declares no modify_existing: a record without a ledger entry is refused',
  );
});

// CT-06zzzzzi (D10-1662): a file-level support entry (scope: support) of a frozen rule-test file:
// its code outside the blocks may change after spec_commit, with the file's record;
// an assertion line there, or a block changed without its own entry, is refused. On the
// CT-06zzzg fixture repository (modRepo, built by the first [CT-06zzzg] case above).
// Round 3 (D10-1689 whitelist A): a new const, tokens only inserted (no arrow, no default value).
const SUP_HELPER_NEW = "const amount = { n: 1, summary: 'withdraw:1' };";
const supLedger = (): string =>
  modLedger(null)
    .replace('refs: []\nrefs_hash: {}', 'refs: [BR-PAY-01]\nrefs_hash:\n  BR-PAY-01: 0123456789ab')
    .replace(
      'status: todo\n',
      [
        'status: todo',
        'modify_existing:',
        `  - file: ${MOD_FILE}`,
        '    scope: support',
        '    reason: rule_change',
        '    br: [BR-PAY-01]',
        '    ruling: D10-1662',
        "    note: 'the helper takes the summary; no assertion changes'",
        '',
      ].join('\n'),
    );
const supTrusted = (name: string): string => {
  const dir = modTrusted(name, null);
  write(dir, { 'ops/tasks/B2-09v.yaml': supLedger() });
  return dir;
};
const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const supRecord = (head: string, extra: Evidence = {}): Evidence => ({
  file: MOD_FILE,
  scope: 'support',
  reason: 'rule_change',
  before_sha256: sha(modSource(MOD_OLD)),
  after_sha256: sha(head),
  reverse_red: [`${MOD_FILE} > ${MOD_TEST}`],
  br: ['BR-PAY-01'],
  ...extra,
});

it('[CT-06zzzzzi] evidence-check: a support entry lets tokens inserted outside the blocks through; an inserted assertion, a removed assertion line or an undeclared changed block is refused; an unchanged file is redundant', () => {
  const trusted = supTrusted('trusted-support');
  expect(supLedger()).toContain('scope: support');
  const good = modSource(MOD_OLD, { extra: SUP_HELPER_NEW });
  const head = modBranch('sup-good', good, modEvidence([supRecord(good)]));
  const ok = modCheck(head, trusted);
  expect(ok.problems).toEqual([]);
  expect(ok.approval_wanted).toBe(true);
  // An added line outside the blocks with an assertion: named with its head line (line 2).
  const asserting = modSource(MOD_OLD, {
    extra: 'const check = (v: number) => expect(v).toBe(1);',
  });
  const a = modBranch('sup-assert', asserting, modEvidence([supRecord(asserting)]));
  const refused = modCheck(a, trusted).problems.join('\n');
  expect(refused).toContain(
    `${MOD_FILE} (M) [declared in modify_existing (scope: support), but outside the test blocks a support file may only gain tokens`,
  );
  expect(refused).toContain('head line 2: an arrow function `=>` inserted');
  expect(refused).toContain('head line 2: an assertion call inserted (`expect`)');
  // The import of expect removed outside the blocks: named with its base line and the assertion
  // wording.
  const unimported = modSource(MOD_OLD).replace(
    "import { expect, it } from 'vitest';",
    "import { it } from 'vitest';",
  );
  const u = modBranch('sup-unimport', unimported, modEvidence([supRecord(unimported)]));
  const ru = modCheck(u, trusted).problems.join('\n');
  expect(ru).toContain('an assertion line changed outside the test blocks');
  expect(ru).toContain("base line 1: `import { expect, it } from 'vitest';`");
  expect(ru).toContain('base line 1: `expect` removed or changed');
  // The declared-block change without a block entry: the support entry does not cover it.
  const block = modSource(MOD_NEW, { extra: SUP_HELPER_NEW });
  const b = modBranch('sup-block', block, modEvidence([supRecord(block)]));
  expect(modCheck(b, trusted).problems.join('\n')).toContain(
    `test block 2 ("${MOD_TEST}") is not declared and differs from the base`,
  );
  // The file unchanged at the head: the record says so and the entry is redundant.
  const same = modSource(MOD_OLD);
  const c = modBranch('sup-same', same, modEvidence([supRecord(same)]));
  expect(modCheck(c, trusted).problems.join('\n')).toContain(
    "modify_existing[0]: the file is the merge base's: the entry is redundant",
  );
  // A block record shape on a support entry: test / before / after / mutation are unknown fields.
  const d = modBranch('sup-shape', good, modEvidence([{ ...supRecord(good), test: MOD_TEST }]));
  expect(modCheck(d, trusted).problems.join('\n')).toContain(
    'modify_existing[0].test: unknown field for a support record (rule_change)',
  );
});

// CT-06zzzzzi / D10-1662 round 2 (review-claude-1 S1-1, S1-2): the rule-test author changes the
// support file in the rule-test commit (spec_commit after the merge base) and nothing changes it
// after: the file is judged from the merge base to the head on its record, so an assertion line
// (an assertion helper call too) or an undeclared changed block in that commit is refused; data
// changes there pass.
function supBranchVia(name: string, content: string): string {
  git(modRepo, ['checkout', '-q', '-B', name, modBase]);
  write(modRepo, { [MOD_FILE]: content });
  git(modRepo, ['add', '-A']);
  git(modRepo, ['commit', '-q', '-m', `test(spec): ${name}`]);
  const spec = git(modRepo, ['rev-parse', 'HEAD']);
  const tree = git(modRepo, ['rev-parse', 'HEAD:test/spec']);
  const doc = { ...modEvidence([supRecord(content)])(tree), spec_commit: spec };
  write(modRepo, { 'ops/evidence/B2-09v.json': `${JSON.stringify(doc, null, 2)}\n` });
  git(modRepo, ['add', '-A']);
  git(modRepo, ['commit', '-q', '-m', 'evidence']);
  return git(modRepo, ['rev-parse', 'HEAD']);
}

it('[CT-06zzzzzi] evidence-check round 2: a support file changed in the rule-test commit is judged from the merge base to the head (assertion lines, assertion helper calls, undeclared blocks)', () => {
  const trusted = supTrusted('trusted-support-r2');
  const where = `modify_existing[0]: ${MOD_FILE} (merge base → head): declared in modify_existing (scope: support), but`;
  // Data only, in the rule-test commit: passes.
  const good = modSource(MOD_OLD, { extra: SUP_HELPER_NEW });
  const g = supBranchVia('sup-r2-good', good);
  expect(modCheck(g, trusted).problems).toEqual([]);
  // An assertion line added in the rule-test commit: no class 1 hit after spec_commit, still refused.
  const asserting = modSource(MOD_OLD, {
    extra: 'const check = (v: number) => expect(v).toBe(1);',
  });
  const a = supBranchVia('sup-r2-assert', asserting);
  const ra = modCheck(a, trusted).problems.join('\n');
  expect(ra).not.toContain('rule tests changed after the rule-test commit');
  expect(ra).toContain(`${where} outside the test blocks a support file may only gain tokens`);
  expect(ra).toContain('head line 2: an assertion call inserted (`expect`)');
  // An assertion helper called (S1-2), in the rule-test commit.
  const helper = modSource(MOD_OLD, { extra: 'void helpers.expectAmount(1);' });
  const h = supBranchVia('sup-r2-helper', helper);
  expect(modCheck(h, trusted).problems.join('\n')).toContain(
    'head line 2: an assertion call inserted (`expectAmount`)',
  );
  // A block changed in the rule-test commit without its block entry.
  const block = modSource(MOD_NEW, { extra: SUP_HELPER_NEW });
  const b = supBranchVia('sup-r2-block', block);
  expect(modCheck(b, trusted).problems.join('\n')).toContain(
    `${where} test block 2 ("${MOD_TEST}") is not declared and differs from the base`,
  );
});

// CT-06zzzzzr (D10-2125 (B), money-codex r1 S2; B1-02zzzb's step-up-bound-phone/sms.int.test.ts):
// the merge path of evidence-check (the class 1 hit after spec_commit and the modify_existing
// records) reads an `.each` table imported from a same-directory kit from that side's kit, as
// red-check does; a table imported from another directory still cannot be expanded for certain.
it('[CT-06zzzzzr] checkEvidence: rows of it.each(ACTIONS) with ACTIONS from a same-directory kit, every row declared and only the callback changed, pass; a kit in another directory is refused as before', () => {
  const DIR = 'test/spec/identity/step-up';
  const FILE = `${DIR}/sms.int.test.ts`;
  const KIT = "export const ACTIONS = ['bind', 'unbind'] as const;\n";
  const block = (body: string): string =>
    [
      'it.each(ACTIONS)(',
      "  '[AC-K#4] %s：短信校验',",
      '  async (action) => {',
      `    ${body}`,
      '  },',
      ');',
    ].join('\n');
  const OLD = 'expect(action).toBeTruthy();';
  const NEW = 'expect(await verify(action)).toBe(true);';
  const source = (body: string, from: string): string =>
    [
      "import { expect, it } from 'vitest';",
      `import { ACTIONS } from '${from}';`,
      "it('[AC-K#3] plain', () => {",
      '  expect(1).toBe(1);',
      '});',
      block(body),
      '',
    ].join('\n');
  const TESTS = ['[AC-K#4] bind：短信校验', '[AC-K#4] unbind：短信校验'];
  const ROWS = ["'bind'", "'unbind'"];
  const record = (i: number): Evidence => {
    const tag = `\n// .each row ${i + 1} of 2: ${ROWS[i] as string}`;
    return {
      file: FILE,
      test: TESTS[i],
      reason: 'tighten_only',
      before: `${block(OLD)}${tag}`,
      after: `${block(NEW)}${tag}`,
      mutation: [{ mutant: 'verify skipped', result: 'killed' }],
    };
  };
  const repo = join(SCRATCH, 'kit-each-repo');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  write(repo, {
    SPEC_REF: `${SPEC_REF}\n`,
    [`${DIR}/kit.ts`]: KIT,
    'test/spec/identity/shared/kit.ts': KIT,
    [FILE]: source(OLD, './kit.ts'),
  });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'base']);
  const base = git(repo, ['rev-parse', 'HEAD']);
  const trusted = join(SCRATCH, 'trusted-kit-each');
  for (const f of ['tools/guard/protected-paths.json', 'ops/risk-map.yaml']) {
    write(trusted, { [f]: readFileSync(join(REPO, f), 'utf8') });
  }
  write(trusted, {
    'tools/guard/legacy-tasks.json': JSON.stringify({ baseline: 'fixture', tasks: [] }),
    'ops/tasks/B1-02k.yaml': [
      'id: B1-02k',
      'repo: rebate-platform',
      'title: verify inside the frozen .each block',
      'type: test-change',
      'refs: []',
      'refs_hash: {}',
      'deps: []',
      'paths:',
      `  - '${FILE}'`,
      'impl: claude',
      'tester: none',
      'accept:',
      "  - 'pnpm verify'",
      'status: todo',
      'modify_existing:',
      ...TESTS.flatMap((t) => [
        `  - file: '${FILE}'`,
        `    test: '${t}'`,
        '    reason: tighten_only',
        '    ruling: D10-2125',
        "    note: 'the verification is called inside the block only'",
      ]),
      '',
    ].join('\n'),
  });
  const branch = (name: string, baseContent: string | null, headContent: string): string => {
    let from = base;
    if (baseContent !== null) {
      // The base side of the comparison (the merge base) holds `baseContent` instead.
      git(repo, ['checkout', '-q', '-B', `${name}-base`, base]);
      write(repo, { [FILE]: baseContent });
      git(repo, ['add', '-A']);
      git(repo, ['commit', '-q', '-m', `${name} base`]);
      from = git(repo, ['rev-parse', 'HEAD']);
    }
    git(repo, ['checkout', '-q', '-B', name, from]);
    write(repo, { [FILE]: headContent });
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', name]);
    const tree = git(repo, ['rev-parse', 'HEAD:test/spec']);
    const doc = {
      task: 'B1-02k',
      spec_ref: SPEC_REF,
      spec_commit: from,
      runs: [],
      reviews: [
        {
          reviewer: 'codex',
          engine: 'codex',
          model: 'gpt-6.3-astra',
          verdict: 'pass',
          open_s0_s1: 0,
          checklist_complete: true,
        },
      ],
      trees: { 'test/spec': tree },
      longrun: { runs: 1000000, seed: 1, passed: true, tree },
      modify_existing: [record(0), record(1)],
    };
    write(repo, { 'ops/evidence/B1-02k.json': `${JSON.stringify(doc, null, 2)}\n` });
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'evidence']);
    return git(repo, ['rev-parse', 'HEAD']);
  };
  const check = (mergeBase: string, head: string) =>
    checkEvidence({
      prDir: repo,
      base: mergeBase,
      head,
      headRef: 'task/B1-02k',
      trusted,
    });
  // The same-directory kit: both rows expanded from it on both sides; the change passes.
  const good = branch('kit-good', null, source(NEW, './kit.ts'));
  expect(check(base, good).problems).toEqual([]);
  // A kit in another directory (one level up): not read, so the rows cannot be expanded for
  // certain and the class 1 change and the records are refused as before.
  const otherBase = source(OLD, '../shared/kit.ts');
  const other = branch('kit-other', otherBase, source(NEW, '../shared/kit.ts'));
  const mb = git(repo, ['rev-parse', `${other}~2`]);
  const text = check(mb, other).problems.join('\n');
  expect(text).toContain(`spec_commit: rule tests changed after the rule-test commit: ${FILE} (M)`);
  expect(text).toContain('cannot be expanded for certain');
});

// CT-06zzzzzv (D10-2152 / D10-2163): the risk-state shape (B1-02zzzc's http.int.test.ts
// [AC-B1-03h#17]: 6 rows, `path: SEARCH`, a randomUUID() path, the step-up row withdraw →
// phone_change, the title holding `${JSON.stringify(route.body)}`) as the file's only change.
const FO_FILE = 'test/spec/risk/fo/http.int.test.ts';
const FO_NEW_FILE = 'test/spec/risk/fo/phone.int.test.ts';
const FO_ROWS = [
  "{ method: 'GET', path: SEARCH, body: undefined }",
  "{ method: 'GET', path: '/v1/orders', body: {} }",
  "{ method: 'POST', path: '/v1/consents', body: { type: 'privacy', accepted: false } }",
  "{ method: 'POST', path: `/v1/links/${randomUUID()}/open`, body: {} }",
  "{ method: 'POST', path: '/v1/auth/step-up', body: { action: 'withdraw', code: '123456' } }",
  "{ method: 'DELETE', path: '/v1/me/sessions', body: {} }",
];
const foFile = (rows: readonly string[]): string =>
  [
    "import { randomUUID } from 'node:crypto';",
    "import { expect, it } from 'vitest';",
    "import { SEARCH, send } from './kit.ts';",
    '',
    'for (const route of [',
    ...rows.map((r) => `  ${r},`),
    ']) {',
    '  it(`[AC-B1-03h#17] banned ${route.method} ${route.path} ${JSON.stringify(route.body)} 10006`, async () => {',
    '    expect(await send(route.method, route.path, route.body)).toBe(10006);',
    '  });',
    '}',
    '',
  ].join('\n');
const foStep = (action: string): string =>
  `[AC-B1-03h#17] banned POST /v1/auth/step-up ${JSON.stringify({ action, code: '123456' })} 10006`;

it('[CT-06zzzzzv] expectedRedFiles: the risk-state step-up row declared by its full name after the change is the file’s only change — the file is left out as red-check leaves it out; declared by the base name both keep it', () => {
  const head = foFile(FO_ROWS.map((r) => r.replace("'withdraw'", "'phone_change'")));
  const read = {
    base: (p: string) => (p === FO_FILE ? foFile(FO_ROWS) : null),
    head: (p: string) =>
      p === FO_FILE ? head : p === FO_NEW_FILE ? "import { it } from 'vitest';\n" : null,
  };
  const ledger = { renames: [], expected_values: [], red_exempt_outside: [], red_exempt: [] };
  const entry = (test: string) => ({
    file: FO_FILE,
    test,
    reason: 'rule_change' as const,
    ruling: 'D10-2152',
    note: 'the step-up row now asks for phone_change instead of withdraw',
    br: ['BR-ID-31'],
  });
  const files = [FO_FILE, FO_NEW_FILE];
  const byHead = [entry(foStep('phone_change'))];
  expect(expectedRedFiles(files, read, ledger, byHead)).toEqual([FO_NEW_FILE]);
  expect(ruleTestsLeftOut(files, read, { ...ledger, modify_existing: byHead }).expected).toEqual([
    FO_NEW_FILE,
  ]);
  const byBase = [entry(foStep('withdraw'))];
  expect(expectedRedFiles(files, read, ledger, byBase)).toEqual(files);
  expect(ruleTestsLeftOut(files, read, { ...ledger, modify_existing: byBase }).expected).toEqual(
    files,
  );
});

// CT-06zzzzzz (D10-2341): the early shape check, merge-base(base, spec) → spec against the ledger
// at spec; no evidence file. (The rule tests of test/spec/ci/evidence-check-early
// cover the CLI; these the cases next to them.)
const EARLY_FROZEN = 'test/spec/identity/early/frozen.test.ts';
const earlyLedger = (modifyExisting = ''): string =>
  [
    'id: X1-07',
    'repo: rebate-platform',
    'title: early shape fixture',
    'type: guard-change',
    'refs: []',
    'refs_hash: {}',
    'deps: []',
    'paths:',
    "  - 'tools/ci/evidence-check.ts'",
    'test_paths:',
    "  - 'test/spec/ci/early/**'",
    'impl: claude',
    'tester: codex',
    'accept:',
    "  - 'pnpm verify'",
    'status: todo',
    ...(modifyExisting === '' ? [] : ['modify_existing:', modifyExisting]),
    '',
  ].join('\n');
const EARLY_SUPPORT = [
  `  - file: '${EARLY_FROZEN}'`,
  '    scope: support',
  '    reason: tighten_only',
  '    ruling: D10-2341',
  '    note: shared setup only',
].join('\n');

/** A fixture repository: EARLY_FROZEN on main, then a task branch commit with `files`. */
function earlyRepo(name: string, files: Record<string, string>, rename?: [string, string]) {
  const dir = join(SCRATCH, `early-${name}`);
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  write(dir, { [EARLY_FROZEN]: "import { it } from 'vitest';\nit('[AC-X1-07#1] t', () => {});\n" });
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  const mainSha = git(dir, ['rev-parse', 'HEAD']);
  git(dir, ['checkout', '-q', '-b', 'task/X1-07']);
  if (rename !== undefined) {
    mkdirSync(dirname(join(dir, rename[1])), { recursive: true });
    git(dir, ['mv', rename[0], rename[1]]);
  }
  write(dir, files);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'rule tests']);
  return { dir, mainSha, spec: git(dir, ['rev-parse', 'HEAD']) };
}

it('[CT-06zzzzzz] checkEarly reports a frozen file renamed out of the class 1 paths by its original path, even when the ledger declares it', () => {
  const moved = 'notes/frozen.test.ts';
  const { dir, mainSha, spec } = earlyRepo(
    'rename-out',
    { 'ops/tasks/X1-07.yaml': earlyLedger(EARLY_SUPPORT) },
    [EARLY_FROZEN, moved],
  );
  const report = checkEarly({ prDir: dir, task: 'X1-07', base: 'main', spec, trusted: REPO });
  expect(report).toMatchObject({ task: 'X1-07', base: mainSha, spec });
  expect(report.problems).toHaveLength(1);
  expect(report.problems[0]).toContain(EARLY_FROZEN);
  expect(report.problems[0]).toContain(`renamed to ${moved}`);
  expect(report.problems[0]).toMatch(/removed or renamed/u);
});

it('[CT-06zzzzzz] checkEarly passes an untouched declared file with a note, and ignores an evidence file', () => {
  const { dir, spec } = earlyRepo('declared-unchanged', {
    'ops/tasks/X1-07.yaml': earlyLedger(EARLY_SUPPORT),
    'ops/evidence/X1-07.json': 'not json\n',
    'test/spec/ci/early/new.test.ts':
      "import { it } from 'vitest';\nit('[AC-X1-07#2] n', () => {});\n",
  });
  const report = checkEarly({ prDir: dir, task: 'X1-07', base: 'main', spec, trusted: REPO });
  expect(report.problems).toEqual([]);
  expect(report.notes).toHaveLength(2);
  expect(report.notes.find((n) => n.startsWith(EARLY_FROZEN))).toMatch(/unchanged/u);
});

it("[CT-06zzzzzz] checkEarly refuses (throws, exit 2) a ledger at spec that is another task's or missing, and an unresolvable spec", () => {
  const { dir, spec } = earlyRepo('ledger', {
    'ops/tasks/X1-07.yaml': earlyLedger().replace('id: X1-07', 'id: X1-08'),
  });
  const run = (task: string, at: string) => () =>
    checkEarly({ prDir: dir, task, base: 'main', spec: at, trusted: REPO });
  expect(run('X1-07', spec)).toThrow(/invalid task file|ledger of X1-08/u);
  expect(run('X1-09', spec)).toThrow(/cannot read ops\/tasks\/X1-09\.yaml/u);
  expect(run('X1-07', 'f'.repeat(40))).toThrow(/is not a commit/u);
});

it('[CT-06zzzzzz] checkEarly judges a rename by its original path: a unit test moved into test/spec from apps/ is an addition (exit 0)', () => {
  const unit = 'apps/api/src/modules/identity/early.test.ts';
  const target = 'test/spec/identity/early/moved.test.ts';
  const dir = join(SCRATCH, 'early-rename-in');
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  write(dir, { [unit]: "import { it } from 'vitest';\nit('[AC-X1-07#3] u', () => {});\n" });
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  git(dir, ['checkout', '-q', '-b', 'task/X1-07']);
  mkdirSync(dirname(join(dir, target)), { recursive: true });
  git(dir, ['mv', unit, target]);
  write(dir, { 'ops/tasks/X1-07.yaml': earlyLedger() });
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'rule tests']);
  const spec = git(dir, ['rev-parse', 'HEAD']);
  // Git sees the move as a rename whose target is class 1 and whose source is not.
  expect(
    git(dir, ['diff', '--name-status', '-M', 'main', spec])
      .split('\n')
      .filter((l) => l.startsWith('R')),
  ).toHaveLength(1);
  const report = checkEarly({ prDir: dir, task: 'X1-07', base: 'main', spec, trusted: REPO });
  expect(report.problems).toEqual([]);
  const cli = spawnSync(
    'node',
    [
      join(REPO, 'tools/ci/evidence-check.ts'),
      '--early',
      '--pr',
      dir,
      '--task',
      'X1-07',
      '--base',
      'main',
      '--spec',
      spec,
      '--json',
    ],
    { encoding: 'utf8' },
  );
  expect(cli.status, cli.stderr).toBe(0);
  expect(JSON.parse(cli.stdout)).toMatchObject({ problems: [] });
});

// CT-06zzzzzzzc r2 (money-codex r1 S1-1 / S1-2): whole-block entries, an .each table the merge
// base cannot expand declared by its title template.
const WHOLE_TPL = '[AC-B2-09t#35] keeps $label';
const WHOLE_UNEXPANDABLE = "[...(['a', 'b'] as const).map((label) => ({ label }))]";
const wholeSource = (rows: string, value: number): string =>
  [
    "import { expect, it } from 'vitest';",
    `it.each(${rows})('${WHOLE_TPL}', ({ label }) => {`,
    `  expect(label.length).toBe(${value});`,
    '});',
    '',
  ].join('\n');

/** A repository: the merge base, then a rule-test commit and a head on top of it, as given. */
function wholeRepo(name: string, base: string, spec: string, head: string) {
  const dir = join(SCRATCH, `whole-${name}`);
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  write(dir, { SPEC_REF: `${SPEC_REF}\n`, [MOD_FILE]: base });
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  const mergeBase = git(dir, ['rev-parse', 'HEAD']);
  git(dir, ['checkout', '-q', '-b', 'task/B2-09v']);
  write(dir, { [MOD_FILE]: spec });
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'rule tests']);
  const specSha = git(dir, ['rev-parse', 'HEAD']);
  write(dir, { [MOD_FILE]: head });
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'impl']);
  const tree = git(dir, ['rev-parse', 'HEAD:test/spec']);
  write(dir, {
    'ops/evidence/B2-09v.json': `${JSON.stringify(
      { ...modEvidence([rwRecord({ test: WHOLE_TPL })])(tree), spec_commit: specSha },
      null,
      2,
    )}\n`,
  });
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'evidence']);
  return { dir, mergeBase, spec: specSha, head: git(dir, ['rev-parse', 'HEAD']) };
}

it('[CT-06zzzzzzzc] r2 S1-1: whether an entry is a whole block is ruled at the merge base: the rule-test commit making the table literal does not refuse a change inside the block after spec_commit', () => {
  const trusted = modTrusted('trusted-whole', 'tighten_only');
  write(trusted, {
    'ops/tasks/B2-09v.yaml': rwLedger().replace(`test: '${MOD_TEST}'`, `test: '${WHOLE_TPL}'`),
  });
  const literal = "[{ label: 'a' }, { label: 'b' }]";
  const r = wholeRepo(
    's1-1',
    wholeSource(WHOLE_UNEXPANDABLE, 1),
    wholeSource(literal, 1),
    wholeSource(literal, 2),
  );
  const report = checkEvidence({
    prDir: r.dir,
    base: r.mergeBase,
    head: r.head,
    headRef: 'task/B2-09v',
    trusted,
  });
  expect(report.problems.filter((p) => p.includes('spec_commit'))).toEqual([]);
  // The control: a change outside the block after spec_commit is still refused.
  const outside = wholeRepo(
    's1-1-outside',
    wholeSource(WHOLE_UNEXPANDABLE, 1),
    wholeSource(literal, 1),
    `${wholeSource(literal, 2)}const extra = 1;\n`,
  );
  const refused = checkEvidence({
    prDir: outside.dir,
    base: outside.mergeBase,
    head: outside.head,
    headRef: 'task/B2-09v',
    trusted,
  });
  expect(refused.problems.join('\n')).toMatch(
    /spec_commit: rule tests changed after the rule-test commit: .*changed outside the declared blocks/u,
  );
});

it('[CT-06zzzzzzzc] r2 S1-2: checkEarly refuses a whole-block entry that is not rule_change and names it (wholeBlockEntryProblem)', () => {
  const dir = join(SCRATCH, 'early-whole');
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  write(dir, { [EARLY_FROZEN]: wholeSource(WHOLE_UNEXPANDABLE, 1) });
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  git(dir, ['checkout', '-q', '-b', 'task/X1-07']);
  const entry = [
    `  - file: '${EARLY_FROZEN}'`,
    `    test: '${WHOLE_TPL}'`,
    '    reason: tighten_only',
    '    ruling: D10-2559',
    '    note: row a tightens, row b is unchanged by design',
  ].join('\n');
  write(dir, {
    [EARLY_FROZEN]: wholeSource(WHOLE_UNEXPANDABLE, 2),
    'ops/tasks/X1-07.yaml': earlyLedger(entry),
  });
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'rule tests']);
  const spec = git(dir, ['rev-parse', 'HEAD']);
  const report = checkEarly({ prDir: dir, task: 'X1-07', base: 'main', spec, trusted: REPO });
  expect(report.problems).toHaveLength(1);
  expect(report.problems[0]).toContain(`"${EARLY_FROZEN} > ${WHOLE_TPL}"`);
  expect(report.problems[0]).toContain('rule_change only, not tighten_only');
});

// CT-06zzzzzzzu (D10-3956 / D10-3972 / D10-3974): the source of the long run.
const JOB = 'https://github.com/haoyu8962-netizen/rebate-platform/actions/runs/12/job/34';
const LONGRUN_CI = { mode: 'ci', passed: true, runs: 5, job: JOB, head: 'a1'.repeat(20) };
const LONGRUN_LOCAL = { mode: 'local', passed: true, runs: 5, log: 'couli-runs/X1-01/longrun.log' };
const LONGRUN_CHECK = { mode: 'required-check', check: 'longrun-props' };

it('[CT-06zzzzzzzu] longrunSourceProblems: the three forms pass, with their optional keys', () => {
  for (const longrun of [
    LONGRUN_CI,
    { ...LONGRUN_CI, tree: 't', note: 'n' },
    LONGRUN_LOCAL,
    { ...LONGRUN_LOCAL, tree: 't', note: 'n', seed: 0, files: 2, tests: 3 },
    // Only a last segment that is empty or exactly `.` is refused, not a dot in a name.
    { ...LONGRUN_LOCAL, log: 'couli-runs/a/longrun.log' },
    { ...LONGRUN_LOCAL, log: 'couli-runs/.hidden/x.log' },
    { ...LONGRUN_LOCAL, log: 'couli-runs/a/.log' },
    LONGRUN_CHECK,
    { ...LONGRUN_CHECK, tree: 't', note: 'n' },
  ]) {
    expect(longrunSourceProblems(longrun), JSON.stringify(longrun)).toEqual([]);
  }
});

it('[CT-06zzzzzzzu] longrunSourceProblems: one bad or missing field is one problem naming it', () => {
  const cases: [Evidence, string, unknown[]][] = [
    [LONGRUN_CI, 'runs', [undefined, 0, -1, 1.5, '5', true, [5]]],
    [LONGRUN_CI, 'job', [undefined, `${JOB}\n`, ` ${JOB}`, `${JOB}/`, `${JOB}?a=1`, [JOB]]],
    [LONGRUN_CI, 'job', [JOB.replace('rebate-platform', 'couli'), JOB.replace('.', 'x')]],
    [LONGRUN_CI, 'head', [undefined, 'a'.repeat(39), 'a'.repeat(41), 'a'.repeat(64)]],
    [LONGRUN_CI, 'head', ['A'.repeat(40), 'g'.repeat(40), `${'a'.repeat(40)}\n`, ['a'.repeat(40)]]],
    [LONGRUN_LOCAL, 'runs', [undefined, 0, 2.5, '5']],
    [LONGRUN_LOCAL, 'log', [undefined, '', 'couli-runs/', '/couli-runs/a.log', 'runs/a.log']],
    [LONGRUN_LOCAL, 'log', ['couli-runs/../a.log', 'couli-runs/a\\b.log', 'couli-runs/a b.log']],
    [LONGRUN_LOCAL, 'log', ['couli-runs/a.log\n', 'couli-runs/a .log', 'couli-runs/a\u0085']],
    [LONGRUN_LOCAL, 'log', [['couli-runs/a.log']]],
    // The last segment names a directory, not a log file.
    [LONGRUN_LOCAL, 'log', ['couli-runs/.', 'couli-runs/a/', 'couli-runs/a/.']],
    [LONGRUN_LOCAL, 'seed', [1.5, '1', null]],
    [LONGRUN_CHECK, 'check', [undefined, 'verify-int', null]],
    [LONGRUN_CI, 'mode', [undefined, null, '', 'CI', 'github-actions', 'constructor', ['ci']]],
  ];
  for (const [form, field, values] of cases) {
    for (const value of values) {
      const problems = longrunSourceProblems({ ...form, [field]: value });
      expect(problems, `${field} ${JSON.stringify(value)}`).toHaveLength(1);
      expect(problems[0]).toMatch(new RegExp(`^longrun\\.${field}: must be `, 'u'));
    }
  }
  for (const value of [undefined, null, [], 'ci', 1]) {
    expect(longrunSourceProblems(value)).toEqual([
      'longrun: must be an object with mode ci, local or required-check',
    ]);
  }
});

it('[CT-06zzzzzzzu] longrunSourceProblems: a key outside the form is refused, a null one too', () => {
  const cases: [Evidence, string[]][] = [
    [LONGRUN_CI, ['seed', 'log', 'files', 'tests', 'check', 'extra']],
    [LONGRUN_LOCAL, ['job', 'head', 'check', 'extra']],
    [LONGRUN_CHECK, ['passed', 'runs', 'seed', 'job', 'head', 'log', 'files', 'tests', 'extra']],
  ];
  for (const [form, keys] of cases) {
    for (const key of keys) {
      for (const value of [null, 1]) {
        const problems = longrunSourceProblems({ ...form, [key]: value });
        expect(problems, `${String(form['mode'])} ${key}`).toHaveLength(1);
        expect(problems[0]).toContain(`longrun.${key}: not allowed with mode`);
      }
    }
  }
  // JSON.parse makes it an own key: it is refused like any other.
  const proto: unknown = JSON.parse(
    '{"mode":"required-check","check":"longrun-props","__proto__":1}',
  );
  expect(longrunSourceProblems(proto).join('\n')).toContain('longrun.__proto__: not allowed');
});

it('[CT-06zzzzzzzu] checkEvidence asks for the source only with the trusted switch, and refuses a bad one', () => {
  const dir = join(SCRATCH, 'longrun-repo');
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  write(dir, { SPEC_REF: `${SPEC_REF}\n`, 'test/a.txt': 'a\n' });
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  const start = git(dir, ['rev-parse', 'HEAD']);
  const tree = git(dir, ['rev-parse', 'HEAD:test']);
  const trustedWith = (name: string, content?: string): string => {
    const root = modTrusted(`trusted-longrun-${name}`, null);
    if (content !== undefined) write(root, { [LONGRUN_SOURCE_FILE]: content });
    return root;
  };
  const headOf = (longrun: unknown): string => {
    git(dir, ['checkout', '-q', '--detach', start]);
    const doc = {
      ...modEvidence('omit')(tree),
      spec_commit: start,
      trees: { test: tree },
      longrun,
    };
    // The PR's own copy of the switch is never read.
    write(dir, {
      'ops/evidence/B2-09v.json': JSON.stringify(doc),
      [LONGRUN_SOURCE_FILE]: '{"required": false}',
    });
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', 'evidence']);
    return git(dir, ['rev-parse', 'HEAD']);
  };
  const judge = (head: string, trusted: string): string[] =>
    checkEvidence({ prDir: dir, base: start, head, headRef: 'task/B2-09v', trusted }).problems;
  const problemsOf = (longrun: unknown, trusted: string): string[] =>
    judge(headOf(longrun), trusted);
  const off = trustedWith('off');
  const on = trustedWith('on', readFileSync(join(REPO, LONGRUN_SOURCE_FILE), 'utf8'));
  const prefix = 'ops/evidence/B2-09v.json: ';

  // Without the switch: as before, whatever the source.
  expect(problemsOf({ passed: true, tree }, off)).toEqual([]);
  expect(problemsOf({ ...LONGRUN_CHECK, tree }, off)).toEqual([
    `${prefix}longrun.passed: must be true`,
  ]);

  // With it: the three forms pass, the old one is refused.
  for (const form of [LONGRUN_CI, LONGRUN_LOCAL, LONGRUN_CHECK]) {
    expect(problemsOf({ ...form, tree }, on), form.mode).toEqual([]);
    // `tree` is asked of every form, required-check too.
    for (const other of [undefined, start]) {
      expect(problemsOf({ ...form, tree: other }, on), form.mode).toEqual([
        `${prefix}longrun.tree: must equal one of the tree hashes recorded in \`trees\``,
      ]);
    }
  }
  expect(problemsOf({ passed: true, tree }, on).join('\n')).toContain(
    `${prefix}longrun.mode: must be "ci", "local" or "required-check"`,
  );
  // Only required-check is let off `passed`; with the key it is refused.
  for (const form of [LONGRUN_CI, LONGRUN_LOCAL]) {
    for (const passed of [undefined, false, 'true']) {
      expect(problemsOf({ ...form, tree, passed }, on), form.mode).toEqual([
        `${prefix}longrun.passed: must be true`,
      ]);
    }
  }
  expect(problemsOf({ ...LONGRUN_CHECK, tree, passed: true }, on).join('\n')).toContain(
    `${prefix}longrun.passed: not allowed with mode required-check`,
  );
  expect(problemsOf([], on).join('\n')).toContain(`${prefix}longrun: must be an object`);

  // A switch that cannot be read, or says anything but true, refuses (fail-closed).
  const stated = [LONGRUN_CI, LONGRUN_CHECK].map((form) => headOf({ ...form, tree }));
  const legacy = headOf({ passed: true, tree });
  const bad = ['{', '', 'null', 'true', '[{"required": true}]', '{}', '{"required": false}'];
  for (const [i, content] of [...bad, '{"required": "true"}'].entries()) {
    const root = trustedWith(`bad-${i}`, content);
    for (const head of stated) {
      const problems = judge(head, root);
      expect(problems, content).toHaveLength(1);
      expect(problems[0]).toContain(`${LONGRUN_SOURCE_FILE} (trusted root, longrun): must be`);
    }
    expect(judge(legacy, root).length, content).toBeGreaterThan(1);
  }
  const folder = trustedWith('folder');
  mkdirSync(join(folder, LONGRUN_SOURCE_FILE), { recursive: true });
  for (const head of stated) expect(judge(head, folder)).toHaveLength(1);
});

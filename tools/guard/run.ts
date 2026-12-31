// Guard runner.
//   run.ts static [--cwd <dir>] [--allow-missing-spec]
//     Checks that need no git history (part of `pnpm verify:fast`, also run in the verify
//     container, which has no .git and no planning repository).
//   run.ts git --base <ref> [--task <id>] [--cwd <dir>] [--head-ref <branch>] [--pr-number <n>]
//     Checks of a diff against <ref>; run on the host by the orchestrator or by CI.
//     Protected-paths problems and the add-only problems of test-guard are warnings when the
//     change is released (lib/declared-release.mjs, 规划/11 §4.4; the approval label is gone, owner
//     decision 2026-12-25): declared in the task's ledger at HEAD, or allowed by its content. Every
//     other problem still fails. The branch is --head-ref, else the environment's HEAD_REF (set by
//     CI), else task/<id> of --task. --pr-number is accepted and unused (older ci.yml pass it).
//     With --task (a task/<id> branch), the path guard is split at the spec_commit of
//     ops/evidence/<id>.json at HEAD once it is verified to be an ancestor of HEAD and a
//     descendant of the fork point, the merge base of --base and HEAD (owner decisions
//     2026-10-02 and 2026-12-27, ops/approvals.yaml ids 14 and 305):
//     path-guard checks spec_commit..HEAD (plus the working tree) against the task paths, and
//     path-guard-author checks fork point..spec_commit against the rule-test author's paths
//     (lib/spec-base.ts). Without a usable spec_commit, path-guard runs from the fork point.
//     A branch behind --base that changes a funds or attribution path fails path-guard: it must
//     be re-attached. protected-paths and test-guard run from the fork point.
//     ledger-overwrite and migration-sequence (CT-06q, 2026-10-18) run on every branch: a task
//     file ops/tasks/<id>.yaml that exists at the fork point (merge base of --base and HEAD)
//     keeps its id, type and title, a done one stays done, none is deleted or renamed
//     (lib/ledger-overwrite.ts); the migrations db/migrations/NNNN_*.sql the tree adds to
//     --base are numbered max(base) + 1, + 2, … with no gap, repeat or number the base has
//     (lib/migration-sequence.ts). A declaration waives neither. A task branch changes no
//     ledger of another task (规划/11 §7.3 row 26).
//     Commits of that range marked `Couli-Mechanical: contract-codegen` (ops/approvals.yaml id 31)
//     are held to the ledger's mechanical_paths instead (planned markers removed from the
//     contract, files regenerated; lib/mechanical.ts), every other commit to the task paths
//     (lib/checks.ts taskPathGuardCheck). path-guard.ts (post-run.sh) keeps the task paths only.
//     The task ledger is the one at HEAD (规划/11 §7.3 row 26), the trusted root's when HEAD has
//     none (lib/checks.ts guardTask).
// One summary line per check on stdout, details on stderr, exit 1 when any check failed.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  addOnlyProblem,
  agentsPairCheck,
  authorPathsCheck,
  agentsTableCheck,
  bannedTermsSpecCheck,
  hiddenUnicodeCheck,
  ledgerOverwriteCheck,
  lockfileCheck,
  migrationSequenceCheck,
  forkPoint,
  protectedPathsCheck,
  protectedSyncCheck,
  releaseVerdicts,
  riskMapCoverageCheck,
  schemaLintCheck,
  specRefCheck,
  specRepoRequired,
  testGuardCheck,
  guardTask,
  taskPathGuardCheck,
  waiveProblems,
} from './lib/checks.ts';
import { UsageError, parseArgs, report, resolveRoot, runCli } from './lib/cli.ts';
import type { CheckResult } from './lib/cli.ts';
import { fundsBranchBehindBase, resolveSpecBase } from './lib/spec-base.ts';
import type { SpecBase } from './lib/spec-base.ts';
import { listTreeFiles } from './lib/tree.ts';
import { ledgerWritersCheck, trackedFiles } from './ledger-writers.ts';

function runCheck(name: string, run: () => CheckResult): CheckResult {
  try {
    return run();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { name, status: 'fail', problems: [`internal error: ${message}`], notices: [] };
  }
}

function reportAll(label: string, results: CheckResult[]): number {
  let failed = 0;
  let skippedCount = 0;
  for (const check of results) {
    if (report(check) !== 0) failed++;
    if (check.status === 'skip') skippedCount++;
  }
  const passed = results.length - failed - skippedCount;
  process.stdout.write(`${label}: ${passed} passed, ${failed} failed, ${skippedCount} skipped\n`);
  return failed === 0 ? 0 : 1;
}

function runAll(label: string, checks: [name: string, run: () => CheckResult][]): number {
  return reportAll(
    label,
    checks.map(([name, run]) => runCheck(name, run)),
  );
}

function runStatic(argv: string[]): number {
  const args = parseArgs(argv, { values: ['cwd'], flags: ['allow-missing-spec'] });
  if (args.rest.length > 0) throw new UsageError(`unexpected argument "${args.rest[0]}"`);
  const root = resolveRoot(args.values.get('cwd'));
  if (!existsSync(join(root, '.git'))) {
    console.error(
      `guard: notice: no .git directory at ${root}: files are listed by walking the tree, and ` +
        'checks that need the planning repository are skipped when it is not available',
    );
  }
  const tree = listTreeFiles(root);
  const spec = { requireSpecRepo: specRepoRequired(root, args.flags.has('allow-missing-spec')) };
  return runAll('guard static', [
    ['schema-lint', () => schemaLintCheck(root)],
    ['agents-pair', () => agentsPairCheck(root, tree)],
    ['risk-map-coverage', () => riskMapCoverageCheck(root)],
    ['agents-table', () => agentsTableCheck(root)],
    ['protected-sync', () => protectedSyncCheck(root)],
    ['test-guard', () => testGuardCheck(root, tree)],
    ['hidden-unicode', () => hiddenUnicodeCheck(root, tree)],
    ['ledger-writers', () => ledgerWritersCheck(root, trackedFiles(root, tree))],
    ['lockfile-urls', () => lockfileCheck(root)],
    ['spec-ref', () => specRefCheck(root, spec)],
    ['banned-terms', () => bannedTermsSpecCheck(root, spec)],
  ]);
}

function runGit(argv: string[]): number {
  const args = parseArgs(argv, { values: ['base', 'task', 'cwd', 'pr-number', 'head-ref'] });
  if (args.rest.length > 0) throw new UsageError(`unexpected argument "${args.rest[0]}"`);
  const base = args.values.get('base');
  if (base === undefined) throw new UsageError('--base is required');
  const prNumber = args.values.get('pr-number');
  if (prNumber !== undefined && !/^[1-9][0-9]*$/.test(prNumber)) {
    throw new UsageError('--pr-number must be a pull request number');
  }
  const root = resolveRoot(args.values.get('cwd'));
  if (!existsSync(join(root, '.git'))) {
    throw new Error(`${root} is not a git work tree: the git guards run on the host only`);
  }
  const taskId = args.values.get('task');
  const task = taskId === undefined ? null : guardTask(taskId, root, base);
  const results: CheckResult[] = [];
  const ledgerNotes = task?.notice ? [task.notice] : [];
  if (task && taskId !== undefined) {
    // The implementer's scope starts at the verified spec_commit of the task's evidence file;
    // the commits before it are the rule-test author's (lib/spec-base.ts). Without a usable
    // spec_commit: one range from the base, as before (fails closed on rule tests).
    let spec: SpecBase;
    try {
      spec = resolveSpecBase(root, base, 'HEAD', taskId);
    } catch (err) {
      spec = {
        ok: false,
        reason: `internal error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (spec.ok) {
      const specCommit = spec.specCommit;
      const specFork = spec.forkPoint;
      const note =
        `implementer scope starts at spec_commit ${specCommit.slice(0, 12)} (${spec.evidenceFile}, ` +
        `an ancestor of the head and a descendant of the fork point ${spec.forkPoint.slice(0, 12)}); the commits before it are ` +
        "checked as the rule-test author's (path-guard-author)";
      results.push(
        runCheck('path-guard', () => {
          const check = taskPathGuardCheck(root, specCommit, task);
          return { ...check, notices: [...ledgerNotes, note, ...check.notices] };
        }),
      );
      results.push(
        runCheck('path-guard-author', () =>
          authorPathsCheck(root, specFork, specCommit, { id: taskId ?? '', ...task }),
        ),
      );
    } else {
      const note = `implementer scope starts at the fork point of the base: ${spec.reason}`;
      // A funds or attribution branch behind the base fails here whatever the path check says
      // (规划/11 §7.3 row 28, ops/approvals.yaml id 305): with or without an evidence file.
      const reattach = fundsBranchBehindBase(root, base, 'HEAD');
      results.push(
        runCheck('path-guard', () => {
          // From the fork point: what the base merged meanwhile is not the branch's change.
          const check = taskPathGuardCheck(root, forkPoint(root, base).ref, task);
          const problems = reattach === null ? check.problems : [...check.problems, reattach];
          return {
            ...check,
            status: problems.length === 0 ? check.status : 'fail',
            problems,
            notices: [...ledgerNotes, note, ...check.notices],
          };
        }),
      );
    }
  }
  // CT-06q: a task file that exists at the fork point is not turned into another task, and the
  // migrations added to the base continue its numbering (lib/ledger-overwrite.ts,
  // lib/migration-sequence.ts). Neither is waived by a declaration.
  results.push(runCheck('ledger-overwrite', () => ledgerOverwriteCheck(root, base, taskId)));
  results.push(runCheck('migration-sequence', () => migrationSequenceCheck(root, base)));
  const branch =
    args.values.get('head-ref') ??
    (process.env['HEAD_REF'] || (taskId === undefined ? null : `task/${taskId}`));
  let verdicts: ReturnType<typeof releaseVerdicts> = [];
  results.push(
    runCheck('protected-paths', () => {
      const { check, hits } = protectedPathsCheck(root, base, task?.type);
      verdicts = releaseVerdicts(root, base, branch, hits);
      return check;
    }),
  );
  let addOnly = new Map<string, string>();
  results.push(
    runCheck('test-guard', () => {
      const check = testGuardCheck(root, listTreeFiles(root), base);
      addOnly = new Map(check.add_only_violations.map((h) => [addOnlyProblem(h), h.path]));
      return check;
    }),
  );

  // Only the protected-path problems and the add-only test-asset problems of a released path are
  // warnings; a refused one keeps failing and says why.
  const released = new Set(verdicts.filter((v) => v.released).map((v) => v.problem));
  const releasedAssets = new Set(
    verdicts.filter((v) => v.released && v.cls === 1).map((v) => v.path),
  );
  const refused = verdicts.filter((v) => !v.released);
  return reportAll(
    'guard git',
    results.map((check) => {
      if (check.name === 'protected-paths') {
        const judged = waiveProblems(
          check,
          (p) => released.has(p),
          'declared by the task ledger or allowed by their content: the problems below are ' +
            'reported as warnings (规划/11 §4.4)',
        );
        return {
          ...judged,
          notices: [...judged.notices, ...refused.map((v) => `${v.path}: refused: ${v.reason}`)],
        };
      }
      if (check.name === 'test-guard') {
        return waiveProblems(
          check,
          (p) => releasedAssets.has(addOnly.get(p) ?? ''),
          'the test assets below are declared by the task ledger (规划/11 §4.4)',
        );
      }
      return check;
    }),
  );
}

runCli(
  'run.ts static [--cwd <dir>] [--allow-missing-spec] | ' +
    'run.ts git --base <ref> [--task <id>] [--cwd <dir>] [--head-ref <branch>] [--pr-number <n>]',
  (argv) => {
    const [mode, ...tail] = argv;
    // `pnpm guard:git -- --base <ref>` forwards the separator as an argument.
    const rest = tail[0] === '--' ? tail.slice(1) : tail;
    if (mode === 'static') return runStatic(rest);
    if (mode === 'git') return runGit(rest);
    throw new UsageError('the first argument must be "static" or "git"');
  },
);

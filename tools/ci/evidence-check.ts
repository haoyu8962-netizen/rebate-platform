// Required check `evidence-check` (规划/11 §3.2): an RV2 pull request carries a complete
// evidence file, the rule-test commit is an ancestor whose rule tests were not changed since,
// and the verified tree is the tree being merged.
//
//   node tools/ci/evidence-check.ts --pr <dir> --base <sha> --head <sha> --head-ref <branch>
//     [--pr-number <n>] [--json]
//
// Runs from the BASE copy of the repository (CI checks out `tools/ci` of the base branch, the
// way guard-git does), with the PR checkout as data: the risk map and the protected-path list
// come from this script's own checkout, never from the PR.
//
//   node tools/ci/evidence-check.ts --early --pr <dir> --task <id> --base <ref> --spec <commit>
//     [--json]
//
// Early shape check (CT-06zzzzzz, D10-2341; run by tools/ops/verify-container.sh --red after
// red-check): the shape half of the class 1 check below, at the rule-test stage instead of at land.
// The range is merge-base(<base>, <spec>) → <spec> (the rule-test commit), the ledger is
// ops/tasks/<id>.yaml at <spec>, the protected-path list this script's own. Every class 1 hit of
// the range is judged as land judges a hit after spec_commit (class1Hits, then the block /
// support judgement of modifiedHitProblem: compareModifiedBlocks or supportHitProblem, kits read
// per side): an added file is not a hit; a modified file needs a modify_existing entry that lets
// its change through; a removal or a rename is a problem, named by its original path. A rename is
// judged by its original path only: a file moved into the class 1 paths from elsewhere counts as
// an addition (money-codex r1 S1; land judges both sides, unchanged). Unlike land
// it reads no evidence file (absent or invalid alike) and
// does not judge the risk level, reviews, runs or trees. A declared file unchanged in the range
// gets a note. Output { task, base, spec, problems, notes } (--json: one line; otherwise text
// ending with `evidence shape: N problem(s)`); exit 1 with a problem, 0 without, 2 on usage
// (also with --head / --head-ref / --pr-number), an unresolvable commit or an unreadable ledger.
//
// What is checked, per risk level (computed by tools/guard/lib/risk.ts from the changed paths):
//   RV0 / RV1  pass; an evidence file for the task, when present, is validated all the same.
//   Plain change of a task (CT-06flow, plainChange): plain application code (deliveryProfile of
//              tools/lib/delivery.ts) with new plain frontend rule tests and the task's own ledger
//              and evidence takes the risk of the application code, so no evidence, red run or
//              funds review is asked; an evidence file, when present, must be a JSON object of this
//              task. Only for a ledger that is plain itself (taskDelivery: tester none, nothing
//              protected declared). A rule-test author, a path outside the ledger, a frozen test
//              modified, removed or renamed, or a line that shows sensitive behaviour
//              (tools/lib/delivery-diff.ts, said in a notice) keeps the full check.
//   Raised to RV2 (CT-06flow), whatever the paths alone say:
//              - a task with a rule-test author (authoredCode; the trusted root's ledger decides, so
//                the head cannot drop the author) that changes code: documents, ledgers and unit
//                tests alone do not count, the legacy ledgers keep what they had;
//              - application changes (apps/) that touch sensitive business, by path
//                (isStrictBusiness) or by a changed line of a plain file (sensitiveDiff), on any
//                branch, ledger or not; unit tests and generated files alone do not count.
//   Task without a rule-test author (CT-06flow, untestedSensitive): refused, evidence or not, when
//              it touches such sensitive business and is new (no ledger in the trusted root) or was
//              agreed there as a plain task. One agreed there as strict without an author keeps its
//              flow: the evidence and the review, no red run.
//   Lowered ledger (CT-06flow, ledgerDowngrades): on any branch and at any risk level, a ledger of
//              the trusted root may not lose its rule-test author or test_paths, nor turn from
//              strict to plain by dropping what it declared; a pull request of ledgers only would
//              otherwise lower the base the next one is judged by.
//   RV2        ops/evidence/<id>.json must exist at the head (id from the branch `task/<id>`):
//              task id, spec_ref = SPEC_REF of the head, spec_commit is an ancestor of the head
//              and no class 1 test asset changed between it and the head, the review of the
//              side other than the implementer passes with no open S0 / S1, every recorded
//              directory tree hash equals the head's, long-run result bound to one of those trees.
//              Reviews (owner decision 2026-10-09, ops/approvals.yaml id 27): the required entry
//              is the one of the side that did not implement. Ledger impl: claude (Opus
//              implemented): the codex entry (pass, open_s0_s1 0, checklist complete); a claude
//              entry is optional and validated when present. Ledger impl: codex (ops/approvals.yaml
//              id 23): the claude entry; a codex entry is optional and validated when present.
//              A ledger that cannot be read requires both (fail-closed). A PR commit carrying the
//              handover marker without a handover record counts as impl: codex. The handover of
//              规划/11 §2.5 is handled below.
//              Independent Claude (owner decision 2026-10-21, ops/approvals.yaml id 36): when Codex
//              is not available, a fresh Claude context (tools/agent/claude-run.sh) may stand in
//              for either side: an entry with reviewer "claude-independent" satisfies a required
//              codex or claude entry, with the same conditions (pass, open_s0_s1 0, checklist
//              complete). An entry must say truthfully which engine produced it: every entry
//              carries `engine`, equal to its reviewer ("codex", "claude-independent", "claude"),
//              and a codex entry the Codex model that actually ran (any gpt-… name), a
//              claude-independent entry the Claude model that did (any claude-… name): no version
//              is fixed here (owner decisions 2026-12-25, ops/approvals.yaml ids 300 and 299), so a
//              Claude review cannot be filed as Codex's, nor a Codex one as Claude's.
//              Handover (规划/11 §2.5, CR-09): when Opus used up its rounds and Codex implemented
//              once, the evidence carries `handover` and only the Claude review of the handover
//              implementation must pass (Codex never reviews its own code). Allowed only when the
//              task ledger's paths are below RV2, no money / attribution implementation path
//              changed and the changed paths outside the rule-test assets, the task's own ledger
//              and evidence files and docs/** are below RV2 (RV2 不换家, hard rule 3); otherwise
//              the handover is refused. guard-git's path guard keeps every change inside the
//              ledger paths independently of this check.
//              Full verification (owner decision 2026-10-06, ops/approvals.yaml id 21): the
//              required CI checks of the pull request on its head (ci-gate: verify-fast,
//              verify-int, guard-git; contracts-gate; longrun-props) are the verification, so no
//              container run of `verify` is required here. The workflows and the verify recipe are
//              protected paths (.github/** class 3, package.json scripts and verify configs class
//              2), so a pull request cannot weaken what CI runs without an owner label.
//              Runs (CR-02): a container run of the full `verify` script (`script: "verify"`) may
//              still be listed and then must be green on the head tree; `verify:fast` (the
//              implementer's own check) and `host` are refused as evidence. A container red run
//              (`script: "red"`,
//              tools/ops/verify-container.sh --red) must have passed red-check (exit 0), list its
//              red tests and have verified the spec_commit tree.
//              Red run (CR2-05, CR3-03): every task except one without a rule-test author
//              (tester: none) and the legacy ledgers (tools/guard/legacy-tasks.json) needs a valid container red run: script red, exit 0 (red-check passed), on the
//              spec_commit tree, its `expected` list covering every rule-test file the task
//              added inside its test_paths (base..spec_commit), each with a red test.
//              Declared red exemptions (CT-06r): when the trusted ledger declares `red_exempt`
//              entries (unchanged tests of a data-driven rule-test file that may read a changed
//              test-support file, which red-check lets pass on the skeleton), the evidence's
//              `spec_test_review` must record the rule-test reviewer's confirmation:
//              `red_exempt_confirmed: true`, `reviewer` the side that did not write the rule
//              tests (ledger tester codex → claude, claude → codex), `last_verdict: pass`; also
//              "claude-independent" for either (ops/approvals.yaml id 36), and for a ledger tester
//              claude-independent the reviewer is codex (preferred, cross-engine), another
//              claude-independent call or the orchestrator's claude (CT-06zzzzm, D10-896 ① /
//              D10-1080; the claude-only rule of D10-848 is void).
//              Every expected file still needs a red test; MONEY_PATHS are unchanged.
//              CT-06zzzc (D10-623): a ledger with `red_exempt_outside` (files whose changed code
//              outside the tests keeps their red_exempt in force; red-check lists the changed
//              lines) needs the same confirmation, red_exempt_confirmed true.
//              CT-06zzzd (D10-629 / D10-630): such a listed file whose every test is unchanged
//              and declared is left out of the expected list (red-check.ts outsideOnlyFiles, as
//              for renames); the coverage rule itself is unchanged.
//              CT-06zzze (D10-657): a ledger with `red_exempt_rows` (kept rows of a split .each
//              table, which red-check lets pass when the table is the base's with rows removed
//              only) needs the rule-test reviewer's confirmation as for red_exempt (reviewer,
//              engine, last_verdict pass) with `red_exempt_rows_confirmed: true`; the expected list
//              and the coverage rule are unchanged.
//              Declared renames (CT-06zxc, D10-347): a rule-test file whose base, with the
//              ledger's literal `renames` applied, is its spec_commit content is unchanged and
//              not expected (red-check leaves it out of the red run the same way). When a
//              declared rename hits the base of a rule-test file of the task (or leaves one out),
//              `spec_test_review` must record the rule-test reviewer's confirmation as for
//              red_exempt (reviewer, last_verdict pass) with `renames_confirmed: { pairs: [{ from,
//              to }] — exactly the pairs that hit, in ledger order —, left_out: [files] — exactly
//              the files left out }` (review r1 S2-1); no hit, nothing required.
//              Registered expected values (CT-06zxe, D10-371): when an entry of the ledger's
//              `expected_values` applies to the base of a rule-test file of the task (after the
//              renames; red-check then needs only the tests calling that helper red),
//              `spec_test_review` must record the rule-test reviewer's confirmation as for
//              red_exempt with `expected_values_confirmed: { entries: [{ file, helper, from, to
//              }] }` — exactly the entries that apply, in ledger order; no hit, nothing required.
//              A hit is an entry that can be applied to the base, whether or not red-check then
//              judges the file by the helpers' impact (the head may not make that change, or may
//              change more outside the tests: the file is judged whole, the confirmation is still
//              asked — one more confirmation, never a looser check).
//              The expected list is unchanged by them (such a file still needs a red test).
//              Declared changes of frozen tests (CT-06zzzg, D10-701): a ledger with
//              `modify_existing` (frozen tests the task only tightens or de-flakes, green before
//              and after, or rewrites for a changed BR, rule_change; red-check lets them pass
//              green) needs, whatever its tester, an evidence `modify_existing` list,
//              one record per ledger entry in ledger order — file, test, reason, the block's raw
//              text at the merge base (`before`) and at the head (`after`), both compared character
//              for character with the blocks tools/guard/lib/test-blocks.ts compareModifiedBlocks
//              finds (a block that is gone at the head, the base's or not found is refused), and
//              for tighten_only `mutation` (at least one { mutant, result: killed }), for
//              flake_fix `loops` ({ runs ≥ MODIFY_LOOPS_MIN, all_green: true, where }), for
//              rule_change (CT-06zzzzw, D10-1299 ③: the frozen test follows a changed BR) the
//              same `mutation` as tighten_only — the reverse check, the implementation put back
//              to the old rule turns the test red — and `br` exactly as the ledger entry's (same
//              ids, same order), never `loops`; br on another reason's record is refused; for
//              ruling_correction (CT-06zzzzzh, D10-1580 / D10-1597: the frozen test pins an
//              overturned orchestrator ruling, the basis a shape rule of 规划/02, 04 or an ADR) the
//              same `mutation` as rule_change and `overturned` and `basis` exactly as the ledger
//              entry's, never `br` or `loops` (overturned / basis on another reason's record are
//              refused; a money or attribution test never gets here, parseTaskFile refuses such a
//              ledger); a record too many or too few is refused. A listed file that changed after
//              spec_commit (modified, not removed or renamed) is no longer a class 1 hit when every
//              difference between its spec_commit and head content lies inside the declared
//              blocks (compareModifiedBlocks: the code outside the tests and every other test
//              unchanged, nothing added, removed or moved); anything else stays refused.
//              Removal only (CT-06zzzzzzzt, D10-3873 / D10-3874, patches D10-3884 / D10-3899; from
//              B1-18lb, D10-3743, replacing CT-06zzzzzzzr): a rule_change record carries exactly one
//              of `mutation` and `removal_check` (both or neither: refused). removal_check is
//              { control: a non-empty description, run: the test-machine run <kind>/<n> (e.g.
//              "tests/39"), tree: the 40-hex tree hash under test, result: "red" } and nothing
//              else, and its record's `note` is required (non-empty); it says: this block put back
//              to its merge-base text, the implementation kept at the head, the block is red. It is
//              only for a block that removes whole statements only, judged by machine on the
//              located before / after (tools/guard/lib/removal-only.ts removalOnlyProblems, no
//              statement parsing): both sides tokenized and cut after every `;`, `{` and `}`; the
//              head's pieces, added `void <identifier>;` statements left out, are merge-base pieces
//              token for token in their order (greedy from the left); the pieces left out form
//              whole statements, brackets balanced over the statement, each starting a statement
//              in a block's statement list (the `{` around it after `)`, `=>`, try, else, do or
//              finally), none labelled nor holding return / throw / break / continue; the row line
//              of a block located row by row is the base's (its head character for character, its
//              row text token for token); otherwise refused naming the pieces, and such a block
//              needs mutation killed. tighten_only, ruling_correction and flake_fix records may not
//              carry it; br, before, after and the other checks are unchanged. Known limit: a whole
//              arranging statement removed makes the kept assertions run on another arrangement;
//              the backstops are the red control itself, the owner label and the rule-test review
//              (the landing review lists every removed statement that is no assertion).
//              A rule-test file whose every change against the merge base (base..spec_commit)
//              lies in its declared blocks, each found and changed, is left out of the expected
//              list (red-check.ts modifiedOnlyFiles, as outsideOnlyFiles); a file that also adds a
//              test, or whose blocks cannot be compared, stays expected.
//              A renamed declared test (CT-06zzzzr, D10-1278 ②): a ledger entry with `retitle_to`
//              (the new full name) is located by its `test` at the base and its `retitle_to` at the
//              head (compareModifiedBlocks' headNames), here, after spec_commit and for the
//              expected list alike; its record repeats `retitle_to` exactly as the ledger has it
//              (an entry without one: a record with one is refused), `test` staying the old name.
//              A file-level support entry (CT-06zzzzzi, D10-1662: no `test`, `scope: support`; a
//              frozen shared fixture or top-level helper under test/spec, test/properties or
//              test/replay) needs the same label. Its file's code outside the it / test blocks
//              may only gain tokens (round 3 / 4, D10-1689 whitelist A, D10-1775, D10-1779,
//              D10-1780 ⑦ A; test-blocks.ts compareSupportFile, support-tokens.ts): comments
//              aside, every original token stays, in order and in its brackets, and the inserted
//              ones hold no control flow, conditional, short circuit, optional chain, function,
//              comma expression, test modifier, vi mock or assertion call, declare no name the
//              base file holds, set no default value, assign no existing name, and stand in no
//              existing statement holding an assertion call; since CT-06zzzzzj (D10-1795 /
//              D10-1880 / D10-1888) each inserted token is also on the allow list (default deny):
//              positions P1 whole statements (an import with a binding, one-name const, [await]
//              call of a bare identifier, <base local>.push(…), export { … } at the end), P2
//              items appended at the end of a call, an object literal or a parameter list (names
//              anywhere in import braces), P3 types and optional members, P4 trailing commas ×
//              the expression grammar (support-tokens.ts rule 5); refused naming the file and the
//              base line of a removed or changed token (with the round 2 wording when that line
//              holds an assertion call) or the head line of an inserted one; a block added,
//              removed, moved, or changed without its own block entry is refused as before (a
//              file may carry block entries besides; each covers its block). Judged after
//              spec_commit and from the merge base to the head on the file's record (round 2,
//              review S1-1: changes in the rule-test commit too).
//              One addition inside an array (CT-06samples, owner 2026-12-28): with reason
//              rule_change, rows added to a read-only top-level list of an ordinary test/spec file
//              in the form of its own rows, new keys only (guard/lib/sample-rows.ts); the record,
//              its two sha256 and reverse_red are wanted as before.
//              A file without a support entry is judged exactly as before. Its record
//              is { file, scope: 'support', reason, before_sha256, after_sha256, reverse_red,
//              br? / overturned? / basis? } (br / overturned / basis as a block record of the
//              same reason): the sha256 of the file at the merge base and at the head (lower-case
//              hex, exact), and the full names of at least one test that turns red when the file
//              is put back to the base on the new implementation; the record of a file unchanged
//              at the head is refused as redundant.
//              CI records (`mode: ci`) in the evidence file are refused (CR2-06): nothing a copied
//              record says can be checked against a run; the CI checks count by themselves.
//              Source of the long run (CT-06zzzzzzzu, D10-3956 / D10-3972 / D10-3974): with
//              tools/ci/longrun-source.json ({"required": true}) in the trusted root (never the
//              PR's), `longrun` says where its result comes from, by `mode`: "ci" (passed true,
//              runs, job: the link of the Actions job, head: the commit it checked out), "local"
//              (passed true, runs, log: a file path under couli-runs/, its last segment neither empty
//              nor "."; seed / files / tests optional) or
//              "required-check" (check "longrun-props": not run yet when the evidence is written,
//              the required check of that name on the PR head is the gate, so `passed` is not
//              asked). `tree` stays required and `note` is optional in all three; any other key
//              (a null value too) and any other mode are refused. An unreadable switch is refused;
//              without the file `longrun` is judged as before. Known limit: no network, so a job
//              or a log that does not exist is not found out.
//              Light changes (owner decision 2026-12-25, 规划/11 §7.3 row 18; before: an owner
//              approval label): on a branch that is not task/<id>, no evidence file is required
//              when every changed RV2 path speaks for itself (lightProblem): a rule-test file that
//              is only added, ops/approvals.yaml that only gains entries at its end, SPEC_REF moved
//              from one commit id to another. Any other RV2 change needs a task branch.
//   Migration rename hotfix (ops/approvals.yaml id 32): on branch fix/migration-<NNNN>-collision a
//              change that only renames colliding migrations exactly (and replaces their file names
//              in non-SQL text and db/schema.sql) needs no task branch and no evidence file; the
//              conditions are in migrationRename. Protected paths and their label are unchanged.
// It prevents omissions, not malice (规划/11 §3.2). Exit codes: 0 ok, 1 failed, 2 usage.
//
// TODO(规划/11 §3.2): `run_attempt` > 1 on funds paths (不许重跑到绿) needs the Actions API and
//   a remote — blocked on GitHub remote.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { git, tryGit } from '../lib/git.ts';
import type { Change } from '../lib/git.ts';
import { sensitiveDiff } from '../lib/delivery-diff.ts';
import {
  deliveryProfile,
  isMixedPath,
  isPlainCompanion,
  isPlainSource,
  isStrictBusiness,
  taskDelivery,
} from '../lib/delivery.ts';
import { loadLegacyTasks } from '../lib/legacy-tasks.ts';
import {
  MONEY_PATHS,
  blockEntries,
  isSupportEntry,
  parseTaskFile,
  supportEntries,
  wholeBlockEntryProblem,
} from '../lib/task-file.ts';
import type {
  ExpectedValueDeclaration,
  ModifyExistingBlockDeclaration,
  ModifyExistingDeclaration,
  ModifyExistingSupportDeclaration,
  RenameDeclaration,
  TaskFile,
} from '../lib/task-file.ts';
import {
  compareModifiedBlocks,
  compareSupportFile,
  namesWholeBlock,
  supportLinesText,
  supportTokensText,
} from '../guard/lib/test-blocks.ts';
import type { ImportedModules, ModifiedComparison } from '../guard/lib/test-blocks.ts';
import { removalOnlyProblems } from '../guard/lib/removal-only.ts';
import { withoutAddedSamples } from '../guard/lib/sample-rows.ts';
import {
  expectedRuleTests,
  expectedValuesHit,
  renamedOnlyFiles,
  renamesHit,
  ruleTestsLeftOut,
} from '../guard/lib/red-check.ts';
import type { BaselineReader } from '../guard/lib/red-check.ts';
import { matchesAny } from '../lib/glob.ts';
import { covers, loadProtected, splitFragment } from '../guard/lib/protected.ts';
import type { ProtectedConfig } from '../guard/lib/protected.ts';
import {
  APPROVALS_FILE,
  SPEC_REF_FILE,
  movesSpecRef,
  onlyAppends,
} from '../guard/lib/declared-release.mjs';
import { loadRiskMap, riskOfPaths } from '../guard/lib/risk.ts';
import { COMMIT_ID, isAncestor } from '../guard/lib/spec-base.ts';
import type { RiskLevel } from '../guard/lib/risk.ts';

// Money and attribution implementation paths (owner decision 2026-10-02): a PR touching any of
// them needs the evidence file on any branch; matched case-insensitively.
// Since CT-06zzzzzh (D10-1597) the one list lives in tools/lib/task-file.ts (a ruling_correction
// entry may not name a money or attribution test, a superset of it); re-exported here under the
// same name for the existing importers.
export { MONEY_PATHS };

/**
 * Branch of a pure migration rename hotfix (ops/approvals.yaml id 32): `fix/migration-<NNNN>-collision`,
 * NNNN the migration number that two merged migrations share.
 */
export const MIGRATION_RENAME_BRANCH = /^fix\/migration-([0-9]{4})-collision$/;
const MIGRATION_FILE = /^db\/migrations\/([0-9]{4})_[a-z0-9]+(?:-[a-z0-9]+)*\.sql$/;

export type MigrationRename = {
  /** The branch is `fix/migration-<NNNN>-collision`. */
  branch: boolean;
  /** Every condition holds: the change is a pure rename of colliding migrations. */
  ok: boolean;
  problems: string[];
  renames: { from: string; to: string }[];
};

/** Migration file numbers directly under db/migrations at `ref` (null when a name is malformed). */
function migrationNumbers(prDir: string, ref: string): { numbers: number[]; bad: string[] } {
  const res = tryGit(
    ['-c', 'core.quotepath=false', 'ls-tree', '-z', '--name-only', `${ref}`, 'db/migrations/'],
    { cwd: prDir },
  );
  const names = res.status === 0 ? res.stdout.split('\0').filter((f) => f !== '') : [];
  const numbers: number[] = [];
  const bad: string[] = [];
  for (const name of names) {
    const m = MIGRATION_FILE.exec(name);
    if (m === null) bad.push(name);
    else numbers.push(Number(m[1]));
  }
  return { numbers: numbers.sort((a, b) => a - b), bad };
}

/**
 * Pure migration rename hotfix (ops/approvals.yaml id 32, 规划/11 §7.3 第 11 项): two parallel
 * lines merged migrations with the same number (2026-10-09 two 0025, #381; 2026-10-16 two 0031),
 * so packages/db migrations.test is red on main and every PR's ci-gate fails, while a rename on a
 * non-task branch was refused here (db/migrations is a MONEY_PATHS entry) and a task branch needs a
 * ledger PR first, which cannot pass ci-gate either. Allowed, all of:
 * - the branch is `fix/migration-<NNNN>-collision` and the merge base has at least two migrations
 *   numbered NNNN;
 * - every changed migration is an exact rename (git rename with 100% similarity and the same blob)
 *   of a db/migrations/NNNN_*.sql file to another well-formed migration file name: no migration is
 *   added, deleted or edited, and nothing else under db/migrations changes;
 * - after the renames the migration numbers at the head are 1..n with no duplicate and no gap;
 * - any other changed file is a modified text file (not .sql except db/schema.sql, not under a
 *   money / attribution implementation path) whose head content is exactly its base content with
 *   every renamed file name replaced by its new name (a file-name reference, nothing else).
 * Then no task branch and no evidence file are required. guard-git and protected-paths are
 * unchanged: db/migrations stays a protected path (declared-release.mjs releases the pure rename).
 */
export function migrationRename(
  prDir: string,
  mergeBase: string,
  head: string,
  headRef: string,
): MigrationRename {
  const branch = MIGRATION_RENAME_BRANCH.exec(headRef);
  const result: MigrationRename = { branch: branch !== null, ok: false, problems: [], renames: [] };
  if (branch === null) return result;
  const number = Number(branch[1]);
  const problems = result.problems;

  const before = migrationNumbers(prDir, mergeBase);
  if (before.numbers.filter((n) => n === number).length < 2) {
    problems.push(`the merge base has no two migrations numbered ${branch[1]}`);
  }

  // -M100%: only exact renames pair up; an edited rename shows as a deletion and an addition.
  const out = tryGit(
    [
      '-c',
      'core.quotepath=false',
      'diff',
      '--name-status',
      '-z',
      '-M100%',
      '--no-ext-diff',
      mergeBase,
      head,
      '--',
    ],
    { cwd: prDir },
  );
  if (out.status !== 0) {
    problems.push(`git diff ${mergeBase}..${head} failed`);
    return result;
  }
  const fields = out.stdout.split('\0');
  const modified: string[] = [];
  for (let i = 0; i < fields.length;) {
    const status = fields[i++] ?? '';
    if (status === '') continue;
    const code = status[0] ?? '';
    if (code === 'R') {
      const from = fields[i++] ?? '';
      const to = fields[i++] ?? '';
      const fromFile = MIGRATION_FILE.exec(from);
      const same =
        treeOf(prDir, mergeBase, from) !== null &&
        treeOf(prDir, mergeBase, from) === treeOf(prDir, head, to);
      if (fromFile === null || Number(fromFile[1]) !== number) {
        problems.push(`${from} → ${to}: only a migration numbered ${branch[1]} may be renamed`);
      } else if (MIGRATION_FILE.exec(to) === null) {
        problems.push(`${from} → ${to}: the new name is not db/migrations/NNNN_kebab-name.sql`);
      } else if (status !== 'R100' || !same) {
        problems.push(`${from} → ${to}: the content changed (only the file name may change)`);
      } else {
        result.renames.push({ from, to });
      }
    } else if (code === 'C') {
      const from = fields[i++] ?? '';
      const to = fields[i++] ?? '';
      problems.push(`${from} → ${to}: a copy is not a rename`);
    } else {
      const path = fields[i++] ?? '';
      if (code === 'M' && !path.startsWith('db/migrations/')) modified.push(path);
      else if (path.startsWith('db/migrations/')) {
        problems.push(
          `${path} (${code}): a migration may only be renamed, not added, deleted or edited`,
        );
      } else {
        problems.push(
          `${path} (${code}): only migration renames and file-name references may change`,
        );
      }
    }
  }
  if (result.renames.length === 0) problems.push('no migration was renamed');

  const after = migrationNumbers(prDir, head);
  for (const name of after.bad) {
    problems.push(`${name}: not a migration file name (NNNN_kebab-name.sql)`);
  }
  const expected = after.numbers.map((_, i) => i + 1);
  if (after.numbers.join(',') !== expected.join(',')) {
    problems.push(
      `after the rename the migration numbers are not 1..${after.numbers.length} without a ` +
        `duplicate or a gap (${after.numbers.map((n) => String(n).padStart(4, '0')).join(', ')})`,
    );
  }

  const names = result.renames.map(({ from, to }) => ({
    from: from.slice('db/migrations/'.length),
    to: to.slice('db/migrations/'.length),
  }));
  for (const path of modified) {
    const lower = path.toLowerCase();
    if (lower.endsWith('.sql') && path !== 'db/schema.sql') {
      problems.push(`${path}: SQL content may not change`);
      continue;
    }
    if (matchesAny(lower, MONEY_PATHS)) {
      problems.push(`${path}: a money / attribution implementation path may not change`);
      continue;
    }
    const was = showOrNull(prDir, mergeBase, path);
    const now = showOrNull(prDir, head, path);
    let rewritten = was;
    for (const { from, to } of names) rewritten = rewritten?.split(from).join(to) ?? null;
    if (was === null || now === null || rewritten !== now || was === now) {
      problems.push(
        `${path}: changes other than replacing the renamed file names (${names
          .map((n) => `${n.from} → ${n.to}`)
          .join(', ')})`,
      );
    }
  }
  result.ok = problems.length === 0;
  return result;
}

export type EvidenceReport = {
  ok: boolean;
  risk: RiskLevel;
  task: string | null;
  evidence_file: string | null;
  problems: string[];
  notices: string[];
  /** An RV2 change on a non-task branch that needs no evidence file (lightProblem). */
  waived: boolean;
  /** Changed paths that are money / attribution implementation paths. */
  money_paths: string[];
  /** A pure migration rename hotfix (ops/approvals.yaml id 32): no task branch, no evidence. */
  migration_rename: boolean;
  /** The task ledger declares modify_existing (the name predates 2026-12-25: a label decided). */
  approval_wanted: boolean;
};

export type EvidenceInput = {
  /** PR checkout (full history). */
  prDir: string;
  base: string;
  head: string;
  headRef: string;
  /** The checkout whose risk map and protected-path list are used (this script's own). */
  trusted: string;
  /** Accepted and not read (an approval label until 2026-12-25): frozen rule tests pass it. */
  approval?: unknown;
};

const SHA = /^[0-9a-f]{40,64}$/;
const SHORT_SHA = /^[0-9a-f]{7,64}$/;
const TASK_ID = /^[A-Z][A-Z0-9]*-[0-9]+[a-z]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Paths changed between two commits, both sides of a rename included. */
export function changedBetween(
  prDir: string,
  from: string,
  to: string,
): { path: string; status: string }[] {
  const out = git(
    [
      '-c',
      'core.quotepath=false',
      'diff',
      '--name-status',
      '-z',
      '-M',
      '--no-ext-diff',
      from,
      to,
      '--',
    ],
    { cwd: prDir },
  );
  const fields = out.split('\0');
  const changes: { path: string; status: string }[] = [];
  for (let i = 0; i < fields.length;) {
    const status = fields[i++] ?? '';
    if (status === '') continue;
    const code = status[0] ?? '';
    if (code === 'R' || code === 'C') {
      const oldPath = fields[i++] ?? '';
      const path = fields[i++] ?? '';
      changes.push({ path, status: code === 'R' ? 'R' : 'A' });
      if (code === 'R') changes.push({ path: oldPath, status: 'D' });
    } else {
      changes.push({ path: fields[i++] ?? '', status: code });
    }
  }
  return changes;
}

/**
 * The readers of a same-directory kit for `file` (CT-06zzzzzr, D10-2125 (B); money-codex r1 S2):
 * the base side at `from`, the head side at `head`, as red-check reads them (ImportedModules).
 */
function sideModules(prDir: string, from: string, head: string, file: string): ImportedModules {
  return {
    file,
    base: (p: string) => showOrNull(prDir, from, p),
    head: (p: string) => showOrNull(prDir, head, p),
  };
}

function showOrNull(prDir: string, ref: string, path: string): string | null {
  const res = tryGit(['show', `${ref}:${path}`], { cwd: prDir });
  return res.status === 0 ? res.stdout : null;
}

function treeOf(prDir: string, ref: string, path?: string): string | null {
  const spec = path === undefined ? `${ref}^{tree}` : `${ref}:${path}`;
  const res = tryGit(['rev-parse', '--verify', '--quiet', spec], { cwd: prDir });
  const value = res.stdout.trim();
  return res.status === 0 && SHA.test(value) ? value : null;
}

/**
 * Tree of the head commit WITHOUT the evidence file itself: the verification ran before the
 * evidence was written (its `tree` is in the file), so the file cannot be part of the tree it
 * describes. A throwaway index in the git directory; the real index is not touched.
 */
export function headTreeWithoutEvidence(
  prDir: string,
  head: string,
  evidencePath: string,
): string | null {
  const gitDir = tryGit(['rev-parse', '--absolute-git-dir'], { cwd: prDir }).stdout.trim();
  if (gitDir === '') return null;
  const index = join(gitDir, `couli-evidence-index.${process.pid}`);
  const env = { ...process.env, GIT_INDEX_FILE: index, GIT_OPTIONAL_LOCKS: '0' };
  const run = (args: string[]): string | null => {
    const res = spawnSync('git', args, { cwd: prDir, env, encoding: 'utf8' });
    return res.status === 0 ? res.stdout.trim() : null;
  };
  try {
    if (run(['read-tree', head]) === null) return null;
    run(['update-index', '--force-remove', '--', evidencePath]);
    const tree = run(['write-tree']);
    return tree !== null && SHA.test(tree) ? tree : null;
  } finally {
    rmSync(index, { force: true });
    rmSync(`${index}.lock`, { force: true });
  }
}

function class1Hits(
  prDir: string,
  from: string,
  to: string,
  cfg: ProtectedConfig,
): { path: string; status: string }[] {
  const globs = cfg.class1_add_only.map((g) => splitFragment(g).glob);
  return changedBetween(prDir, from, to).filter(
    (c) => c.status !== 'A' && matchesAny(c.path, globs),
  );
}

/** The least number of runs a flake_fix record shows all green (CT-06zzzg, D10-701). */
export const MODIFY_LOOPS_MIN = 20;

/**
 * A run of the test machine named by a rule_change record's removal_check (CT-06zzzzzzzt): a run
 * directory of tools/ops/verify-container.sh, `<kind>/<n>` (e.g. "tests/39").
 */
const REMOVAL_CHECK_RUN =
  /^(?:tests|verify|verify-fast|fast-part|related|red|browser|int-shard)\/[0-9]+$/;
const REMOVAL_CHECK_TREE = /^[0-9a-f]{40}$/;
const REMOVAL_CHECK_FIELDS = ['control', 'run', 'tree', 'result'];

/**
 * Problems of a rule_change record's `removal_check` (CT-06zzzzzzzt, D10-3873): the control in
 * place of a killed mutant — the block put back to its merge-base text, the implementation kept
 * at the head, the block is red — written { control: what was run, run: the test-machine run,
 * tree: the 40-hex tree hash under test, result: "red" }, nothing else.
 */
function removalCheckShapeProblems(value: unknown, field: string): string[] {
  const shape = '{ control, run, tree, result: "red" }';
  if (!isRecord(value)) return [`${field}: must be an object ${shape}`];
  const problems: string[] = [];
  for (const key of Object.keys(value)) {
    if (!REMOVAL_CHECK_FIELDS.includes(key)) {
      problems.push(`${field}.${key}: unknown field (a removal_check is ${shape})`);
    }
  }
  const control = value['control'];
  if (typeof control !== 'string' || control.trim() === '') {
    problems.push(
      `${field}.control: must say what was run: the block put back to the merge base, the implementation kept at the head`,
    );
  }
  const run = value['run'];
  if (typeof run !== 'string' || !REMOVAL_CHECK_RUN.test(run)) {
    problems.push(
      `${field}.run: must name the test-machine run of the control, <kind>/<n> (e.g. "tests/39")`,
    );
  }
  const tree = value['tree'];
  if (typeof tree !== 'string' || !REMOVAL_CHECK_TREE.test(tree)) {
    problems.push(`${field}.tree: must be the 40-hex tree hash the control ran on`);
  }
  if (value['result'] !== 'red') {
    problems.push(
      `${field}.result: must be "red": the merge-base block is red on the head implementation`,
    );
  }
  return problems;
}

/**
 * What a ledger's modify_existing needs (CT-06zzzg, D10-701): its entries (the task ledger's, in
 * order) and the merge base the `before` blocks are read from.
 */
export type ModifyRequirement = {
  entries: readonly ModifyExistingDeclaration[];
  base: string;
  /** Accepted and not read (an approval label until 2026-12-25): frozen rule tests pass it. */
  approval?: unknown;
};

/**
 * Why a class 1 hit after spec_commit is not let through by the ledger's modify_existing, or null
 * when it is: the file was modified (not removed or renamed), and
 * every difference between its spec_commit and head content lies inside the declared blocks.
 */
function modifiedHitProblem(
  prDir: string,
  from: string,
  head: string,
  hit: { path: string; status: string },
  modify: ModifyRequirement | undefined,
): string | null {
  const declared = blockEntries(modify?.entries ?? []).filter((e) => e.file === hit.path);
  const names = declared.map((e) => e.test);
  // CT-06zzzzzi (D10-1662): a file-level support entry of the file.
  const support = supportEntries(modify?.entries ?? []).find((e) => e.file === hit.path);
  if (modify === undefined || (names.length === 0 && support === undefined)) return '';
  // CT-06zzzzzzzc (money-codex r1 S1-1): which entries are whole blocks is ruled once, at the merge
  // base (as the record check rules it), and spec_commit → head follows that ruling.
  return declaredHitProblem(
    prDir,
    from,
    head,
    hit,
    declared,
    support,
    wholeAtMergeBase(prDir, modify.base, hit.path, declared),
  );
}

/**
 * CT-06zzzzzzzc (money-codex r1 S1-1): for each block entry of `file`, whether it names a whole
 * block at the merge base `base` (namesWholeBlock, the base's kit for an imported table); false when
 * the file is absent there or cannot be read as tests (the record check says so).
 */
function wholeAtMergeBase(
  prDir: string,
  base: string,
  file: string,
  declared: readonly ModifyExistingBlockDeclaration[],
): boolean[] {
  if (declared.length === 0) return [];
  const text = showOrNull(prDir, base, file);
  return declared.map((e) => {
    if (text === null) return false;
    try {
      return namesWholeBlock(text, e.test, { file, read: (p) => showOrNull(prDir, base, p) });
    } catch {
      return false;
    }
  });
}

/**
 * CT-06zzzzzzzc (money-codex r1 S1-2): why the located whole-block entries among `declared` are
 * refused (wholeBlockEntryProblem: rule_change only, note required), each named; null when none.
 */
function wholeEntriesProblem(
  compared: Extract<ModifiedComparison, { ok: true }>,
  declared: readonly ModifyExistingBlockDeclaration[],
): string | null {
  const why = compared.blocks.flatMap((b, k) => {
    const d = declared[k];
    if (!b.found || b.whole === undefined || d === undefined) return [];
    const bad = wholeBlockEntryProblem(d);
    return bad === null ? [] : [bad];
  });
  return why.length === 0 ? null : `declared in modify_existing, but ${why.join('; ')}`;
}

const OUTSIDE_BLOCKS = 'changed outside the declared blocks';

/**
 * The shape half of modifiedHitProblem (CT-06zzzzzz, D10-2341): why a class 1 hit whose file has
 * modify_existing entries (`declared` block entries, `support` its file-level support entry) is not
 * let through from `from` to `head`, or null when it is. Shared by the
 * land check and --early.
 */
function declaredHitProblem(
  prDir: string,
  from: string,
  head: string,
  hit: { path: string; status: string },
  declared: readonly ModifyExistingBlockDeclaration[],
  support: ModifyExistingSupportDeclaration | undefined,
  wholeAt?: readonly boolean[],
): string | null {
  const names = declared.map((e) => e.test);
  if (hit.status !== 'M') return 'declared in modify_existing, but removed or renamed';
  const before = showOrNull(prDir, from, hit.path);
  const after = showOrNull(prDir, head, hit.path);
  if (before === null || after === null) return 'declared in modify_existing, but unreadable';
  // CT-06zzzzzr (D10-2125 (B), money-codex r1 S2): a table imported from a same-directory kit
  // is read from that side's kit, spec_commit's and the head's (as red-check reads them).
  const modules = sideModules(prDir, from, head, hit.path);
  if (support !== undefined) {
    return supportHitProblem(before, after, support, declared, modules, wholeAt);
  }
  // CT-06zzzzr (D10-1278 ②): a renamed entry's block is its retitle_to at the head.
  const compared = compareModifiedBlocks(
    before,
    after,
    names,
    declared.map((e) => e.retitle_to),
    modules,
    wholeAt,
  );
  if (!compared.ok) return `declared in modify_existing, but ${compared.reason}`;
  const missing = compared.blocks.find((b) => !b.found);
  if (missing !== undefined && !missing.found) {
    return `declared in modify_existing, but "${missing.test}": ${missing.reason}`;
  }
  const whole = wholeEntriesProblem(compared, declared);
  if (whole !== null) return whole;
  if (compared.outside !== null) {
    return `declared in modify_existing, but ${OUTSIDE_BLOCKS}: ${compared.outside}`;
  }
  return null;
}

/**
 * Why the change of a file with a file-level support entry (CT-06zzzzzi, D10-1662 ①③) from
 * `before` to `after` is not let through, or null when it is: its block entries (`declared`) locate
 * their blocks as before (compareModifiedBlocks), no block is added, removed or moved, every
 * changed block has its block entry, and outside the blocks tokens are only inserted, none of a
 * refused kind (compareSupportFile: round 3 / 4, whitelist A; a removed or changed token on an
 * assertion line keeps the round 2 wording). Judged twice
 * (round 2, review-claude-1 S1-1): spec_commit → head for the class 1 hit (modifiedHitProblem),
 * and merge base → head for the file's record (supportRecordProblems).
 * CT-06samples (owner 2026-12-28): under reason rule_change, sample rows added to an ordinary list
 * in the form of its own rows are taken out first (sample-rows.ts); the rest is judged as before.
 */
function supportHitProblem(
  before: string,
  head: string,
  entry: ModifyExistingSupportDeclaration,
  declared: readonly ModifyExistingBlockDeclaration[],
  modules?: ImportedModules,
  wholeAt?: readonly boolean[],
): string | null {
  const after =
    entry.reason === 'rule_change' ? withoutAddedSamples(entry.file, before, head) : head;
  const names = declared.map((e) => e.test);
  const retitles = declared.map((e) => e.retitle_to);
  // CT-06zzzzzzzc (money-codex r1 S1-3): the head index of each whole-block entry's located block.
  let located: (number | undefined)[] = [];
  if (names.length > 0) {
    const compared = compareModifiedBlocks(before, after, names, retitles, modules, wholeAt);
    if (!compared.ok) return `declared in modify_existing, but ${compared.reason}`;
    const missing = compared.blocks.find((b) => !b.found);
    if (missing !== undefined && !missing.found) {
      return `declared in modify_existing, but "${missing.test}": ${missing.reason}`;
    }
    const whole = wholeEntriesProblem(compared, declared);
    if (whole !== null) return whole;
    located = compared.blocks.map((b) => (b.found ? b.whole?.head : undefined));
  }
  const support = compareSupportFile(before, after, names, retitles, located);
  if (!support.ok) return `declared in modify_existing (scope: support), but ${support.reason}`;
  const why = [...support.blocks];
  if (support.assertions.length > 0) {
    why.push(
      `an assertion line changed outside the test blocks (a file-level support entry, CT-06zzzzzi / D10-1662, covers data and calls only; an assertion changes inside a block declared by its own block entry): ${supportLinesText(support.assertions)}`,
    );
  }
  // Round 3 / 4 (D10-1689 whitelist A, D10-1775, D10-1779, D10-1780 ⑦ A): tokens only inserted;
  // CT-06zzzzzj (D10-1795 / D10-1880 / D10-1888): and only those on the allow list.
  if (support.tokens.length > 0) {
    why.push(
      `outside the test blocks a support file may only gain tokens, each on the allow list and none of a refused kind (CT-06zzzzzj, D10-1880 / D10-1888: whole statements — an import with a binding, const <one name> = <expression>, [await] <call of a bare identifier>, <base local>.push(…), export { … } at the end —, arguments, properties or optional parameters appended at the end of a list, names inside import braces, type annotations and optional members; expressions of names, a.b, literals, object / array literals, calls of a bare identifier, Promise.resolve(…), await, operators only in a new const's value; CT-06zzzzzi, D10-1689 / D10-1775: no control flow, conditional, short circuit, optional chain, function, comma expression, test modifier, vi mock, assertion call, name the base file holds, default value, assignment to an existing name, nor any token inside an existing statement holding an assertion call): ${supportTokensText(support.tokens)}`,
    );
  }
  return why.length === 0
    ? null
    : `declared in modify_existing (scope: support), but ${why.join('; ')}`;
}

/** The sha256 of a text as git shows it, lower-case hex (CT-06zzzzzi: support records). */
function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** A lower-case sha256 in hex (CT-06zzzzzi). */
const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Problems of the record of a file-level support entry (CT-06zzzzzi, D10-1662 ④): `{ file, scope:
 * 'support', reason, before_sha256, after_sha256, reverse_red, note? }`, with br (rule_change) or
 * overturned / basis (ruling_correction) as a block record of the same reason. before_sha256 is
 * the file at the merge base, after_sha256 the file at the head (sha256 of the content as git
 * shows it, lower-case hex, compared exactly; a file that is not valid UTF-8 cannot match),
 * reverse_red the full names of at least one test that turns red when the file is put back to the
 * base on the new implementation. A file the same at both ends makes the entry redundant.
 * Round 2 (review-claude-1 S1-1): the change from the merge base to the head is judged as the
 * class 1 hit is (supportHitProblem): assertion lines outside the blocks and undeclared changed
 * blocks are refused, also when they were changed in the rule-test commit.
 */
function supportRecordProblems(
  record: Record<string, unknown>,
  entry: ModifyExistingSupportDeclaration,
  where: string,
  modify: ModifyRequirement,
  prDir: string,
  head: string,
): string[] {
  const problems: string[] = [];
  const at = (field: string, message: string): void => {
    problems.push(`${field}: ${message}`);
  };
  const extra =
    entry.reason === 'rule_change'
      ? ['br']
      : entry.reason === 'ruling_correction'
        ? ['overturned', 'basis']
        : [];
  const allowed = [
    'file',
    'scope',
    'reason',
    'before_sha256',
    'after_sha256',
    'reverse_red',
    'note',
    ...extra,
  ];
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key))
      at(`${where}.${key}`, `unknown field for a support record (${entry.reason})`);
  }
  if (record['file'] !== entry.file) at(`${where}.file`, `must be "${entry.file}" (ledger order)`);
  if (record['scope'] !== 'support') {
    at(`${where}.scope`, 'must be "support": the ledger entry is a file-level support entry');
  }
  if (record['reason'] !== entry.reason) at(`${where}.reason`, `must be "${entry.reason}"`);
  if (entry.reason === 'rule_change') {
    const want = entry.br ?? [];
    const br = record['br'];
    if (
      !Array.isArray(br) ||
      br.length !== want.length ||
      br.some((id: unknown, k) => id !== want[k])
    ) {
      at(
        `${where}.br`,
        `must be ${JSON.stringify(want)}, the ledger entry's br character for character and in order`,
      );
    }
  }
  if (entry.reason === 'ruling_correction') {
    for (const key of ['overturned', 'basis'] as const) {
      if (record[key] !== entry[key]) {
        at(
          `${where}.${key}`,
          `must be ${JSON.stringify(entry[key] ?? '')}, the ledger entry's ${key} character for character`,
        );
      }
    }
  }
  const before = showOrNull(prDir, modify.base, entry.file);
  const after = showOrNull(prDir, head, entry.file);
  if (before === null) at(where, 'the file does not exist at the merge base');
  if (after === null)
    at(where, 'the file is gone at the head (a removal is not a change of a frozen file)');
  if (before !== null && after !== null && before === after) {
    at(where, "the file is the merge base's: the entry is redundant");
  }
  // CT-06zzzzzi round 2 (D10-1662 ①③, review-claude-1 S1-1): the file is judged from the merge
  // base to the head, the two ends of its sha256 record, not only after spec_commit: the rule-test
  // author changes support files in the rule-test commit (base..spec_commit), the usual flow of a
  // task with a rule-test author. Assertion lines outside the blocks, and blocks changed without
  // their own block entry, are refused over that whole range (the spec_commit → head check of the
  // class 1 hits stays as it is).
  if (before !== null && after !== null && before !== after) {
    const declared = blockEntries(modify.entries).filter((e) => e.file === entry.file);
    const why = supportHitProblem(
      before,
      after,
      entry,
      declared,
      sideModules(prDir, modify.base, head, entry.file),
    );
    if (why !== null) at(where, `${entry.file} (merge base → head): ${why}`);
  }
  for (const [key, text, side] of [
    ['before_sha256', before, 'the merge base'],
    ['after_sha256', after, 'the head'],
  ] as const) {
    const value = record[key];
    if (typeof value !== 'string' || !SHA256_HEX.test(value)) {
      at(`${where}.${key}`, `must be the sha256 of the file at ${side}, 64 lower-case hex digits`);
    } else if (text !== null && value !== sha256Hex(text)) {
      at(`${where}.${key}`, `is not the sha256 of the file at ${side}`);
    }
  }
  const reverse = record['reverse_red'];
  if (
    !Array.isArray(reverse) ||
    reverse.length === 0 ||
    reverse.some((name: unknown) => typeof name !== 'string' || name.trim() === '')
  ) {
    at(
      `${where}.reverse_red`,
      'lists the full name of at least one test (non-empty strings) that turns red on the new implementation when the file is put back to the merge base',
    );
  }
  return problems;
}

/**
 * Problems of the evidence's `modify_existing` list against the ledger entries (CT-06zzzg): one
 * record per entry in ledger order, its blocks the actual ones of the merge base and the head.
 * CT-06zzzzzi (D10-1662): a file-level support entry's record is judged by supportRecordProblems.
 */
function modifyRecordProblems(
  value: unknown,
  modify: ModifyRequirement,
  prDir: string,
  head: string,
): string[] {
  const problems: string[] = [];
  const at = (field: string, message: string): void => {
    problems.push(`${field}: ${message}`);
  };
  const field = 'modify_existing';
  const n = modify.entries.length;
  if (!Array.isArray(value)) {
    at(
      field,
      `must list one record per ledger entry (${n}), in ledger order: { file, test, reason, before, after, mutation | removal_check | loops }`,
    );
    return problems;
  }
  if (value.length !== n) {
    at(field, `${value.length} record(s), the ledger declares ${n}: one record per entry`);
  }
  const cache = new Map<string, ModifiedComparison | string>();
  const actual = (file: string): ModifiedComparison | string => {
    const declared = blockEntries(modify.entries).filter((e) => e.file === file);
    let got = cache.get(file);
    if (got === undefined) {
      const before = showOrNull(prDir, modify.base, file);
      const after = showOrNull(prDir, head, file);
      got =
        before === null
          ? 'the file does not exist at the merge base'
          : after === null
            ? 'the file is gone at the head (a removal is not a change of a frozen test)'
            : compareModifiedBlocks(
                before,
                after,
                declared.map((e) => e.test),
                // CT-06zzzzr (D10-1278 ②): a renamed entry's block is its retitle_to at the head.
                declared.map((e) => e.retitle_to),
                // CT-06zzzzzr (D10-2125 (B)): kit tables read from the merge base and the head.
                sideModules(prDir, modify.base, head, file),
              );
      cache.set(file, got);
    }
    return got;
  };
  modify.entries.forEach((entry, i) => {
    const where = `${field}[${i}]`;
    const record: unknown = value[i];
    if (!isRecord(record)) {
      if (i < value.length) at(where, 'must be an object');
      return;
    }
    // CT-06zzzzzi (D10-1662 ④): a file-level support entry has its own record.
    if (isSupportEntry(entry)) {
      problems.push(...supportRecordProblems(record, entry, where, modify, prDir, head));
      return;
    }
    // CT-06zzzzw (D10-1299 ③): a rule_change record has the reverse check in `mutation`, as
    // tighten_only, and repeats the ledger's `br`; only flake_fix has `loops`. CT-06zzzzzzzt
    // (D10-3873): a rule_change record may carry `removal_check` instead of `mutation`.
    const extra =
      entry.reason === 'tighten_only'
        ? ['mutation']
        : entry.reason === 'rule_change'
          ? ['mutation', 'removal_check', 'br']
          : entry.reason === 'ruling_correction'
            ? ['mutation', 'overturned', 'basis']
            : ['loops'];
    // CT-06zzzzr (D10-1278 ②): retitle_to only for an entry that renames its test.
    const allowed = ['file', 'test', 'reason', 'before', 'after', 'note', ...extra];
    if (entry.retitle_to !== undefined) allowed.push('retitle_to');
    for (const key of Object.keys(record)) {
      if (!allowed.includes(key)) {
        at(
          `${where}.${key}`,
          key === 'retitle_to'
            ? 'unknown field: the ledger entry does not rename its test (no retitle_to)'
            : key === 'removal_check'
              ? `unknown field for a ${entry.reason} record: removal_check is only allowed on a rule_change record`
              : `unknown field for a ${entry.reason} record`,
        );
      }
    }
    if (record['file'] !== entry.file)
      at(`${where}.file`, `must be "${entry.file}" (ledger order)`);
    if (record['test'] !== entry.test)
      at(`${where}.test`, `must be "${entry.test}" (ledger order)`);
    if (record['reason'] !== entry.reason) at(`${where}.reason`, `must be "${entry.reason}"`);
    if (entry.retitle_to !== undefined && record['retitle_to'] !== entry.retitle_to) {
      at(`${where}.retitle_to`, `must be "${entry.retitle_to}" (ledger)`);
    }
    if (entry.reason === 'rule_change') {
      const want = entry.br ?? [];
      const br = record['br'];
      if (
        !Array.isArray(br) ||
        br.length !== want.length ||
        br.some((id: unknown, k) => id !== want[k])
      ) {
        at(
          `${where}.br`,
          `must be ${JSON.stringify(want)}, the ledger entry's br character for character and in order`,
        );
      }
    }
    // CT-06zzzzzh (D10-1580): a ruling_correction record repeats the ledger's overturned and basis.
    if (entry.reason === 'ruling_correction') {
      for (const key of ['overturned', 'basis'] as const) {
        if (record[key] !== entry[key]) {
          at(
            `${where}.${key}`,
            `must be ${JSON.stringify(entry[key] ?? '')}, the ledger entry's ${key} character for character`,
          );
        }
      }
    }
    const found = actual(entry.file);
    // The block's texts at the merge base and the head, once located and changed.
    let located: { before: string; after: string } | null = null;
    const block =
      typeof found === 'string' || !found.ok
        ? null
        : found.blocks.find((b) => b.test === entry.test);
    if (typeof found === 'string' || !found.ok) {
      at(
        where,
        `the declared block cannot be located: ${typeof found === 'string' ? found : found.reason}`,
      );
    } else if (block === undefined || block === null || !block.found) {
      at(
        where,
        `the declared block cannot be located: ${block?.found === false ? block.reason : 'not found'}`,
      );
    } else if (!block.changed) {
      at(where, "the declared block is the merge base's: the entry is redundant");
    } else {
      located = { before: block.before, after: block.after };
      // CT-06zzzzzzzc (D10-2559 B): a whole-block entry takes rule_change only, its note required.
      const whole = block.whole === undefined ? null : wholeBlockEntryProblem(entry);
      if (whole !== null) at(where, whole);
      if (record['before'] !== block.before) {
        at(
          `${where}.before`,
          "must be the block's text at the merge base, character for character",
        );
      }
      if (record['after'] !== block.after) {
        at(`${where}.after`, "must be the block's text at the head, character for character");
      }
    }
    const mutationProblem = (): void => {
      const mutation = record['mutation'];
      const good =
        Array.isArray(mutation) &&
        mutation.length > 0 &&
        mutation.every(
          (m) =>
            isRecord(m) &&
            Object.keys(m).every((k) => k === 'mutant' || k === 'result') &&
            typeof m['mutant'] === 'string' &&
            m['mutant'].trim() !== '' &&
            m['result'] === 'killed',
        );
      if (!good) {
        at(
          `${where}.mutation`,
          entry.reason === 'tighten_only'
            ? 'a tighten_only record lists at least one { mutant, result: "killed" }: a mutant the tightened test kills and the old one did not'
            : `a ${entry.reason} record lists at least one { mutant, result: "killed" }: the reverse check, the implementation put back to the old rule turns the changed test red`,
        );
      }
    };
    if (entry.reason === 'rule_change') {
      // CT-06zzzzzzzt (D10-3873): exactly one of mutation and removal_check; the removal_check
      // only for a block that removes whole statements only (tools/guard/lib/removal-only.ts),
      // its record's note required.
      const hasMutation = record['mutation'] !== undefined;
      const hasRemoval = record['removal_check'] !== undefined;
      if (!hasMutation && !hasRemoval) {
        at(
          `${where}.mutation`,
          'a rule_change record has exactly one of mutation (at least one { mutant, result: "killed" }: the reverse check, the implementation put back to the old rule turns the changed test red) and removal_check ({ control, run, tree, result: "red" }, for a block that only removes whole statements): neither is given',
        );
      } else if (hasMutation && hasRemoval) {
        at(
          where,
          'a rule_change record has exactly one of mutation and removal_check: both are given',
        );
      }
      if (hasMutation) mutationProblem();
      if (hasRemoval) {
        const check = `${where}.removal_check`;
        problems.push(...removalCheckShapeProblems(record['removal_check'], check));
        const note = record['note'];
        if (typeof note !== 'string' || note.trim() === '') {
          at(
            `${where}.note`,
            'a record with removal_check must say in a non-empty note why the block only removes and what the removed statements were',
          );
        }
        if (located !== null) {
          for (const problem of removalOnlyProblems(located.before, located.after)) {
            at(
              check,
              `the block does not only remove whole statements (such a block needs mutation killed): ${problem}`,
            );
          }
        }
      }
    } else if (entry.reason === 'tighten_only' || entry.reason === 'ruling_correction') {
      mutationProblem();
    } else {
      const loops = record['loops'];
      const good =
        isRecord(loops) &&
        Object.keys(loops).every((k) => ['runs', 'all_green', 'where'].includes(k)) &&
        typeof loops['runs'] === 'number' &&
        Number.isInteger(loops['runs']) &&
        loops['runs'] >= MODIFY_LOOPS_MIN &&
        loops['all_green'] === true &&
        typeof loops['where'] === 'string' &&
        loops['where'].trim() !== '';
      if (!good) {
        at(
          `${where}.loops`,
          `a flake_fix record says { runs: an integer ≥ ${MODIFY_LOOPS_MIN}, all_green: true, where: e.g. "local container" }`,
        );
      }
    }
  });
  return problems;
}

// TODO(规划/11 §3.2, §4.5): accept `mode: ci` records (browser tests) once the CI evidence archive
// rebate-private/ci-evidence/<run_id>/ is connected: bind run_url, run_id, run_attempt, workflow,
// job, commit, tree and report_sha256 to the archived run and report, parse the report (tests
// that ran, failure causes, skipped count) and an allow-list of browser jobs — blocked on the
// archive (records-from-junit.ts) and the browser workflow (Codex review CR2-06).
export const CI_REFUSED =
  'CI 证据归档未接入，暂不接受 mode: ci 记录（规划/11 §3.2；Codex 评审 CR2-06）';

/**
 * Whether the evidence may record a handover (规划/11 §2.5): computed in checkEvidence from the
 * ledger (trusted root, else the head) and the changed paths; absent means refused.
 */
export type HandoverPolicy = {
  allowed: boolean;
  reason: string;
  /** The ledger's implementation paths: the handover commit must change only these. */
  paths: readonly string[];
};

/** Subject marker of the handover implementation commit (tools/agent/README.md §11 item 2). */
export const HANDOVER_MARKER = '(handover, Codex)';

/** Files changed by a single-parent commit; null for a merge, a root commit or an unknown id. */
function commitFiles(prDir: string, commit: string): string[] | null {
  const parents = tryGit(['rev-list', '--parents', '-n', '1', commit, '--'], { cwd: prDir });
  if (parents.status !== 0 || parents.stdout.trim().split(' ').length !== 2) return null;
  const res = tryGit(
    [
      '-c',
      'core.quotepath=false',
      'diff-tree',
      '-r',
      '-z',
      '--name-only',
      '--no-commit-id',
      '--no-renames',
      commit,
      '--',
    ],
    { cwd: prDir },
  );
  return res.status === 0 ? res.stdout.split('\0').filter((f) => f !== '') : null;
}

/** What the red-run requirement of a task needs (CR2-05). */
export type RedRequirement = {
  required: boolean;
  /** Rule-test files the task added inside its test_paths, base..spec_commit. */
  expected: string[];
  /**
   * CT-06r: the red exemptions the trusted ledger declares (`red_exempt`) and who wrote the rule
   * tests; absent or 0 declared: no confirmation required.
   */
  declared?: { count: number; tester: TaskFile['tester']; outside?: number };
  /**
   * CT-06zzze (D10-657): the kept rows of split .each tables the trusted ledger declares
   * (`red_exempt_rows`); absent when none: no confirmation required.
   */
  rows?: { count: number; tester: TaskFile['tester'] };
  /**
   * CT-06zxc (review r1 S2-1): the ledger's renames that hit a rule-test file of the task (in
   * ledger order) and the files they leave out of the expected list; absent when none hit: no
   * confirmation required.
   */
  renames?: { hit: RenameDeclaration[]; left_out: string[]; tester: TaskFile['tester'] };
  /**
   * CT-06zxe (D10-371): the ledger's registered expected values that apply to a rule-test file of
   * the task (in ledger order); absent when none: no confirmation required.
   */
  expectedValues?: { hit: ExpectedValueDeclaration[]; tester: TaskFile['tester'] };
};

/** Who produced a review: the reviewer values an evidence entry may carry. */
export const REVIEWERS = ['codex', 'claude', 'claude-independent'] as const;
/** review_type of a rule-test review: it is not a code review and never fills a required side. */
const SPEC_TEST_REVIEW = 'spec-test';

/**
 * What the `model` of an entry must look like, by engine. Owner decision 2026-12-25
 * (ops/approvals.yaml ids 299 and 300): the repository fixes no version of either family; an entry
 * records the model of its run (`model` in the run's meta.json) by its full name. The families do
 * not overlap, so an independent Claude review cannot pass for a Codex one by its fields, nor the
 * other way round (#1046 r1 S2), and a bare alias such as `opus` passes for neither. The
 * orchestrator's Claude subagent (engine claude) has no pattern.
 */
const ENGINE_MODEL_PATTERNS: Readonly<
  Record<string, { pattern: RegExp; family: string; example: string; approval: number }>
> = {
  codex: { pattern: /^gpt-\S+$/, family: 'Codex', example: 'gpt-…', approval: 300 },
  'claude-independent': {
    pattern: /^claude-\S+$/,
    family: 'Claude',
    example: 'claude-…',
    approval: 299,
  },
};

/**
 * ops/approvals.yaml id 36: every review entry (and spec_test_review) names the engine that
 * produced it, equal to its reviewer; a codex or claude-independent entry also names the model that
 * ran, of that engine's own family (ENGINE_MODEL_PATTERNS). Returns the problem or null.
 */
export function engineProblem(entry: Record<string, unknown>): string | null {
  const reviewer = entry['reviewer'];
  const engine = entry['engine'];
  if (!Object.hasOwn(entry, 'engine')) {
    return (
      `must be ${JSON.stringify(reviewer)} (every review entry names the engine that produced it, ` +
      'ops/approvals.yaml id 36)'
    );
  }
  if (!(REVIEWERS as readonly unknown[]).includes(engine)) {
    return `must be one of ${REVIEWERS.join(', ')} (got ${JSON.stringify(engine)})`;
  }
  if (engine !== reviewer) {
    return (
      `engine ${String(engine)} does not match reviewer ${JSON.stringify(reviewer)}: record ` +
      'the review under the engine that produced it (an independent Claude review is ' +
      'reviewer "claude-independent", never codex; ops/approvals.yaml id 36)'
    );
  }
  const rule = ENGINE_MODEL_PATTERNS[String(engine)];
  if (rule === undefined) return null;
  const named = entry['model'];
  // An engine name ("claude-independent") may match a pattern but is no model.
  const isName = typeof named === 'string' && !(REVIEWERS as readonly string[]).includes(named);
  if (isName && rule.pattern.test(named)) return null;
  return (
    `engine ${String(engine)} runs a ${rule.family} model: the entry must say the model that ran, ` +
    `"${rule.example}" (\`model\` in the run's meta.json; ops/approvals.yaml id ${rule.approval}) ` +
    `(got ${JSON.stringify(named)})`
  );
}

/**
 * Who may review the rule tests of a ledger tester (CT-06r): the other side (codex → claude,
 * claude → codex), or a fresh independent Claude context (ops/approvals.yaml id 36). The tests of
 * an independent Claude call are confirmed by Codex first (cross-engine), and also by another
 * independent Claude call or the orchestrator's Claude (CT-06zzzzm, D10-896 ① / D10-1080; the
 * claude-only rule of D10-848 is void). The first entry is the side the messages name.
 */
export function specTestReviewers(tester: TaskFile['tester']): string[] {
  if (tester === 'claude') return ['codex', 'claude-independent'];
  if (tester === 'claude-independent') return ['codex', 'claude-independent', 'claude'];
  return ['claude', 'claude-independent'];
}

/**
 * Whether `value` confirms exactly these renames (CT-06zxc): a mapping with only `pairs` (the
 * pairs that hit, each `{ from, to }`, in ledger order) and `left_out` (the files left out of the
 * expected list, any order), nothing missing and nothing more.
 */
export function renamesConfirmed(
  value: unknown,
  pairs: readonly RenameDeclaration[],
  leftOut: readonly string[],
): boolean {
  if (!isRecord(value)) return false;
  if (Object.keys(value).some((k) => k !== 'pairs' && k !== 'left_out')) return false;
  const got = value['pairs'];
  const files = value['left_out'];
  if (!Array.isArray(got) || !Array.isArray(files)) return false;
  if (got.length !== pairs.length) return false;
  const pairOk = got.every((g, i) => {
    const want = pairs[i];
    return (
      isRecord(g) &&
      want !== undefined &&
      Object.keys(g).length === 2 &&
      g['from'] === want.from &&
      g['to'] === want.to
    );
  });
  if (!pairOk) return false;
  if (!files.every((f) => typeof f === 'string')) return false;
  const a = [...(files as string[])].sort();
  const b = [...leftOut].sort();
  return a.length === b.length && a.every((f, i) => f === b[i]);
}

/**
 * Whether `value` confirms exactly these expected values (CT-06zxe): a mapping with only
 * `entries`, each `{ file, helper, from, to }` equal to the entry that applies, in ledger order.
 */
export function expectedValuesConfirmed(
  value: unknown,
  entries: readonly ExpectedValueDeclaration[],
): boolean {
  if (!isRecord(value)) return false;
  if (Object.keys(value).some((k) => k !== 'entries')) return false;
  const got = value['entries'];
  if (!Array.isArray(got) || got.length !== entries.length) return false;
  return got.every((g, i) => {
    const want = entries[i];
    return (
      isRecord(g) &&
      want !== undefined &&
      Object.keys(g).length === 4 &&
      g['file'] === want.file &&
      g['helper'] === want.helper &&
      g['from'] === want.from &&
      g['to'] === want.to
    );
  });
}

/** The switch of the long-run source check, read from the trusted root only (CT-06zzzzzzzu). */
export const LONGRUN_SOURCE_FILE = 'tools/ci/longrun-source.json';

/** Keys a long-run record of each mode may have; anything else is refused, whatever its value. */
const LONGRUN_KEYS: ReadonlyMap<unknown, readonly string[]> = new Map([
  ['ci', ['mode', 'passed', 'runs', 'job', 'head', 'tree', 'note']],
  ['local', ['mode', 'passed', 'runs', 'log', 'seed', 'files', 'tests', 'tree', 'note']],
  ['required-check', ['mode', 'check', 'tree', 'note']],
]);
const LONGRUN_JOB =
  /^https:\/\/github\.com\/haoyu8962-netizen\/rebate-platform\/actions\/runs\/[0-9]+\/job\/[0-9]+$/;
/** Exactly 40 hex digits: SHA above also takes longer ids. */
const LONGRUN_HEAD = /^[0-9a-f]{40}$/;
/**
 * A path under couli-runs/, no backslash and no white space (`..` and a last segment that names a
 * directory, LONGRUN_LOG_DIR, are looked for apart).
 */
const LONGRUN_LOG = /^couli-runs\/[^\\\s\p{White_Space}]+$/u;
/** The last segment is empty or exactly `.`: a directory, not a log file. */
const LONGRUN_LOG_DIR = /\/\.?$/;

/**
 * Whether the trusted root asks for the source of the long run. Absent file: off. Present: on, and
 * `problem` says why when it is not a JSON object with `required: true` (fail-closed: it cannot
 * be switched off by its content, nor by being unreadable or a dangling link).
 */
function longrunSourceSwitch(trusted: string): { on: boolean; problem: string | null } {
  const file = join(trusted, LONGRUN_SOURCE_FILE);
  if (lstatSync(file, { throwIfNoEntry: false }) === undefined) return { on: false, problem: null };
  const bad = (why: string): { on: boolean; problem: string | null } => ({
    on: true,
    problem: `${LONGRUN_SOURCE_FILE} (trusted root, longrun): must be {"required": true}: ${why}`,
  });
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    return bad(err instanceof Error ? err.message : String(err));
  }
  if (!isRecord(value)) return bad('not a JSON object');
  if (value['required'] !== true) return bad(`required is ${JSON.stringify(value['required'])}`);
  return { on: true, problem: null };
}

/**
 * The source of the long run (CT-06zzzzzzzu, D10-3956 / D10-3972 / D10-3974; the header says what
 * each mode needs). Called by checkEvidence when the trusted switch is on, next to
 * evidenceProblems, which judges `tree` (every mode) and `passed` (ci, local: true).
 */
export function longrunSourceProblems(longrun: unknown): string[] {
  if (!isRecord(longrun)) {
    return ['longrun: must be an object with mode ci, local or required-check'];
  }
  const problems: string[] = [];
  const at = (field: string, message: string): void => {
    problems.push(`longrun.${field}: ${message} (got ${JSON.stringify(longrun[field])})`);
  };
  const mode = longrun['mode'];
  const keys = LONGRUN_KEYS.get(mode);
  if (keys === undefined) {
    at('mode', 'must be "ci", "local" or "required-check"');
    return problems;
  }
  for (const key of Object.keys(longrun)) {
    if (!keys.includes(key)) at(key, `not allowed with mode ${String(mode)} (${keys.join(', ')})`);
  }
  if (mode === 'required-check') {
    if (longrun['check'] !== 'longrun-props') at('check', 'must be "longrun-props"');
    return problems;
  }
  const runs = longrun['runs'];
  if (!Number.isInteger(runs) || Number(runs) <= 0) at('runs', 'must be a positive integer');
  if (mode === 'ci') {
    const job = longrun['job'];
    if (typeof job !== 'string' || !LONGRUN_JOB.test(job)) {
      at(
        'job',
        'must be https://github.com/haoyu8962-netizen/rebate-platform/actions/runs/<digits>/job/<digits>',
      );
    }
    const head = longrun['head'];
    if (typeof head !== 'string' || !LONGRUN_HEAD.test(head)) {
      at('head', 'must be the commit the job checked out, exactly 40 lower-case hex digits');
    }
    return problems;
  }
  const log = longrun['log'];
  if (
    typeof log !== 'string' ||
    !LONGRUN_LOG.test(log) ||
    log.includes('..') ||
    LONGRUN_LOG_DIR.test(log)
  ) {
    at(
      'log',
      'must be a file path under couli-runs/ without "..", backslash or white space, its last segment neither empty nor "."',
    );
  }
  if (Object.hasOwn(longrun, 'seed') && !Number.isInteger(longrun['seed'])) {
    at('seed', 'must be an integer when given');
  }
  return problems;
}

/** Validates one evidence document against the PR; returns the problems found. */
export function evidenceProblems(
  doc: unknown,
  ctx: {
    prDir: string;
    head: string;
    task: string;
    cfg: ProtectedConfig;
    /** The red-run requirement (absent: required, no expected files: fail-closed). */
    red?: RedRequirement;
    /** Whether a handover may be recorded (absent: refused, the normal reviews required). */
    handover?: HandoverPolicy;
    /**
     * Who implemented, from the task ledger's `impl` (ops/approvals.yaml id 27: the side that did
     * not implement must review). `unknown` (ledger unreadable) requires both reviews.
     * Absent: claude (the default split, Opus implements).
     */
    implementer?: 'claude' | 'codex' | 'unknown';
    /** Why the implementer is what it is, for the error message (absent: the implementer). */
    implementerWhy?: string;
    /**
     * CT-06zzzg (D10-701): the task ledger's modify_existing; absent
     * when the ledger declares none (an evidence modify_existing list is then refused).
     */
    modify?: ModifyRequirement;
    /**
     * CT-06zzzzzzzu: the trusted switch asks for the source of the long run, so a required-check
     * record (longrunSourceProblems) needs no `passed`; absent: `passed` is always required.
     */
    longrunSource?: boolean;
  },
): string[] {
  const problems: string[] = [];
  if (!isRecord(doc)) return ['evidence is not a JSON object'];
  const at = (field: string, message: string): void => {
    problems.push(`${field}: ${message}`);
  };

  if (doc['task'] !== ctx.task)
    at('task', `must be "${ctx.task}" (got ${JSON.stringify(doc['task'])})`);

  const specRefHead = (showOrNull(ctx.prDir, ctx.head, 'SPEC_REF') ?? '').trim();
  if (typeof doc['spec_ref'] !== 'string' || !SHA.test(doc['spec_ref'])) {
    at('spec_ref', 'must be the 40-hex planning commit');
  } else if (doc['spec_ref'] !== specRefHead) {
    at('spec_ref', `differs from SPEC_REF of the head (${specRefHead || 'missing'})`);
  }

  const specCommit = doc['spec_commit'];
  if (typeof specCommit !== 'string' || !SHORT_SHA.test(specCommit)) {
    at('spec_commit', 'must be the rule-test commit id');
  } else {
    if (!isAncestor(ctx.prDir, specCommit, ctx.head)) {
      at('spec_commit', `${specCommit} is not an ancestor of the head ${ctx.head}`);
    } else {
      // CT-06zzzg (D10-701): a declared change of frozen tests lying wholly inside the declared
      // blocks is no hit (modifiedHitProblem).
      const changed = class1Hits(ctx.prDir, specCommit, ctx.head, ctx.cfg)
        .map((c) => ({
          hit: c,
          why: modifiedHitProblem(ctx.prDir, specCommit, ctx.head, c, ctx.modify),
        }))
        .filter((c) => c.why !== null)
        .map((c) => `${c.hit.path} (${c.hit.status})${c.why === '' ? '' : ` [${c.why}]`}`);
      if (changed.length > 0) {
        at('spec_commit', `rule tests changed after the rule-test commit: ${changed.join(', ')}`);
      }
    }
  }

  // CT-06zzzg (D10-701): declared changes of frozen tests need their record.
  if (ctx.modify !== undefined) {
    problems.push(...modifyRecordProblems(doc['modify_existing'], ctx.modify, ctx.prDir, ctx.head));
  } else if (doc['modify_existing'] !== undefined) {
    at(
      'modify_existing',
      'the task ledger declares no modify_existing: a record without a ledger entry is refused',
    );
  }

  const evidencePath = `ops/evidence/${ctx.task}.json`;
  const headTree = headTreeWithoutEvidence(ctx.prDir, ctx.head, evidencePath);
  const runs = doc['runs'];
  if (!Array.isArray(runs)) {
    at('runs', 'must be a list (empty when no container run is recorded)');
  } else {
    let verifiedRed = false;
    const red = ctx.red ?? { required: true, expected: [] };
    runs.forEach((run, i) => {
      if (!isRecord(run)) {
        at(`runs[${i}]`, 'must be an object');
        return;
      }
      const mode = run['mode'];
      const exit = run['exit_code'];
      const tree = run['tree'];
      if (mode === 'ci') {
        at(`runs[${i}].mode`, CI_REFUSED);
        return;
      }
      if (mode === 'host') {
        at(`runs[${i}].mode`, 'host results are not accepted (规划/11 §2.3 第 7 步, §8)');
        return;
      }
      if (mode !== 'container') {
        at(`runs[${i}].mode`, 'must be container or ci');
        return;
      }
      if (typeof exit !== 'number') at(`runs[${i}].exit_code`, 'must be a number');
      if (typeof tree !== 'string' || !SHA.test(tree)) at(`runs[${i}].tree`, 'must be a tree hash');
      const script = run['script'];
      if (script === 'verify') {
        // Optional since the required CI checks are the verification; a listed run must not
        // pretend: green, on the head tree (without the evidence file).
        if (exit !== 0 || tree !== headTree) {
          at(
            `runs[${i}]`,
            `a listed container verify run must have exit code 0 on the head tree ${headTree ?? '(unknown)'} ` +
              '(or leave it out: the required CI checks are the full verification, ops/approvals.yaml id 21)',
          );
        }
      } else if (script === 'red') {
        // The isolated red run (verify-container.sh --red): red-check passed on the spec_commit tree.
        const specTree =
          typeof specCommit === 'string' && SHORT_SHA.test(specCommit)
            ? treeOf(ctx.prDir, specCommit)
            : null;
        if (exit !== 0)
          at(`runs[${i}].exit_code`, 'a red run counts only when red-check passed (0)');
        if (specTree === null || tree !== specTree) {
          at(
            `runs[${i}].tree`,
            `a red run must have run on the spec_commit tree ${specTree ?? '(unknown)'}`,
          );
        }
        const redTests = run['red_tests'];
        const listed = run['expected'];
        const before = problems.length;
        if (!Array.isArray(redTests) || redTests.length === 0) {
          at(`runs[${i}].red_tests`, 'must list the tests that were red');
        }
        // Coverage (CR2-05): every rule-test file the task added ran and has a red test.
        for (const file of red.expected) {
          if (!Array.isArray(listed) || !listed.includes(file)) {
            at(`runs[${i}].expected`, `does not cover ${file}, a rule-test file the task added`);
          } else if (
            !Array.isArray(redTests) ||
            !redTests.some((t) => typeof t === 'string' && t.startsWith(`${file} > `))
          ) {
            at(`runs[${i}].red_tests`, `no red test of ${file}`);
          }
        }
        if (problems.length === before && exit === 0 && specTree !== null && tree === specTree) {
          verifiedRed = true;
        }
      } else if (script === 'verify:fast') {
        at(
          `runs[${i}].script`,
          "verify:fast is the implementer's own check, not the verification (only `verify` counts)",
        );
      } else {
        at(
          `runs[${i}].script`,
          'must be verify or red (tools/ops/verify-container.sh result.json)',
        );
      }
    });
    // CT-06r: declared red exemptions need the rule-test reviewer's confirmation on record.
    if (
      red.required &&
      red.declared !== undefined &&
      (red.declared.count > 0 || (red.declared.outside ?? 0) > 0)
    ) {
      const reviewers = specTestReviewers(red.declared.tester);
      // The message names the usual side; an independent Claude confirmation is accepted too.
      const reviewer = reviewers[0] ?? 'claude';
      const field = 'spec_test_review';
      const outside =
        (red.declared.outside ?? 0) > 0
          ? ` and ${red.declared.outside} file(s) whose code outside the tests changed (red_exempt_outside, CT-06zzzc)`
          : '';
      const want = `the ledger declares ${red.declared.count} red exemption(s) (red_exempt, CT-06r)${outside}: the rule-test reviewer (${reviewer}) must confirm them in ${field} (reviewer ${reviewer}, last_verdict pass, red_exempt_confirmed true)`;
      const review = doc[field];
      if (!isRecord(review)) {
        at(field, want);
      } else {
        if (!reviewers.includes(String(review['reviewer']))) at(`${field}.reviewer`, want);
        const engine = engineProblem(review);
        if (engine !== null) at(`${field}.engine`, engine);
        if (review['last_verdict'] !== 'pass') at(`${field}.last_verdict`, want);
        if (review['red_exempt_confirmed'] !== true) at(`${field}.red_exempt_confirmed`, want);
      }
    }
    // CT-06zzze (D10-657): declared kept rows of split .each tables need the rule-test reviewer's
    // confirmation on record, as red_exempt.
    if (red.required && red.rows !== undefined && red.rows.count > 0) {
      const reviewers = specTestReviewers(red.rows.tester);
      const reviewer = reviewers[0] ?? 'claude';
      const field = 'spec_test_review';
      const want = `the ledger declares ${red.rows.count} kept row(s) of split .each tables (red_exempt_rows, CT-06zzze): the rule-test reviewer (${reviewer}) must confirm them one by one in ${field} (reviewer ${reviewer}, last_verdict pass, red_exempt_rows_confirmed true)`;
      const review = doc[field];
      if (!isRecord(review)) {
        at(field, want);
      } else {
        if (!reviewers.includes(String(review['reviewer']))) at(`${field}.reviewer`, want);
        const engine = engineProblem(review);
        if (engine !== null) at(`${field}.engine`, engine);
        if (review['last_verdict'] !== 'pass') at(`${field}.last_verdict`, want);
        if (review['red_exempt_rows_confirmed'] !== true) {
          at(`${field}.red_exempt_rows_confirmed`, want);
        }
      }
    }
    // CT-06zxc (review r1 S2-1): renames that hit a rule-test file need the rule-test reviewer's
    // confirmation, pair by pair and file by file: `renames_confirmed` lists exactly the pairs
    // that hit and the files left out, so a rename cannot slip through unseen.
    if (red.required && red.renames !== undefined) {
      const reviewers = specTestReviewers(red.renames.tester);
      const reviewer = reviewers[0] ?? 'claude';
      const field = 'spec_test_review';
      const pairs = red.renames.hit.map((r) => ({ from: r.from, to: r.to }));
      const leftOut = [...red.renames.left_out].sort();
      const want = `the ledger's renames hit ${pairs.length} pair(s) and leave ${leftOut.length} file(s) out of the expected list (renames, CT-06zxc): the rule-test reviewer (${reviewer}) must confirm them in ${field} (reviewer ${reviewer}, last_verdict pass, renames_confirmed { pairs: ${JSON.stringify(pairs)}, left_out: ${JSON.stringify(leftOut)} })`;
      const review = doc[field];
      if (!isRecord(review)) {
        at(field, want);
      } else {
        if (!reviewers.includes(String(review['reviewer']))) at(`${field}.reviewer`, want);
        const engine = engineProblem(review);
        if (engine !== null) at(`${field}.engine`, engine);
        if (review['last_verdict'] !== 'pass') at(`${field}.last_verdict`, want);
        if (!renamesConfirmed(review['renames_confirmed'], pairs, leftOut)) {
          at(`${field}.renames_confirmed`, want);
        }
      }
    }
    // CT-06zxe (D10-371): registered expected values that apply need the rule-test reviewer's
    // confirmation entry by entry (only an expected value changed; the affected tests are right).
    if (red.required && red.expectedValues !== undefined) {
      const reviewers = specTestReviewers(red.expectedValues.tester);
      const reviewer = reviewers[0] ?? 'claude';
      const field = 'spec_test_review';
      const entries = red.expectedValues.hit.map((e) => ({
        file: e.file,
        helper: e.helper,
        from: e.from,
        to: e.to,
      }));
      const want = `the ledger's expected_values apply ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} (CT-06zxe, D10-371): the rule-test reviewer (${reviewer}) must confirm them in ${field} (reviewer ${reviewer}, last_verdict pass, expected_values_confirmed { entries: ${JSON.stringify(entries)} })`;
      const review = doc[field];
      if (!isRecord(review)) {
        at(field, want);
      } else {
        if (!reviewers.includes(String(review['reviewer']))) at(`${field}.reviewer`, want);
        const engine = engineProblem(review);
        if (engine !== null) at(`${field}.engine`, engine);
        if (review['last_verdict'] !== 'pass') at(`${field}.last_verdict`, want);
        if (!expectedValuesConfirmed(review['expected_values_confirmed'], entries)) {
          at(`${field}.expected_values_confirmed`, want);
        }
      }
    }
    if (red.required && red.expected.length === 0) {
      at(
        'runs',
        'the task added no rule-test file inside its test_paths before spec_commit: nothing was shown red',
      );
    } else if (red.required && !verifiedRed) {
      at(
        'runs',
        'no valid red run (container, script red, red-check passed on the spec_commit tree, ' +
          'covering every rule-test file the task added): the rule tests were never shown red ' +
          '(规划/11 §2.3 第 3 步; tools/ops/verify-container.sh --red)',
      );
    }
  }

  // Handover (规划/11 §2.5 超限换家; tools/agent/README.md §11 item 2, CR-09): after Opus used up
  // its implementation rounds, Codex implemented once and the reviewing side switched to Claude —
  // Codex never reviews its own implementation. Only for a task below RV2 that changes no money /
  // attribution implementation path (RV2 不换家, hard rule 3; ctx.handover). The evidence names the
  // handover commit: a single-parent commit after spec_commit on the head that changes paths of
  // the task ledger only (and its ledger file) and whose subject carries the handover marker. Every
  // Claude review (other than spec-test) bound to that commit or a later ancestor of the head must
  // pass with the funds checklist, and after it only the task's evidence and ledger files change.
  // A Codex entry is the review from before the handover and is not checked. Any defect keeps the
  // normal reviews required.
  const handover = doc['handover'];
  let handoverCommit: string | null = null;
  if (handover !== undefined) {
    const policy = ctx.handover ?? { allowed: false, reason: 'no handover policy', paths: [] };
    if (!isRecord(handover)) {
      at('handover', 'must be an object {implementer, commit, note}');
    } else if (!policy.allowed) {
      at(
        'handover',
        `not allowed: ${policy.reason} (规划/11 §2.5 RV2 不换家, hard rule 3); the normal reviews ` +
          'stay required (drop the handover record and record the reviews)',
      );
    } else {
      let valid = true;
      if (handover['implementer'] !== 'codex') {
        at('handover.implementer', 'must be "codex"');
        valid = false;
      }
      const note = handover['note'];
      if (typeof note !== 'string' || note.trim() === '') {
        at('handover.note', 'must say why');
        valid = false;
      }
      const commit = handover['commit'];
      const spec = doc['spec_commit'];
      if (typeof commit !== 'string' || !COMMIT_ID.test(commit)) {
        at('handover.commit', 'must be the handover implementation commit id');
      } else if (!isAncestor(ctx.prDir, commit, ctx.head)) {
        at('handover.commit', `${commit} is not an ancestor of the head ${ctx.head}`);
      } else if (
        typeof spec !== 'string' ||
        !COMMIT_ID.test(spec) ||
        !isAncestor(ctx.prDir, spec, commit) ||
        isAncestor(ctx.prDir, commit, spec)
      ) {
        at('handover.commit', `${commit} is not after the rule-test commit`);
      } else {
        const files = commitFiles(ctx.prDir, commit);
        const ledgerFile = `ops/tasks/${ctx.task}.yaml`;
        const outside = (files ?? []).filter(
          (f) => f !== ledgerFile && !matchesAny(f, policy.paths),
        );
        if (files === null) {
          at('handover.commit', `${commit} must be a single-parent commit`);
        } else if (!files.some((f) => matchesAny(f, policy.paths))) {
          at('handover.commit', `${commit} changes no implementation path of the task ledger`);
        } else if (outside.length > 0) {
          at(
            'handover.commit',
            `${commit} changes paths outside the task ledger: ${outside.join(', ')}`,
          );
        } else if (
          !tryGit(['log', '-1', '--format=%s', commit, '--'], { cwd: ctx.prDir }).stdout.includes(
            HANDOVER_MARKER,
          )
        ) {
          at(
            'handover.commit',
            `${commit} subject does not carry the handover marker "${HANDOVER_MARKER}"`,
          );
        } else if (valid) {
          handoverCommit = commit;
        }
      }
    }
  }

  const reviews = doc['reviews'];
  if (!Array.isArray(reviews)) {
    at('reviews', 'must be a list');
  } else if (handoverCommit !== null) {
    const from = handoverCommit;
    const own = [`ops/evidence/${ctx.task}.json`, `ops/tasks/${ctx.task}.yaml`];
    const bound = reviews.filter(
      (r): r is Record<string, unknown> & { commit: string } =>
        isRecord(r) &&
        (r['reviewer'] === 'claude' || r['reviewer'] === 'claude-independent') &&
        r['review_type'] !== SPEC_TEST_REVIEW &&
        typeof r['commit'] === 'string' &&
        COMMIT_ID.test(r['commit']) &&
        isAncestor(ctx.prDir, from, r['commit']) &&
        isAncestor(ctx.prDir, r['commit'], ctx.head),
    );
    if (bound.length === 0) {
      at(
        'reviews',
        `missing the claude review of the handover implementation (an entry whose commit is ${from} ` +
          'or a later ancestor of the head; 规划/11 §2.5)',
      );
    }
    for (const entry of bound) {
      const engine = engineProblem(entry);
      if (engine !== null) at('reviews.claude.engine', engine);
      if (entry['verdict'] !== 'pass') at('reviews.claude.verdict', 'must be pass');
      if (entry['open_s0_s1'] !== 0) at('reviews.claude.open_s0_s1', 'must be 0');
      if (entry['checklist_complete'] !== true) {
        at(
          'reviews.claude.checklist_complete',
          'must be true after a handover (the funds checklist of the Codex review, 规划/11 §3.3)',
        );
      }
      const later = changedBetween(ctx.prDir, entry.commit, ctx.head)
        .map((c) => c.path)
        .filter((p) => !own.includes(p));
      if (later.length > 0) {
        at(
          'reviews.claude.commit',
          `changed after the Claude review ${entry.commit}: ${[...new Set(later)].join(', ')}`,
        );
      }
    }
  } else {
    // ops/approvals.yaml id 27 (2026-10-09): the side that did not implement must review; the
    // implementer's own entry is optional and checked when present.
    const implementer = ctx.implementer ?? 'claude';
    const why = ctx.implementerWhy ?? `implementer: ${implementer}`;
    const required = new Set(
      implementer === 'claude'
        ? ['codex']
        : implementer === 'codex'
          ? ['claude']
          : ['claude', 'codex'],
    );
    // ops/approvals.yaml id 36: an independent Claude entry stands in for a required side that
    // has no entry of its own (Codex not available); it is checked like a Codex entry.
    const independent = reviews.filter(
      (r): r is Record<string, unknown> => isRecord(r) && r['reviewer'] === 'claude-independent',
    );
    // A rule-test review (review_type spec-test) is not a code review: it neither fills a required
    // side nor stands in for one (an entry without review_type counts as a code review). It is
    // still checked below like every independent Claude entry.
    const codeReview = (r: unknown): boolean =>
      !isRecord(r) || r['review_type'] !== SPEC_TEST_REVIEW;
    const standInPool = independent.filter(codeReview);
    let standIns = 0;
    for (const reviewer of ['claude', 'codex']) {
      // The reviewer's first entry (of any review_type) is checked as before; its first code
      // review is checked too and is what a required side needs.
      const first = reviews.find((r) => isRecord(r) && r['reviewer'] === reviewer);
      const entry = reviews.find((r) => isRecord(r) && r['reviewer'] === reviewer && codeReview(r));
      const checked = [first, entry].filter(
        (r, i, all): r is Record<string, unknown> => isRecord(r) && all.indexOf(r) === i,
      );
      if (!isRecord(entry) && required.has(reviewer)) {
        if (standIns < standInPool.length) {
          standIns += 1;
        } else {
          at(
            'reviews',
            `missing the ${reviewer} review (${why}; the side that did not ` +
              'implement reviews, ops/approvals.yaml id 27, 规划/11 §3.2; when Codex is not ' +
              'available an independent Claude review, reviewer "claude-independent", ' +
              'stands in, ops/approvals.yaml id 36)',
          );
        }
      }
      for (const e of checked) {
        const engine = engineProblem(e);
        if (engine !== null) at(`reviews.${reviewer}.engine`, engine);
        if (e['verdict'] !== 'pass') at(`reviews.${reviewer}.verdict`, 'must be pass');
        if (e['open_s0_s1'] !== 0) at(`reviews.${reviewer}.open_s0_s1`, 'must be 0');
        if (reviewer === 'codex' && e['checklist_complete'] !== true) {
          at('reviews.codex.checklist_complete', 'must be true (资金评审清单必填, 规划/11 §3.3)');
        }
      }
    }
    if (required.size === 2 && standIns === 2) {
      at(
        'reviews',
        'both sides are independent Claude entries: an unreadable ledger needs at least one ' +
          'review of its own side (claude or codex) besides an independent Claude stand-in',
      );
    }
    // Every independent Claude entry is checked, stand-in or not (an extra one may not fail).
    for (const entry of independent) {
      const field = 'reviews.claude-independent';
      const engine = engineProblem(entry);
      if (engine !== null) at(`${field}.engine`, engine);
      if (entry['verdict'] !== 'pass') at(`${field}.verdict`, 'must be pass');
      if (entry['open_s0_s1'] !== 0) at(`${field}.open_s0_s1`, 'must be 0');
      if (entry['checklist_complete'] !== true) {
        at(`${field}.checklist_complete`, 'must be true (资金评审清单必填, 规划/11 §3.3)');
      }
    }
  }

  const trees = doc['trees'];
  const treeValues: string[] = [];
  if (!isRecord(trees) || Object.keys(trees).length === 0) {
    at('trees', 'must map each protected code directory to its tree hash');
  } else {
    for (const [path, value] of Object.entries(trees)) {
      const actual = treeOf(ctx.prDir, ctx.head, path);
      if (typeof value !== 'string' || !SHA.test(value)) {
        at(`trees["${path}"]`, 'must be a tree hash');
      } else if (actual === null) {
        at(`trees["${path}"]`, 'path does not exist at the head');
      } else if (actual !== value) {
        at(`trees["${path}"]`, `recorded ${value}, head has ${actual}`);
      } else {
        treeValues.push(value);
      }
    }
  }

  const longrun = doc['longrun'];
  if (!isRecord(longrun)) {
    at('longrun', 'must be an object (长跑属性测试, 规划/11 §3.2)');
  } else {
    const notRunYet = ctx.longrunSource === true && longrun['mode'] === 'required-check';
    if (!notRunYet && longrun['passed'] !== true) at('longrun.passed', 'must be true');
    if (typeof longrun['tree'] !== 'string' || !treeValues.includes(longrun['tree'])) {
      at('longrun.tree', 'must equal one of the tree hashes recorded in `trees`');
    }
  }
  return problems;
}

/**
 * Who implemented (ops/approvals.yaml id 27): the ledger's impl (anything but codex = Opus, the
 * default split), unknown when the ledger cannot be read. A commit on the PR (merge base..head)
 * carrying the handover marker while the evidence records no handover means Codex implemented
 * although the ledger says claude (dispatch.sh records a handover only in the runtime state), so
 * the Claude review is then required (Codex review of this change, S1).
 */
function implementerOf(
  input: EvidenceInput,
  ledger: TaskFile | null,
  mergeBase: string,
  doc: unknown,
): { implementer: 'claude' | 'codex' | 'unknown'; implementerWhy?: string } {
  if (ledger === null) return { implementer: 'unknown' };
  if (ledger.impl === 'codex') return { implementer: 'codex' };
  if (isRecord(doc) && doc['handover'] !== undefined) return { implementer: 'claude' };
  const marked = tryGit(['log', '--format=%h %s', `${mergeBase}..${input.head}`], {
    cwd: input.prDir,
  })
    .stdout.split('\n')
    .filter((line) => line.includes(HANDOVER_MARKER))
    .map((line) => line.split(' ')[0] ?? '');
  if (marked.length === 0) return { implementer: 'claude' };
  return {
    implementer: 'codex',
    implementerWhy:
      `${marked.join(', ')} carries the handover marker "${HANDOVER_MARKER}", so Codex ` +
      'implemented (规划/11 §2.5, CR-09)',
  };
}

/** The text of the task ledger: the head's, the trusted root's when the head has none. */
function ledgerText(input: EvidenceInput, task: string): string | null {
  const rel = `ops/tasks/${task}.yaml`;
  const file = join(input.trusted, rel);
  return (
    showOrNull(input.prDir, input.head, rel) ??
    (existsSync(file) ? readFileSync(file, 'utf8') : null)
  );
}

/** The trusted root's own copy of a task ledger; null when it has none. */
function agreedLedger(input: EvidenceInput, task: string): TaskFile | 'unreadable' | null {
  const rel = `ops/tasks/${task}.yaml`;
  const file = join(input.trusted, rel);
  if (!existsSync(file)) return null;
  try {
    return parseTaskFile(readFileSync(file, 'utf8'), rel);
  } catch {
    return 'unreadable';
  }
}

/**
 * The task ledger (owner decision 2026-12-25, 规划/11 §7.3 row 26: a ledger rides its own task's
 * pull request, so the head's copy counts also when the base has one); null when absent or
 * unreadable. Who implements, who writes the rule tests and the `paths` the handover rule
 * judges stay the base's when it has the ledger: a pull request cannot drop its rule-test author,
 * choose its reviewer or lower its own risk. It may name an author where the base has none: that
 * only adds the red run. Red exemptions it adds count, and still need the reviewer's confirmation
 * in the evidence.
 */
function readLedger(input: EvidenceInput, task: string): TaskFile | null {
  const agreed = agreedLedger(input, task);
  if (agreed === 'unreadable') return null;
  try {
    const ledger = parseTaskFile(ledgerText(input, task) ?? '', `ops/tasks/${task}.yaml`);
    if (agreed === null) return ledger;
    const tester = agreed.tester === 'none' ? ledger.tester : agreed.tester;
    return { ...ledger, impl: agreed.impl, tester, paths: agreed.paths };
  } catch {
    return null;
  }
}

/** Why the task ledger cannot be parsed (CT-06zzzzzzzc); null when it can or is absent. */
function ledgerError(input: EvidenceInput, task: string): string | null {
  const text = ledgerText(input, task);
  if (text === null) return null;
  try {
    parseTaskFile(text, `ops/tasks/${task}.yaml`);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Rule-test directories whose new files need no task branch (lightProblem). */
const LIGHT_TEST_DIRS = [
  'test/spec/**',
  'test/acceptance/**',
  'test/properties/**',
  'test/replay/**',
];

/** Why an RV2 path of a non-task branch does not speak for itself, or null when it does. */
function lightProblem(
  input: EvidenceInput,
  mergeBase: string,
  change: { path: string; status: string },
): string | null {
  const { path, status } = change;
  if (status === 'A' && matchesAny(path, LIGHT_TEST_DIRS)) return null;
  if (status === 'M' && (path === APPROVALS_FILE || path === SPEC_REF_FILE)) {
    const before = showOrNull(input.prDir, mergeBase, path);
    const after = showOrNull(input.prDir, input.head, path);
    if (path === APPROVALS_FILE) {
      return onlyAppends(before, after) ? null : 'changes entries that exist';
    }
    return movesSpecRef(before, after) ? null : 'is not one commit id';
  }
  return 'is not a change that needs no task';
}

/**
 * The paths of a plain ledger (taskDelivery), else null. The base's own copy, when it has one, must
 * be plain too: a pull request cannot drop what an agreed ledger declared.
 */
function plainLedgerPaths(input: EvidenceInput, task: string): readonly string[] | null {
  const ledger = readLedger(input, task);
  if (ledger === null || ledger.id !== task || taskDelivery(ledger) === 'strict') return null;
  const agreed = agreedLedger(input, task);
  if (agreed === null) return ledger.paths;
  return agreed === 'unreadable' || taskDelivery(agreed) === 'strict' ? null : ledger.paths;
}

/**
 * A plain change of `task` (CT-06flow), null when it is not one. The new rule tests and the task's
 * own files, RV2 by their place, are left out of the risk when all of these hold:
 * - every path, both sides of a rename included, is plain (deliveryProfile) and, but for the task's
 *   own ledger and evidence, inside the paths of a plain ledger (plainLedgerPaths);
 * - every path under test/ is an added file, and no unit test, ledger or evidence is removed or
 *   renamed;
 * - the content of an application file (not a test) was added or changed;
 * - the remaining paths are below RV2 in the trusted risk map and in no class 2 / 3 protected path;
 * - no changed line shows sensitive behaviour: `sensitive` says where one does, `risk` is then null.
 * A mixed file (isMixedPath) is left out of the risk too and is RV1, unless it is a class 2 / 3
 * protected path: sensitiveDiff reports it unless its change is proven to be display only.
 * `sourceSigns` is the search of the plain application files, shared with untestedSensitive.
 */
function plainChange(
  input: EvidenceInput,
  task: string,
  mergeBase: string,
  changes: readonly { path: string; status: string }[],
  riskMap: ReturnType<typeof loadRiskMap>,
  cfg: ProtectedConfig,
  sourceSigns: () => string[],
): { risk: RiskLevel | null; sensitive: string[] } | null {
  if (deliveryProfile(changes.map((c) => c.path)) === 'strict') return null;
  const scope = plainLedgerPaths(input, task);
  if (scope === null) return null;
  const rest: string[] = [];
  let changesFeature = false;
  for (const { path, status } of changes) {
    const added = status === 'A';
    const written = added || status === 'M';
    const own = path.startsWith('ops/');
    if (!own && !matchesAny(path, scope)) return null;
    if (isPlainSource(path)) {
      if (!written && status !== 'D' && status !== 'R') return null;
      changesFeature ||=
        written && treeOf(input.prDir, mergeBase, path) !== treeOf(input.prDir, input.head, path);
    } else if (!isPlainCompanion(path, task) || !(path.startsWith('test/') ? added : written)) {
      return null;
    }
    if (!own && !path.startsWith('test/') && !isMixedPath(path)) rest.push(path);
  }
  if (!changesFeature) return null;
  const mixed = changes.map((c) => c.path).filter(isMixedPath);
  if (riskOfPaths(mixed, riskMap, cfg).ask) return null;
  const report = rest.length === 0 ? null : riskOfPaths(rest, riskMap, cfg);
  if (report !== null && (report.risk === 'RV2' || report.ask)) return null;
  // The files beside the application code are only checked to be readable regular files.
  const beside = changes.filter((c) => !isPlainSource(c.path));
  const sensitive = [
    ...sourceSigns(),
    ...sensitiveDiff({ repo: input.prDir, base: mergeBase, head: input.head }, beside),
  ];
  return { risk: sensitive.length > 0 ? null : (report?.risk ?? 'RV1'), sensitive };
}

/**
 * Whether a task without a rule-test author may not touch sensitive business at all: a new one, or
 * one the trusted root agreed as plain. False for one agreed there as strict without an author, one
 * with an author, or one whose ledger cannot be read (nothing says then who writes its tests): the
 * full check judges those. Independent of plainChange: other files beside the sensitive one, or a
 * new ledger that is not plain, do not turn it off.
 */
function untestedSensitive(input: EvidenceInput, task: string, ledger: TaskFile | null): boolean {
  if (ledger?.tester !== 'none') return false;
  const agreed = agreedLedger(input, task);
  return agreed === null || (agreed !== 'unreadable' && taskDelivery(agreed) !== 'strict');
}

/** Unit tests and generated files hold no logic of their own (the codegen check judges the latter). */
const NO_LOGIC = /\.(?:test\.tsx?|gen\.ts)$/;

/**
 * The code a task with a rule-test author changes: its red run and reviews are wanted although the
 * paths alone may be RV1 (no rule test in the pull request, no evidence file). The trusted root's
 * author counts whatever the head says, and an agreed ledger that cannot be read counts as having
 * one. [] for the legacy ledgers, and for documents, ledgers and unit tests alone.
 */
function authoredCode(
  input: EvidenceInput,
  task: string,
  ledger: TaskFile | null,
  risks: readonly { path: string; risk: RiskLevel }[],
): string[] {
  if (loadLegacyTasks(input.trusted).has(task)) return [];
  const agreed = agreedLedger(input, task);
  const authored =
    agreed === 'unreadable' ||
    (agreed !== null && agreed.tester !== 'none') ||
    (ledger !== null && ledger.tester !== 'none');
  if (!authored) return [];
  return risks.filter((p) => p.risk !== 'RV0' && !NO_LOGIC.test(p.path)).map((p) => p.path);
}

const LEDGER_FILE = /^ops\/tasks\/([^/]+)\.yaml$/;

/**
 * How the changed ledgers fall behind what the trusted root agreed: the rule-test author or some
 * test_paths dropped, a test path narrowed to files or directories inside it, or a strict ledger
 * turned plain by dropping a declaration. Not a downgrade:
 * a new ledger, a status or a note, another author, test_paths moved elsewhere or merged into a
 * wider glob, and narrower `paths` (the changed files are judged by themselves). A ledger that
 * cannot be read at the head is refused by `task.ts check`.
 */
function ledgerDowngrades(
  input: EvidenceInput,
  changes: readonly { path: string; status: string }[],
): string[] {
  return changes.flatMap(({ path }) => {
    const task = LEDGER_FILE.exec(path)?.[1];
    const agreed = task === undefined ? null : agreedLedger(input, task);
    if (agreed === null || agreed === 'unreadable') return [];
    const text = showOrNull(input.prDir, input.head, path);
    if (text === null) {
      return agreed.tester === 'none'
        ? []
        : [`${path}：删除了有独立写测人的台账（作废请写 status: void）`];
    }
    let now: TaskFile;
    try {
      now = parseTaskFile(text, path);
    } catch {
      return [];
    }
    if (agreed.tester !== 'none' && now.tester === 'none') {
      return [`${path}：去掉了约定的独立写测人（tester: ${agreed.tester} → none）`];
    }
    const lost = agreed.test_paths.filter((p) => !now.test_paths.some((q) => covers(q, p)));
    const added = now.test_paths.filter((p) => !agreed.test_paths.includes(p));
    // What is left inside a lost path is only a part of it: narrowed, not moved, whatever was added.
    const narrowed = lost.filter((p) => now.test_paths.some((q) => covers(p, q)));
    if (narrowed.length > 0 || lost.length > added.length) {
      const gone = lost.length > added.length ? lost : narrowed;
      return [`${path}：去掉了约定的测试范围（test_paths：${gone.join('、')}）`];
    }
    // The agreed paths are replaced by the head's: only a dropped declaration is left to matter.
    const lowered =
      taskDelivery(now) !== 'strict' && taskDelivery({ ...agreed, paths: now.paths }) === 'strict';
    return lowered ? [`${path}：去掉了原有声明，把严格台账改成了普通台账`] : [];
  });
}

/** Problems of the evidence file of a plain change: a JSON object of this task, nothing more. */
function plainEvidenceProblems(text: string, task: string): string[] {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    return [`not valid JSON (${err instanceof Error ? err.message : String(err)})`];
  }
  if (!isRecord(doc)) return ['evidence is not a JSON object'];
  if (doc['task'] === task) return [];
  return [`task: must be "${task}" (got ${JSON.stringify(doc['task'])})`];
}

/**
 * Whether a handover may be recorded (规划/11 §2.5 RV2 不换家, hard rule 3): the ledger is readable,
 * the risk of its paths (as task.ts and dispatch.sh compute it) is below RV2, the pull request
 * changes no money / attribution implementation path, and the changed paths outside the
 * rule-test assets (class 1), the task's own ledger and evidence files and docs/** are below RV2.
 * The PR risk as a whole is not used: test/** and ops/evidence/** make every task PR RV2.
 */
export function handoverPolicy(
  input: EvidenceInput,
  task: string,
  changed: readonly string[],
  riskMap: ReturnType<typeof loadRiskMap>,
  cfg: ProtectedConfig,
): HandoverPolicy {
  const ledger = readLedger(input, task);
  if (ledger === null) {
    return { allowed: false, reason: `ops/tasks/${task}.yaml could not be read`, paths: [] };
  }
  const refuse = (reason: string): HandoverPolicy => ({
    allowed: false,
    reason,
    paths: ledger.paths,
  });
  const risk = riskOfPaths(ledger.paths, riskMap, cfg).risk;
  if (risk === 'RV2') return refuse('the task ledger paths are RV2');
  const money = changed.filter((p) => matchesAny(p.toLowerCase(), MONEY_PATHS));
  if (money.length > 0) {
    return refuse(`money / attribution implementation paths changed (${money.join(', ')})`);
  }
  const testAssets = cfg.class1_add_only.map((g) => splitFragment(g).glob);
  const own = [`ops/tasks/${task}.yaml`, `ops/evidence/${task}.json`];
  const rest = changed.filter(
    (p) => !own.includes(p) && !matchesAny(p, testAssets) && !matchesAny(p, ['docs/**']),
  );
  if (rest.length > 0) {
    const high = riskOfPaths(rest, riskMap, cfg).paths.filter((p) => p.risk === 'RV2');
    if (high.length > 0) {
      return refuse(`changed paths are RV2 (${high.map((p) => p.path).join(', ')})`);
    }
  }
  return { allowed: true, reason: `task risk ${risk}`, paths: ledger.paths };
}

/**
 * Whether the task needs a red run, and which rule-test files it must cover (CR2-05). The ledger
 * is readLedger's; the switch-baseline list comes from the trusted root. A ledger that cannot be read requires the red run with no expected
 * file, which fails (fail-closed).
 */
export function redRequirement(
  input: EvidenceInput,
  task: string,
  mergeBase: string,
  evidenceText: string,
): RedRequirement {
  const ledger = readLedger(input, task);
  if (ledger === null) return { required: true, expected: [] };
  const legacy = loadLegacyTasks(input.trusted);
  // CR3-03: only a task without a rule-test author, or a legacy ledger, is exempt.
  if (ledger.tester === 'none' || legacy.has(ledger.id)) return { required: false, expected: [] };
  let specCommit: unknown;
  try {
    specCommit = (JSON.parse(evidenceText) as Record<string, unknown>)['spec_commit'];
  } catch {
    specCommit = null;
  }
  if (typeof specCommit !== 'string' || !SHORT_SHA.test(specCommit)) {
    return { required: true, expected: [] };
  }
  const changes = changedBetween(input.prDir, mergeBase, specCommit).map((c) => ({
    path: c.path,
    status: c.status as Change['status'],
  }));
  // CT-06zxc (D10-347): a rule-test file that differs from its base only by the ledger's literal
  // renames is unchanged, as red-check.ts leaves it out of the red run: no red test is wanted.
  const all = expectedRuleTests(changes, ledger.test_paths);
  const read = {
    base: (p: string) => showOrNull(input.prDir, mergeBase, p),
    head: (p: string) => showOrNull(input.prDir, specCommit as string, p),
  };
  const leftOut = renamedOnlyFiles(all, read, ledger.renames).map((r) => r.file);
  const left = new Set(leftOut);
  // CT-06zzzd (D10-630), CT-06zzzg (D10-701), CT-06zzzzzr (D10-2125): a file listed in
  // red_exempt_outside whose every test is unchanged and declared, a file whose every change lies
  // in its declared modify_existing blocks, and a file with both kinds of declared change are left
  // out the same way, by the function red-check.ts calls (expectedRedFiles → ruleTestsLeftOut);
  // the coverage rule below is unchanged, red_exempt_confirmed is still required (the ledger
  // declares them), and the record of each block too (evidenceProblems).
  const expected = expectedRedFiles(all, read, ledger, ledger.modify_existing);
  // Review r1 S2-1: renames that hit a rule-test file of the task need the reviewer's confirmation.
  const hit = renamesHit(all, read, ledger.renames);
  // CT-06zxe (D10-371): registered expected values that apply need the reviewer's confirmation.
  // A file left out by red_exempt_outside still has its registered expected values confirmed.
  const values = expectedValuesHit(
    all.filter((f) => !left.has(f)),
    read,
    ledger.renames,
    ledger.expected_values,
  );
  return {
    required: true,
    expected,
    ...(ledger.red_exempt.length > 0 || ledger.red_exempt_outside.length > 0
      ? {
          declared: {
            count: ledger.red_exempt.length,
            tester: ledger.tester,
            // CT-06zzzc (D10-623): files whose changed code outside the tests the reviewer confirms.
            ...(ledger.red_exempt_outside.length > 0
              ? { outside: ledger.red_exempt_outside.length }
              : {}),
          },
        }
      : {}),
    ...(ledger.red_exempt_rows.length > 0
      ? { rows: { count: ledger.red_exempt_rows.length, tester: ledger.tester } }
      : {}),
    ...(hit.length > 0 || leftOut.length > 0
      ? { renames: { hit, left_out: leftOut, tester: ledger.tester } }
      : {}),
    ...(values.length > 0 ? { expectedValues: { hit: values, tester: ledger.tester } } : {}),
  };
}

/**
 * The rule-test files whose red tests evidence-check wants (CT-06zzzzzr, D10-2125): `all`
 * (expectedRuleTests at the spec_commit) without the files red-check leaves out, by the same
 * functions in the same order (ruleTestsLeftOut); `modifyExisting` the ledger's entries.
 * redRequirement calls it.
 */
export function expectedRedFiles(
  all: readonly string[],
  read: Pick<BaselineReader, 'base' | 'head'>,
  ledger: Pick<TaskFile, 'renames' | 'expected_values' | 'red_exempt_outside' | 'red_exempt'>,
  modifyExisting: readonly ModifyExistingDeclaration[],
): string[] {
  return ruleTestsLeftOut(all, read, {
    renames: ledger.renames,
    expected_values: ledger.expected_values,
    red_exempt_outside: ledger.red_exempt_outside,
    red_exempt: ledger.red_exempt,
    modify_existing: [...modifyExisting],
  }).expected;
}

export function checkEvidence(input: EvidenceInput): EvidenceReport {
  const problems: string[] = [];
  const notices: string[] = [];
  const cfg = loadProtected(input.trusted);
  const riskMap = loadRiskMap(input.trusted);
  for (const [name, ref] of [
    ['base', input.base],
    ['head', input.head],
  ] as const) {
    if (!SHORT_SHA.test(ref)) throw new Error(`--${name} must be a commit id`);
    if (
      tryGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: input.prDir })
        .status !== 0
    ) {
      throw new Error(`--${name} ${ref} is not a commit in ${input.prDir}`);
    }
  }
  const mergeBase = git(['merge-base', input.base, input.head], { cwd: input.prDir });
  const changes = changedBetween(input.prDir, mergeBase, input.head);
  const changed = changes.map((c) => c.path);
  const { risk: pathRisk, paths: risks } = riskOfPaths(changed, riskMap, cfg);
  const branch = /^task\/(.+)$/.exec(input.headRef);
  const task = branch !== null && TASK_ID.test(branch[1] ?? '') ? (branch[1] ?? null) : null;
  // One git diff per plain application file: only when asked for, and once.
  let signs: string[] | undefined;
  const sourceSigns = (): string[] =>
    (signs ??= sensitiveDiff(
      { repo: input.prDir, base: mergeBase, head: input.head },
      changes.filter((c) => c.path.startsWith('apps/') && isPlainSource(c.path)),
    ));
  const plain =
    task === null ? null : plainChange(input, task, mergeBase, changes, riskMap, cfg, sourceSigns);
  const plainRisk = plain?.risk ?? null;
  for (const why of plain?.sensitive ?? []) {
    notices.push(`strict delivery, not a plain change (sensitive behaviour): ${why}`);
  }
  // CT-06flow: what the paths alone would let through as RV0 / RV1 (header, "Raised to RV2"). Only
  // a mixed file is let off, and only in a plain change (plainRisk), which proved its content.
  const ledger = task === null ? null : readLedger(input, task);
  const isProven = (p: string): boolean => plainRisk !== null && isMixedPath(p);
  const sensitive = [
    ...changed.filter((p) => p.startsWith('apps/') && isStrictBusiness(p) && !isProven(p)),
    ...sourceSigns(),
  ];
  const sensitiveLogic = sensitive.filter((p) => !NO_LOGIC.test(p));
  const authored = task === null ? [] : authoredCode(input, task, ledger, risks);
  const raised = sensitiveLogic.length > 0 || authored.length > 0;
  const risk = raised ? 'RV2' : (plainRisk ?? pathRisk);
  if (raised && pathRisk !== 'RV2') {
    if (authored.length > 0) {
      notices.push(
        `raised from ${pathRisk} to RV2: the task has a rule-test author: ${authored.join(', ')}`,
      );
    }
    if (sensitiveLogic.length > 0) {
      notices.push(
        `raised from ${pathRisk} to RV2: sensitive business: ${sensitiveLogic.join(', ')}`,
      );
    }
  }
  const evidencePath = task === null ? null : `ops/evidence/${task}.json`;
  const text = evidencePath === null ? null : showOrNull(input.prDir, input.head, evidencePath);
  const moneyPaths = changed.filter((p) => matchesAny(p.toLowerCase(), MONEY_PATHS));
  const rv2 = new Set(risks.filter((p) => p.risk === 'RV2').map((p) => p.path));
  const heavy = changes.flatMap((c) => {
    if (!rv2.has(c.path)) return [];
    const why = lightProblem(input, mergeBase, c);
    return why === null ? [] : [`${c.path} ${why}`];
  });
  let waived = false;
  const rename = migrationRename(input.prDir, mergeBase, input.head, input.headRef);
  if (rename.branch && !rename.ok) {
    for (const problem of rename.problems) {
      notices.push(`not a pure migration rename hotfix (ops/approvals.yaml id 32): ${problem}`);
    }
  }

  if (risk !== 'RV2') {
    notices.push(`risk ${risk}: no evidence file required (${changed.length} changed path(s))`);
  } else if (task === null && rename.ok) {
    notices.push(
      `pure migration rename hotfix on branch "${input.headRef}" (${rename.renames
        .map((r) => `${r.from} → ${r.to}`)
        .join(', ')}): no task branch and no evidence file required (ops/approvals.yaml id 32); ` +
        'db/migrations stays a protected path (protected-paths, guard-git)',
    );
  } else if (task === null && !raised && rv2.size > 0 && heavy.length === 0) {
    waived = true;
    notices.push(
      `RV2 change on branch "${input.headRef}": no evidence file required, every RV2 path is a ` +
        'new rule-test file, an appended approval or a moved SPEC_REF',
    );
  } else if (task === null) {
    problems.push(
      `RV2 change on branch "${input.headRef}": the branch must be task/<id> so that ` +
        'ops/evidence/<id>.json can be checked',
    );
    if (moneyPaths.length > 0) {
      problems.push(`money / attribution implementation paths changed (${moneyPaths.join(', ')})`);
    }
    if (heavy.length > 0) notices.push(`needs a task: ${heavy.join('; ')}`);
  } else if (text === null) {
    problems.push(`RV2 change without ${evidencePath} at the head (规划/11 §3.2 证据文件)`);
  }

  for (const why of ledgerDowngrades(input, changes)) {
    problems.push(
      `台账降档：${why}。已约定的独立写测要求不能由 PR 自行去掉：请恢复原声明；` +
        '确实不再需要时，把本任务作废（status: void）并另登记新任务',
    );
  }

  // CT-06zzzg (D10-701): the task ledger's modify_existing.
  const modifyEntries = ledger?.modify_existing ?? [];
  if (task !== null && sensitive.length > 0 && untestedSensitive(input, task, ledger)) {
    problems.push(
      `任务没有独立写测人（tester: none），实际改动却涉及敏感业务：${sensitive.join('、')}。` +
        `请改走严格独立写测流程：在 ops/tasks/${task}.yaml 写明 tester 与 test_paths，` +
        '由独立写测人先写规则测试并跑出先红，再实现、评审（tools/agent/README.md）；' +
        '或把敏感改动移出本任务',
    );
  }
  // CT-06zzzzzzzc (D10-2559 B): a ledger that cannot be read for its modify_existing (a
  // whole-block entry without a note among them) is said, its entries named, not passed over.
  if (task !== null && ledger === null) {
    const why = ledgerError(input, task);
    if (why !== null && why.includes('modify_existing[')) {
      problems.push(
        `ops/tasks/${task}.yaml: its modify_existing cannot be read, no entry applies: ${why}`,
      );
    }
  }
  const modify: ModifyRequirement | undefined =
    modifyEntries.length === 0 ? undefined : { entries: modifyEntries, base: mergeBase };
  // A file released by its block entries only (declared-release.mjs) may change nowhere else, before
  // spec_commit too. A wider change is declared by the file's own path in protected_paths.
  for (const change of changes) {
    const blocks = blockEntries(modifyEntries).filter((e) => e.file === change.path);
    if (blocks.length === 0 || change.status !== 'M') continue;
    if (supportEntries(modifyEntries).some((e) => e.file === change.path)) continue;
    if (ledger?.protected_paths.includes(change.path) === true) continue;
    const why = declaredHitProblem(input.prDir, mergeBase, input.head, change, blocks, undefined);
    if (why !== null && why.includes(OUTSIDE_BLOCKS)) {
      problems.push(`${change.path}: ${why} (or declare the file in protected_paths)`);
    }
  }

  if (text !== null && task !== null && plainRisk !== null) {
    problems.push(...plainEvidenceProblems(text, task).map((p) => `${evidencePath}: ${p}`));
  } else if (text !== null && task !== null) {
    const red = redRequirement(input, task, mergeBase, text);
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch (err) {
      doc = undefined;
      problems.push(
        `${evidencePath}: not valid JSON (${err instanceof Error ? err.message : String(err)})`,
      );
    }
    // CT-06zzzzzzzu: the trusted root's switch (never the PR's).
    const source = longrunSourceSwitch(input.trusted);
    if (source.problem !== null) problems.push(source.problem);
    if (doc !== undefined) {
      problems.push(
        ...evidenceProblems(doc, {
          prDir: input.prDir,
          head: input.head,
          task,
          cfg,
          red,
          handover: handoverPolicy(input, task, changed, riskMap, cfg),
          ...implementerOf(input, ledger, mergeBase, doc),
          ...(modify === undefined ? {} : { modify }),
          longrunSource: source.on,
        }).map((p) => `${evidencePath}: ${p}`),
      );
      if (source.on && isRecord(doc)) {
        problems.push(...longrunSourceProblems(doc['longrun']).map((p) => `${evidencePath}: ${p}`));
      }
    }
  }
  return {
    ok: problems.length === 0,
    risk,
    task,
    evidence_file: evidencePath,
    problems,
    notices,
    waived,
    money_paths: moneyPaths,
    migration_rename: task === null && rename.ok,
    approval_wanted: modify !== undefined,
  };
}

/**
 * Input of the early shape check (CT-06zzzzzz, D10-2341): the rule-test worktree, the task, the
 * base the red run used and the rule-test commit (any ref git resolves in `prDir`).
 */
export type EarlyInput = {
  prDir: string;
  task: string;
  base: string;
  spec: string;
  /** The checkout whose protected-path list is used (this script's own). */
  trusted: string;
};

/** Result of the early shape check: `base` and `spec` resolved to full commit ids. */
export type EarlyReport = {
  task: string;
  base: string;
  spec: string;
  problems: string[];
  notes: string[];
};

/** The full commit id of `ref` in `prDir`; throws (usage, exit 2) when it is not a commit. */
function resolveCommit(prDir: string, flag: string, ref: string): string {
  if (ref === '' || ref.startsWith('-')) throw new Error(`--${flag} must be a commit or a ref`);
  const res = tryGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: prDir });
  const sha = res.stdout.trim();
  if (res.status !== 0 || !SHA.test(sha)) {
    throw new Error(`--${flag} ${ref} is not a commit in ${prDir}`);
  }
  return sha;
}

/**
 * The early shape check (CT-06zzzzzz, D10-2341): the class 1 hits of merge-base(base, spec) → spec
 * (class1Hits, as the land check takes them after spec_commit) against the modify_existing of the
 * ledger at `spec`, each declared hit judged by declaredHitProblem, the land check's judgement
 * as land judges them.
 * A modified hit without an entry, a removal and a rename are problems. A rename is judged only by
 * its original path (money-codex r1 S1): when that is class 1 the removal side is the problem (its
 * text names the original path and where it went); the target side is not judged, so a file moved
 * into the class 1 paths from elsewhere counts as an addition. The land check is unchanged. A file the
 * ledger declares that did not change in the range gets a note. No evidence file is read. Throws
 * (exit 2) when a commit cannot be resolved or the ledger at `spec` cannot be read.
 */
export function checkEarly(input: EarlyInput): EarlyReport {
  if (!TASK_ID.test(input.task)) throw new Error(`--task ${input.task} is not a task id`);
  const base = resolveCommit(input.prDir, 'base', input.base);
  const spec = resolveCommit(input.prDir, 'spec', input.spec);
  const rel = `ops/tasks/${input.task}.yaml`;
  const text = showOrNull(input.prDir, spec, rel);
  if (text === null) throw new Error(`cannot read ${rel} at the rule-test commit ${spec}`);
  const ledger = parseTaskFile(text, rel);
  if (ledger.id !== input.task) {
    throw new Error(`${rel} at ${spec} is the ledger of ${ledger.id}, not ${input.task}`);
  }
  const cfg = loadProtected(input.trusted);
  const mergeBase = git(['merge-base', base, spec], { cwd: input.prDir });
  const entries = ledger.modify_existing;
  const problems: string[] = [];
  const notes: string[] = [];
  // Old path → new path of the renames in the range (changedBetween lists a rename as R of the
  // new path followed by D of the old one), to name where a renamed class 1 file went.
  const all = changedBetween(input.prDir, mergeBase, spec);
  const renamedTo = new Map<string, string>();
  all.forEach((c, i) => {
    const old = all[i + 1];
    if (c.status === 'R' && old !== undefined && old.status === 'D')
      renamedTo.set(old.path, c.path);
  });
  // A rename is judged by its original path only (the D side): the R side, the target, is left out.
  const hits = class1Hits(input.prDir, mergeBase, spec, cfg).filter((h) => h.status !== 'R');
  for (const hit of hits) {
    const declared = blockEntries(entries).filter((e) => e.file === hit.path);
    const support = supportEntries(entries).find((e) => e.file === hit.path);
    const to = renamedTo.get(hit.path);
    const what =
      hit.status === 'D'
        ? to === undefined
          ? 'removed'
          : `removed (renamed to ${to})`
        : 'modified';
    const at = `${hit.path} (${hit.status}, ${what})`;
    if (declared.length === 0 && support === undefined) {
      problems.push(
        hit.status === 'M'
          ? `${at}: undeclared change of a frozen class 1 file, not declared in the ledger's modify_existing`
          : `${at}: class 1 files are add-only, a removal or rename is refused whether or not modify_existing declares it (not declared)`,
      );
      continue;
    }
    const why = declaredHitProblem(input.prDir, mergeBase, spec, hit, declared, support);
    if (why !== null) problems.push(`${at}: ${why}`);
  }
  if (entries.length > 0) {
    notes.push(
      `the ${entries.length} modify_existing declaration(s) apply without an owner label (规划/11 §7.3 row 18)`,
    );
  }
  const hitPaths = new Set(hits.map((h) => h.path));
  for (const file of [...new Set(entries.map((e) => e.file))]) {
    if (!hitPaths.has(file)) {
      notes.push(
        `${file}: declared in modify_existing but unchanged from the merge base to the rule-test commit (not a problem here)`,
      );
    }
  }
  return { task: input.task, base, spec, problems, notes };
}

/** `--early` (CT-06zzzzzz): its own arguments; --head, --head-ref and --pr-number are refused. */
function earlyMain(argv: readonly string[]): number {
  const usage =
    'usage: evidence-check.ts --early --pr <dir> --task <id> --base <ref> --spec <commit> [--json]';
  const values = new Map<string, string>();
  let json = false;
  let early = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--json' || arg === '--early') {
      if (arg === '--json') json = true;
      else if (early) throw new Error(usage);
      else early = true;
      continue;
    }
    const value = argv[i + 1];
    if (
      !['--pr', '--task', '--base', '--spec'].includes(arg) ||
      value === undefined ||
      values.has(arg)
    ) {
      throw new Error(usage);
    }
    values.set(arg, value);
    i++;
  }
  const prDir = values.get('--pr');
  const task = values.get('--task');
  const base = values.get('--base');
  const spec = values.get('--spec');
  if (prDir === undefined || task === undefined || base === undefined || spec === undefined) {
    throw new Error(`--pr, --task, --base and --spec are required; ${usage}`);
  }
  const report = checkEarly({
    prDir: resolve(prDir),
    task,
    base,
    spec,
    trusted: resolve(import.meta.dirname, '../..'),
  });
  if (json) {
    console.log(JSON.stringify(report));
  } else {
    for (const note of report.notes) console.log(`evidence-check --early: note: ${note}`);
    for (const problem of report.problems) console.log(`evidence-check --early: ${problem}`);
    console.log(`evidence shape: ${report.problems.length} problem(s)`);
  }
  return report.problems.length === 0 ? 0 : 1;
}

function main(argv: readonly string[]): number {
  if (argv.includes('--early')) return earlyMain(argv);
  const values = new Map<string, string>();
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--json') {
      json = true;
      continue;
    }
    const value = argv[i + 1];
    if (
      !['--pr', '--base', '--head', '--head-ref', '--pr-number'].includes(arg) ||
      value === undefined
    ) {
      throw new Error(
        'usage: evidence-check.ts --pr <dir> --base <sha> --head <sha> --head-ref <branch> ' +
          '[--pr-number <n>] [--json]',
      );
    }
    values.set(arg, value);
    i++;
  }
  const prDir = values.get('--pr');
  const base = values.get('--base');
  const head = values.get('--head');
  const headRef = values.get('--head-ref');
  if (prDir === undefined || base === undefined || head === undefined || headRef === undefined) {
    throw new Error('--pr, --base, --head and --head-ref are required');
  }
  const prNumber = values.get('--pr-number');
  if (prNumber !== undefined && !/^[1-9][0-9]*$/.test(prNumber)) {
    throw new Error('--pr-number must be a pull request number');
  }
  const input: EvidenceInput = {
    prDir: resolve(prDir),
    base,
    head,
    headRef,
    trusted: resolve(import.meta.dirname, '../..'),
  };
  const report = checkEvidence(input);
  if (json) console.log(JSON.stringify(report, null, 2));
  for (const notice of report.notices) console.error(`evidence-check: notice: ${notice}`);
  for (const problem of report.problems) console.error(`evidence-check: ${problem}`);
  console.error(
    report.ok ? 'evidence-check: ok' : `evidence-check: ${report.problems.length} problem(s)`,
  );
  return report.ok ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`evidence-check: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}

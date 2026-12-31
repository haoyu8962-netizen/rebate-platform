// Task ledger files `ops/tasks/<id>.yaml` (规划/11 §2.1; format: planning repo
// docs/templates/task-ledger.md). Shape validation only: cross-file rules (id prefix exists in
// 规划/05, impl != tester for funds, line cap, dependency state) live in tools/ops.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { valueChangeRefusal, valueSkeleton } from '../guard/lib/test-blocks.ts';
import { matchesAny } from './glob.ts';
import { repoRoot } from './paths.ts';
import { parseYamlLite } from './yaml-lite.ts';
import { declarationsOf, protectedEntryProblem } from '../guard/lib/declared-release.mjs';

export type TaskFile = {
  id: string;
  repo: 'rebate-platform' | 'ios' | 'android' | 'harmony';
  title: string;
  type: 'impl' | 'contract' | 'migration' | 'deps' | 'test-change' | 'guard-change' | 'sync';
  refs: string[];
  refs_hash: Record<string, string>;
  /**
   * Contract tasks only: the 规划/04 sections the brief quotes (e.g. "2", "6.1"); optional,
   * [] when absent (owner decision 2026-10-02, ops/approvals.yaml id 17).
   */
  contract_sections: string[];
  deps: string[];
  paths: string[];
  /**
   * Where the rule-test author may write the task's rule tests (globs inside class 1 of the
   * protected paths); optional, [] when absent. The test phase of a task with a rule-test author
   * needs it (default split of 2026-10-05, ops/approvals.yaml id 19; 规划/11 §2.3 step 2).
   */
  test_paths: string[];
  /**
   * Codex implementation ledgers only (ops/approvals.yaml id 31): the generated or marker files
   * a Claude commit marked `Couli-Mechanical: contract-codegen` may change in the same pull
   * request (remove `x-implementation: planned` from the contract and regenerate). Never handed
   * to Codex and never part of `paths`; optional, [] when absent. Allowed values: the
   * `mechanical_paths` of tools/guard/codex-impl-tasks.json (task.ts check).
   */
  mechanical_paths: string[];
  /**
   * CT-06r: red-run exemptions the task declares for tests of a rule-test file that existed at
   * the base, whose block is unchanged, in a file that red-check would otherwise judge as a whole
   * only because it may read a test-support file (a fixture, helper or data file inside
   * test_paths) the task changed: such a test (a structural assertion that holds for the old
   * data too) cannot be shown red for a valid reason. Each entry names the file (inside
   * test_paths), the test's full name as the red report gives it and a reason of at least 10
   * characters; the rule-test reviewer confirms them in the evidence
   * (spec_test_review.red_exempt_confirmed, tools/ci/evidence-check.ts). Optional, [] when absent.
   * Read from the trusted root like test_paths, so a declaration goes through a ledger PR first.
   */
  red_exempt: RedExemptDeclaration[];
  /**
   * CT-06zzzc (orchestrator ruling D10-623, after F1-02zzzb): the rule-test files whose code
   * outside the tests the task changes (an import, a row group taken out of a top-level table, a
   * fixture's value) and for which the ledger's `red_exempt` declarations must still apply. Without
   * an entry such a file is judged as a whole and its declarations do not apply (CT-06r). Each
   * entry names the file (inside test_paths, existing at the base: tools/ops/task.ts) and a reason
   * of at least RED_EXEMPT_REASON_MIN characters; red-check lists the changed lines outside the
   * tests for the rule-test reviewer (spec_test_review.red_exempt_confirmed). Read from the trusted
   * root like red_exempt. Optional, [] when absent.
   */
  red_exempt_outside: RedExemptOutsideDeclaration[];
  /**
   * CT-06zzze (orchestrator ruling D10-657 ②, after B1-05zc): kept rows of an `.each` table of a
   * rule-test file that existed at the base, whose other rows the task took out (their expectation
   * changed, they moved to new tests). Such a block counts as changed, so its kept rows, the base's
   * own cases under the base's own callback, would have to be red on the old code. Each entry names
   * the file (inside test_paths, existing at the base: tools/ops/task.ts), the row's full name as
   * Vitest formats it and a reason of at least RED_EXEMPT_REASON_MIN characters. red-check lets
   * such a row pass only when its block's title template and callback are a base `.each` block's,
   * both tables are inline literal arrays, the row is the base's and the head table is the base
   * table with rows removed only (tools/guard/lib/test-blocks.ts compareEachRows); the rule-test
   * reviewer confirms every entry (spec_test_review.red_exempt_rows_confirmed). Read from the
   * trusted root like red_exempt; at most RED_EXEMPT_MAX entries of its own. Optional, [] when
   * absent.
   */
  red_exempt_rows: RedExemptRowDeclaration[];
  /**
   * CT-06zzzg (orchestrator ruling D10-701, after B2-09v and FU-B209R-FLAKE): frozen tests of a
   * rule-test file that existed at the base which the task only tightens (`tighten_only`: the
   * expectation is the same, a wrong implementation now fails sooner or for the right reason) or
   * whose flakiness it fixes (`flake_fix`), green before and after. red-check would need them red
   * on the old code (a changed block), and evidence-check refuses any change of a class 1 file
   * after spec_commit. Each entry names the file (a rule-test file of test_paths — or of paths for
   * a task without a rule-test author, which has no test_paths — existing at the base:
   * tools/ops/task.ts), the test's full name, the reason and a note of at least
   * RED_EXEMPT_REASON_MIN characters (why, and on what basis: a BR id or the date of the owner's
   * decision); an older entry also names its orchestrator ruling (D10-<n>), which is optional since
   * CT-06direct (规划/11 §7.3 item 30: no new ruling ids). Only the named blocks are covered: red-check
   * lets them pass green (tools/guard/lib/red-check.ts), and evidence-check lets a change after
   * spec_commit through only when it lies wholly inside them and the evidence records each block before and after
   * (tools/ci/evidence-check.ts). Removing a test or loosening it is not covered. Read from
   * the PR head; together with red_exempt at most RED_EXEMPT_MAX entries.
   * Optional, [] when absent.
   *
   * CT-06zzzzzi (D10-1662): an entry may instead be a file-level support entry (no `test`,
   * `scope: support`; ModifyExistingSupportDeclaration) for a frozen shared fixture or top-level
   * helper under test/spec/**, test/properties/** or test/replay/**: it covers the file's changes
   * outside its it / test blocks only, never a changed block nor a changed assertion line
   * (evidence-check). Both kinds share this list in ledger order; isSupportEntry tells them apart.
   */
  modify_existing: ModifyExistingDeclaration[];
  /**
   * The protected paths (tools/guard/protected-paths.json) this task changes on purpose (规划/11
   * §4.4; owner decision 2026-12-25, it replaces the approval label): an exact path, or
   * <dir>/<dir>/** for classes 2 and 3. Judged by tools/guard/lib/declared-release.mjs. [] when
   * absent. A frozen test declared in modify_existing need not be repeated here.
   */
  protected_paths: string[];
  /** The ops/approvals.yaml id a change of .gitleaks.toml needs; null when absent. */
  owner_approval: number | null;
  /**
   * CT-06zxc (orchestrator ruling D10-347): literal renames the task makes inside rule-test files
   * that existed at the base (a queue job name 'freeze-expiry' → 'freeze_expiry' its frozen tests
   * must follow). red-check replaces every `from` by its `to` in the base content of such a file,
   * in ledger order, before comparing it with the head: what differs only by these renames counts
   * as unchanged (tools/guard/lib/red-check.ts). Literal strings only (no pattern), read from the
   * trusted root like red_exempt, so a rename goes through a ledger PR first. Optional, [] when
   * absent.
   */
  renames: RenameDeclaration[];
  /**
   * CT-06zxe (orchestrator ruling D10-371, after B2-15l): expected values the task changes inside
   * a top-level helper of a rule-test file that existed at the base (`diff_fen: AMOUNT` →
   * `diff_fen: -AMOUNT` in `onlyAnomaly`). red-check replaces `from` by `to` inside that helper of
   * the base (after the renames) and, when the code outside the tests is then the head's, needs
   * only the tests that call the helper red (tools/guard/lib/red-check.ts). Read from the trusted
   * root like renames. Optional, [] when absent.
   */
  expected_values: ExpectedValueDeclaration[];
  impl: 'codex' | 'claude';
  /**
   * Who writes the rule tests. `claude-independent` (owner decision 2026-10-21, ops/approvals.yaml
   * id 36): a fresh Claude context through tools/agent/claude-run.sh, when Codex is not available;
   * never the implementing context.
   */
  tester: 'codex' | 'claude' | 'claude-independent' | 'none';
  accept: string[];
  /**
   * `void` (D10-190, 2026-10-23): the task was cancelled — never implemented, no PR, no evidence.
   * It is not dispatched, not counted as done, and does not satisfy a dependency.
   */
  status: 'todo' | 'done' | 'void';
  pr: number | null;
};

/** One declared red-run exemption (CT-06r). */
export type RedExemptDeclaration = {
  /** The rule-test file, repository-relative, inside the task's test_paths. */
  file: string;
  /** The test's full name as the red reporter writes it (`describe > … > title`). */
  test: string;
  /** Why the test cannot be shown red (at least RED_EXEMPT_REASON_MIN characters). */
  reason: string;
};

/** One file whose changed code outside the tests the ledger declares (CT-06zzzc, D10-623). */
export type RedExemptOutsideDeclaration = {
  /** The rule-test file, repository-relative, inside the task's test_paths, existing at the base. */
  file: string;
  /** Why its code outside the tests changes (at least RED_EXEMPT_REASON_MIN characters). */
  reason: string;
};

/** One declared kept row of a split `.each` table (CT-06zzze, D10-657). */
export type RedExemptRowDeclaration = {
  /** The rule-test file, repository-relative, inside the task's test_paths, existing at the base. */
  file: string;
  /** The row's full name as Vitest formats it and the red reporter writes it (`describe > … > title`). */
  test: string;
  /** Why the row cannot be shown red (at least RED_EXEMPT_REASON_MIN characters). */
  reason: string;
};

/**
 * Why a frozen test is changed (CT-06zzzg, D10-701): `flake_fix` and `tighten_only` stay green
 * before and after; `rule_change` (CT-06zzzzw, D10-1299 ③) follows a BR that changed, so the old
 * implementation is mostly red against it, and the entry names the BR ids (`br`).
 *
 * rule_change may change a frozen test's expected values to follow the new rule. It does not
 * reach the owner's four classes (approvals #24, CT-06zzzzzb / D10-1356 ①): changing the expected
 * values of a money or attribution test (amount or order-attribution rules), or deleting or
 * weakening a money test, still needs the owner's own confirmation first; a br list and a ruling
 * id do not stand in for it. No tool here tells a rewrite that follows the rule from one that
 * weakens it, so none of them grants that confirmation.
 *
 * `ruling_correction` (CT-06zzzzzh, D10-1580 ②c / D10-1597): the frozen test pins an orchestrator
 * ruling that was later overturned, and the basis is a shape rule of 规划/02 or 规划/04, an ADR, or
 * a process rule of 规划/11 the owner confirmed (owner 2026-12-28, 规划/11 §7.3 item 30; `note`
 * gives the date of the owner's decision), not a BR of 08. The entry names the overturned ruling
 * (`overturned`), the source (`basis`) and, when it has an id, the overturning ruling (`ruling`,
 * optional since CT-06direct); it is otherwise judged as rule_change. A money or
 * attribution test (isMoneyOrAttributionTest) may not use it: parseTaskFile refuses the ledger.
 */
export const MODIFY_EXISTING_REASONS = [
  'flake_fix',
  'tighten_only',
  'rule_change',
  'ruling_correction',
] as const;

/**
 * The prefixes a ruling_correction entry's `basis` starts with (CT-06zzzzzh, D10-1580): a section
 * of the planning documents (`规划/02 §12.3`, `规划/11 §7.3 第 30 项`) or an ADR
 * (`docs/adr/0001-…`), never 08's BRs.
 */
export const RULING_CORRECTION_BASIS_PREFIXES = ['规划/', 'docs/adr/'] as const;

/**
 * Money and attribution implementation paths (owner decision 2026-10-02): a PR touching any of
 * them needs the evidence file even with an owner approval label. Matched case-insensitively.
 * The one list (CT-06zzzzzh, D10-1597): tools/ci/evidence-check.ts re-exports it, and
 * isMoneyOrAttributionTest starts from it.
 */
export const MONEY_PATHS: readonly string[] = [
  'packages/money/src/**',
  'packages/domain/src/**',
  'apps/api/src/modules/{ledger,commission,settlement,payout,withdrawals,reconciliation,orders,linking,union,payment}/**',
  'db/migrations/**',
];

/** Rule-test directories that are money or attribution tests as a whole (CT-06zzzzzh, D10-1597). */
export const MONEY_TEST_PATHS: readonly string[] = ['test/properties/**', 'test/replay/**'];

/**
 * Funds and attribution keywords (CT-06zzzzzh, D10-1597): a path under test/ whose directory
 * segments (not the file name) contain one of them, case-insensitively, is a money or attribution
 * test.
 */
export const MONEY_TEST_DIR_KEYWORDS: readonly string[] = [
  'ledger',
  'commission',
  'settle',
  'payout',
  'payment',
  'withdraw',
  'wallet',
  'reconcil',
  'refund',
  'adjust',
  'order',
  'union',
  'linking',
  'attribution',
  'money',
  'domain',
  'split',
  'rebate',
  'balance',
  'fund',
];

/**
 * Whether a repository path is a money or attribution test, which a ruling_correction entry may
 * not name (CT-06zzzzzh): such a test's expected values change only through rule_change with the
 * owner's own confirmation (D10-1356, approvals #24), never on an orchestrator ruling alone
 * (D10-1580). Deliberately wide (D10-1597: only wider, never narrower than MONEY_PATHS): any path
 * MONEY_PATHS matches, any path under MONEY_TEST_PATHS, and any path under test/ with a directory
 * segment containing one of MONEY_TEST_DIR_KEYWORDS; all case-insensitive.
 */
export function isMoneyOrAttributionTest(path: string): boolean {
  const lower = path.toLowerCase();
  if (matchesAny(lower, MONEY_PATHS) || matchesAny(lower, MONEY_TEST_PATHS)) return true;
  if (!lower.startsWith('test/')) return false;
  const dirs = lower.split('/').slice(0, -1);
  return dirs.some((dir) => MONEY_TEST_DIR_KEYWORDS.some((k) => dir.includes(k)));
}

/** A business rule id of a rule_change entry's `br` (CT-06zzzzw): `BR-<DOMAIN>-<number>[a-z]`. */
export const BR_ID_PATTERN = /^BR-[A-Z]+-[0-9]+[a-z]?$/;

/** An orchestrator ruling id (CT-06zzzg): `D10-<number>`. */
export const RULING_PATTERN = /^D10-[1-9][0-9]*$/;

/** One declared change of a frozen test that stays green (CT-06zzzg, D10-701). */
export type ModifyExistingBlockDeclaration = {
  /** The rule-test file, repository-relative, existing at the base (tools/ops/task.ts). */
  file: string;
  /** The test's full name as the red reporter writes it (`describe > … > title`). */
  test: string;
  reason: (typeof MODIFY_EXISTING_REASONS)[number];
  /**
   * The orchestrator ruling that allowed it (RULING_PATTERN). Optional since CT-06direct (no new
   * ids are issued); absent (no key) when not written.
   */
  ruling?: string;
  /** Why the test is changed (at least RED_EXEMPT_REASON_MIN characters). */
  note: string;
  /**
   * The test's new full name at the head when the change also renames it (CT-06zzzzr, D10-1278):
   * the same `describe > … > title` form as `test`, different from it, with the same [AC-…] ids in
   * the same order. Absent (no key) when the test keeps its name.
   */
  retitle_to?: string;
  /**
   * The BR ids the changed test follows (CT-06zzzzw, D10-1299 ③): required for reason
   * `rule_change` (a non-empty list of BR_ID_PATTERN ids, no duplicates, each in the same
   * ledger's refs: parseTaskFile, CT-06zzzzzb / D10-1356 ②, so every reader refuses the ledger
   * whole), refused for the other reasons. Absent (no key) when not written. Naming the BRs does
   * not approve the change: a changed expectation of a money or attribution test, or a weakened
   * one, is still one of the owner's four classes (approvals #24) and needs the owner's own
   * confirmation (MODIFY_EXISTING_REASONS).
   */
  br?: string[];
  /**
   * The overturned orchestrator ruling of a `ruling_correction` entry (CT-06zzzzzh, D10-1580):
   * RULING_PATTERN, not the entry's `ruling` (the one that overturned it). Required for that
   * reason, refused for the others; absent (no key) otherwise.
   */
  overturned?: string;
  /**
   * The source of a `ruling_correction` entry (CT-06zzzzzh, D10-1580): a shape rule of 规划/02 or
   * 规划/04, an ADR, or an owner-confirmed process rule of 规划/11 (the decision date goes in
   * `note`), starting with one of RULING_CORRECTION_BASIS_PREFIXES (`规划/02 §12.3`).
   * Required for that reason, refused for the others; absent (no key) otherwise.
   */
  basis?: string;
};

/**
 * The directories a file-level support entry may name (CT-06zzzzzi, D10-1662 ①): the rule-test
 * assets with frozen shared fixtures and top-level helpers.
 */
export const SUPPORT_ENTRY_DIRS: readonly string[] = [
  'test/spec/',
  'test/properties/',
  'test/replay/',
];

/**
 * One file-level support entry of modify_existing (CT-06zzzzzi, D10-1662): a frozen shared fixture
 * or top-level helper (often a file without it blocks) whose code outside its it / test blocks
 * changes. No `test` (the file as a whole), `scope: 'support'`, never `retitle_to`; reason, ruling,
 * note, br, overturned and basis as a block entry's (ModifyExistingBlockDeclaration), except that
 * a money or attribution test (isMoneyOrAttributionTest) takes reason rule_change only. A file
 * has at most one; it may have block entries besides, each covering its own block (a changed
 * block is never covered by the support entry). evidence-check refuses an assertion line among
 * the changed lines outside the blocks and wants the file's before / after sha256 and reverse_red.
 */
export type ModifyExistingSupportDeclaration = {
  /** Repository-relative, under SUPPORT_ENTRY_DIRS, existing at the base (tools/ops/task.ts). */
  file: string;
  scope: 'support';
  reason: (typeof MODIFY_EXISTING_REASONS)[number];
  ruling?: string;
  note: string;
  br?: string[];
  overturned?: string;
  basis?: string;
};

/**
 * One modify_existing entry: a block entry (CT-06zzzg) or a file-level support entry
 * (CT-06zzzzzi, D10-1662). Readers that locate blocks take blockEntries only.
 */
export type ModifyExistingDeclaration =
  ModifyExistingBlockDeclaration | ModifyExistingSupportDeclaration;

/** Whether a modify_existing entry is a file-level support entry (CT-06zzzzzi, D10-1662). */
export function isSupportEntry(
  d: ModifyExistingDeclaration,
): d is ModifyExistingSupportDeclaration {
  return 'scope' in d && d.scope === 'support';
}

/**
 * Why a whole-block entry is refused (CT-06zzzzzzzc, D10-2559 B), or null: an entry whose `test`
 * is the title template of an .each / .for table the base cannot expand (test-blocks.ts
 * namesWholeBlock, judged by the caller on the base) takes reason rule_change only (its br and
 * ruling as any rule_change entry's) and a note that is not blank. One message for the ledger
 * check (tools/ops/task.ts) and evidence-check, naming the entry by file and test.
 */
export function wholeBlockEntryProblem(d: ModifyExistingBlockDeclaration): string | null {
  const name = `"${d.file} > ${d.test}"`;
  if (d.reason !== 'rule_change') {
    return `${name} is declared by the title template of an .each / .for table whose rows cannot be expanded (a whole-block entry, CT-06zzzzzzzc / D10-2559): it takes reason rule_change only, not ${d.reason}`;
  }
  if (typeof d.note !== 'string' || d.note.trim() === '') {
    return `${name} is a whole-block entry (CT-06zzzzzzzc / D10-2559): its note is required (which rows change and which stay unchanged by design)`;
  }
  return null;
}

/** The block entries of a modify_existing list, in ledger order (CT-06zzzzzi). */
export function blockEntries(
  list: readonly ModifyExistingDeclaration[],
): ModifyExistingBlockDeclaration[] {
  return list.filter((d): d is ModifyExistingBlockDeclaration => !isSupportEntry(d));
}

/** The file-level support entries of a modify_existing list, in ledger order (CT-06zzzzzi). */
export function supportEntries(
  list: readonly ModifyExistingDeclaration[],
): ModifyExistingSupportDeclaration[] {
  return list.filter(isSupportEntry);
}

/** The [AC-…] ids of a test name, in order (CT-06zzzzr: a rename keeps them character for character). */
export function acIdsOf(name: string): string[] {
  return name.match(/\[AC-[^\]]*\]/g) ?? [];
}

/** One declared literal rename (CT-06zxc, D10-347): every `from` of a base becomes `to`. */
export type RenameDeclaration = {
  /** The string literal the base has, quotes included (RENAME_LITERAL; not a pattern). */
  from: string;
  /** The string literal it became, with the same quote, different from `from`. */
  to: string;
};

/**
 * One registered expected-value change (CT-06zxe, D10-371): in the top-level helper `helper` of
 * `file`, the one occurrence of `from` became `to`.
 */
export type ExpectedValueDeclaration = {
  /** The rule-test file, repository-relative, inside the task's test_paths (tools/ops/task.ts). */
  file: string;
  /** The name of a top-level function / const arrow function of that file. */
  helper: string;
  /** One line of the helper as at the base (after the renames), literal text, not a pattern. */
  from: string;
  /** What it became: the same value skeleton as `from` (EXPECTED_VALUE_SHAPE). */
  to: string;
};

/**
 * The most expected values a task may register (CT-06zxe). Like renames, the section is left out
 * of the task file's line limit (tools/ops/task.ts countedLines) and has its own, by entries.
 */
export const EXPECTED_VALUES_MAX = 20;

/** The longest `from` / `to` of an expected value (one line of a helper). */
export const EXPECTED_VALUE_LENGTH_MAX = 200;

/**
 * The shape of an expected-value change (CT-06zxe): `from` and `to` have the same value skeleton
 * (tools/guard/lib/test-blocks.ts valueSkeleton: number and string literals replaced by one
 * placeholder, unary minus signs dropped, whitespace and comments kept). Only a value may change
 * (`AMOUNT` → `-AMOUNT`, `500n` → `-500n`, `'open'` → `'closed'`): an assertion cannot be removed,
 * a call or a name cannot be swapped, the structure cannot change; a tagged template (sql`…`) is
 * not a value. The values that differ must stand as an object property value (`{ key: <value> }`)
 * of an expectation's object or the expected argument of an expect chain's matcher
 * (`expect(…).toBe(<value>)`), never inside a query call (`.where(`, `.selectFrom(`, `sql(` …), a
 * fixture's or a query's input object, a ternary branch, a type annotation, a non-matcher
 * `.toString(` (CT-06zxh) or a function body between the value and the matcher, called at once or
 * not (CT-06zxi, D10-388: `toEqual((() => { const input = { amount: 1 }; … })())`):
 * test-blocks.ts valueChangeRefusal, the same function red-check runs on
 * the whole helper, where a one-line fragment shows its context. What a literal means (an
 * expectation, or a query argument that makes the assertion vacuous) the shape cannot tell: the
 * affected tests must still be red on the old code, and the rule-test reviewer confirms every
 * entry (spec_test_review.expected_values_confirmed, tools/ci/evidence-check.ts).
 */
export const EXPECTED_VALUE_SHAPE =
  'the same value skeleton (only literals and unary minus signs may differ; a tagged template is not a literal)';

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * The most renames a task may declare (CT-06zxc). A rename is a whole ledger PR's worth of trust
 * (every frozen test it touches is compared after it), so a task names a handful; 20 is far above
 * the three of B1-03w and still readable by the rule-test reviewer. Like red_exempt, the section is
 * left out of the task file's line limit (tools/ops/task.ts countedLines; CT-06zxc review r1 S2-2),
 * so it has its own, by entries.
 */
export const RENAMES_MAX = 20;

/** The least a rename's string content (without its quotes) may hold (CT-06zxc review r1 S2-1). */
export const RENAME_CONTENT_MIN = 3;

/**
 * One quoted name literal (CT-06zxc reviews r1 / r2 S2-1): the same quote `'`, `"` or a backtick
 * at both ends and between them only name characters (RENAME_NAME_CHARS: letters, digits and
 * `_ . : / @ -`), at least RENAME_CONTENT_MIN of them. Code cannot be written into a rename (no
 * parenthesis, blank, operator, comma, quote, backslash or line break): `')).toBe('` or `' + '`
 * is refused. D10-1083 / CT-06zzzzl (B2-15x renames the keys `biz:${BIZ}:${order.biz_ref}` of a
 * template literal): only the character set is widened, and only between backticks, which may
 * also hold placeholders `${identifier(.identifier)*}` (RENAME_PLACEHOLDER: identifiers joined by
 * dots, nothing else; no blank, operator, call, index or nested template inside). Every other
 * `$`, `{` or `}` is still refused, and single / double quotes still refuse all three. The value
 * stays literal text: red-check replaces it by split / join, every occurrence, never as a pattern,
 * so `${order.biz_ref}` matches only those very characters, and the same quote, length and letter
 * rules count the placeholders as written. What the shape cannot tell is the meaning of a real
 * literal swapped for another (`'foo'` → `'bar'` may change an expected value, and a placeholder
 * pair may change what a key is built from): that is caught by the rule-test reviewer, who
 * confirms every pair that hits, character for character, and every file it leaves out, in
 * `renames_confirmed` (tools/ci/evidence-check.ts; unchanged by D10-1083). D10-379: the content
 * holds at least one ASCII letter, so a number (`'500'`, `'-500'`, `'1.5'`, a date) is never a
 * rename: renaming `'500'` to `'-500'` in a frozen money test would take it out of red-check;
 * changed expected values go through D10-371 instead.
 */
export const RENAME_NAME_CHARS = 'A-Za-z0-9_.:/@-';
const RENAME_IDENTIFIER = '[A-Za-z_$][A-Za-z0-9_$]*';
/** A `${a.b.c}` placeholder of a backtick rename literal (D10-1083 / CT-06zzzzl). */
const RENAME_PLACEHOLDER = `\\$\\{${RENAME_IDENTIFIER}(?:\\.${RENAME_IDENTIFIER})*\\}`;
/** Group 2: the content between `'` / `"`; group 3: the content between backticks. */
const RENAME_LITERAL = new RegExp(
  `^(?:(['"])([${RENAME_NAME_CHARS}]*)\\1|\`((?:[${RENAME_NAME_CHARS}]|${RENAME_PLACEHOLDER})*)\`)$`,
);

/** The least a red-exemption reason may say (CT-06r: a non-empty reason of ≥ 10 characters). */
export const RED_EXEMPT_REASON_MIN = 10;
/**
 * The most declarations a task may make (CT-06t): the section is left out of the task file's
 * line limit (tools/ops/task.ts countedLines), so it has its own, by entries.
 * 2026-10-24 编排裁定 D10-344：由 20 提到 50（B1-03w 改名冻结测试 40 条）；豁免仍须规则测试评审方在证据里确认。
 */
// CT-06zzzb (D10-620): raised from 50 to 150. The cap only bounds the task file's length (the section is
// not counted in the 40-line limit); every exemption is still checked one by one by the orchestrator and
// red-check still judges every test that is not exempt, so a higher cap does not weaken the red run.
// CT-06zzzc (D10-624): raised from 150 to 300, for the same reason as D10-620 (red_exempt_outside
// shares the cap).
// CT-06zzze (D10-657): red_exempt_rows has the same cap of its own (counted apart from red_exempt,
// like red_exempt_outside): each entry is still checked mechanically and confirmed one by one.
// CT-06zzzg (D10-701): modify_existing shares the cap with red_exempt (both counted together).
export const RED_EXEMPT_MAX = 300;

export const TASK_REPOS = ['rebate-platform', 'ios', 'android', 'harmony'] as const;
export const TASK_TYPES = [
  'impl',
  'contract',
  'migration',
  'deps',
  'test-change',
  'guard-change',
  'sync',
] as const;
export const TASK_IMPLS = ['codex', 'claude'] as const;
export const TASK_TESTERS = ['codex', 'claude', 'claude-independent', 'none'] as const;
export const TASK_STATUSES = ['todo', 'done', 'void'] as const;

/** A section number of 规划/04 as written in its headings: "2", "6.1", "10.2". */
export const CONTRACT_SECTION_PATTERN = /^[1-9][0-9]*(\.[1-9][0-9]*)*$/;

/** Task ids become file names, branch names and run directories: 规划/05 ids plus a suffix. */
export const TASK_ID_PATTERN = /^[A-Z][A-Z0-9]*-[0-9]+[a-z]*$/;

const KNOWN_KEYS = new Set([
  'id',
  'repo',
  'title',
  'type',
  'refs',
  'refs_hash',
  'contract_sections',
  'deps',
  'paths',
  'test_paths',
  'mechanical_paths',
  'red_exempt',
  'red_exempt_outside',
  'red_exempt_rows',
  'modify_existing',
  'protected_paths',
  'owner_approval',
  'renames',
  'expected_values',
  'impl',
  'tester',
  'accept',
  'status',
  'pr',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function stringList(
  doc: Record<string, unknown>,
  key: string,
  problems: string[],
  opts: { nonEmpty: boolean },
): string[] {
  const value = doc[key];
  if (!Array.isArray(value)) {
    problems.push(`${key}: must be a list of strings`);
    return [];
  }
  const out: string[] = [];
  value.forEach((item, index) => {
    if (typeof item !== 'string' || item === '') {
      problems.push(`${key}[${index}]: must be a non-empty string`);
    } else {
      out.push(item);
    }
  });
  if (opts.nonEmpty && value.length === 0) problems.push(`${key}: must not be empty`);
  return out;
}

function pathProblem(glob: string): string | null {
  if (/[\u0000-\u001f\u007f]/.test(glob)) return 'must not contain control characters';
  if (glob.startsWith('/')) return 'must be relative to the repository root';
  if (glob.includes('\\')) return 'must use "/" separators';
  if (glob.split('/').some((seg) => seg === '..' || seg === '.')) {
    return 'must not contain "." or ".." segments';
  }
  if (glob.endsWith('/')) return 'must name files (end with a file name or a wildcard)';
  return null;
}

/**
 * The `red_exempt` list (CT-06r): a list of mappings `file` / `test` / `reason`, each a non-empty
 * string, the file a repository-relative path, the reason at least RED_EXEMPT_REASON_MIN
 * characters once trimmed, and no file + test named twice. Whether the file lies inside
 * test_paths and the task has a rule-test author is checked by tools/ops/task.ts.
 */
function redExemptList(
  value: unknown,
  problems: string[],
  label: 'red_exempt' | 'red_exempt_rows' = 'red_exempt',
): RedExemptDeclaration[] {
  if (!Array.isArray(value)) {
    problems.push(`${label}: must be a list of mappings (file / test / reason)`);
    return [];
  }
  if (value.length > RED_EXEMPT_MAX) {
    const origin = label === 'red_exempt' ? 'CT-06t' : 'CT-06zzze';
    problems.push(
      `${label}: ${value.length} entries, the limit is ${RED_EXEMPT_MAX} (${origin}; the section is not counted in the file's line limit, so it has its own)`,
    );
  }
  const out: RedExemptDeclaration[] = [];
  const seen = new Set<string>();
  value.forEach((item, index) => {
    if (!isRecord(item)) {
      problems.push(`${label}[${index}]: must be a mapping (file / test / reason)`);
      return;
    }
    for (const key of Object.keys(item)) {
      if (!['file', 'test', 'reason'].includes(key)) {
        problems.push(`${label}[${index}].${key}: unknown field`);
      }
    }
    const file = item['file'];
    const test = item['test'];
    const reason = item['reason'];
    let ok = true;
    if (typeof file !== 'string' || file === '') {
      problems.push(`${label}[${index}].file: must be a non-empty repository path`);
      ok = false;
    } else {
      const problem = pathProblem(file);
      if (problem !== null) {
        problems.push(`${label}[${index}].file: "${file}" ${problem}`);
        ok = false;
      }
    }
    if (typeof test !== 'string' || test.trim() === '') {
      problems.push(`${label}[${index}].test: must be the test's full name (non-empty)`);
      ok = false;
    }
    if (typeof reason !== 'string' || reason.trim().length < RED_EXEMPT_REASON_MIN) {
      problems.push(
        `${label}[${index}].reason: must say why the test cannot be shown red (at least ${RED_EXEMPT_REASON_MIN} characters)`,
      );
      ok = false;
    }
    if (!ok) return;
    const key = `${file as string}\u0000${test as string}`;
    if (seen.has(key)) {
      problems.push(
        `${label}[${index}]: "${file as string} > ${test as string}" is declared twice`,
      );
      return;
    }
    seen.add(key);
    out.push({ file: file as string, test: test as string, reason: reason as string });
  });
  return out;
}

/**
 * The `red_exempt_outside` list (CT-06zzzc, D10-623): a list of mappings `file` / `reason`, the
 * file a repository-relative path named once, the reason at least RED_EXEMPT_REASON_MIN
 * characters once trimmed, at most RED_EXEMPT_MAX entries (the section is not counted in the
 * line limit either). Whether the file is a rule-test file of test_paths that exists at the base
 * and the task has a rule-test author is checked by tools/ops/task.ts.
 */
function redExemptOutsideList(value: unknown, problems: string[]): RedExemptOutsideDeclaration[] {
  const label = 'red_exempt_outside';
  if (!Array.isArray(value)) {
    problems.push(`${label}: must be a list of mappings (file / reason)`);
    return [];
  }
  if (value.length > RED_EXEMPT_MAX) {
    problems.push(
      `${label}: ${value.length} entries, the limit is ${RED_EXEMPT_MAX} (CT-06zzzc; the section is not counted in the file's line limit, so it has its own)`,
    );
  }
  const out: RedExemptOutsideDeclaration[] = [];
  const seen = new Set<string>();
  value.forEach((item, index) => {
    if (!isRecord(item)) {
      problems.push(`${label}[${index}]: must be a mapping (file / reason)`);
      return;
    }
    for (const key of Object.keys(item)) {
      if (!['file', 'reason'].includes(key)) {
        problems.push(`${label}[${index}].${key}: unknown field`);
      }
    }
    const file = item['file'];
    const reason = item['reason'];
    let ok = true;
    if (typeof file !== 'string' || file === '') {
      problems.push(`${label}[${index}].file: must be a non-empty repository path`);
      ok = false;
    } else {
      const problem = pathProblem(file);
      if (problem !== null) {
        problems.push(`${label}[${index}].file: "${file}" ${problem}`);
        ok = false;
      }
    }
    if (typeof reason !== 'string' || reason.trim().length < RED_EXEMPT_REASON_MIN) {
      problems.push(
        `${label}[${index}].reason: must say why the code outside the tests changes (at least ${RED_EXEMPT_REASON_MIN} characters)`,
      );
      ok = false;
    }
    if (!ok) return;
    if (seen.has(file as string)) {
      problems.push(`${label}[${index}]: "${file as string}" is declared twice`);
      return;
    }
    seen.add(file as string);
    out.push({ file: file as string, reason: reason as string });
  });
  return out;
}

/**
 * The `modify_existing` list (CT-06zzzg, D10-701): a list of mappings with `file` / `test` /
 * `reason` / `note`, the file a repository-relative path, the test a non-empty full name, the
 * reason one of MODIFY_EXISTING_REASONS, the note at least RED_EXEMPT_REASON_MIN characters once
 * trimmed, and no file + test named twice. `ruling` is optional (CT-06direct); a written one,
 * empty or null included, must be a RULING_PATTERN id. An entry may
 * also carry `retitle_to` (CT-06zzzzr, D10-1278): the new full name, non-empty, not the test's own,
 * with the test's [AC-…] ids (acIdsOf) unchanged, and in one file never another entry's test or
 * retitle_to. An entry with reason `rule_change` (CT-06zzzzw, D10-1299 ③) must carry `br`: a
 * non-empty list of BR_ID_PATTERN ids without duplicates, each in `refs` (the ledger's own refs,
 * CT-06zzzzzb / D10-1356 ②: one problem per entry naming every missing id); the other reasons may
 * not carry it. An entry with reason `ruling_correction` (CT-06zzzzzh, D10-1580 / D10-1597) must
 * carry `overturned` (RULING_PATTERN, not its `ruling`) and `basis` (rulingCorrectionBasisProblem),
 * may not carry `br`, and may not name a money or attribution test (isMoneyOrAttributionTest); the
 * other reasons may not carry `overturned` or `basis`. The cap shared with red_exempt is checked by parseTaskFile; whether the file is a
 * rule-test file of the task that exists at the base by tools/ops/task.ts.
 *
 * CT-06zzzzzi (D10-1662): an entry with a `scope` key is a file-level support entry
 * (ModifyExistingSupportDeclaration): scope exactly `support`, no `test`, no `retitle_to`, the
 * file under SUPPORT_ENTRY_DIRS, at most one per file; reason / br / ruling / note / overturned /
 * basis judged exactly as for a block entry, and a money or attribution file
 * (isMoneyOrAttributionTest) takes rule_change only (flake_fix / tighten_only refused on .reason,
 * ruling_correction on .file as CT-06zzzzzh). Without `scope` an entry is read as before.
 */
function modifyExistingList(
  value: unknown,
  problems: string[],
  refs: readonly string[],
): ModifyExistingDeclaration[] {
  const label = 'modify_existing';
  const fields = ['file', 'test', 'reason', 'note'];
  // CT-06direct: ruling is optional; CT-06zzzzr: so is retitle_to; CT-06zzzzw: br goes with
  // rule_change only. The messages name the four required fields. CT-06zzzzzh: overturned and
  // basis go with ruling_correction only.
  const allowed = [...fields, 'ruling', 'retitle_to', 'br', 'overturned', 'basis'];
  if (!Array.isArray(value)) {
    problems.push(`${label}: must be a list of mappings (${fields.join(' / ')})`);
    return [];
  }
  const out: ModifyExistingDeclaration[] = [];
  const indexes: number[] = [];
  const seen = new Set<string>();
  // CT-06zzzzzi (D10-1662 ①): the files that already have a file-level support entry.
  const seenSupport = new Set<string>();
  value.forEach((item, index) => {
    const at = `${label}[${index}]`;
    if (!isRecord(item)) {
      problems.push(`${at}: must be a mapping (${fields.join(' / ')})`);
      return;
    }
    // CT-06zzzzzi (D10-1662): an entry with a `scope` key is a file-level support entry (no test,
    // no retitle_to); without it the entry is a block entry, read exactly as before.
    const support = Object.hasOwn(item, 'scope');
    for (const key of Object.keys(item)) {
      if (support && (key === 'test' || key === 'retitle_to')) continue; // said below
      if (!allowed.includes(key) && !(support && key === 'scope')) {
        problems.push(`${at}.${key}: unknown field`);
      }
    }
    const file = item['file'];
    const test = item['test'];
    const reason = item['reason'];
    const hasRuling = Object.hasOwn(item, 'ruling');
    const ruling = item['ruling'];
    const note = item['note'];
    let ok = true;
    if (typeof file !== 'string' || file === '') {
      problems.push(`${at}.file: must be a non-empty repository path`);
      ok = false;
    } else {
      const problem = pathProblem(file);
      if (problem !== null) {
        problems.push(`${at}.file: "${file}" ${problem}`);
        ok = false;
      }
    }
    if (support) {
      // CT-06zzzzzi (D10-1662 ①): scope is `support`, the file lies under SUPPORT_ENTRY_DIRS, and
      // neither test nor retitle_to is written (the entry covers the file outside its blocks).
      if (item['scope'] !== 'support') {
        problems.push(
          `${at}.scope: must be "support" (a file-level support entry, CT-06zzzzzi / D10-1662; a block entry names its test and has no scope)`,
        );
        ok = false;
      }
      if (Object.hasOwn(item, 'test')) {
        problems.push(
          `${at}: has both test and scope: an entry is either a block entry (test) or a file-level support entry (scope: support, no test), CT-06zzzzzi / D10-1662`,
        );
        ok = false;
      }
      if (Object.hasOwn(item, 'retitle_to')) {
        problems.push(
          `${at}.retitle_to: a file-level support entry (scope: support) renames no test; rename a test with a block entry`,
        );
        ok = false;
      }
      if (typeof file === 'string' && !SUPPORT_ENTRY_DIRS.some((d) => file.startsWith(d))) {
        problems.push(
          `${at}.file: "${file}" is not under ${SUPPORT_ENTRY_DIRS.join(', ')}: a file-level support entry names a frozen rule-test asset there (CT-06zzzzzi / D10-1662)`,
        );
        ok = false;
      }
      // CT-06zzzzzi (D10-1662 ②): a money or attribution file changes only through rule_change
      // (ruling_correction is refused below with the CT-06zzzzzh message on .file).
      if (
        typeof file === 'string' &&
        isMoneyOrAttributionTest(file) &&
        (reason === 'flake_fix' || reason === 'tighten_only')
      ) {
        problems.push(
          `${at}.reason: "${file}" is a money or attribution test: its file-level support entry takes reason rule_change only (CT-06zzzzzi / D10-1662; D10-1356: such a file changes only with the owner's own confirmation)`,
        );
        ok = false;
      }
    } else if (typeof test !== 'string' || test.trim() === '') {
      problems.push(`${at}.test: must be the test's full name (non-empty)`);
      ok = false;
    }
    if (!oneOf(reason, MODIFY_EXISTING_REASONS)) {
      problems.push(`${at}.reason: must be one of ${MODIFY_EXISTING_REASONS.join(' / ')}`);
      ok = false;
    }
    // CT-06direct: no ruling is fine; a written one is held to the id format (empty and null too).
    if (hasRuling && (typeof ruling !== 'string' || !RULING_PATTERN.test(ruling))) {
      problems.push(
        `${at}.ruling: must be the orchestrator ruling id, D10-<number> (leave the field out when there is none; the basis goes into note)`,
      );
      ok = false;
    }
    if (typeof note !== 'string' || note.trim().length < RED_EXEMPT_REASON_MIN) {
      // CT-06zzzzzzzc (D10-2559 B): the entry is named by file and test, as the whole-block check is.
      const named =
        !support && typeof file === 'string' && typeof test === 'string'
          ? ` ("${file} > ${test}")`
          : '';
      problems.push(
        `${at}.note: must say why the test is changed (at least ${RED_EXEMPT_REASON_MIN} characters)${named}`,
      );
      ok = false;
    }
    // CT-06zzzzzi: a support entry's retitle_to is refused above.
    const hasRetitle = !support && Object.hasOwn(item, 'retitle_to');
    const retitle = item['retitle_to'];
    if (hasRetitle) {
      if (typeof retitle !== 'string' || retitle.trim() === '') {
        problems.push(`${at}.retitle_to: must be the test's new full name (non-empty)`);
        ok = false;
      } else if (typeof test === 'string') {
        if (retitle === test) {
          problems.push(`${at}.retitle_to: must differ from test (it is the new name)`);
          ok = false;
        } else if (acIdsOf(retitle).join('\u0000') !== acIdsOf(test).join('\u0000')) {
          problems.push(
            `${at}.retitle_to: must keep the [AC-…] ids of test, character for character and in order (${JSON.stringify(acIdsOf(test))}, not ${JSON.stringify(acIdsOf(retitle))})`,
          );
          ok = false;
        }
      }
    }
    // CT-06zzzzw (D10-1299 ③): br is the BR ids a rule_change entry follows, and only that.
    const hasBr = Object.hasOwn(item, 'br');
    const br = item['br'];
    if (reason === 'rule_change') {
      const brProblem = brListProblem(hasBr, br);
      if (brProblem !== null) {
        problems.push(`${at}.br: ${brProblem}`);
        ok = false;
      } else {
        // CT-06zzzzzb (D10-1356 ②): a rule_change entry follows BRs of the task itself. Checked
        // here, not in tools/ops/task.ts alone, so red-check and evidence-check refuse the ledger
        // too; one line per entry, naming every missing id.
        const missing = (br as string[]).filter((id) => !refs.includes(id));
        if (missing.length > 0) {
          problems.push(
            `${at}.br: ${missing.join(', ')} not in the task's refs (a rule_change entry follows BRs the task refers to; add them to refs or fix br)`,
          );
          ok = false;
        }
      }
    } else if (hasBr) {
      problems.push(
        reason === 'ruling_correction'
          ? `${at}.br: only an entry with reason rule_change names the BR ids it follows (a ruling_correction entry names overturned / basis instead, no BR)`
          : `${at}.br: only an entry with reason rule_change names the BR ids it follows`,
      );
      ok = false;
    }
    // CT-06zzzzzh (D10-1580 / D10-1597): overturned and basis are a ruling_correction entry's,
    // and only that; a money or attribution test may not use the reason at all.
    const hasOverturned = Object.hasOwn(item, 'overturned');
    const overturned = item['overturned'];
    const hasBasis = Object.hasOwn(item, 'basis');
    const basis = item['basis'];
    if (reason === 'ruling_correction') {
      if (!hasOverturned) {
        problems.push(
          `${at}.overturned: missing (a ruling_correction entry names the overturned orchestrator ruling, D10-<number>)`,
        );
        ok = false;
      } else if (typeof overturned !== 'string' || !RULING_PATTERN.test(overturned)) {
        problems.push(
          `${at}.overturned: must be the overturned orchestrator ruling id, D10-<number>`,
        );
        ok = false;
      } else if (overturned === ruling) {
        problems.push(
          `${at}.overturned: must differ from ruling (ruling is the later ruling that overturned it)`,
        );
        ok = false;
      }
      const basisProblem = rulingCorrectionBasisProblem(hasBasis, basis);
      if (basisProblem !== null) {
        problems.push(`${at}.basis: ${basisProblem}`);
        ok = false;
      }
      if (typeof file === 'string' && isMoneyOrAttributionTest(file)) {
        problems.push(
          `${at}.file: "${file}" is a money or attribution test: reason ruling_correction may not change it (D10-1356 / D10-1597: such a test changes only through rule_change with the owner's own confirmation)`,
        );
        ok = false;
      }
    } else {
      if (hasOverturned) {
        problems.push(
          `${at}.overturned: only an entry with reason ruling_correction names the overturned ruling`,
        );
        ok = false;
      }
      if (hasBasis) {
        problems.push(`${at}.basis: only an entry with reason ruling_correction names a basis`);
        ok = false;
      }
    }
    if (!ok) return;
    if (support) {
      // CT-06zzzzzi (D10-1662 ①): at most one file-level support entry per file.
      if (seenSupport.has(file as string)) {
        problems.push(
          `${at}: "${file as string}" has a second file-level support entry (scope: support): a file has at most one (CT-06zzzzzi / D10-1662)`,
        );
        return;
      }
      seenSupport.add(file as string);
      const entry: ModifyExistingSupportDeclaration = {
        file: file as string,
        scope: 'support',
        reason: reason as ModifyExistingSupportDeclaration['reason'],
        ...(hasRuling ? { ruling: ruling as string } : {}),
        note: note as string,
      };
      if (reason === 'rule_change') entry.br = [...(br as string[])];
      if (reason === 'ruling_correction') {
        entry.overturned = overturned as string;
        entry.basis = basis as string;
      }
      out.push(entry);
      indexes.push(index);
      return;
    }
    const key = `${file as string}\u0000${test as string}`;
    if (seen.has(key)) {
      problems.push(`${at}: "${file as string} > ${test as string}" is declared twice`);
      return;
    }
    seen.add(key);
    const entry: ModifyExistingBlockDeclaration = {
      file: file as string,
      test: test as string,
      reason: reason as ModifyExistingBlockDeclaration['reason'],
      ...(hasRuling ? { ruling: ruling as string } : {}),
      note: note as string,
    };
    if (hasRetitle) entry.retitle_to = retitle as string;
    if (reason === 'rule_change') entry.br = [...(br as string[])];
    if (reason === 'ruling_correction') {
      entry.overturned = overturned as string;
      entry.basis = basis as string;
    }
    out.push(entry);
    indexes.push(index);
  });
  // CT-06zzzzr: in one file a new name is never another entry's test nor another entry's new name
  // (a swap, a merge or a rename onto a declared test would make the blocks ambiguous).
  // CT-06zzzzzi: support entries name no test and never rename one.
  out.forEach((entry, k) => {
    if (isSupportEntry(entry) || entry.retitle_to === undefined) return;
    const clash = out.find(
      (other, j): other is ModifyExistingBlockDeclaration =>
        j !== k &&
        !isSupportEntry(other) &&
        other.file === entry.file &&
        (other.test === entry.retitle_to || other.retitle_to === entry.retitle_to),
    );
    if (clash !== undefined) {
      problems.push(
        `${label}[${indexes[k]}]: "${entry.file} > ${entry.retitle_to}" (retitle_to) is also ${clash.test === entry.retitle_to ? 'the test' : 'the retitle_to'} of another entry of the file`,
      );
    }
  });
  return out;
}

/** Why a rule_change entry's `br` is not a non-empty list of distinct BR ids (CT-06zzzzw), or null. */
function brListProblem(present: boolean, value: unknown): string | null {
  const want =
    'a rule_change entry names the BR ids it follows: a non-empty list of BR-<DOMAIN>-<number> ids (e.g. BR-AI-14), each in the task refs';
  if (!present) return `missing (${want})`;
  if (!Array.isArray(value) || value.length === 0) return `must be ${want}`;
  const seen = new Set<string>();
  for (const id of value as unknown[]) {
    if (typeof id !== 'string' || !BR_ID_PATTERN.test(id)) {
      return `${JSON.stringify(id)} is not a BR id (BR-<DOMAIN>-<number>, an optional lower-case letter after the number)`;
    }
    if (seen.has(id)) return `"${id}" is listed twice`;
    seen.add(id);
  }
  return null;
}

/**
 * Why a ruling_correction entry's `basis` is not a source (CT-06zzzzzh, D10-1580), or null: a
 * string starting with one of RULING_CORRECTION_BASIS_PREFIXES with something after the prefix.
 */
function rulingCorrectionBasisProblem(present: boolean, value: unknown): string | null {
  const want = `the source a ruling_correction entry follows: a section of 规划/02 or 规划/04, an ADR, or a process rule of 规划/11 the owner confirmed (give the decision date in note), starting with ${RULING_CORRECTION_BASIS_PREFIXES.join(' or ')} (e.g. 规划/02 §12.3)`;
  if (!present) return `missing (${want})`;
  if (typeof value !== 'string') return `must be ${want}`;
  const prefix = RULING_CORRECTION_BASIS_PREFIXES.find((p) => value.startsWith(p));
  if (prefix === undefined || value.slice(prefix.length).trim() === '') return `must be ${want}`;
  return null;
}

/** Why `value` is not one quoted name literal (RENAME_LITERAL), or null. */
function renameLiteralProblem(value: string): string | null {
  const m = RENAME_LITERAL.exec(value);
  if (m === null) {
    return `must be one quoted name literal (the same quote ', " or \` at both ends; inside only ${RENAME_NAME_CHARS}, between backticks also \${identifier(.identifier)*} placeholders)`;
  }
  const content = m[2] ?? m[3] ?? '';
  if (content.length < RENAME_CONTENT_MIN) {
    return `must hold at least ${RENAME_CONTENT_MIN} characters between its quotes`;
  }
  if (!/[A-Za-z]/.test(content)) {
    return 'must hold at least one ASCII letter between its quotes (D10-379: a number is not a name)';
  }
  return null;
}

/**
 * The `renames` list (CT-06zxc, D10-347; review r1 S2-1): a list of mappings with exactly the
 * keys `from` / `to`, each one quoted name literal (RENAME_LITERAL, at least
 * RENAME_CONTENT_MIN characters inside; between backticks `${identifier(.identifier)*}`
 * placeholders too, D10-1083 / CT-06zzzzl), both with the same quote, `from` ≠ `to`, no `from`
 * named twice, at most RENAMES_MAX entries. The values are literal text, placeholders included:
 * red-check never reads them as a pattern or evaluates them.
 */
function renameList(value: unknown, problems: string[]): RenameDeclaration[] {
  if (!Array.isArray(value)) {
    problems.push('renames: must be a list of mappings (from / to)');
    return [];
  }
  if (value.length > RENAMES_MAX) {
    problems.push(`renames: ${value.length} entries, the limit is ${RENAMES_MAX}`);
  }
  const out: RenameDeclaration[] = [];
  const seen = new Set<string>();
  value.forEach((item, index) => {
    if (!isRecord(item)) {
      problems.push(`renames[${index}]: must be a mapping (from / to)`);
      return;
    }
    for (const key of Object.keys(item)) {
      if (key !== 'from' && key !== 'to') problems.push(`renames[${index}].${key}: unknown field`);
    }
    let ok = true;
    for (const key of ['from', 'to'] as const) {
      const v = item[key];
      if (typeof v !== 'string' || v === '') {
        problems.push(`renames[${index}].${key}: must be a non-empty string`);
        ok = false;
        continue;
      }
      const problem = renameLiteralProblem(v);
      if (problem !== null) {
        problems.push(`renames[${index}].${key}: ${JSON.stringify(v)} ${problem}`);
        ok = false;
      }
    }
    if (!ok) return;
    const from = item['from'] as string;
    const to = item['to'] as string;
    if (from[0] !== to[0]) {
      problems.push(`renames[${index}]: from and to must use the same quote`);
      return;
    }
    if (from === to) {
      problems.push(`renames[${index}]: from and to are the same (${from})`);
      return;
    }
    if (seen.has(from)) {
      problems.push(`renames[${index}].from: ${from} is renamed twice`);
      return;
    }
    seen.add(from);
    out.push({ from, to });
  });
  return out;
}

/**
 * The `expected_values` list (CT-06zxe, D10-371): mappings with exactly `file` / `helper` /
 * `from` / `to`; `file` a repository path, `helper` an identifier, `from` / `to` non-empty single
 * lines of at most EXPECTED_VALUE_LENGTH_MAX characters, different, with the same value skeleton
 * (EXPECTED_VALUE_SHAPE); no file + helper + from twice; at most EXPECTED_VALUES_MAX entries.
 * Whether the file lies inside test_paths is checked by tools/ops/task.ts.
 */
function expectedValueList(value: unknown, problems: string[]): ExpectedValueDeclaration[] {
  const label = 'expected_values';
  if (!Array.isArray(value)) {
    problems.push(`${label}: must be a list of mappings (file / helper / from / to)`);
    return [];
  }
  if (value.length > EXPECTED_VALUES_MAX) {
    problems.push(`${label}: ${value.length} entries, the limit is ${EXPECTED_VALUES_MAX}`);
  }
  const out: ExpectedValueDeclaration[] = [];
  const seen = new Set<string>();
  value.forEach((item, index) => {
    const at = `${label}[${index}]`;
    if (!isRecord(item)) {
      problems.push(`${at}: must be a mapping (file / helper / from / to)`);
      return;
    }
    for (const key of Object.keys(item)) {
      if (!['file', 'helper', 'from', 'to'].includes(key)) {
        problems.push(`${at}.${key}: unknown field`);
      }
    }
    const { file, helper, from, to } = item;
    let ok = true;
    if (typeof file !== 'string' || file === '') {
      problems.push(`${at}.file: must be a non-empty repository path`);
      ok = false;
    } else {
      const problem = pathProblem(file);
      if (problem !== null) {
        problems.push(`${at}.file: "${file}" ${problem}`);
        ok = false;
      }
    }
    if (typeof helper !== 'string' || !IDENTIFIER.test(helper)) {
      problems.push(`${at}.helper: must be the name (an identifier) of a top-level helper`);
      ok = false;
    }
    for (const [key, v] of [
      ['from', from],
      ['to', to],
    ] as const) {
      if (typeof v !== 'string' || v.trim() === '') {
        problems.push(`${at}.${key}: must be a non-empty source snippet`);
        ok = false;
      } else if (/[\n\r\u2028\u2029]/.test(v)) {
        problems.push(`${at}.${key}: must be a single line`);
        ok = false;
      } else if (v.length > EXPECTED_VALUE_LENGTH_MAX) {
        problems.push(`${at}.${key}: longer than ${EXPECTED_VALUE_LENGTH_MAX} characters`);
        ok = false;
      }
    }
    if (!ok) return;
    const f = from as string;
    const t = to as string;
    if (f === t) {
      problems.push(`${at}: from and to are the same`);
      return;
    }
    const skeleton = valueSkeleton(f);
    if (skeleton === null || skeleton !== valueSkeleton(t)) {
      problems.push(
        `${at}: from ${JSON.stringify(f)} and to ${JSON.stringify(t)} must have ${EXPECTED_VALUE_SHAPE}`,
      );
      return;
    }
    const refusal = valueChangeRefusal(f, t);
    if (refusal !== null) {
      problems.push(`${at}: from ${JSON.stringify(f)} → to ${JSON.stringify(t)}: ${refusal}`);
      return;
    }
    const key = `${file as string}\u0000${helper as string}\u0000${f}`;
    if (seen.has(key)) {
      problems.push(
        `${at}: ${file as string} / ${helper as string} / ${JSON.stringify(f)} is registered twice`,
      );
      return;
    }
    seen.add(key);
    out.push({ file: file as string, helper: helper as string, from: f, to: t });
  });
  return out;
}

/** Parses and validates one task file; throws a single Error listing every problem found. */
export function parseTaskFile(text: string, fileName: string): TaskFile {
  const label = basename(fileName);
  let doc: unknown;
  try {
    doc = parseYamlLite(text);
  } catch (err) {
    throw new Error(`${label}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(doc)) throw new Error(`${label}: the document must be a mapping`);

  const problems: string[] = [];
  for (const key of Object.keys(doc)) {
    if (!KNOWN_KEYS.has(key)) problems.push(`${key}: unknown field`);
  }
  for (const key of KNOWN_KEYS) {
    if (
      key !== 'pr' &&
      key !== 'contract_sections' &&
      key !== 'test_paths' &&
      key !== 'mechanical_paths' &&
      key !== 'red_exempt' &&
      key !== 'red_exempt_outside' &&
      key !== 'red_exempt_rows' &&
      key !== 'modify_existing' &&
      key !== 'protected_paths' &&
      key !== 'owner_approval' &&
      key !== 'renames' &&
      key !== 'expected_values' &&
      !Object.hasOwn(doc, key)
    ) {
      problems.push(`${key}: missing`);
    }
  }

  const id = doc['id'];
  if (typeof id !== 'string' || !TASK_ID_PATTERN.test(id)) {
    if (Object.hasOwn(doc, 'id')) problems.push('id: must look like "B2-03" or "B2-03a"');
  } else if (label.replace(/\.ya?ml$/, '') !== id) {
    problems.push(`id: "${id}" does not match the file name "${label}"`);
  }

  const repo = doc['repo'];
  if (Object.hasOwn(doc, 'repo') && !oneOf(repo, TASK_REPOS)) {
    problems.push(`repo: must be one of ${TASK_REPOS.join(' / ')}`);
  }

  const title = doc['title'];
  if (Object.hasOwn(doc, 'title')) {
    if (typeof title !== 'string' || title.trim() === '' || title.includes('\n')) {
      problems.push('title: must be a single non-empty line');
    }
  }

  const type = doc['type'];
  if (Object.hasOwn(doc, 'type') && !oneOf(type, TASK_TYPES)) {
    problems.push(`type: must be one of ${TASK_TYPES.join(' / ')}`);
  }

  const refs = Object.hasOwn(doc, 'refs')
    ? stringList(doc, 'refs', problems, { nonEmpty: false })
    : [];
  const deps = Object.hasOwn(doc, 'deps')
    ? stringList(doc, 'deps', problems, { nonEmpty: false })
    : [];
  const paths = Object.hasOwn(doc, 'paths')
    ? stringList(doc, 'paths', problems, { nonEmpty: true })
    : [];
  const testPaths = Object.hasOwn(doc, 'test_paths')
    ? stringList(doc, 'test_paths', problems, { nonEmpty: true })
    : [];
  for (const glob of testPaths) {
    const problem = pathProblem(glob);
    if (problem) problems.push(`test_paths: "${glob}" ${problem}`);
  }
  const mechanicalPaths = Object.hasOwn(doc, 'mechanical_paths')
    ? stringList(doc, 'mechanical_paths', problems, { nonEmpty: true })
    : [];
  for (const glob of mechanicalPaths) {
    const problem = pathProblem(glob);
    if (problem) problems.push(`mechanical_paths: "${glob}" ${problem}`);
  }
  const redExempt = Object.hasOwn(doc, 'red_exempt')
    ? redExemptList(doc['red_exempt'], problems)
    : [];
  const redExemptOutside = Object.hasOwn(doc, 'red_exempt_outside')
    ? redExemptOutsideList(doc['red_exempt_outside'], problems)
    : [];
  const redExemptRows = Object.hasOwn(doc, 'red_exempt_rows')
    ? redExemptList(doc['red_exempt_rows'], problems, 'red_exempt_rows')
    : [];
  // CT-06zzze: a test is declared in one of red_exempt (an unchanged block) and red_exempt_rows (a
  // kept row of a changed table), never both.
  for (const row of redExemptRows) {
    if (redExempt.some((d) => d.file === row.file && d.test === row.test)) {
      problems.push(
        `red_exempt_rows: "${row.file} > ${row.test}" is also declared in red_exempt (declare a test in one of them)`,
      );
    }
  }
  const modifyExisting = Object.hasOwn(doc, 'modify_existing')
    ? modifyExistingList(doc['modify_existing'], problems, refs)
    : [];
  // CT-06zzzg (D10-701): modify_existing shares RED_EXEMPT_MAX with red_exempt; a test is either
  // an unchanged declared block (red_exempt, red_exempt_rows) or a changed one (modify_existing).
  // CT-06zzzzzi (D10-1662 ⑤): file-level support entries are counted with the block entries.
  if (Object.hasOwn(doc, 'modify_existing') && Array.isArray(doc['modify_existing'])) {
    const total =
      (doc['modify_existing'] as unknown[]).length +
      (Array.isArray(doc['red_exempt']) ? (doc['red_exempt'] as unknown[]).length : 0);
    if (total > RED_EXEMPT_MAX) {
      problems.push(
        `modify_existing: ${total} entries together with red_exempt, the limit is ${RED_EXEMPT_MAX} (CT-06zzzg; the two sections share the cap)`,
      );
    }
  }
  // CT-06zzzzzi: a support entry names no test, so it never clashes with an exemption.
  for (const entry of blockEntries(modifyExisting)) {
    for (const [section, list] of [
      ['red_exempt', redExempt],
      ['red_exempt_rows', redExemptRows],
    ] as const) {
      if (list.some((d) => d.file === entry.file && d.test === entry.test)) {
        problems.push(
          `modify_existing: "${entry.file} > ${entry.test}" is also declared in ${section} (a changed test is not an exempt one)`,
        );
      }
    }
  }
  // The CI workflow reads these two without a YAML parser (tools/guard/lib/declared-release.mjs):
  // what it reads must be what this parser reads.
  const declared = declarationsOf(text);
  const protectedPaths = Object.hasOwn(doc, 'protected_paths')
    ? stringList(doc, 'protected_paths', problems, { nonEmpty: true })
    : [];
  for (const entry of protectedPaths) {
    const problem = protectedEntryProblem(entry);
    if (problem !== null) problems.push(`protected_paths: "${entry}" ${problem}`);
  }
  if (JSON.stringify(protectedPaths) !== JSON.stringify(declared.paths)) {
    problems.push('protected_paths: must be a block list, one "- path" per line');
  }
  if (JSON.stringify(modifyExisting.map((e) => e.file)) !== JSON.stringify(declared.frozen)) {
    problems.push(
      'modify_existing: one "file: <path>" line per entry, and no other line that starts with file:',
    );
  }
  const ownerApproval = doc['owner_approval'] ?? null;
  if (ownerApproval !== null && ownerApproval !== declared.ownerApproval) {
    problems.push('owner_approval: must be the id of an entry of ops/approvals.yaml');
  }
  const renames = Object.hasOwn(doc, 'renames') ? renameList(doc['renames'], problems) : [];
  const expectedValues = Object.hasOwn(doc, 'expected_values')
    ? expectedValueList(doc['expected_values'], problems)
    : [];
  const accept = Object.hasOwn(doc, 'accept')
    ? stringList(doc, 'accept', problems, { nonEmpty: true })
    : [];

  const contractSections = Object.hasOwn(doc, 'contract_sections')
    ? stringList(doc, 'contract_sections', problems, { nonEmpty: true })
    : [];
  if (Object.hasOwn(doc, 'contract_sections') && type !== 'contract') {
    problems.push('contract_sections: only a contract task names 规划/04 sections');
  }
  for (const section of contractSections) {
    if (!CONTRACT_SECTION_PATTERN.test(section)) {
      problems.push(
        `contract_sections: "${section}" is not a 规划/04 section number such as "6.1"`,
      );
    }
  }

  for (const dep of deps) {
    if (!TASK_ID_PATTERN.test(dep)) problems.push(`deps: "${dep}" is not a task id`);
  }
  for (const glob of paths) {
    const problem = pathProblem(glob);
    if (problem) problems.push(`paths: "${glob}" ${problem}`);
  }

  const refsHash: Record<string, string> = {};
  if (Object.hasOwn(doc, 'refs_hash')) {
    const raw = doc['refs_hash'];
    if (!isRecord(raw)) {
      problems.push('refs_hash: must be a mapping of reference id to hash');
    } else {
      for (const [key, value] of Object.entries(raw)) {
        if (typeof value !== 'string' || value === '') {
          problems.push(`refs_hash.${key}: must be a non-empty string`);
        } else {
          refsHash[key] = value;
        }
      }
    }
  }

  const impl = doc['impl'];
  if (Object.hasOwn(doc, 'impl') && !oneOf(impl, TASK_IMPLS)) {
    problems.push(`impl: must be one of ${TASK_IMPLS.join(' / ')}`);
  }
  const tester = doc['tester'];
  if (Object.hasOwn(doc, 'tester') && !oneOf(tester, TASK_TESTERS)) {
    problems.push(`tester: must be one of ${TASK_TESTERS.join(' / ')}`);
  }
  const status = doc['status'];
  if (Object.hasOwn(doc, 'status') && !oneOf(status, TASK_STATUSES)) {
    problems.push(`status: must be one of ${TASK_STATUSES.join(' / ')}`);
  }

  const pr = doc['pr'] ?? null;
  if (pr !== null && (typeof pr !== 'number' || !Number.isInteger(pr) || pr <= 0)) {
    problems.push('pr: must be a positive integer or null');
  }

  if (problems.length > 0) {
    throw new Error(`${label}: invalid task file\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
  return {
    id: id as string,
    repo: repo as TaskFile['repo'],
    title: title as string,
    type: type as TaskFile['type'],
    refs,
    refs_hash: refsHash,
    contract_sections: contractSections,
    deps,
    paths,
    test_paths: testPaths,
    mechanical_paths: mechanicalPaths,
    red_exempt: redExempt,
    red_exempt_outside: redExemptOutside,
    red_exempt_rows: redExemptRows,
    modify_existing: modifyExisting,
    protected_paths: protectedPaths,
    owner_approval: declared.ownerApproval,
    renames,
    expected_values: expectedValues,
    impl: impl as TaskFile['impl'],
    tester: tester as TaskFile['tester'],
    accept,
    status: status as TaskFile['status'],
    pr: pr as number | null,
  };
}

/** Reads `<root>/ops/tasks/<id>.yaml` (root defaults to this checkout). */
export function loadTask(id: string, root: string = repoRoot()): TaskFile {
  if (!TASK_ID_PATTERN.test(id)) throw new Error(`invalid task id: "${id}"`);
  const file = join(root, 'ops', 'tasks', `${id}.yaml`);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new Error(`task file not found: ${file}`);
  }
  return parseTaskFile(text, file);
}

/** Ids of the task files directly under `<root>/ops/tasks` (the `archive/` tree is excluded). */
export function listTaskIds(root: string = repoRoot()): string[] {
  const dir = join(root, 'ops', 'tasks');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.yaml'))
    .map((entry) => entry.name.slice(0, -'.yaml'.length))
    .sort();
}

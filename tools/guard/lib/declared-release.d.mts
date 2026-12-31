// Types of declared-release.mjs (plain JavaScript, because a verbatim copy of it runs inline in
// the protected-paths workflow).
export type ReleaseHit = {
  /** The protected side of the change (the old path of a renamed class 1 file). */
  path: string;
  cls: 1 | 2 | 3;
  /** added / modified / removed / renamed (GitHub's words). */
  status: string;
  /** The new path of a rename. */
  to?: string | undefined;
  /** Contents of ops/approvals.yaml and SPEC_REF at the merge base and at the head. */
  before?: string | null | undefined;
  after?: string | null | undefined;
  /** A rename whose content did not change. */
  identical?: boolean | undefined;
};
export type ReleaseVerdict = { path: string; cls: 1 | 2 | 3; released: boolean; reason: string };
export type LedgerDeclarations = {
  id: string | null;
  status: string | null;
  paths: string[];
  frozen: string[];
  ownerApproval: number | null;
};
export declare const APPROVALS_FILE: string;
export declare const SPEC_REF_FILE: string;
export declare const OWNER_ONLY_FILES: string[];
export declare const DEPS_ONLY_FILES: string[];
export declare function protectedEntryProblem(entry: string): string | null;
export declare function declarationsOf(text: string | null): LedgerDeclarations;
export declare function approvalNames(text: unknown, id: number | null, path: string): boolean;
export declare function onlyAppends(before: unknown, after: unknown): boolean;
export declare function movesSpecRef(before: unknown, after: unknown): boolean;
export declare function judgeHits(input: {
  branch: string | null;
  sameRepo: boolean;
  ledger: string | null;
  /** The same ledger on the base, null when the pull request adds it. */
  baseLedger: string | null;
  /** ops/approvals.yaml at the base. */
  approvals: string | null;
  hits: readonly ReleaseHit[];
}): ReleaseVerdict[];

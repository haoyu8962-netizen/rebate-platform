// Low-risk front-end changes (CT-06flow): does base...head change nothing but plain admin / H5
// sources, new front-end rule tests and the task's own ledger and evidence? When it does, ci.yml
// runs verify-static and verify-frontend instead of the sixteen heavy verify jobs.
//
//   node tools/ci/frontend-only.ts --repo <PR checkout> --base <sha> --head <sha>
//
// Runs from the BASE copy of the repository with the PR checkout as data, like ledger-only.ts
// (whose diff it uses); that script's own decision is separate and unchanged. Three conditions, all
// needed:
//   1. here, by change: added, modified or deleted regular non-executable files only (a rename,
//      a copy, a type change, a link or a submodule runs everything), .ts / .tsx / .css below
//      apps/{admin,h5}/src (a unit test is not deleted; *.int.test.ts, which nothing runs there,
//      is refused), files ADDED below test/spec/frontend
//      (existing ones are frozen; *.int.test.* does not run in verify-frontend), and
//      ops/tasks/<id>.yaml, ops/evidence/<id>.json (not deleted);
//   2. tools/lib/delivery.ts, by name: the profile of the paths is not `strict` (an allow list:
//      money, identity, shared request code, unknown pages, ... are strict);
//   3. tools/lib/delivery-diff.ts, by content: no added or removed line of the application code
//      shows sensitive behaviour (permission checks, consent, withdrawals, amounts, ...).
//
// Output: one line `frontend=true` or `frontend=false` on stdout and in GITHUB_OUTPUT; the reason
// goes to stderr. The exit code is always 0: a failure is frontend=false, which runs every job.
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { sensitiveDiff } from '../lib/delivery-diff.ts';
import { deliveryProfile, isUncollectedTest } from '../lib/delivery.ts';
import { git } from '../lib/git.ts';
import { type Change, diffPaths, isDocsPath, isLedgerPath } from './ledger-only.ts';

export type FrontendOnlyResult = {
  frontendOnly: boolean;
  /** Every changed path; [] when none or on an error. */
  paths: string[];
  /** Why. Never empty. */
  reason: string;
};

const SOURCE = /^apps\/(?:admin|h5)\/src\/.+\.(?:tsx?|css)$/;
const UNIT_TEST = /\.test\.tsx?$/;
const SPEC = /^test\/spec\/frontend\/.+\.tsx?$/;
const INT_TEST = /\.int\.test\.tsx?$/;
const EVIDENCE = /^ops\/evidence\/[^/]+\.json$/;
const STATUSES = new Set(['A', 'M', 'D']);
/** A regular file, or absent on that side. */
const MODES = new Set(['100644', '000000']);

function isFrontend(path: string): boolean {
  return SOURCE.test(path) || SPEC.test(path);
}

/** Why this change needs every job; null when it does not. */
function refusal(change: Change, severalTasks: boolean): string | null {
  const { status } = change;
  const path = change.paths.join(' -> ');
  if (!STATUSES.has(status)) return `${path}: status ${status} (renamed, copied or retyped)`;
  if (!change.modes.every((mode) => MODES.has(mode))) return `${path}: not a plain regular file`;
  if (SOURCE.test(path)) {
    if (isUncollectedTest(path)) return `${path}: a test no Vitest project runs`;
    return status === 'D' && UNIT_TEST.test(path) ? `${path}: a unit test is deleted` : null;
  }
  if (SPEC.test(path)) {
    if (status !== 'A') return `${path}: an existing rule test changes`;
    // test-guard (verify-static and guard-git) refuses the file itself.
    if (isUncollectedTest(path)) return `${path}: a rule test no Vitest project runs`;
    return INT_TEST.test(path) ? `${path}: an integration test` : null;
  }
  if (isLedgerPath(path) || EVIDENCE.test(path)) {
    return status === 'D' ? `${path}: a ledger or evidence file is deleted` : null;
  }
  if (severalTasks && isDocsPath(path)) return null;
  return `${path}: not a front-end, ledger or evidence path`;
}

/**
 * Decides for base...head in `repo`; never throws. `severalTasks` is for a range of main that holds
 * several merged pull requests (main-delta.ts): ledgers and evidence of more than one task and
 * docs/** may then accompany the front-end paths, which are judged the same way.
 */
export function detectFrontendOnly(input: {
  repo: string;
  base: string;
  head: string;
  severalTasks?: boolean;
}): FrontendOnlyResult {
  let paths: string[] = [];
  try {
    const severalTasks = input.severalTasks === true;
    const changes = diffPaths(input);
    paths = [...new Set(changes.flatMap((c) => c.paths))];
    for (const change of changes) {
      const reason = refusal(change, severalTasks);
      if (reason !== null) return { frontendOnly: false, paths, reason };
    }
    const profile = deliveryProfile(severalTasks ? paths.filter(isFrontend) : paths);
    if (profile !== 'presentation' && profile !== 'ordinary') {
      return { frontendOnly: false, paths, reason: `the delivery profile is ${profile}` };
    }
    // The same range as diffPaths (base...head), between fixed commits.
    const mergeBase = git(['merge-base', input.base, input.head], { cwd: input.repo });
    const sensitive = sensitiveDiff(
      { repo: input.repo, base: mergeBase, head: input.head },
      paths.filter(isFrontend).map((path) => ({ path })),
    );
    if (sensitive.length > 0) {
      const reason = `sensitive behaviour changes: ${sensitive.join('; ')}`;
      return { frontendOnly: false, paths, reason };
    }
    return { frontendOnly: true, paths, reason: `a low-risk front-end change (${profile})` };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { frontendOnly: false, paths, reason: `cannot decide: ${message}` };
  }
}

function decide(argv: string[]): FrontendOnlyResult {
  try {
    const { values } = parseArgs({
      args: argv,
      options: { repo: { type: 'string' }, base: { type: 'string' }, head: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    });
    const { repo, base, head } = values;
    if (repo === undefined || base === undefined || head === undefined) {
      throw new Error('--repo, --base and --head are required');
    }
    return detectFrontendOnly({ repo, base, head });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { frontendOnly: false, paths: [], reason: `usage: ${message}` };
  }
}

function main(argv: string[]): void {
  const result = decide(argv);
  const line = `frontend=${String(result.frontendOnly)}`;
  console.error(`frontend-only: ${result.reason}`);
  for (const path of result.paths) console.error(`  ${path}`);
  const output = process.env['GITHUB_OUTPUT'];
  if (output !== undefined && output !== '') {
    try {
      appendFileSync(output, `${line}\n`);
    } catch (error) {
      // No output is not `true`: every job runs.
      console.error(`frontend-only: cannot append to GITHUB_OUTPUT: ${String(error)}`);
    }
  }
  console.log(line);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  main(process.argv.slice(2));
}

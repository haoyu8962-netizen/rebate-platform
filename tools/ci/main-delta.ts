// Pushes to main (CT-06flow): what changed since the last commit of main that CI passed? The step
// `delta` of verify-reuse in ci.yml asks this when the pushed tree itself has no reusable pass.
//
//   node tools/ci/main-delta.ts --repo <checkout with history> --head <pushed sha>
//                               --github-repo <owner/name>
//
// The base is the nearest first-parent ancestor of the pushed commit whose own ci.yml push run on
// main concluded `success` (a failed, cancelled, superseded or still running one never counts), so
// everything merged since then, verified or not, is part of the range that is judged:
//   delta=ledger    only task ledgers and docs changed (ledger-only.ts): verify-static runs;
//   delta=frontend  only low-risk front-end files, ledgers, evidence and docs changed
//                   (frontend-only.ts): verify-static and verify-frontend run;
//   delta=          anything else, no such ancestor, or any error: every job runs.
// By induction a passed commit always stands for a full pass plus such light ranges.
//
// The line goes to stdout and GITHUB_OUTPUT, the reason to stderr; the exit code is always 0.
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { detectFrontendOnly } from './frontend-only.ts';
import { detectLedgerOnly } from './ledger-only.ts';

export type MainDelta = { delta: 'ledger' | 'frontend' | ''; base: string | null; reason: string };

const SHA = /^[0-9a-f]{40}$/;
const GITHUB_REPO = /^[A-Za-z0-9_-][A-Za-z0-9._-]*\/[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
/** How far back a passed ancestor is looked for. */
const MAX_ANCESTORS = 50;
const MAX_BUFFER = 64 * 1024 * 1024;

function run(command: string, args: string[]): string {
  const res = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER,
    timeout: 120_000,
  });
  if (res.error) throw new Error(`cannot run ${command}: ${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`${command} exited with ${String(res.status)}: ${res.stderr.trim()}`);
  }
  return res.stdout;
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** The commits whose ci.yml push run on main of `githubRepo` passed, from the API's answer. */
export function passedCommits(answer: unknown, githubRepo: string): Set<string> {
  const runs = field(answer, 'workflow_runs');
  if (!Array.isArray(runs)) throw new Error('the run list has no workflow_runs');
  const passed = new Set<string>();
  for (const item of runs as unknown[]) {
    const sha = field(item, 'head_sha');
    if (
      typeof sha === 'string' &&
      SHA.test(sha) &&
      field(item, 'event') === 'push' &&
      field(item, 'head_branch') === 'main' &&
      field(item, 'status') === 'completed' &&
      field(item, 'conclusion') === 'success' &&
      field(field(item, 'head_repository'), 'full_name') === githubRepo
    ) {
      passed.add(sha);
    }
  }
  return passed;
}

/** Judges the range from the nearest passed ancestor of `head` to `head`; may throw. */
export function decideDelta(repo: string, head: string, passed: ReadonlySet<string>): MainDelta {
  const ancestors = run('git', [
    '-C',
    repo,
    'rev-list',
    '--first-parent',
    '--skip=1',
    `--max-count=${String(MAX_ANCESTORS)}`,
    head,
    '--',
  ])
    .split('\n')
    .filter(Boolean);
  const base = ancestors.find((sha) => passed.has(sha));
  if (base === undefined) {
    return { delta: '', base: null, reason: 'no recent commit of main has a passed push run' };
  }
  const ledger = detectLedgerOnly({ repo, base, head });
  if (ledger.ledgerOnly) return { delta: 'ledger', base, reason: ledger.reason };
  const frontend = detectFrontendOnly({ repo, base, head, severalTasks: true });
  return { delta: frontend.frontendOnly ? 'frontend' : '', base, reason: frontend.reason };
}

/** The whole decision, from the arguments of the CLI; any error is an empty delta. */
export function decide(argv: string[]): MainDelta {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        repo: { type: 'string' },
        head: { type: 'string' },
        'github-repo': { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    });
    const { repo, head, 'github-repo': githubRepo } = values;
    if (repo === undefined || head === undefined || githubRepo === undefined) {
      throw new Error('--repo, --head and --github-repo are required');
    }
    if (!SHA.test(head)) throw new Error(`--head is not a full commit sha: ${head}`);
    if (!GITHUB_REPO.test(githubRepo)) throw new Error(`not a repository name: ${githubRepo}`);
    const query = 'branch=main&event=push&status=success&per_page=100';
    const answer: unknown = JSON.parse(
      run('gh', ['api', `repos/${githubRepo}/actions/workflows/ci.yml/runs?${query}`]),
    );
    return decideDelta(resolve(repo), head, passedCommits(answer, githubRepo));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { delta: '', base: null, reason: `cannot decide: ${message}` };
  }
}

function main(argv: string[]): void {
  const result = decide(argv);
  const line = `delta=${result.delta}`;
  const since = result.base === null ? '' : ` since ${result.base}`;
  console.error(`main-delta${since}: ${result.reason}`);
  if (result.delta === '') console.error('main-delta: every job runs in full');
  const output = process.env['GITHUB_OUTPUT'];
  if (output !== undefined && output !== '') {
    try {
      appendFileSync(output, `${line}\n`);
    } catch (error) {
      // No output is the same as an empty delta: every job runs.
      console.error(`main-delta: cannot append to GITHUB_OUTPUT: ${String(error)}`);
    }
  }
  console.log(line);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  main(process.argv.slice(2));
}

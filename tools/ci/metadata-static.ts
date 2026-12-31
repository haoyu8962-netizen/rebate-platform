// CT-06flow: may verify-static reuse the typecheck, lint, format and depcruise results of main?
//
//   node tools/ci/metadata-static.ts detect --repo <checkout with history> --github-repo <owner/name>
//   node tools/ci/metadata-static.ts format --repo <checkout> --base <sha printed by detect>
//
// detect: main-delta.ts finds the nearest first-parent ancestor of HEAD (the merge commit of a pull
// request, or the pushed commit) whose push run on main passed. When everything between it and HEAD
// is plain metadata, the code is the code that passed, and `base=<sha>` is written to stdout and
// GITHUB_OUTPUT. Anything else, any doubt and any error is `base=`: verify-static runs in full.
// Always exits 0; the reason goes to stderr.
//
// format: judges the range again, then runs `prettier --check` on the changed files that still
// exist, with the configuration and ignore files of the checkout, as format:check does. Its exit
// code is Prettier's; an error is a failure.
//
// ci.yml runs detect only when the change is already known to be ledgers and docs, so the scripts
// of the checkout are those of main. Node built-ins only: detect runs before the install.
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isPlainDocumentation } from '../lib/delivery.ts';
import { diffPaths } from './ledger-only.ts';
import { decide } from './main-delta.ts';

const LEDGER = /^ops\/tasks\/[A-Z][A-Z0-9]*-[0-9]+[a-z]*\.yaml$/;
/** A regular, not executable file, or no file on that side. */
const PLAIN_MODES = new Set(['100644', '000000']);
const PRETTIER = resolve(import.meta.dirname, '../../node_modules/.bin/prettier');

/**
 * The files of base...head to format-check (deleted ones left out). Throws unless at least one path
 * changed and every change adds, edits or deletes a task ledger or a plain document.
 */
export function metadataFiles(input: { repo: string; base: string; head: string }): string[] {
  const changes = diffPaths(input);
  if (changes.length === 0) throw new Error('no path changed');
  for (const { status, paths, modes } of changes) {
    const plain =
      /^[AMD]$/.test(status) &&
      modes.every((m) => PLAIN_MODES.has(m)) &&
      paths.every((p) => LEDGER.test(p) || isPlainDocumentation(p));
    if (!plain) throw new Error(`not plain metadata: ${status} ${paths.join(' -> ')}`);
  }
  return changes.filter((c) => c.status !== 'D').flatMap((c) => c.paths);
}

function headOf(repo: string): string {
  const res = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`cannot read HEAD of ${repo}`);
  return res.stdout.trim();
}

function detect(repo: string, githubRepo: string): string {
  try {
    const head = headOf(repo);
    const args = ['--repo', repo, '--head', head, '--github-repo', githubRepo];
    const { delta, base, reason } = decide(args);
    if (delta !== 'ledger' || base === null) throw new Error(reason);
    metadataFiles({ repo, base, head });
    console.error(`metadata-static: only plain metadata since ${base}, which passed on main`);
    return base;
  } catch (error) {
    // Quoted: a path in the reason must not start a line of the job log.
    const reason = JSON.stringify(error instanceof Error ? error.message : String(error));
    console.error(`metadata-static: every static check runs: ${reason}`);
    return '';
  }
}

function format(repo: string, base: string): number {
  const files = metadataFiles({ repo, base, head: headOf(repo) });
  if (files.length === 0) {
    console.error('metadata-static: only deletions, nothing to format-check');
    return 0;
  }
  // Every path starts with ops/ or docs/ and has no wildcard (LEDGER, isPlainDocumentation), so
  // Prettier can take none for an option or a glob. No shell is involved.
  const res = spawnSync(PRETTIER, ['--check', ...files], { cwd: repo, stdio: 'inherit' });
  if (res.error) throw res.error;
  return res.status ?? 1;
}

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      repo: { type: 'string' },
      base: { type: 'string' },
      'github-repo': { type: 'string' },
    },
    strict: true,
    allowPositionals: true,
  });
  const { repo, base, 'github-repo': githubRepo } = values;
  const command = positionals.join(' ');
  if (command === 'detect' && repo !== undefined && githubRepo !== undefined) {
    const line = `base=${detect(resolve(repo), githubRepo)}`;
    const output = process.env['GITHUB_OUTPUT'];
    if (output !== undefined && output !== '') appendFileSync(output, `${line}\n`);
    console.log(line);
    return 0;
  }
  if (command === 'format' && repo !== undefined && base !== undefined) {
    return format(resolve(repo), base);
  }
  throw new Error('usage: metadata-static.ts detect --repo --github-repo | format --repo --base');
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`metadata-static: ${JSON.stringify(message)}`);
    process.exitCode = 2;
  }
}

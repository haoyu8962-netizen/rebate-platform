// CT-06zzzzzs (D10-2134): tools/agent/codex-run.sh runs Codex (review and implementation share
// the one MODEL of the codex engine branch) on the model of CODEX_MODEL, else gpt-6.3-astra
// (approvals 300: no version fixed). Only that assignment is pinned, read from the source text; the
// script is not run. The independent Claude branch fixes no model either (approvals 299):
// CLAUDE_INDEPENDENT_MODEL, else the CLI alias opus.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { CODEX_MODEL, CODEX_RUN } from './kit.ts';

/** The body of the `<label>)` branch of the `case "${AGENT_ENGINE:-}" in … esac` engine switch. */
function engineBranch(src: string, branch: string): string {
  const start = src.indexOf('case "${AGENT_ENGINE:-}" in');
  expect(start, 'codex-run.sh switches on AGENT_ENGINE').toBeGreaterThanOrEqual(0);
  const rest = src.slice(start);
  const end = rest.search(/^\s*esac\b/m);
  expect(end, 'the AGENT_ENGINE switch ends with esac').toBeGreaterThan(0);
  const body = rest.slice(0, end);
  const lines = body.split('\n');
  const open = lines.findIndex((l) => l.trim() === `${branch})`);
  expect(open, `the AGENT_ENGINE switch has a "${branch})" branch`).toBeGreaterThan(0);
  const close = lines.findIndex((l, i) => i > open && l.trim() === ';;');
  expect(close, `the "${branch})" branch ends with ;;`).toBeGreaterThan(open);
  return lines.slice(open + 1, close).join('\n');
}

/** The values assigned to MODEL in a branch body, quotes removed. */
function modelAssignments(body: string): string[] {
  return [...body.matchAll(/^\s*MODEL=(\S+)\s*$/gm)].map((m) =>
    (m[1] ?? '').replace(/^'(.*)'$/, '$1').replace(/^"(.*)"$/, '$1'),
  );
}

it('[AC-CT-06zzzzzs#6] codex-run.sh: the codex engine branch takes CODEX_MODEL, default gpt-6.3-astra (one assignment); the claude-independent branch takes CLAUDE_INDEPENDENT_MODEL, default opus', () => {
  const src = readFileSync(CODEX_RUN, 'utf8');
  expect(modelAssignments(engineBranch(src, 'codex'))).toEqual([`\${CODEX_MODEL:-${CODEX_MODEL}}`]);
  expect(modelAssignments(engineBranch(src, 'claude-independent'))).toEqual([
    '${CLAUDE_INDEPENDENT_MODEL:-opus}',
  ]);
});

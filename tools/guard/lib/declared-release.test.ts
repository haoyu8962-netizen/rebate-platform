// declared-release.mjs: which protected-path changes a pull request may carry (规划/11 §4.4).
import { describe, expect, it } from 'vitest';
import {
  approvalNames,
  declarationsOf,
  judgeHits,
  movesSpecRef,
  onlyAppends,
  protectedEntryProblem,
} from './declared-release.mjs';
import type { ReleaseHit } from './declared-release.mjs';

const ledger = (lines: string[], id = 'CT-09'): string => [`id: ${id}`, ...lines, ''].join('\n');
const judge = (
  hit: ReleaseHit,
  text: string | null,
  branch = 'task/CT-09',
  sameRepo = true,
  approvals: string | null = null,
  baseLedger: string | null = null,
) => judgeHits({ branch, sameRepo, ledger: text, baseLedger, approvals, hits: [hit] })[0];
const gate: ReleaseHit = { path: 'tools/guard/run.ts', cls: 3, status: 'modified' };

describe('declarationsOf', () => {
  it('reads block lists, quotes and comments, and stops at the next key', () => {
    const text = ledger([
      'protected_paths: # why',
      "  - 'turbo.json' # one",
      '',
      '  # note',
      '  - "tools/guard/**"',
      'owner_approval: 12',
      'modify_existing:',
      "  - test: '[AC-1] file: x'",
      '    file: test/spec/a.test.ts',
      '  - file: "test/spec/b.test.ts"',
      'paths:',
      "  - 'apps/**'",
    ]);
    expect(declarationsOf(text)).toEqual({
      id: 'CT-09',
      status: null,
      paths: ['turbo.json', 'tools/guard/**'],
      frozen: ['test/spec/a.test.ts', 'test/spec/b.test.ts'],
      ownerApproval: 12,
    });
    expect(declarationsOf(null).paths).toEqual([]);
  });
});

describe('judgeHits', () => {
  it('releases a declared path or directory and nothing next to it', () => {
    const text = ledger(['protected_paths:', '  - tools/guard/**', '  - turbo.json']);
    expect(judge(gate, text)?.released).toBe(true);
    expect(judge({ ...gate, path: 'turbo.json', cls: 2 }, text)?.released).toBe(true);
    for (const path of ['tools/guardian/x.ts', 'tools/ci/x.ts', 'x/turbo.json']) {
      expect(judge({ ...gate, path }, text)?.released, path).toBe(false);
    }
  });

  it('an entry that is too wide or malformed releases nothing', () => {
    for (const entry of ['**', 'tools/**', '.github/**', 'tools/*/run.ts', '../x', '/etc/**', '']) {
      expect(protectedEntryProblem(entry), entry).not.toBeNull();
      expect(judge(gate, ledger(['protected_paths:', `  - '${entry}'`]))?.released).toBe(false);
    }
    expect(protectedEntryProblem('.github/workflows/**')).toBeNull();
  });

  it('a frozen test asset needs its exact path, or modify_existing when it is modified', () => {
    const hit: ReleaseHit = { path: 'test/spec/a/b.test.ts', cls: 1, status: 'modified' };
    const frozen = ledger(['modify_existing:', '  - file: test/spec/a/b.test.ts']);
    expect(judge(hit, frozen)?.released).toBe(true);
    expect(judge({ ...hit, status: 'removed' }, frozen)?.released).toBe(false);
    const wide = ledger(['protected_paths:', '  - test/spec/**']);
    expect(judge(hit, wide)?.released).toBe(false);
    const exact = ledger(['protected_paths:', '  - test/spec/a/b.test.ts']);
    expect(judge({ ...hit, status: 'removed' }, exact)?.released).toBe(true);
  });

  it('refuses a fork, another branch, a missing ledger and the ledger of another task', () => {
    const text = ledger(['protected_paths:', '  - tools/guard/run.ts']);
    expect(judge(gate, text)?.released).toBe(true);
    expect(judge(gate, text, 'task/CT-09', false)?.released).toBe(false);
    expect(judge(gate, text, 'chore/x')?.released).toBe(false);
    expect(judge(gate, null)?.released).toBe(false);
    expect(judge(gate, text.replace('CT-09', 'CT-10'))?.released).toBe(false);
  });

  it('.gitleaks.toml also needs a granted approval on the base that names the file', () => {
    const hit: ReleaseHit = { path: '.gitleaks.toml', cls: 3, status: 'modified' };
    const entry = (id: number, granted: boolean, title: string, extra = ''): string =>
      `  - id: ${id}\n    row: 5\n    title: '${title}'\n    granted: ${granted}\n    note: 'x'\n${extra}`;
    const approvals = [
      'approvals:\n',
      entry(12, true, 'fixtures', "    files: ['.gitleaks.toml']\n"),
      entry(13, false, 'again', "    files: ['.gitleaks.toml']\n"),
      // Naming the file in the text is no approval for it.
      entry(14, true, 'about .gitleaks.toml'),
    ].join('');
    const by = (id: string, text: string | null = approvals) =>
      judge(
        hit,
        ledger([`owner_approval: ${id}`, 'protected_paths:', '  - .gitleaks.toml']),
        'task/CT-09',
        true,
        text,
      )?.released;
    expect(by('12')).toBe(true);
    for (const id of ['13', '14', '305', '0', '1', "''"]) expect(by(id), id).toBe(false);
    expect(by('12', null)).toBe(false);
    const none = ledger(['protected_paths:', '  - .gitleaks.toml']);
    expect(judge(hit, none, 'task/CT-09', true, approvals)?.reason).toContain('owner_approval');
    expect(approvalNames(approvals + entry(12, true, 'x'), 12, hit.path)).toBe(false);
  });

  it('pnpm-lock.yaml is not released by a declaration', () => {
    const hit: ReleaseHit = { path: 'pnpm-lock.yaml', cls: 2, status: 'modified' };
    const text = ledger(['type: impl', 'protected_paths:', '  - pnpm-lock.yaml']);
    expect(judge(hit, text)?.released).toBe(false);
  });
});

it('a ledger that is done or void on the base releases nothing', () => {
  const text = ledger(['protected_paths:', '  - tools/guard/run.ts', 'status: todo']);
  const on = (status: string) =>
    judge(gate, text, 'task/CT-09', true, null, text.replace('todo', status))?.released;
  expect([on('todo'), on('done # 2026'), on('void')]).toEqual([true, false, false]);
});

it('onlyAppends and movesSpecRef', () => {
  const one = '  - id: 1\n    title: a\n';
  expect(onlyAppends(one, `${one}  - id: 2\n    title: b\n`)).toBe(true);
  expect(onlyAppends(one.trimEnd(), `${one}\n# note\n  - id: 2\n`)).toBe(true);
  for (const [before, after] of [
    [one, one],
    // More fields for the last entry.
    [one, `${one}    files: ['.gitleaks.toml']\n  - id: 2\n`],
    [one, `${one}# only a comment\n`],
    [`${one}  - id: 2\n`, one],
    ['', one],
    [null, one],
  ] as const) {
    expect(onlyAppends(before, after)).toBe(false);
  }
  expect(movesSpecRef('1'.repeat(40), `${'2'.repeat(40)}\n`)).toBe(true);
  expect(movesSpecRef('1'.repeat(40), 'HEAD\n')).toBe(false);
});

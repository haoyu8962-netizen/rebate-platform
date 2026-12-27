import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { showFile } from '../../lib/git.ts';
import { repoRoot, specRef, specRepo } from '../../lib/paths.ts';
import { tableRows } from '../../ops/spec.ts';
import { findApproval, isGranted, parseApprovals } from './approvals.ts';

const PLAN_FILE = '规划/11_开发协作与自主推进.md';

/** Row numbers of the approval table under `### 7.3`, up to the next heading of level 1-3. */
function approvalRows(text: string): number[] {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^### 7\.3(\s|$)/.test(l));
  if (start < 0) throw new Error(`§7.3 not found in ${PLAN_FILE}`);
  const length = lines.slice(start + 1).findIndex((l) => /^#{1,3} /.test(l));
  const section = lines.slice(start + 1, length < 0 ? undefined : start + 1 + length).join('\n');
  const rows = tableRows(section)
    .filter((r) => r.header[0] === '#' && r.header.includes('负责人原话与日期'))
    .map((r) => (r.cells[0] ?? '').trim())
    .filter((cell) => /^\d+$/.test(cell))
    .map(Number);
  if (rows.length === 0) throw new Error(`no approval rows in §7.3 of ${PLAN_FILE}`);
  return rows;
}

/** §7.3 at SPEC_REF. Rows 0-29 only when no planning repository is configured or present. */
function knownRows(): number[] {
  const repo = specRepo();
  if (!process.env['COULI_SPEC_REPO'] && !existsSync(repo)) {
    return Array.from({ length: 30 }, (_, i) => i);
  }
  return approvalRows(showFile(repo, specRef(), PLAN_FILE));
}

const FIXTURE = [
  '# Machine-readable copy of 规划/11 §7.3.',
  'source: "规划/11_开发协作与自主推进.md §7.3"',
  'spec_ref: cbd8f06fa7ab14631f1e7f4dd9106fda8bef749b',
  'approvals:',
  '  - id: 0',
  '    row: 0',
  '    title: "技术栈按 ADR-0001 锁定"',
  '    granted: true',
  '    date: "2026-10-01"',
  '    note: ""',
  '  - id: 1',
  '    row: 1',
  '    title: "Claude 建仓库与规则集"',
  '    granted: false',
  '    date: "2026-10-01"',
  '    note: "示例：未批准"',
  '',
].join('\n');

describe('parseApprovals', () => {
  it('parses the agreed format', () => {
    const file = parseApprovals(FIXTURE);
    expect(file.source).toBe('规划/11_开发协作与自主推进.md §7.3');
    expect(file.spec_ref).toBe('cbd8f06fa7ab14631f1e7f4dd9106fda8bef749b');
    expect(file.approvals).toHaveLength(2);
    expect(findApproval(file, 1)).toEqual({
      id: 1,
      row: 1,
      title: 'Claude 建仓库与规则集',
      granted: false,
      date: '2026-10-01',
      note: '示例：未批准',
    });
  });

  it('grants only entries that exist and are granted', () => {
    const file = parseApprovals(FIXTURE);
    expect(isGranted(file, 0)).toBe(true);
    expect(isGranted(file, 1)).toBe(false);
    expect(isGranted(file, 7)).toBe(false);
  });

  it('never treats a truthy string as granted', () => {
    const text = FIXTURE.replace('granted: false', 'granted: "true"');
    expect(() => parseApprovals(text)).toThrow(/approvals\[1\]\.granted: must be true or false/);
  });

  it('lists every problem', () => {
    const text = [
      'source: ""',
      'approvals:',
      '  - id: 0',
      '    row: zero',
      '    title: ""',
      '    granted: yes',
      '    date: 2026-10-01T00:00:00Z',
      '  - id: 0',
      '    row: 0',
      '    title: "dup"',
      '    granted: true',
      '    date: "2026-10-01"',
      '    note: ""',
      '  - not-a-mapping',
    ].join('\n');
    let message = '';
    try {
      parseApprovals(text);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    for (const part of [
      'source: must be a non-empty string',
      'spec_ref: must be a non-empty string',
      'approvals[0].row: must be a non-negative integer',
      'approvals[0].title: must be a non-empty string',
      'approvals[0].granted: must be true or false',
      'approvals[0].date: must be a quoted date',
      'approvals[0].note: must be a string',
      'approvals[1].id: duplicate id 0',
      'approvals[2]: must be a mapping',
    ]) {
      expect(message).toContain(part);
    }
  });

  it('rejects documents without an approvals list', () => {
    expect(() => parseApprovals('- a\n')).toThrow(/must be a mapping/);
    expect(() => parseApprovals('source: x\nspec_ref: y\n')).toThrow(/approvals: must be a list/);
  });
});

describe('ops/approvals.yaml of this repository', () => {
  it('records rows 0-9 of 规划/11 §7.3 as granted on 2026-10-01 (when the file exists)', () => {
    const file = join(repoRoot(), 'ops', 'approvals.yaml');
    if (!existsSync(file)) {
      // Written by the root package of the skeleton; nothing to check before it exists.
      expect(existsSync(file)).toBe(false);
      return;
    }
    const parsed = parseApprovals(readFileSync(file, 'utf8'));
    const table = parsed.approvals.filter((a) => a.id <= 9);
    expect(table.map((a) => a.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (const approval of table) {
      expect(approval.row).toBe(approval.id);
      expect(approval.granted).toBe(true);
      expect(approval.date).toBe('2026-10-01');
    }
  });

  it('later per-occasion approvals (id 10 on) name the §7.3 row they rest on', () => {
    const file = join(repoRoot(), 'ops', 'approvals.yaml');
    const later = existsSync(file)
      ? parseApprovals(readFileSync(file, 'utf8')).approvals.filter((a) => a.id >= 10)
      : [];
    expect(later.map((a) => a.id)).toEqual(later.map((_, i) => 10 + i));
    const rows = knownRows();
    expect(rows).toContain(0);
    for (const approval of later) {
      expect(rows, `approval id ${approval.id} names a §7.3 row`).toContain(approval.row);
      expect(approval.note).not.toBe('');
    }
  });

  it('takes row numbers from the approval table of §7.3 only', () => {
    const header = '| # | 改为 | 负责人原话与日期 |\n| --- | --- | --- |';
    const text = [
      `### 7.2 前一节\n\n${header}\n| 97 | a | b |`,
      `### 7.3 批准栏\n\n${header}\n| 0 | a | b |\n| 2 | a | b |`,
      '| # | 说明 |\n| --- | --- |\n| 98 | 另一张表 |',
      `## 8. 后一节\n\n${header}\n| 99 | a | b |`,
    ].join('\n\n');
    expect(approvalRows(text)).toEqual([0, 2]);
  });
});

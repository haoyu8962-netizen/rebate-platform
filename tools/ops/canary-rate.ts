// Review canary hit rate (规划/11 §3.3, §7.1 第 6 类; FU-REVIEW-CANARY, D10-886 / D10-1011).
//
//   node tools/ops/canary-rate.ts [--csv <old file>] [--csv-v2 <file>] [--last <n>] [--json]
//
// Two measures, printed apart and never added up (CT-06zzzzzzzzb, approvals 296):
//   old  <couli-runs>/metrics/review-canary.csv, closed: per engine. Kept as a record; its rate
//        stops nothing.
//   v2   <couli-runs>/metrics/review-canary-v2.csv (tools/agent/canary/apply.ts record): per
//        engine and scope of the mutated file, money (MONEY_PATHS) or other.
// Each rate is over the last n judged rows (default 10) and is printed with their number. Only
// rows with hit 1 or 0 count; n/a (nothing planted, so nothing measured: every spec-test review)
// and error rows are left out and counted apart. Print only, nothing is refused; the < 80% stop is
// CT-06zzzzb.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { runsDir } from '../lib/paths.ts';
import { runMain, UsageError } from './cli.ts';

export const DEFAULT_LAST = 10;
export const THRESHOLD = 0.8;

export type EngineRate = {
  engine: string;
  judged: number;
  hits: number;
  rate: number | null;
  below_threshold: boolean;
  skipped: number;
};

/** RFC 4180 rows (quoted fields, doubled quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i] ?? '';
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

export type ScopeRate = EngineRate & { scope: string };

type Group = { keys: string[]; judged: boolean[]; skipped: number };

/** Rows grouped by the given columns; `judged` in file order. */
function groupRows(text: string, columns: readonly string[]): Group[] {
  const rows = parseCsv(text);
  const header = rows.shift() ?? [];
  const at = [...columns, 'hit'].map((name) => {
    const i = header.indexOf(name);
    if (i < 0) throw new UsageError(`the CSV has no ${name} column`);
    return i;
  });
  const iHit = at.pop() as number;
  const groups = new Map<string, Group>();
  for (const r of rows) {
    const keys = at.map((i) => r[i] ?? '');
    if (keys[0] === '') continue;
    const id = JSON.stringify(keys);
    const group = groups.get(id) ?? { keys, judged: [], skipped: 0 };
    groups.set(id, group);
    const hit = r[iHit] ?? '';
    if (hit === '1' || hit === '0') group.judged.push(hit === '1');
    else group.skipped += 1;
  }
  return [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, g]) => g);
}

function rateOf(group: Group, last: number): EngineRate {
  const recent = group.judged.slice(-last);
  const hits = recent.filter(Boolean).length;
  const rate = recent.length === 0 ? null : hits / recent.length;
  return {
    engine: group.keys[0] ?? '',
    judged: recent.length,
    hits,
    rate,
    below_threshold: rate !== null && rate < THRESHOLD,
    skipped: group.skipped,
  };
}

/** The old measure, per engine: the last `last` rows with hit 1 or 0. */
export function canaryRates(text: string, last: number = DEFAULT_LAST): EngineRate[] {
  return groupRows(text, ['engine']).map((g) => rateOf(g, last));
}

/** The v2 measure, per engine and scope. Rows where nothing was planted have the scope ''. */
export function canaryRatesV2(text: string, last: number = DEFAULT_LAST): ScopeRate[] {
  return groupRows(text, ['engine', 'scope']).map((g) => ({
    ...rateOf(g, last),
    scope: g.keys[1] ?? '',
  }));
}

function read(file: string): string {
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

const SCOPE_NAMES: Record<string, string> = { money: '资金', other: '非资金' };

function rateText(r: EngineRate): string {
  const pct = r.rate === null ? '—' : `${Math.round(r.rate * 100)}%`;
  return `近 ${r.judged} 次命中 ${r.hits}（${pct}），未计 n/a / error ${r.skipped} 行`;
}

export function main(argv: string[]): number {
  const { values } = parseArgs({
    args: argv,
    options: {
      csv: { type: 'string' },
      'csv-v2': { type: 'string' },
      last: { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  const last = values.last ?? String(DEFAULT_LAST);
  if (!/^[1-9][0-9]*$/.test(last)) throw new UsageError('--last must be a positive integer');
  const csv = values.csv ?? join(runsDir(), 'metrics', 'review-canary.csv');
  const csvV2 = values['csv-v2'] ?? join(runsDir(), 'metrics', 'review-canary-v2.csv');
  const text = read(csv);
  const textV2 = read(csvV2);
  const engines = text.trim() === '' ? [] : canaryRates(text, Number(last));
  const groups = textV2.trim() === '' ? [] : canaryRatesV2(textV2, Number(last));
  if (values.json === true) {
    console.log(
      JSON.stringify({ csv, last: Number(last), engines, v2: { csv: csvV2, groups } }, null, 2),
    );
    return 0;
  }
  console.log(`旧口径（${csv}，已停止追加，只留作记录，不据此暂停评审）`);
  if (engines.length === 0) console.log('  没有记录');
  for (const r of engines) console.log(`  ${r.engine}: ${rateText(r)}`);
  console.log(`新口径（${csvV2}，按引擎 × 变异所在文件；只打印）`);
  if (groups.length === 0) console.log('  没有记录');
  for (const r of groups) {
    if (r.scope === '') {
      console.log(`  ${r.engine} · 没落上变异: ${r.skipped} 行（没有量，不是通过）`);
      continue;
    }
    const flag = r.below_threshold ? '  低于 80%（规划/11 §7.1 第 6 类）' : '';
    console.log(`  ${r.engine} · ${SCOPE_NAMES[r.scope] ?? r.scope}: ${rateText(r)}${flag}`);
  }
  return 0;
}

if (import.meta.main) runMain(main);

// Unit tests for the review canary hit rate (CT-06zzzza; D10-886 / D10-1011).
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { REPO } from '../agent/testing/fixture.ts';
import { canaryRates, canaryRatesV2, main, parseCsv } from './canary-rate.ts';

const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const HEADER =
  'date,task,round,engine,model,effort,review_type,mutation_id,category,file,line,hit,s0s1_count,duration_s,reason';

function row(engine: string, hit: string, reason = ''): string {
  return `2026-11-08T00:00:00Z,B1-01,1,${engine},m,medium,money,ROUND-01,rounding,a.ts,1,${hit},1,10,${reason}`;
}

it('[CT-06zzzza] rates are per engine over the last 10 judged rows; n/a and error rows do not count', () => {
  const lines = [HEADER];
  for (let i = 0; i < 5; i += 1) lines.push(row('codex', '0'));
  for (let i = 0; i < 10; i += 1) lines.push(row('codex', '1'));
  lines.push(row('codex', 'n/a', 'no added lines'));
  lines.push(row('claude-independent', '1'), row('claude-independent', '0'));
  lines.push(row('claude-independent', 'error', '"canary review: no usable output (exit 10)"'));
  const rates = canaryRates(lines.join('\n') + '\n');
  expect(rates).toEqual([
    {
      engine: 'claude-independent',
      judged: 2,
      hits: 1,
      rate: 0.5,
      below_threshold: true,
      skipped: 1,
    },
    { engine: 'codex', judged: 10, hits: 10, rate: 1, below_threshold: false, skipped: 1 },
  ]);
});

it('[CT-06zzzza] an engine with only n/a rows has no rate', () => {
  const rates = canaryRates([HEADER, row('codex', 'n/a', 'x')].join('\n'));
  expect(rates).toEqual([
    { engine: 'codex', judged: 0, hits: 0, rate: null, below_threshold: false, skipped: 1 },
  ]);
});

it('[CT-06zzzza] quoted CSV fields keep commas and quotes', () => {
  expect(parseCsv('a,"b,c","d ""e"""\n')).toEqual([['a', 'b,c', 'd "e"']]);
});

// ---- CT-06zzzzzzzzb (approvals 296): the two measures ----

const HEADER_V2 = `${HEADER},scope`;

function rowV2(engine: string, hit: string, scope: string): string {
  return `${row(engine, hit)},${scope}`;
}

function output(argv: string[]): string {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  expect(main(argv)).toBe(0);
  const text = log.mock.calls.map((c) => String(c[0])).join('\n');
  log.mockRestore();
  return text;
}

it('[CT-06zzzzzzzzb] v2 rates are per engine and scope, each over its own last 10 judged rows', () => {
  const lines = [HEADER_V2];
  for (let i = 0; i < 3; i += 1) lines.push(rowV2('codex', '0', 'money'));
  // Ten more money rows, with other rows in between: they do not push each other out.
  for (let i = 0; i < 10; i += 1)
    lines.push(rowV2('codex', '1', 'money'), rowV2('codex', i < 5 ? '1' : '0', 'other'));
  lines.push(rowV2('codex', 'n/a', ''), rowV2('codex', 'error', 'money'));
  lines.push(rowV2('claude-independent', 'n/a', ''));
  const base = { judged: 10, skipped: 0 };
  expect(canaryRatesV2(lines.join('\n') + '\n')).toEqual([
    {
      engine: 'claude-independent',
      scope: '',
      judged: 0,
      hits: 0,
      rate: null,
      below_threshold: false,
      skipped: 1,
    },
    {
      engine: 'codex',
      scope: '',
      judged: 0,
      hits: 0,
      rate: null,
      below_threshold: false,
      skipped: 1,
    },
    {
      ...base,
      engine: 'codex',
      scope: 'money',
      hits: 10,
      rate: 1,
      below_threshold: false,
      skipped: 1,
    },
    { ...base, engine: 'codex', scope: 'other', hits: 5, rate: 0.5, below_threshold: true },
  ]);
  // A file of the old measure is not read as one of the new.
  expect(() => canaryRatesV2([HEADER, row('codex', '1')].join('\n'))).toThrow('no scope column');
});

it('[CT-06zzzzzzzzb] the two measures are printed apart; a missing file is no error; nothing is written', () => {
  const root = join(REPO, '.tmp', `canary-rate-${process.pid}-${randomBytes(4).toString('hex')}`);
  dirs.push(root);
  mkdirSync(root, { recursive: true });
  const old = join(root, 'review-canary.csv');
  const v2 = join(root, 'review-canary-v2.csv');
  const oldText = [HEADER, row('codex', '1'), row('codex', '0')].join('\n') + '\n';
  writeFileSync(old, oldText);
  const args = ['--csv', old, '--csv-v2', v2];

  const first = JSON.parse(output([...args, '--json'])) as Record<string, unknown>;
  expect(first).toMatchObject({
    csv: old,
    last: 10,
    engines: [{ engine: 'codex', judged: 2, hits: 1 }],
    v2: { csv: v2, groups: [] },
  });
  expect(output(args)).toMatch(
    /^旧口径[^]*codex: 近 2 次命中 1（50%）[^]*\n新口径[^]*\n {2}没有记录$/,
  );

  const v2Text =
    [
      HEADER_V2,
      rowV2('codex', '1', 'money'),
      rowV2('codex', '0', 'other'),
      rowV2('codex', 'n/a', ''),
    ].join('\n') + '\n';
  writeFileSync(v2, v2Text);
  const both = output(args);
  const [oldPart, newPart] = both.split('新口径');
  expect(oldPart).toContain('codex: 近 2 次命中 1（50%）');
  expect(oldPart).not.toContain('低于 80%');
  expect(newPart).toContain('codex · 资金: 近 1 次命中 1（100%）');
  expect(newPart).toMatch(/codex · 非资金: 近 1 次命中 0（0%）.*低于 80%/);
  expect(newPart).toContain('codex · 没落上变异: 1 行（没有量，不是通过）');
  const json = JSON.parse(output([...args, '--json'])) as { engines: unknown[] };
  expect(json.engines).toEqual(first['engines']);

  expect(readFileSync(old, 'utf8')).toBe(oldText);
  expect(readFileSync(v2, 'utf8')).toBe(v2Text);
  expect(output(['--csv', join(root, 'none.csv'), '--csv-v2', join(root, 'none2.csv')])).toMatch(
    /没有记录[^]*没有记录/,
  );
});

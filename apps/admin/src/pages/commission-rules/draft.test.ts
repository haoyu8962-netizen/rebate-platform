import { expect, it } from 'vitest';
import { AdminApiError } from '../../providers/data/index.ts';
import {
  buildRequest,
  cellKey,
  changedCount,
  checkForm,
  editorPlatforms,
  formOf,
  percentInputOf,
  readPercent,
  recentDrafts,
  saveRefusalOf,
  savedFormOf,
  type DraftForm,
  type RatioCell,
} from './draft.ts';
import {
  LEVELS,
  ORDER_TYPES,
  type Rule,
  type VersionContents,
  type VersionDetail,
} from './model.ts';

function contents(platforms: readonly string[], indirectEnabled = true): VersionContents {
  return {
    indirect_enabled: indirectEnabled,
    reserves: platforms.map((platform) => ({
      platform: platform as Rule['platform'],
      reserve_bp: 1000,
    })),
    rules: platforms.flatMap((platform) =>
      LEVELS.flatMap((level) =>
        ORDER_TYPES.map((order_type) => ({
          platform: platform as Rule['platform'],
          level,
          order_type,
          r_own_bp: 5000,
          r_direct_bp: 1000,
          r_indirect_bp: indirectEnabled ? 500 : 0,
        })),
      ),
    ),
  };
}
const START = { effectiveFrom: '2026-05-01 08:00:00', note: null };
const PLATFORMS = ['taobao', 'jd'];
const at = (cell: Partial<RatioCell>): string =>
  cellKey({ platform: 'jd', orderType: 'self', level: 'L2', role: 'own', ...cell });
const refused = (data: unknown): AdminApiError =>
  new AdminApiError({ kind: 'api', code: 20001, msg: '', httpStatus: 400, data });

it.each([
  ['0', 0n],
  ['0.01', 1n],
  ['0.5', 50n],
  ['12.34', 1234n],
  ['012.5', 1250n],
  [' 5 ', 500n],
  ['0.29', 29n],
  ['99.99', 9999n],
  ['100', 10000n],
  ['100.00', 10000n],
] as const)('[F1-08ck-UNIT#1] %s 是 %s 个万分之一，不经浮点', (text, bp) => {
  expect(readPercent(text)).toEqual({ kind: 'value', bp });
});

it.each([
  ['', { kind: 'empty' }],
  ['   ', { kind: 'empty' }],
  ['-1', { kind: 'error', error: 'negative' }],
  ['100.01', { kind: 'error', error: 'over100' }],
  ['99999999999999999999999', { kind: 'error', error: 'over100' }],
  ['1.234', { kind: 'error', error: 'decimals' }],
  ['12.', { kind: 'error', error: 'notNumber' }],
  ['.5', { kind: 'error', error: 'notNumber' }],
  ['1e1', { kind: 'error', error: 'notNumber' }],
  ['５', { kind: 'error', error: 'notNumber' }],
  ['1,0', { kind: 'error', error: 'notNumber' }],
] as const)('[F1-08ck-UNIT#2] 「%s」不能当成比例，说明原因', (text, reading) => {
  expect(readPercent(text)).toEqual(reading);
});

it('[F1-08ck-UNIT#3] 0 到 10000 每个万分之一写成百分比再读回来都不变', () => {
  for (let bp = 0; bp <= 10_000; bp += 1)
    expect(readPercent(percentInputOf(bp))).toEqual({ kind: 'value', bp: BigInt(bp) });
});

it('[F1-08ck-UNIT#4] 请求体：平台 × 等级 × 类型的固定顺序，整数万分之一，北京时间逐字段拼出', () => {
  const form = formOf(contents(PLATFORMS), undefined, { ...START, note: ' 京东上调 ' });
  const changed: DraftForm = {
    ...form,
    ratios: { ...form.ratios, [at({})]: '55.55' },
    reserves: { ...form.reserves, jd: '13.33' },
  };
  const built = buildRequest(changed, 'version-3', PLATFORMS);
  expect(built?.body).toMatchObject({
    effective_from: '2026-05-01T08:00:00+08:00',
    base_version_id: 'version-3',
    indirect_enabled: true,
    note: '京东上调',
    reserves: [
      { platform: 'taobao', reserve_bp: 1000 },
      { platform: 'jd', reserve_bp: 1333 },
    ],
  });
  expect(built?.body.rules).toHaveLength(12);
  expect(built?.body.rules.slice(6, 9)).toEqual([
    {
      platform: 'jd',
      level: 'L1',
      order_type: 'self',
      r_own_bp: 5000,
      r_direct_bp: 1000,
      r_indirect_bp: 500,
    },
    {
      platform: 'jd',
      level: 'L1',
      order_type: 'share',
      r_own_bp: 5000,
      r_direct_bp: 1000,
      r_indirect_bp: 500,
    },
    {
      platform: 'jd',
      level: 'L2',
      order_type: 'self',
      r_own_bp: 5555,
      r_direct_bp: 1000,
      r_indirect_bp: 500,
    },
  ]);
});

it('[F1-08ck-UNIT#5] 间推关闭时一律发 0，原来填的留在表单里，再打开就回来', () => {
  const form = formOf(contents(['jd']), undefined, START);
  const off = { ...form, indirectEnabled: false };
  expect(buildRequest(off, null, ['jd'])?.body.rules.map((rule) => rule.r_indirect_bp)).toEqual(
    Array(6).fill(0),
  );
  const on = { ...off, indirectEnabled: true };
  expect(buildRequest(on, null, ['jd'])?.body.rules[0]?.r_indirect_bp).toBe(500);
});

it('[F1-08ck-UNIT#6] 空的预留和没填全的组不发，也说明有几组没填全；填错或没有生效时间就不能保存', () => {
  const form = formOf(contents(['jd']), undefined, START);
  const holes: DraftForm = {
    ...form,
    reserves: { jd: '' },
    ratios: { ...form.ratios, [at({ role: 'direct' })]: '' },
  };
  const built = buildRequest(holes, null, ['jd']);
  expect(built?.body.reserves).toEqual([]);
  expect(built?.body.rules).toHaveLength(5);
  expect(checkForm(holes, ['jd'])).toEqual({
    invalid: false,
    partial: [{ platform: 'jd', level: 'L2', orderType: 'self' }],
  });
  const wrong = { ...form, ratios: { ...form.ratios, [at({})]: '101' } };
  expect(buildRequest(wrong, null, ['jd'])).toBeUndefined();
  expect(buildRequest({ ...form, effectiveFrom: '' }, null, ['jd'])).toBeUndefined();
  expect(buildRequest({ ...form, note: '😀'.repeat(40) }, null, ['jd'])).toBeDefined();
  expect(buildRequest({ ...form, note: '😀'.repeat(41) }, null, ['jd'])).toBeUndefined();
});

it('[F1-08ck-UNIT#7] 已修改几项：写法不同、数值相同不算；间推开关只算一项', () => {
  const start = formOf(contents(['jd']), undefined, START);
  const count = (change: Partial<DraftForm>): number =>
    changedCount({ ...start, ...change }, start, ['jd']);
  expect(count({})).toBe(0);
  expect(count({ reserves: { jd: '10' } })).toBe(0);
  expect(count({ reserves: { jd: '10.01' } })).toBe(1);
  expect(count({ indirectEnabled: false })).toBe(1);
  expect(count({ ratios: { ...start.ratios, [at({ role: 'indirect' })]: '6' } })).toBe(1);
  expect(count({ note: 'a', effectiveFrom: '2026-05-01 08:00:01' })).toBe(2);
});

it('[F1-08ck-UNIT#8] 打开一份间推关闭的草稿再开启间推：填回基准版本的间推比例', () => {
  const saved = {
    ...contents(['jd'], false),
    effective_from: '2026-05-01T00:00:00Z',
    note: null,
  } as unknown as VersionDetail;
  const form = savedFormOf(saved, contents(['jd']));
  expect(form).toMatchObject({ indirectEnabled: false, effectiveFrom: '2026-05-01 08:00:00' });
  expect(form.ratios[at({ role: 'indirect' })]).toBe('5.00');
});

it('[F1-08ck-UNIT#9] 要填的平台：基准、草稿与校验点名的合在一起，按契约顺序，不重复', () => {
  expect(editorPlatforms([contents(['jd']), undefined], ['taobao', 'jd'])).toEqual([
    'taobao',
    'jd',
  ]);
});

it('[F1-08ck-UNIT#10] 保存被拒：rules.<i> / reserves.<i> 按发出去的顺序对回那一格', () => {
  const form = formOf(contents(PLATFORMS), undefined, START);
  // taobao's reserve and one of its groups are not sent, so every index moves.
  const holes: DraftForm = {
    ...form,
    reserves: { ...form.reserves, taobao: '' },
    ratios: { ...form.ratios, [at({ platform: 'taobao', level: 'L1' })]: '' },
  };
  const sent = buildRequest(holes, null, PLATFORMS)!;
  const refusal = saveRefusalOf(
    refused({ fields: ['rules.5.r_direct_bp', 'reserves.0.reserve_bp', 'note'] }),
    sent,
  );
  expect([...(refusal?.cells ?? [])]).toEqual([at({ level: 'L1', role: 'direct' })]);
  expect([...(refusal?.reserves ?? [])]).toEqual(['jd']);
  expect(refusal).toMatchObject({ note: true, effectiveFrom: false, base: false, parts: [] });
  expect(
    saveRefusalOf(refused({ fields: ['rules'], reason: 'commission_rule_invalid' }), sent)?.parts,
  ).toEqual(['rules']);
  expect(saveRefusalOf(refused({ fields: ['base_version_id'] }), sent)?.base).toBe(true);
  // Nothing on the page has this place: the general sentence is shown instead.
  expect(saveRefusalOf(refused({ fields: ['rules.99.r_own_bp', 'other'] }), sent)).toBeUndefined();
  expect(saveRefusalOf(new Error('offline'), sent)).toBeUndefined();
});

it('[F1-08ck-UNIT#11] 保存结果未知后只列点击前 1 分钟以来的草稿', () => {
  const clicked = Date.parse('2026-03-24T00:01:00+08:00');
  const rows = [
    '2026-03-24T00:01:02+08:00',
    '2026-03-24T00:00:00+08:00',
    '2026-03-23T23:59:59+08:00',
  ];
  expect(
    recentDrafts(
      rows.map((created_at) => ({ created_at })),
      clicked,
    ),
  ).toEqual(rows.slice(0, 2).map((created_at) => ({ created_at })));
});

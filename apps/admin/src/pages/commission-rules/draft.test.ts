import { expect, it } from 'vitest';
import { AdminApiError } from '../../providers/data/index.ts';
import {
  buildRequest,
  cellKey,
  changedCount,
  editorPlatforms,
  faultOf,
  formOf,
  percentInputOf,
  readPercent,
  saveRefusalOf,
  sentPlatforms,
  type DraftForm,
  type RatioCell,
} from './draft.ts';
import { LEVELS, ORDER_TYPES, type Rule, type VersionContents } from './model.ts';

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

it('[F1-08ck-UNIT#9] 要填的平台：正在用的与校验点名的合在一起，按契约顺序，不重复；一版都没有时先列三家', () => {
  expect(editorPlatforms(contents(['jd']), ['taobao', 'jd'])).toEqual(['taobao', 'jd']);
  expect(editorPlatforms(undefined, [])).toEqual(['taobao', 'jd', 'pdd']);
});

it('[F1-08czn-UNIT#1] 请求体：平台 × 等级 × 类型的固定顺序，整数万分之一，不带生效时间', () => {
  const form = formOf(contents(PLATFORMS));
  const changed: DraftForm = {
    ...form,
    ratios: { ...form.ratios, [at({})]: '55.55' },
    reserves: { ...form.reserves, jd: '13.33' },
  };
  const body = buildRequest(changed, 'version-3', PLATFORMS)?.body;
  expect(body).toMatchObject({
    effective_from: null,
    base_version_id: 'version-3',
    indirect_enabled: true,
    note: null,
    reserves: [
      { platform: 'taobao', reserve_bp: 1000 },
      { platform: 'jd', reserve_bp: 1333 },
    ],
  });
  expect(body?.rules).toHaveLength(12);
  expect(body?.rules[8]).toEqual({
    platform: 'jd',
    level: 'L2',
    order_type: 'self',
    r_own_bp: 5555,
    r_direct_bp: 1000,
    r_indirect_bp: 500,
  });
});

it('[F1-08czn-UNIT#2] 间推关闭时一律发 0，原来填的留在表单里，再打开就回来', () => {
  const off = { ...formOf(contents(['jd'])), indirectEnabled: false };
  expect(buildRequest(off, 'v', ['jd'])?.body.rules.map((rule) => rule.r_indirect_bp)).toEqual(
    Array(6).fill(0),
  );
  const on = { ...off, indirectEnabled: true };
  expect(buildRequest(on, 'v', ['jd'])?.body.rules[0]?.r_indirect_bp).toBe(500);
});

it('[F1-08czn-UNIT#3] 填错或没填全都不能保存', () => {
  const form = formOf(contents(['jd']));
  expect(faultOf(form, ['jd'])).toBeUndefined();
  const wrong = { ...form, ratios: { ...form.ratios, [at({})]: '101' } };
  const empty = { ...form, reserves: { jd: '' } };
  expect(faultOf(wrong, ['jd'])).toBe('invalid');
  expect(faultOf(empty, ['jd'])).toBe('missing');
  expect(buildRequest(wrong, 'v', ['jd'])).toBeUndefined();
  expect(buildRequest(empty, 'v', ['jd'])).toBeUndefined();
});

it('[F1-08czn-UNIT#4] 改了几处：写法不同、数值相同不算；间推开关只算一处', () => {
  const start = formOf(contents(['jd']));
  const count = (change: Partial<DraftForm>): number =>
    changedCount({ ...start, ...change }, start, ['jd']);
  expect(count({})).toBe(0);
  expect(count({ reserves: { jd: '10' } })).toBe(0);
  expect(count({ reserves: { jd: '10.01' } })).toBe(1);
  expect(count({ indirectEnabled: false })).toBe(1);
  expect(count({ ratios: { ...start.ratios, [at({ role: 'indirect' })]: '6' } })).toBe(1);
});

it('[F1-08czn-UNIT#5] 服务端拒绝 rules.<i> / reserves.<i>：对回那一格；别的字段不算', () => {
  const sent = buildRequest(formOf(contents(PLATFORMS)), 'v', PLATFORMS)!;
  const refusal = saveRefusalOf(
    refused({ fields: ['rules.6.r_direct_bp', 'reserves.1.reserve_bp'] }),
    sent,
  );
  expect([...(refusal?.cells ?? [])]).toEqual([at({ level: 'L1', role: 'direct' })]);
  expect([...(refusal?.reserves ?? [])]).toEqual(['jd']);
  expect(saveRefusalOf(refused({ fields: ['rules.99.r_own_bp', 'other'] }), sent)).toBeUndefined();
  expect(saveRefusalOf(new Error('offline'), sent)).toBeUndefined();
});

it('[F1-08czn-UNIT#34] 整家留空的平台不提交；填了一格或校验点名的就要填全；什么都没填不能保存', () => {
  const empty = formOf(undefined);
  const three = editorPlatforms(undefined, []);
  expect(sentPlatforms(empty, three, [])).toEqual([]);
  expect(faultOf(empty, [])).toBe('missing');
  const jd: DraftForm = { ...empty, reserves: { jd: '10' } };
  expect(sentPlatforms(jd, three, [])).toEqual(['jd']);
  expect(faultOf(jd, ['jd'])).toBe('missing');
  expect(sentPlatforms(jd, three, ['pdd'])).toEqual(['jd', 'pdd']);
  // Only an indirect ratio is left: it counts while the switch is on.
  const key = cellKey({ platform: 'pdd', orderType: 'self', level: 'L1', role: 'indirect' });
  const indirect: DraftForm = { ...empty, ratios: { [key]: '1' } };
  expect(sentPlatforms(indirect, three, [])).toEqual([]);
  expect(sentPlatforms({ ...indirect, indirectEnabled: true }, three, [])).toEqual(['pdd']);
});

import { expect, it } from 'vitest';
import {
  check,
  directMember,
  fragment,
  generatedResult,
  generatedSource,
  imageUrl,
  list,
  memberNames,
  object,
  validator,
  without,
  type Obj,
} from './kit.ts';
import {
  MAX_IMAGES,
  REASONS,
  STATUSES,
  SUMMARY_FIELDS,
  cancelled,
  failed,
  range,
  saved,
  summary,
  type SaveSummary,
} from './samples.ts';

// 规划/04 §9 media.saveImage：urls[]（上限 9 张）→ {total, succeeded, failed, cancelled, items: [{index,
// status, reason?}]}；首发前直接替换 result 形状、不保留旧字段 saved（RA-05）。reason 只在 status=failed 时
// 可带（D10-3748）。

const COUNTERS = ['total', 'succeeded', 'failed', 'cancelled'] as const;
const STATUS_COUNTERS = ['succeeded', 'failed', 'cancelled'] as const;

it('[AC-CT-18d-SCHEMA#1] result 恰为五个必填字段、不许额外字段，没有旧字段 saved', () => {
  const result = fragment('result');
  expect(result['type']).toBe('object');
  expect(result['additionalProperties']).toBe(false);
  const properties = object(result['properties'], 'result.properties');
  expect(properties, '旧字段 saved 不保留').not.toHaveProperty('saved');
  expect(Object.keys(properties).sort()).toEqual([...SUMMARY_FIELDS].sort());
  expect(list(result['required'], 'result.required').map(String).sort()).toEqual(
    [...SUMMARY_FIELDS].sort(),
  );
});

it('[AC-CT-18d-SCHEMA#2] params 不变（urls 1–9 张 https），result 拒绝旧形状 {saved}', () => {
  const params = validator('params');
  check(params, { urls: [imageUrl(0)] }, true);
  check(params, { urls: range(MAX_IMAGES).map(imageUrl) }, true);
  check(params, { urls: [] }, false);
  check(params, { urls: range(MAX_IMAGES + 1).map(imageUrl) }, false);
  check(params, { urls: ['http://media.example.invalid/p.png'] }, false);
  check(params, {}, false);
  check(params, { urls: [imageUrl(0)], extra: true }, false);
  const result = validator('result');
  check(result, summary([saved(0)]), true);
  check(result, { saved: true }, false);
  check(result, { saved: false }, false);
});

const legal: [string, SaveSummary][] = [
  ['单张全部保存', summary([saved(0)])],
  ['9 张全部保存', summary(range(MAX_IMAGES).map(saved))],
  [
    '部分成功（2 张保存、1 张下载失败）',
    summary([saved(0), failed(1, 'download_failed'), saved(2)]),
  ],
  [
    '全部因相册权限被拒失败',
    summary([failed(0, 'permission_denied'), failed(1, 'permission_denied')]),
  ],
  ['混有取消（保存、超时失败、取消）', summary([saved(0), failed(1, 'timeout'), cancelled(2)])],
  ['全部取消', summary([cancelled(0), cancelled(1)])],
  ['failed 项不带 reason', summary([failed(0)])],
  ...REASONS.map((reason): [string, SaveSummary] => [
    `failed 项 reason=${reason}`,
    summary([saved(0), failed(1, reason)]),
  ]),
];

it.each(legal)('[AC-CT-18d-SCHEMA#3] 合法样例：%s', (_name, sample) => {
  check(validator('result'), sample, true);
});

/** 基准：保存、下载失败、取消各一张；每个不合法样例只在它上面改一处。 */
const base: SaveSummary = summary([saved(0), failed(1, 'download_failed'), cancelled(2)]);

function withItem(index: number, item: Obj): Obj {
  return { ...base, items: base.items.map((current, at) => (at === index ? item : current)) };
}

function missing(field: string): [string, unknown] {
  return [`缺 ${field}`, without({ ...base }, field)];
}

function badCounter(field: string): [string, unknown][] {
  return [
    [`${field} 为 10`, { ...base, [field]: MAX_IMAGES + 1 }],
    [`${field} 为 -1`, { ...base, [field]: -1 }],
    [`${field} 不是整数`, { ...base, [field]: 1.5 }],
  ];
}

const nineSaved = summary(range(MAX_IMAGES).map(saved));

const illegal: [string, unknown][] = [
  ['旧形状 {saved: true}', { saved: true }],
  ['新形状另带旧字段 saved', { ...base, saved: true }],
  ['saved 项带 reason', withItem(0, { index: 0, status: 'saved', reason: 'timeout' })],
  [
    'cancelled 项带 reason',
    withItem(2, { index: 2, status: 'cancelled', reason: 'permission_denied' }),
  ],
  ['reason 取值外', withItem(1, { index: 1, status: 'failed', reason: 'quota_exceeded' })],
  ['status 取值外', withItem(0, { index: 0, status: 'skipped' })],
  ['项带 url', withItem(0, { index: 0, status: 'saved', url: imageUrl(0) })],
  ['项带额外字段', withItem(0, { index: 0, status: 'saved', note: 'x' })],
  ['项缺 status', withItem(0, { index: 0 })],
  ['项缺 index', withItem(0, { status: 'saved' })],
  ['index 为 9', withItem(0, { index: MAX_IMAGES, status: 'saved' })],
  ['index 为 -1', withItem(0, { index: -1, status: 'saved' })],
  ['index 不是整数', withItem(0, { index: 0.5, status: 'saved' })],
  ['items 超过 9 项', { ...nineSaved, items: [...nineSaved.items, saved(0)] }],
  ['items 为空', { ...base, items: [] }],
  ['total 为 0', { ...base, total: 0 }],
  ['total 为 10', { ...base, total: MAX_IMAGES + 1 }],
  ['total 为字符串', { ...base, total: '3' }],
  ...STATUS_COUNTERS.flatMap(badCounter),
  ...SUMMARY_FIELDS.map(missing),
  ['顶层额外字段', { ...base, extra: 1 }],
  ['数组', [base]],
  ['null', null],
];

it.each(illegal)('[AC-CT-18d-SCHEMA#4] 不合法样例：%s（基准样例合法）', (_name, sample) => {
  const result = validator('result');
  check(result, base, true);
  check(result, sample, false);
});

it('[AC-CT-18d-SCHEMA#5] status 三值与 reason 六值逐一合法，非 failed 项带 reason 不合法', () => {
  const result = validator('result');
  for (const status of STATUSES) {
    const item = status === 'failed' ? failed(0) : { index: 0, status };
    check(result, summary([item]), true);
  }
  for (const reason of REASONS) check(result, summary([failed(0, reason)]), true);
  for (const status of ['saved', 'cancelled'] as const) {
    for (const reason of REASONS) {
      check(result, summary([{ index: 0, status, reason }]), false);
    }
  }
});

it('[AC-CT-18d-GEN#1] bridge.gen.ts 里 media.saveImage 的 result 类型是新形状', () => {
  const file = generatedSource();
  const result = generatedResult(file);
  expect(memberNames(result), '旧字段 saved 不保留').not.toContain('saved');
  expect(memberNames(result).sort()).toEqual([...SUMMARY_FIELDS].sort());
  for (const field of SUMMARY_FIELDS) {
    expect(directMember(result, field).questionToken, `${field} 必填`).toBeUndefined();
  }
  for (const field of COUNTERS) {
    const type = directMember(result, field).type?.getText(file);
    expect(type, `${field} 是 number`).toBe('number');
  }
  const items = directMember(result, 'items').type?.getText(file) ?? '';
  expect(items, 'items 是数组').toMatch(/\[\]\s*$|^Array</);
  expect(items).toMatch(/\bindex\s*:\s*number/);
  expect(items, 'reason 可选').toMatch(/\breason\?\s*:/);
  for (const value of [...STATUSES, ...REASONS]) {
    expect(items, `取值 ${value}`).toMatch(new RegExp(`["']${value}["']`));
  }
  expect(items, '项里没有 url').not.toMatch(/\burl\b/);
});

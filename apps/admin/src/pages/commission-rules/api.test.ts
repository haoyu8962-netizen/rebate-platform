import type { DataProvider } from '@refinedev/core';
import { expect, it } from 'vitest';
import { AdminApiError } from '../../providers/data/index.ts';
import { createRulesApi } from './api.ts';
import { UnreadableAnswer, writeFailureOf, type Version } from './model.ts';

const LIST = '/admin/v1/commission-rules';

function version(number: number, overrides: Partial<Version> = {}): Version {
  return {
    rule_version_id: `version-${number}`,
    version_no: number,
    note: null,
    status: 'published',
    effective_from: '2026-04-01T00:00:00+08:00',
    base_version_id: null,
    indirect_enabled: false,
    drafter_id: 'drafter',
    publisher_id: 'publisher',
    created_at: '2026-03-01T00:00:00+08:00',
    published_at: '2026-03-02T00:00:00+08:00',
    revoked_at: null,
    in_effect: false,
    ...overrides,
  };
}

interface Sent {
  readonly method: string;
  readonly url: string;
  readonly query?: unknown;
}

/** The api over a data provider that gives `answers` in turn; an Error is thrown. */
function apiOver(answers: readonly unknown[]) {
  const left = [...answers];
  const sent: Sent[] = [];
  const provider = {
    custom: async (params: Sent) => {
      sent.push(params);
      const answer = left.shift();
      if (answer instanceof Error) throw answer;
      return { data: answer };
    },
  } as unknown as DataProvider;
  return { api: createRulesApi(() => provider), sent };
}

const page = (items: readonly Version[], total: number) => ({ items, total });
const pagesOf = (sent: readonly Sent[]) =>
  sent.map(({ query }) => (query as { readonly page: number }).page);

/** 200 versions waiting for their time, newest first, and the one in effect after them. */
const waiting = Array.from({ length: 200 }, (_, index) => version(300 - index));
const inEffect = version(1, { in_effect: true, effective_from: '2026-01-01T00:00:00+08:00' });
const all = [...waiting, inEffect];
const CONSISTENT = [page(waiting, 201), page([inEffect], 201)];
/** Two readings in a row that found the same. */
const TWICE = [...CONSISTENT, ...CONSISTENT];

it('[AC-F1-08cj-UNIT#28] 只有一页时只发一次请求，多页时按每页 200 条连续读完两遍；草稿按草稿状态读', async () => {
  const one = apiOver([page([inEffect], 1)]);
  expect(await one.api.published()).toEqual([inEffect]);
  expect(one.sent).toEqual([
    { method: 'get', url: LIST, query: { status: 'published', page: 1, page_size: 200 } },
  ]);

  const none = apiOver([page([], 0)]);
  expect(await none.api.drafts()).toEqual([]);
  expect(none.sent).toEqual([
    { method: 'get', url: LIST, query: { status: 'draft', page: 1, page_size: 200 } },
  ]);

  const two = apiOver(TWICE);
  expect(await two.api.published()).toEqual(all);
  expect(pagesOf(two.sent)).toEqual([1, 2, 1, 2]);

  const full = apiOver([page(waiting, 200)]);
  expect(await full.api.published()).toEqual(waiting);
  expect(pagesOf(full.sent)).toEqual([1]);
});

it('[AC-F1-08cj-UNIT#29] 读完第 1 页后有版本被撤销、生效版本被挤出第 2 页：从头重读，不漏掉生效版本', async () => {
  const after = [...waiting.slice(1), inEffect];
  // 200 versions were read and the second total is 200 too, yet the one in effect is missing.
  const { api, sent } = apiOver([page(waiting, 201), page([], 200), page(after, 200)]);
  expect(await api.published()).toEqual(after);
  expect(pagesOf(sent)).toEqual([1, 2, 1]);
});

it.each([
  ['总数变了', [page(waiting, 201), page([inEffect], 202)], [1, 2]],
  ['第 2 页比总数该有的多', [page(waiting, 201), page([inEffect, version(2)], 201)], [1, 2]],
  ['第 1 页条数短了', [page(waiting.slice(1), 201)], [1]],
  ['后一页有重复', [page(waiting, 201), page(waiting.slice(-1), 201)], [1, 2]],
  ['只有一页，条数比总数少', [page([inEffect], 2)], [1]],
  ['只有一页，里面有重复', [page([inEffect, inEffect], 2)], [1]],
] as const)(
  '[AC-F1-08cj-UNIT#30] 几页对不上（%s）：丢掉整批重读，之后连续两遍一致才成功',
  async (_case, first, pages) => {
    const { api, sent } = apiOver([...first, ...TWICE]);
    expect(await api.published()).toEqual(all);
    expect(pagesOf(sent)).toEqual([...pages, 1, 2, 1, 2]);
  },
);

it('[AC-F1-08cj-UNIT#31] 连续 4 遍都对不上就算读取失败，不再读；真正的请求失败直接失败，不重读', async () => {
  const torn = [page(waiting, 201), page([], 200)];
  const never = apiOver([...torn, ...torn, ...torn, ...torn, ...TWICE]);
  await expect(never.api.published()).rejects.toBeInstanceOf(UnreadableAnswer);
  expect(pagesOf(never.sent)).toEqual([1, 2, 1, 2, 1, 2, 1, 2]);

  const cause = new AdminApiError({
    kind: 'network',
    code: -1,
    msg: '',
    data: null,
    httpStatus: 0,
  });
  const failing = apiOver([page(waiting, 201), cause, ...CONSISTENT]);
  await expect(failing.api.published()).rejects.toBe(cause);
  expect(pagesOf(failing.sent)).toEqual([1, 2]);
});

/** The same 201 versions before and after the next one, v300, took effect. */
const next = waiting[0]!;
const BEFORE = { first: page(waiting, 201), second: page([inEffect], 201) };
const AFTER = {
  first: page([{ ...next, in_effect: true }, ...waiting.slice(1)], 201),
  second: page([{ ...inEffect, in_effect: false }], 201),
};

it.each([
  ['一条生效中都没有', [BEFORE.first, AFTER.second]],
  ['两条都是生效中', [AFTER.first, BEFORE.second]],
] as const)(
  '[AC-F1-08cj-UNIT#43] 两页之间跨过生效时刻、读到%s：重读到连续两遍一致，得到新的生效版本',
  async (_case, crossed) => {
    const { api, sent } = apiOver([
      ...crossed,
      AFTER.first,
      AFTER.second,
      AFTER.first,
      AFTER.second,
    ]);
    const published = await api.published();
    expect(published).toHaveLength(201);
    expect(published.filter((item) => item.in_effect).map((item) => item.version_no)).toEqual([
      300,
    ]);
    expect(pagesOf(sent)).toEqual([1, 2, 1, 2, 1, 2]);
  },
);

it('[AC-F1-08cj-UNIT#44] 生效标记一直在变：最多读 4 遍就算读取失败；中间隔着对不上的一遍，不算连续两遍', async () => {
  const before = [BEFORE.first, BEFORE.second];
  const after = [AFTER.first, AFTER.second];
  const changing = apiOver([...before, ...after, ...before, ...after, ...after]);
  await expect(changing.api.published()).rejects.toBeInstanceOf(UnreadableAnswer);
  expect(pagesOf(changing.sent)).toEqual([1, 2, 1, 2, 1, 2, 1, 2]);

  const torn = [page(waiting, 201), page([], 200)];
  const apart = apiOver([...after, ...torn, ...after, ...after]);
  expect((await apart.api.published()).find((item) => item.in_effect)?.version_no).toBe(300);
  expect(pagesOf(apart.sent)).toEqual([1, 2, 1, 2, 1, 2, 1, 2]);
});

const DELETED_AT = '2026-03-10T11:00:00+08:00';
const revoked = version(3, { status: 'revoked', revoked_at: DELETED_AT });

it('[AC-F1-08cj-UNIT#32] 撤销、删除的回答说的就是这个版本、而且已经办了，才算成功；不带请求体', async () => {
  const { api, sent } = apiOver([
    revoked,
    { rule_version_id: 'version-4', deleted_at: DELETED_AT },
  ]);
  await expect(api.revoke('version-3')).resolves.toBeUndefined();
  await expect(api.deleteDraft('version-4')).resolves.toBeUndefined();
  expect(sent).toEqual([
    { method: 'post', url: `${LIST}/version-3/revoke` },
    { method: 'delete', url: `${LIST}/version-4` },
  ]);
});

it.each([
  ['revoke', '没有内容', null],
  ['revoke', '不是版本', { rule_version_id: 'version-3', status: 'revoked' }],
  ['revoke', '是别的版本', { ...revoked, rule_version_id: 'version-9' }],
  ['revoke', '仍是已发布', version(3)],
  ['deleteDraft', '没有内容', null],
  ['deleteDraft', '是别的草稿', { rule_version_id: 'version-9', deleted_at: DELETED_AT }],
  ['deleteDraft', '没有删除时间', { rule_version_id: 'version-3' }],
  ['deleteDraft', '删除时间为空', { rule_version_id: 'version-3', deleted_at: null }],
  ['deleteDraft', '删除时间读不出', { rule_version_id: 'version-3', deleted_at: 'just now' }],
] as const)(
  '[AC-F1-08cj-UNIT#33] %s 得到成功回答但%s：按结果未知处理，只发一次',
  async (kind, _case, data) => {
    const { api, sent } = apiOver([data]);
    const cause: unknown = await api[kind]('version-3').then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(cause).toBeInstanceOf(UnreadableAnswer);
    expect(writeFailureOf(cause)).toEqual({ kind: 'unknown' });
    expect(sent).toHaveLength(1);
  },
);

it('[AC-F1-08cj-UNIT#34] 读到的详情是别的版本时按读不出处理', async () => {
  const detail = { ...version(3), rules: [], reserves: [] };
  const { api } = apiOver([detail, detail]);
  expect(await api.detail('version-3')).toBe(detail);
  await expect(api.detail('version-4')).rejects.toBeInstanceOf(UnreadableAnswer);
});

it.each([
  '2026-12-18',
  '2026-12-18T11:00:00',
  '2026-12-18T11:00:00.123',
  '2026-12-18T11:00+08:00',
  '2026-12-18 11:00:00+08:00',
  '2026-13-18T11:00:00+08:00',
])('[AC-F1-08cj-UNIT#62] 删除时间 %s 缺时间、时区或读不出：按结果未知处理', async (deleted_at) => {
  const { api, sent } = apiOver([{ rule_version_id: 'version-4', deleted_at }]);
  await expect(api.deleteDraft('version-4')).rejects.toBeInstanceOf(UnreadableAnswer);
  expect(sent).toHaveLength(1);
});

it.each([
  '2026-12-18T11:00:00+08:00',
  '2026-12-18T11:00:00.123+08:00',
  '2026-12-18T03:00:00Z',
  '2026-12-18T03:00:00.123Z',
])('[AC-F1-08cj-UNIT#63] 删除时间 %s 有日期、时间和时区：算成功', async (deleted_at) => {
  const { api } = apiOver([{ rule_version_id: 'version-4', deleted_at }]);
  await expect(api.deleteDraft('version-4')).resolves.toBeUndefined();
});

it.each([
  ['2026-02-30T00:00:00+08:00'],
  ['2027-02-29T00:00:00+08:00'],
  ['2026-04-31T00:00:00Z'],
  ['2026-04-30T24:00:00+08:00'],
])('[AC-F1-08cj-UNIT#73] 删除时间 %s 不是日历上的时刻：按结果未知处理', async (deleted_at) => {
  const { api } = apiOver([{ rule_version_id: 'version-4', deleted_at }]);
  await expect(api.deleteDraft('version-4')).rejects.toThrow(UnreadableAnswer);
});

it.each([
  ['2028-02-29T23:59:59+08:00'],
  ['2026-04-30T00:00:00.123+08:00'],
  ['2026-04-30T00:00:00Z'],
])('[AC-F1-08cj-UNIT#74] 删除时间 %s 是日历上的时刻：算成功', async (deleted_at) => {
  const { api } = apiOver([{ rule_version_id: 'version-4', deleted_at }]);
  await expect(api.deleteDraft('version-4')).resolves.toBeUndefined();
});

it('[F1-08ck-UNIT#24] 保存、校验、试算、发布各发到自己的地址；发布只带试算号', async () => {
  const draft = {
    ...version(4, { status: 'draft', publisher_id: null, published_at: null }),
    rules: [],
    reserves: [],
  };
  const published = version(4);
  const { api, sent } = apiOver([draft, { valid: true, problems: [] }, published]);
  const body = {
    effective_from: '2026-06-01T00:00:00+08:00',
    base_version_id: null,
    indirect_enabled: false,
    rules: [],
    reserves: [],
    note: null,
  };
  expect(await api.saveDraft(body)).toEqual(draft);
  expect(await api.validate('version-4')).toEqual([]);
  expect(await api.publish('version-4', 'trial-1')).toEqual(published);
  expect(sent).toEqual([
    { method: 'post', url: LIST, payload: body },
    { method: 'get', url: `${LIST}/version-4/validation` },
    { method: 'post', url: `${LIST}/version-4/publish`, payload: { trial_id: 'trial-1' } },
  ]);
});

it.each([
  ['没有内容', null],
  ['是别的版本', version(9)],
  ['还是草稿', version(4, { status: 'draft' })],
  ['生效时间读不出', version(4, { effective_from: '2026-06-01' })],
])('[F1-08cl-UNIT#14] 发布得到成功回答但%s：结果未知，不当成功', async (_case, data) => {
  const { api } = apiOver([data]);
  const cause: unknown = await api.publish('version-4', 'trial-1').catch((error: unknown) => error);
  expect(writeFailureOf(cause)).toEqual({ kind: 'unknown' });
});

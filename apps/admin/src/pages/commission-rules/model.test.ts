import { afterEach, expect, it, vi } from 'vitest';
import {
  AdminApiError,
  LOCAL_MESSAGES,
  type AdminApiErrorDetails,
} from '../../providers/data/index.ts';
import {
  addressOf,
  checkedFailure,
  checkedVersion,
  countdownOf,
  countdownText,
  currentOf,
  derivedStateOf,
  draftsBasedOn,
  effectiveSecond,
  errorText,
  isMissingVersion,
  isVersion,
  lastPageWhenPast,
  latestOf,
  listQueryOf,
  matrixRows,
  onlySeeds,
  pendingOf,
  percentOf,
  platformLabel,
  reserveRows,
  retryAfterOf,
  statusLabel,
  versionAfter,
  versionAt,
  versionBefore,
  versionDetailOf,
  versionListOf,
  versionTitle,
  writeFailureOf,
  type Version,
  type VersionDetail,
} from './model.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

function version(number: number, overrides: Partial<Version> = {}): Version {
  return {
    rule_version_id: `version-${number}`,
    version_no: number,
    note: null,
    status: 'published',
    effective_from: '2026-03-01T00:00:00+08:00',
    base_version_id: null,
    indirect_enabled: false,
    drafter_id: 'drafter',
    publisher_id: 'publisher',
    created_at: '2026-02-01T00:00:00+08:00',
    published_at: '2026-02-02T00:00:00+08:00',
    revoked_at: null,
    in_effect: false,
    ...overrides,
  };
}

const past = version(1, { effective_from: '2026-02-01T00:00:00+08:00' });
const inEffect = version(2, { in_effect: true });
const soon = version(3, { effective_from: '2026-04-01T00:00:00+08:00' });
const later = version(6, { effective_from: '2026-05-02T00:00:00+08:00' });
const draft = version(4, {
  status: 'draft',
  effective_from: '2026-05-01T00:00:00+08:00',
  publisher_id: null,
  published_at: null,
});
const revoked = version(5, { status: 'revoked', effective_from: '2026-04-15T00:00:00+08:00' });

function failure(details: Partial<AdminApiErrorDetails>): AdminApiError {
  return new AdminApiError({
    kind: 'api',
    code: 50001,
    msg: '',
    data: null,
    httpStatus: 400,
    ...details,
  });
}

it('[AC-F1-08cj-UNIT#1] 派生状态只按 in_effect 与 effective_from 判，没有生效版本时已发布的都是待生效', () => {
  const published = [later, past, soon, inEffect];
  const current = currentOf(published);
  expect(current).toBe(inEffect);
  expect(
    [draft, revoked, inEffect, soon, later, past].map((item) => derivedStateOf(item, current)),
  ).toEqual(['draft', 'revoked', 'inEffect', 'pending', 'pending', 'superseded']);
  expect(derivedStateOf(past, undefined)).toBe('pending');
  expect(pendingOf(published)).toEqual([soon, later]);
  expect(pendingOf([soon, past])).toEqual([past, soon]);
});

it('[AC-F1-08cj-UNIT#2] 生效时间按时刻比较，不按字符串', () => {
  // The same instant as inEffect's effective_from, and one hour after it, in other zones.
  const same = version(7, { effective_from: '2026-02-28T16:00:00Z' });
  const hourLater = version(8, { effective_from: '2026-02-28T17:00:00Z' });
  expect(derivedStateOf(same, inEffect)).toBe('superseded');
  expect(derivedStateOf(hourLater, inEffect)).toBe('pending');
});

it('[AC-F1-08cj-UNIT#3] 撤销后沿用的是生效时间紧挨在它之前的已发布版本，可能是另一个待生效版本', () => {
  const published = [later, past, soon, inEffect];
  expect(versionBefore(published, soon)).toBe(inEffect);
  expect(versionBefore(published, later)).toBe(soon);
  expect(versionBefore(published, past)).toBeUndefined();
  expect(versionBefore([soon], soon)).toBeUndefined();
});

it('[AC-F1-08cj-UNIT#4] 只有系统种子：已发布版本都没有发布人；一个都没有时不算', () => {
  const seed = version(1, { publisher_id: null, drafter_id: null });
  expect(onlySeeds([seed])).toBe(true);
  expect(onlySeeds([seed, inEffect])).toBe(false);
  expect(onlySeeds([])).toBe(false);
});

it('[AC-F1-08cj-UNIT#5] 剩余天数按北京时间的日历日相减，不随运行机器的时区变', () => {
  const left = (now: string, at: string) => countdownOf(at, Date.parse(now));
  for (const zone of ['Asia/Shanghai', 'America/Los_Angeles', 'Pacific/Kiritimati', 'UTC']) {
    vi.stubEnv('TZ', zone);
    // 54 hours ahead: two calendar days, not three.
    expect(left('2026-03-30T12:00:00+08:00', '2026-04-01T18:00:00+08:00')).toEqual({
      kind: 'days',
      days: 2,
    });
    // Two hours ahead, across midnight in Beijing.
    expect(left('2026-03-31T23:00:00+08:00', '2026-04-01T01:00:00+08:00')).toEqual({
      kind: 'days',
      days: 1,
    });
    // The same Beijing day, though not the same day in UTC.
    expect(left('2026-04-01T00:30:00+08:00', '2026-04-01T18:00:05+08:00')).toEqual({
      kind: 'today',
      time: '18:00:05',
    });
    expect(left('2026-03-24T00:00:00+08:00', '2026-03-31T16:00:00Z')).toEqual({
      kind: 'days',
      days: 8,
    });
  }
});

it('[AC-F1-08cj-UNIT#6] 已到或已过生效时间写「即将生效」，其余写天数或今天的时刻', () => {
  const at = '2026-04-01T18:00:00+08:00';
  const text = (now: string) => countdownText(at, Date.parse(now));
  expect(text('2026-03-30T12:00:00+08:00')).toBe('（还有 2 天）');
  expect(text('2026-04-01T17:59:59+08:00')).toBe('（今天 18:00:00 生效）');
  expect(text(at)).toBe('（即将生效）');
  expect(text('2026-04-01T18:00:01+08:00')).toBe('（即将生效）');
  expect(text('2026-04-03T00:00:00+08:00')).toBe('（即将生效）');
});

it('[AC-F1-08cj-UNIT#7] 万分之一整数转百分比恒为两位小数，没有浮点误差', () => {
  expect([0, 5, 50, 100, 1234, 2903, 5800, 10000].map(percentOf)).toEqual([
    '0.00%',
    '0.05%',
    '0.50%',
    '1.00%',
    '12.34%',
    '29.03%',
    '58.00%',
    '100.00%',
  ]);
  for (let bp = 0; bp <= 10000; bp += 1) {
    const [whole, hundredths] = percentOf(bp).slice(0, -1).split('.');
    if (Number(whole) * 100 + Number(hundredths) !== bp || hundredths?.length !== 2)
      throw new Error(`percentOf(${bp}) = ${percentOf(bp)}`);
  }
});

const DETAIL: VersionDetail = {
  ...draft,
  reserves: [
    { platform: 'pdd', reserve_bp: 5 },
    { platform: 'taobao', reserve_bp: 1000 },
  ],
  rules: [
    {
      platform: 'jd',
      level: 'L3',
      order_type: 'share',
      r_own_bp: 5000,
      r_direct_bp: 1000,
      r_indirect_bp: 0,
    },
    {
      platform: 'taobao',
      level: 'L1',
      order_type: 'self',
      r_own_bp: 4000,
      r_direct_bp: 900,
      r_indirect_bp: 0,
    },
  ],
};

it('[AC-F1-08cj-UNIT#8] 矩阵按平台、类型、等级取值，与返回顺序无关；缺的格子留空', () => {
  expect(reserveRows(DETAIL)).toEqual([
    { platform: 'taobao', bp: 1000 },
    { platform: 'jd', bp: undefined },
    { platform: 'pdd', bp: 5 },
  ]);
  const rows = matrixRows(DETAIL);
  expect(rows.map((row) => `${row.platform} ${row.orderType}`)).toEqual([
    'taobao self',
    'taobao share',
    'jd self',
    'jd share',
    'pdd self',
    'pdd share',
  ]);
  expect(rows[0]?.cells.map((rule) => rule?.r_own_bp)).toEqual([4000, undefined, undefined]);
  expect(rows[3]?.cells.map((rule) => rule?.r_own_bp)).toEqual([undefined, undefined, 5000]);
});

it('[AC-F1-08cj-UNIT#9] 回答不是契约的形状时当作读不出，不显示一部分', () => {
  expect(versionListOf({ items: [draft], page: 1, page_size: 20, total: 1 })).toEqual({
    items: [draft],
    total: 1,
  });
  expect(versionDetailOf(DETAIL, DETAIL.rule_version_id)).toBe(DETAIL);
  for (const bad of [null, {}, { items: [], total: '0' }, { items: [{}], total: 1 }])
    expect(() => versionListOf(bad)).toThrow();
  expect(() =>
    versionListOf({ items: [{ ...soon, effective_from: 'later' }], total: 1 }),
  ).toThrow();
  for (const bad of [
    null,
    draft,
    { ...DETAIL, rules: null },
    { ...DETAIL, reserves: [{ platform: 'jd', reserve_bp: 0.5 }] },
    { ...DETAIL, rules: [{ ...DETAIL.rules[0], r_own_bp: '5000' }] },
  ])
    expect(() => versionDetailOf(bad, DETAIL.rule_version_id)).toThrow();
});

it('[AC-F1-08cj-UNIT#10] 地址参数只认页面自己会写的值，默认值不写进地址', () => {
  expect(listQueryOf({ status: 'draft', page: '2', page_size: '50' })).toEqual({
    status: 'draft',
    page: 2,
    pageSize: 50,
  });
  expect(listQueryOf({ status: 'pending', page: '-1', page_size: '30' })).toEqual({
    status: undefined,
    page: 1,
    pageSize: 20,
  });
  expect(addressOf({ status: 'draft', page: 2, pageSize: 50 })).toEqual({
    status: 'draft',
    page: '2',
    page_size: '50',
  });
  expect(addressOf({ status: undefined, page: 1, pageSize: 20 })).toEqual({
    status: undefined,
    page: undefined,
    page_size: undefined,
  });
});

it('[AC-F1-08cj-UNIT#11] 当前页被删空时回到最后一页，真没有数据时不动', () => {
  const query = { status: undefined, page: 3, pageSize: 20 } as const;
  expect(lastPageWhenPast({ items: [], total: 40 }, query)).toBe(2);
  expect(lastPageWhenPast({ items: [], total: 0 }, query)).toBeUndefined();
  expect(lastPageWhenPast({ items: [draft], total: 41 }, query)).toBeUndefined();
  expect(lastPageWhenPast({ items: [], total: 60 }, query)).toBeUndefined();
});

it('[AC-F1-08cj-UNIT#12] 只有网络失败、服务端错误、回答读不出算结果未知', () => {
  for (const cause of [
    failure({ kind: 'network', code: -1, httpStatus: 0 }),
    failure({ kind: 'parse', code: -2, httpStatus: 200 }),
    failure({ kind: 'parse', code: -2, httpStatus: 502 }),
    failure({ kind: 'http', code: -3, httpStatus: 204 }),
    failure({ code: 50001, httpStatus: 500 }),
    new Error('unexpected'),
  ])
    expect(writeFailureOf(cause)).toEqual({ kind: 'unknown' });
  for (const cause of [
    failure({ code: 42901, httpStatus: 429 }),
    failure({ code: 20001, data: { fields: ['status'] } }),
    failure({ code: 20001 }),
    failure({ code: 40901, httpStatus: 409 }),
    failure({ kind: 'request', code: -4, httpStatus: 0 }),
  ])
    expect(writeFailureOf(cause)).toEqual({ kind: 'refused' });
});

it('[AC-F1-08cj-UNIT#61] 数据层的意外异常可能发生在发出之后，算结果未知；发出前就拒绝的不算；服务端错误码不看 HTTP 状态', () => {
  const local = (msg: string) =>
    writeFailureOf(failure({ kind: 'request', code: -4, httpStatus: 0, msg }));
  expect(local(LOCAL_MESSAGES.unexpected)).toEqual({ kind: 'unknown' });
  for (const msg of [
    LOCAL_MESSAGES.addressOutsidePrefix,
    LOCAL_MESSAGES.invalidQuery,
    LOCAL_MESSAGES.operationUnsupported,
  ])
    expect(local(msg)).toEqual({ kind: 'refused' });
  for (const httpStatus of [200, 400, 409])
    expect(writeFailureOf(failure({ code: 50001, httpStatus }))).toEqual({ kind: 'unknown' });
  // Not the server's own statement: a gateway may have answered for it.
  expect(writeFailureOf(failure({ code: 10403, httpStatus: 503 }))).toEqual({ kind: 'unknown' });
});

it('[AC-F1-08cj-UNIT#13] 确定的拒绝按编码与原因分类', () => {
  const ending = (details: Partial<AdminApiErrorDetails>) => writeFailureOf(failure(details));
  const resource = 'commission_rule_version';
  expect(
    ending({ code: 20902, httpStatus: 409, data: { resource, reason: 'already_effective' } }),
  ).toEqual({ kind: 'ended', ending: 'alreadyEffective' });
  expect(ending({ code: 20902, httpStatus: 409, data: { resource } })).toEqual({
    kind: 'ended',
    ending: 'stateChanged',
  });
  expect(ending({ code: 20001, data: { fields: ['rule_version_id'] } })).toEqual({
    kind: 'ended',
    ending: 'missing',
  });
  expect(ending({ code: 10403, httpStatus: 403 })).toEqual({ kind: 'ended', ending: 'forbidden' });
});

it('[AC-F1-08cj-UNIT#14] 结果未知后只按版本详情判断，读不到就仍是未知', () => {
  expect(checkedVersion('revoke', 'revoked')).toBe('done');
  expect(checkedVersion('revoke', 'published')).toBe('unchanged');
  expect(checkedVersion('revoke', 'draft')).toBe('unknown');
  expect(checkedVersion('deleteDraft', 'draft')).toBe('unchanged');
  expect(checkedVersion('deleteDraft', 'published')).toBe('stateChanged');
  expect(checkedVersion('deleteDraft', 'revoked')).toBe('stateChanged');
  const missing = failure({ code: 20001, data: { fields: ['rule_version_id'] } });
  expect(isMissingVersion(missing)).toBe(true);
  expect(checkedFailure('deleteDraft', missing)).toBe('done');
  expect(checkedFailure('revoke', missing)).toBe('missing');
  for (const cause of [
    failure({ kind: 'network', code: -1, httpStatus: 0 }),
    failure({ code: 20001, data: { fields: ['page'] } }),
    failure({ code: 10403, httpStatus: 403 }),
    failure({ code: 50001, httpStatus: 500 }),
    new Error('unreadable'),
  ]) {
    expect(checkedFailure('deleteDraft', cause)).toBe('unknown');
    expect(checkedFailure('revoke', cause)).toBe('unknown');
  }
});

it('[AC-F1-08cj-UNIT#15] 通用错误文案带追踪号末 6 位，没有追踪号时不留空括号', () => {
  const traceId = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b';
  expect(errorText(failure({ code: 50001, httpStatus: 500, traceId }))).toBe(
    '出了点问题，请稍后再试（4f5a6b）',
  );
  expect(errorText(failure({ kind: 'network', code: -1, httpStatus: 0 }))).toBe(
    '出了点问题，请稍后再试',
  );
  expect(errorText(new Error('unreadable'))).toBe('出了点问题，请稍后再试');
  expect(errorText(failure({ code: 42901, httpStatus: 429, traceId }))).toBe(
    '操作太频繁，请稍后再试',
  );
  expect(retryAfterOf(failure({ code: 42901, httpStatus: 429 }))).toBe(5);
  expect(retryAfterOf(failure({ code: 42901, httpStatus: 429, retryAfterSeconds: 9 }))).toBe(9);
  expect(retryAfterOf(failure({ code: 20001 }))).toBeUndefined();
});

it('[AC-F1-08cj-UNIT#16] 没有备注的版本只写版本号', () => {
  expect(versionTitle(version(3))).toBe('v3');
  expect(versionTitle(version(3, { note: '  ' }))).toBe('v3');
  expect(versionTitle(version(3, { note: '京东自购上调' }))).toBe('v3 京东自购上调');
});

it('[AC-F1-08cj-UNIT#26] 接在被撤版本后面的是生效时间最早的更晚已发布版本，按时刻比较；草稿和已撤销的不算', () => {
  const published = [later, past, soon, inEffect];
  const last = version(9, { effective_from: '2026-06-01T00:00:00+08:00' });
  expect(versionAfter([last, ...published], soon)).toBe(later);
  expect(versionAfter([last, ...published], later)).toBe(last);
  expect(versionAfter(published, later)).toBeUndefined();
  expect(versionAfter([soon, draft, revoked], soon)).toBeUndefined();
  // The same instant as soon's effective_from, written in another zone.
  const same = version(7, { effective_from: '2026-03-31T16:00:00Z' });
  expect(versionAfter([soon, same], soon)).toBeUndefined();
});

it('[AC-F1-08cj-UNIT#45] 生效中只认全部已发布版本那次读取，不看这一行自己的 in_effect', () => {
  // The row was read after `soon` took effect, the full reading before.
  expect(derivedStateOf({ ...soon, in_effect: true }, inEffect)).toBe('pending');
  expect(derivedStateOf({ ...inEffect, in_effect: false }, inEffect)).toBe('inEffect');
  // And the other way round.
  expect(derivedStateOf({ ...soon, in_effect: false }, { ...soon, in_effect: true })).toBe(
    'inEffect',
  );
  expect(derivedStateOf(inEffect, { ...soon, in_effect: true })).toBe('superseded');
  expect(derivedStateOf({ ...soon, in_effect: true }, undefined)).toBe('pending');
});

it('[AC-F1-08cj-UNIT#27] 受影响草稿只认以被撤版本为基准的草稿', () => {
  const onSoon = { ...draft, base_version_id: soon.rule_version_id };
  const onCurrent = version(8, { status: 'draft', base_version_id: inEffect.rule_version_id });
  const publishedOnSoon = { ...later, base_version_id: soon.rule_version_id };
  expect(draftsBasedOn([onCurrent, publishedOnSoon, onSoon, draft], soon)).toEqual([onSoon]);
});

it('[AC-F1-08cj-UNIT#75] 状态与平台的名字从后台字典读；字典里没有的编码原样显示', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  expect([statusLabel('draft'), statusLabel('revoked')]).toEqual(['草稿', '已撤销']);
  expect(platformLabel('jd')).toBe('京东');
  expect(statusLabel('not_there')).toBe('not_there');
  expect(platformLabel('constructor')).toBe('constructor');
  warn.mockRestore();
});

it('[F1-08ck-UNIT#25] 最新已发布版本看生效时间，不看版本号，也不管生效了没有', () => {
  const early = version(9, { in_effect: true, effective_from: '2026-01-01T00:00:00+08:00' });
  const late = version(3, { effective_from: '2026-06-01T00:00:00+08:00' });
  expect(latestOf([early, late])).toBe(late);
  expect(versionAt([early, late], '2026-05-31T23:59:59+08:00')).toBe(early);
  expect(versionAt([early, late], '2026-06-01T00:00:00+08:00')).toBe(late);
  expect(latestOf([])).toBeUndefined();
});

it('[AC-B2-03zd-UNIT#12] 没有生效时间只对草稿成立，写作「发布后立即生效」；已发布、已撤销的缺了就当读不出', () => {
  const untimed = version(4, { status: 'draft', effective_from: null });
  expect(isVersion(untimed)).toBe(true);
  expect(effectiveSecond(untimed)).toBe('发布后立即生效');
  expect(countdownText(null, 0)).toBe('');
  expect(isVersion({ ...untimed, status: 'published' })).toBe(false);
  expect(isVersion({ ...untimed, status: 'revoked' })).toBe(false);
});

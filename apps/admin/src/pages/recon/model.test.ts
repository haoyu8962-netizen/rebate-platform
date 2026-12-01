import { expect, it } from 'vitest';
import { AdminApiError } from '../../providers/data/index.ts';
import { reconTexts } from '../../texts/recon.ts';
import {
  TYPES,
  drawerEntries,
  ordersAddress,
  restorable,
  restoreFailureOf,
  syncRefusedText,
  unionOrderRef,
  type DrawerGrants,
  type ReconDiffStatus,
  type ReconDiffType,
} from './model.ts';

const ALL: DrawerGrants = {
  canClose: true,
  canWriteOff: true,
  canClawback: true,
  canRestore: true,
  canViewOrders: true,
};
const NONE: DrawerGrants = {
  canClose: false,
  canWriteOff: false,
  canClawback: false,
  canRestore: false,
  canViewOrders: false,
};

function item(type: ReconDiffType, status: ReconDiffStatus = 'open', ref = 'taobao:72001') {
  const channel = type === 'channel_mismatch';
  return {
    type,
    status,
    source: channel ? 'R2' : 'R1',
    ref_type: channel ? 'withdrawal' : 'order',
    ref_id: ref,
  };
}

function apiError(httpStatus: number, code: number, data: unknown = null): AdminApiError {
  return new AdminApiError({ kind: 'api', code, msg: 'raw', data, httpStatus });
}

it('[AC-F1-08ef-UNIT#1] unionOrderRef 取第一个 # 前为 order_key，再按第一个 : 拆平台与子订单号', () => {
  expect(unionOrderRef({ ref_type: 'order', ref_id: 'taobao:72001' })).toEqual({
    platform: 'taobao',
    orderNo: '72001',
  });
  expect(
    unionOrderRef({ ref_type: 'order', ref_id: 'jd:A:42+7&x=中文?#COMMISSION_ZERO#event-42' }),
  ).toEqual({ platform: 'jd', orderNo: 'A:42+7&x=中文?' });
});

it('[AC-F1-08ef-UNIT#2] unionOrderRef 拆不出、平台不在订单页清单或非 order 关联时为 undefined', () => {
  for (const ref_id of [
    'sub-001',
    ':sub-002',
    'jd:#COMMISSION_ZERO#event-003',
    'unknown:sub-004',
    'taobao#event:sub-006',
    '',
  ]) {
    expect(unionOrderRef({ ref_type: 'order', ref_id }), ref_id).toBeUndefined();
  }
  expect(unionOrderRef({ ref_type: 'withdrawal', ref_id: 'jd:sub-005' })).toBeUndefined();
});

it('[AC-F1-08ef-UNIT#3] ordersAddress 只带 platform 与编码后的 q', () => {
  const address = ordersAddress({ platform: 'jd', orderNo: 'A:42+7&x=中文?' });
  const url = new URL(address, 'https://admin.example.test');
  expect(url.pathname).toBe('/orders');
  expect([...url.searchParams.keys()].sort()).toEqual(['platform', 'q']);
  expect(url.searchParams.get('platform')).toBe('jd');
  expect(url.searchParams.get('q')).toBe('A:42+7&x=中文?');
  expect(url.hash).toBe('');
});

it('[AC-F1-08ef-UNIT#4] drawerEntries 持全部权限时待处理 / 处理中十类按矩阵给入口', () => {
  for (const status of ['open', 'processing'] as const) {
    for (const type of TYPES) {
      const entries = drawerEntries(item(type, status), ALL);
      expect(entries.close, type).toBe(true);
      expect(entries.writeOff, type).toBe(type === 'channel_mismatch');
      expect(entries.clawback, type).toBe(type === 'blacklist_after_credit');
      expect(entries.restore, type).toBe(type === 'appeal_restore' || type === 'platform_restore');
      expect(entries.union !== undefined, type).toBe(type === 'union_mismatch');
    }
  }
});

it('[AC-F1-08ef-UNIT#5] drawerEntries 已调账 / 已核销 / 已关闭一个入口都没有', () => {
  for (const status of ['adjusted', 'written_off', 'closed'] as const) {
    for (const type of TYPES) {
      expect(drawerEntries(item(type, status), ALL), `${type} ${status}`).toEqual({
        close: false,
        writeOff: false,
        clawback: false,
        restore: false,
        union: undefined,
      });
    }
  }
});

it('[AC-F1-08ef-UNIT#6] drawerEntries 各入口只看自己的权限点', () => {
  expect(drawerEntries(item('appeal_restore'), { ...ALL, canRestore: false }).restore).toBe(false);
  expect(drawerEntries(item('appeal_restore'), { ...NONE, canRestore: true })).toEqual({
    close: false,
    writeOff: false,
    clawback: false,
    restore: true,
    union: undefined,
  });
  expect(drawerEntries(item('union_mismatch'), { ...ALL, canViewOrders: false }).union).toBe(
    undefined,
  );
  expect(drawerEntries(item('union_mismatch'), { ...NONE, canViewOrders: true }).union).toEqual({
    platform: 'taobao',
    orderNo: '72001',
  });
  expect(
    drawerEntries(item('union_mismatch', 'open', 'unknown:1'), ALL).union,
    'unknown platform',
  ).toBeUndefined();
  expect(drawerEntries({ ...item('channel_mismatch'), source: 'R1' }, ALL).writeOff).toBe(false);
});

it('[AC-F1-08ef-UNIT#7] restorable 只认 appeal_restore / platform_restore 的待处理与处理中', () => {
  expect(restorable({ type: 'appeal_restore', status: 'open' })).toBe(true);
  expect(restorable({ type: 'platform_restore', status: 'processing' })).toBe(true);
  expect(restorable({ type: 'appeal_restore', status: 'adjusted' })).toBe(false);
  expect(restorable({ type: 'blacklist_after_credit', status: 'open' })).toBe(false);
  expect(restorable({ type: 'union_mismatch', status: 'open' })).toBe(false);
});

it('[AC-F1-08ef-UNIT#8] restoreFailureOf 五种 restore 原因、备注、单据不存在与 20902 是确定答复', () => {
  for (const reason of [
    'restore_not_supported',
    'restore_user_deleted',
    'restore_platform_invalid',
    'restore_commission_zero',
    'restore_snapshot_unavailable',
  ] as const) {
    for (const uncertain of [false, true]) {
      expect(
        restoreFailureOf(apiError(400, 20001, { fields: ['recon_diff_id'], reason }), uncertain),
      ).toEqual({ kind: 'refused', reason });
    }
  }
  expect(restoreFailureOf(apiError(400, 20001, { fields: ['note'] }), true)).toEqual({
    kind: 'note',
  });
  expect(restoreFailureOf(apiError(400, 20001, { fields: ['recon_diff_id'] }), false)).toEqual({
    kind: 'missing',
  });
  expect(restoreFailureOf(apiError(409, 20902, { resource: 'order' }), false)).toEqual({
    kind: 'conflict',
    resource: 'order',
  });
  expect(restoreFailureOf(apiError(409, 20902, { resource: 'recon_diff' }), true)).toEqual({
    kind: 'conflict',
    resource: 'recon_diff',
  });
});

it('[AC-F1-08ef-UNIT#9] restoreFailureOf 首次的 10403 / 10001 / 429 是确定答复，结果未知之后仍是未知', () => {
  expect(restoreFailureOf(apiError(403, 10403), false)).toEqual({ kind: 'forbidden' });
  expect(restoreFailureOf(apiError(401, 10001), false)).toEqual({ kind: 'expired' });
  expect(restoreFailureOf(apiError(429, 42901), false)).toEqual({ kind: 'rateLimited' });
  expect(restoreFailureOf(apiError(403, 10403), true)).toEqual({
    kind: 'unknown',
    hint: 'forbidden',
  });
  expect(restoreFailureOf(apiError(401, 10001), true)).toEqual({
    kind: 'unknown',
    hint: 'expired',
  });
  expect(restoreFailureOf(apiError(429, 42901), true)).toEqual({
    kind: 'unknown',
    hint: 'rateLimited',
  });
});

it('[AC-F1-08ef-UNIT#10] restoreFailureOf 网络、不可解析、5xx、40901、20901 与未知错误码都是结果未知', () => {
  const network = new AdminApiError({
    kind: 'network',
    code: -1,
    msg: 'admin_api.network_error',
    data: null,
    httpStatus: 0,
  });
  const parse = new AdminApiError({
    kind: 'parse',
    code: -2,
    msg: 'admin_api.parse_error',
    data: null,
    httpStatus: 502,
  });
  for (const uncertain of [false, true]) {
    expect(restoreFailureOf(network, uncertain)).toEqual({ kind: 'unknown', hint: 'other' });
    expect(restoreFailureOf(parse, uncertain)).toEqual({ kind: 'unknown', hint: 'other' });
    expect(restoreFailureOf(apiError(500, 50001), uncertain)).toEqual({
      kind: 'unknown',
      hint: 'other',
    });
    expect(restoreFailureOf(apiError(409, 40901), uncertain)).toEqual({
      kind: 'unknown',
      hint: 'running',
    });
    expect(restoreFailureOf(apiError(409, 20901), uncertain)).toEqual({
      kind: 'unknown',
      hint: 'other',
    });
    expect(restoreFailureOf(new Error('unexpected'), uncertain)).toEqual({
      kind: 'unknown',
      hint: 'other',
    });
  }
});

it('[AC-F1-08ef-UNIT#11] restoreFailureOf 首次 10003（服务端暂要求二次验证）是确定拒绝，结果未知之后仍是未知', () => {
  expect(restoreFailureOf(apiError(403, 10003, { tier: 'totp' }), false)).toEqual({
    kind: 'stepUpRequired',
  });
  expect(restoreFailureOf(apiError(403, 10003, { tier: 'strict' }), false)).toEqual({
    kind: 'stepUpRequired',
  });
  expect(restoreFailureOf(apiError(403, 10003, { reason: 'verify_phone_missing' }), false)).toEqual(
    { kind: 'stepUpRequired' },
  );
  expect(restoreFailureOf(apiError(403, 10003, { tier: 'totp' }), true)).toEqual({
    kind: 'unknown',
    hint: 'other',
  });
});

it('[AC-F1-08ef-UNIT#12] syncRefusedText 20001 点名 order_nos 是该平台不支持按单号同步（指去订单页按时间窗），其他字段是笼统拒绝', () => {
  const texts = reconTexts.union;
  expect(syncRefusedText(['order_nos'])).toBe(texts.syncUnsupported);
  expect(syncRefusedText(['platform', 'order_nos'])).toBe(texts.syncUnsupported);
  expect(texts.syncUnsupported).toMatch(/不支持按单号同步/);
  expect(texts.syncUnsupported).toMatch(/时间窗/);
  expect(syncRefusedText(['platform'])).toBe(texts.syncRejected);
  expect(syncRefusedText([])).toBe(texts.syncRejected);
  expect(texts.syncRejected).not.toBe(texts.syncUnsupported);
});

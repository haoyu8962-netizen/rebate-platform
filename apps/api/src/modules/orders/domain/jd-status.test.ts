import { expect, it } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import {
  isAwaitingPaymentDrop,
  isFinishedReport,
  isFinishedSettled,
  isFinishedUnsettled,
  isOrderSourceMismatch,
  tracksRefusedArchive,
} from './jd-status.ts';

it('[AC-B1-04zg#6] 京东 14、40 算来源不符', () => {
  expect(isOrderSourceMismatch('jd', '14')).toBe(true);
  expect(isOrderSourceMismatch('jd', '40')).toBe(true);
});

it('[AC-B1-04zg#7] 京东别的码、空值、未归一的写法不算来源不符', () => {
  for (const rawStatus of ['15', '16', '014', '14 ', '', null]) {
    expect(isOrderSourceMismatch('jd', rawStatus)).toBe(false);
  }
});

it('[AC-B1-04zg#8] 其他平台的 14、40 不算来源不符', () => {
  expect(isOrderSourceMismatch('pdd', '14')).toBe(false);
  expect(isOrderSourceMismatch('taobao', '40')).toBe(false);
});

it('[AC-B1-04zg#9] 京东 15 算待付款', () => {
  expect(isAwaitingPaymentDrop('jd', '15')).toBe(true);
});

it('[AC-B1-04zg#10] 京东别的码、空值、未归一的写法不算待付款', () => {
  for (const rawStatus of ['14', '16', '015', '15 ', '', null]) {
    expect(isAwaitingPaymentDrop('jd', rawStatus)).toBe(false);
  }
});

it('[AC-B1-04zg#11] 其他平台的 15 不算待付款', () => {
  expect(isAwaitingPaymentDrop('pdd', '15')).toBe(false);
  expect(isAwaitingPaymentDrop('taobao', '15')).toBe(false);
});

const settledAt = new FixedClock('2026-11-19T16:00:00.000Z').now();
const report = {
  platform: 'jd',
  raw_status: '17',
  settle_commission_fen: 789n,
  settled_at: settledAt,
} as const;

// 错实现：要求结算佣金大于 0；只看其中一个字段；不限平台或码。
it('[AC-B2-19a-UNIT#1] 已结算信号 = 京东 17 且结算佣金（0 与负数都算）、结算时间都有', () => {
  for (const fen of [789n, 0n, -321n]) {
    const order = { ...report, settle_commission_fen: fen };
    expect(isFinishedSettled(order)).toBe(true);
    expect(isFinishedUnsettled(order)).toBe(false);
  }
  for (const gap of [{ settle_commission_fen: null }, { settled_at: null }]) {
    expect(isFinishedSettled({ ...report, ...gap })).toBe(false);
    expect(isFinishedUnsettled({ ...report, ...gap })).toBe(true);
  }
  for (const other of [{ raw_status: '16' }, { raw_status: '017' }, { platform: 'pdd' as const }]) {
    const order = { ...report, ...other };
    expect(isFinishedSettled(order)).toBe(false);
    expect(isFinishedUnsettled({ ...order, settle_commission_fen: null })).toBe(false);
  }
});

// 错实现：不限平台或码；要求带已结算信号。
it('[AC-B2-19a-UNIT#30] 已完成的报文 = 京东 17，不看带没带已结算信号', () => {
  expect(isFinishedReport(report)).toBe(true);
  expect(isFinishedReport({ ...report, settle_commission_fen: null, settled_at: null })).toBe(true);
  for (const other of [
    { raw_status: '16' },
    { raw_status: '017' },
    { raw_status: null },
    { platform: 'pdd' as const },
    { platform: 'taobao' as const },
  ]) {
    expect(isFinishedReport({ ...report, ...other })).toBe(false);
  }
});

// 错实现：不限平台；不限状态。
it('[AC-B2-19a-UNIT#32] 拒收推进待处理归档号的单 = 京东且库内 RECEIVED', () => {
  expect(tracksRefusedArchive('jd', 'RECEIVED')).toBe(true);
  for (const platform of ['pdd', 'taobao']) {
    expect(tracksRefusedArchive(platform, 'RECEIVED')).toBe(false);
  }
  for (const status of ['DEPOSIT_PAID', 'PAID', 'SETTLED', 'INVALID']) {
    expect(tracksRefusedArchive('jd', status)).toBe(false);
  }
});

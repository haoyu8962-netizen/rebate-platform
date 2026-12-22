// B2-15za: implementer's unit tests of when the console's settlement reads the payment success list
// (BR-PAY-04 细则: the configuration at the start of handling a result; BR-PAY-05 ③). No database:
// the store is replaced; the chain is test/spec/payment/result-completion/**.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FixedClock, createRootLogger } from '../../platform/index.ts';
import { findOrderById, markClosed, markPaid, type PayOrderRow } from '../infra/pay-order-store.ts';
import type { PayQueryResult } from './pay-channel.ts';
import { resolvePayOrder, type PayResolveDeps } from './pay-resolve.ts';

vi.mock(import('../infra/pay-order-store.ts'), async (original) => ({
  ...(await original()),
  lockBizObject: vi.fn(() => Promise.resolve()),
  insertQueryAttempt: vi.fn(() => Promise.resolve()),
  findOrderById: vi.fn(),
  markPaid: vi.fn(),
  markClosed: vi.fn(),
}));

const NOW = new Date('2026-12-01T04:00:00.000Z');
const SUCCESS_KEY = 'pay.wechat_pay.success_states';
const ORDER = {
  id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a01',
  app_id: 'app_a',
  user_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c01',
  biz_type: 'test_item',
  biz_ref: 'ref-1',
  pay_channel: 'wechat_pay',
  amount_fen: 12_345n,
  refunded_fen: 0n,
  status: 'PENDING',
  needs_manual: true,
  closing: true,
  out_trade_no: 'P1',
  channel_trade_no: null,
  expire_at: new Date('2026-12-01T03:59:00.000Z'),
  paid_at: null,
  closed_at: null,
  created_at: new Date('2026-12-01T03:44:00.000Z'),
} as unknown as PayOrderRow;
const PAID: PayQueryResult = {
  kind: 'ok',
  state: 'paid',
  channelTradeNo: 'T1',
  amountFen: 12_345n,
  channelState: 'SPEC_DONE',
  merchantRef: 'm',
  appRef: 'a',
};

function answered(state: 'closed' | 'not_paid' | 'not_exist'): PayQueryResult {
  return { kind: 'ok', state, channelTradeNo: null, amountFen: null };
}

/** `list`: the configured success list; the other keys (the close settings) are not set. */
function harness(result: PayQueryResult, list: readonly string[]) {
  const steps: string[] = [];
  const deps = {
    clock: new FixedClock(NOW),
    logger: createRootLogger(
      { entry: 'admin', appEnv: 'test', level: 'trace' },
      { write: () => undefined },
    ),
    config: {
      configValue: (_appId: string, key: string) => {
        steps.push(key);
        return Promise.resolve(key === SUCCESS_KEY ? { value: list } : null);
      },
    },
    channels: { of: () => ({ query: () => Promise.resolve(result), ownerAppOf: () => 'app_a' }) },
    db: {
      transaction: () => ({
        execute: async (run: (trx: object) => Promise<unknown>) => {
          steps.push('begin');
          const outcome = await run({});
          steps.push('commit');
          return outcome;
        },
      }),
    },
    queue: { send: () => Promise.resolve('job-1') },
    events: { publish: () => Promise.resolve() },
    ledger: { post: () => Promise.resolve({}) },
    auditOn: () => ({ append: () => Promise.resolve() }),
  } as unknown as PayResolveDeps;
  const resolve = () =>
    resolvePayOrder(deps, { appId: 'app_a', adminId: 'admin-1', ip: null }, ORDER.id);
  return { resolve, steps };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(findOrderById).mockResolvedValue(ORDER);
  vi.mocked(markPaid).mockResolvedValue({
    ...ORDER,
    status: 'PAID',
    needs_manual: false,
    channel_trade_no: 'T1',
    paid_at: NOW,
  });
  // The close re-reads the order it closed.
  vi.mocked(markClosed).mockImplementation(() => {
    const closed = { ...ORDER, status: 'CLOSED', needs_manual: false, closed_at: NOW };
    vi.mocked(findOrderById).mockResolvedValue(closed);
    return Promise.resolve(closed);
  });
});

describe('the console settlement and the payment success list', () => {
  it('[AC-B2-15za-U#12] a paid answer: the list is read once, before the settling transaction, and decides', async () => {
    const listed = harness(PAID, ['SPEC_DONE']);
    await expect(listed.resolve()).resolves.toMatchObject({
      kind: 'resolved',
      result: { pay_order: { status: 'PAID' }, channel_result: { state: 'paid' } },
    });
    // begin / commit of the recorded query, the list, begin / commit of the settlement.
    expect(listed.steps.slice(-5)).toEqual(['begin', 'commit', SUCCESS_KEY, 'begin', 'commit']);
    expect(listed.steps.filter((step) => step === SUCCESS_KEY)).toHaveLength(1);
    expect(markPaid).toHaveBeenCalledTimes(1);

    const unlisted = harness(PAID, ['SPEC_OTHER']);
    await expect(unlisted.resolve()).resolves.toMatchObject({
      kind: 'resolved',
      result: { pay_order: { status: 'PENDING' }, channel_result: { state: 'unknown' } },
    });
    expect(markPaid).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['closed', answered('closed'), 'CLOSED'],
    ['not_paid', answered('not_paid'), 'PENDING'],
    ['not_exist within the grace period', answered('not_exist'), 'PENDING'],
    ['unknown', { kind: 'unknown', reason: 'timeout' }, 'PENDING'],
  ] as const)(
    '[AC-B2-15za-U#13] the answer %s is not judged by the list, which is not read',
    async (_label, result, status) => {
      const h = harness(result, ['SPEC_DONE']);
      await expect(h.resolve()).resolves.toMatchObject({
        kind: 'resolved',
        result: { pay_order: { status } },
      });
      expect(h.steps).not.toContain(SUCCESS_KEY);
      expect(markPaid).not.toHaveBeenCalled();
    },
  );
});

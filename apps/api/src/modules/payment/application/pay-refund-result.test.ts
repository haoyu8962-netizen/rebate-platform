// B2-15za: implementer's unit tests of the recovery job a succeeded refund enqueues (BR-PAY-06 ⑤)
// and of the state lists the handler is given (BR-PAY-04 细则). No database: the stores are
// replaced; the chain on a real queue is test/spec/payment/result-completion/**.
import type { DB } from '@couli/db';
import type { Transaction } from 'kysely';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FixedClock, createRootLogger, type SendOptions } from '../../platform/index.ts';
import { findOrderById, type PayOrderRow } from '../infra/pay-order-store.ts';
import {
  addOrderRefundedFen,
  findRefundById,
  findRefundByOutRefundNo,
  markRefundFailed,
  markRefundSucceeded,
  type PayRefundRow,
} from '../infra/pay-refund-store.ts';
import { bizReconcileKey, bizReconcileRefundKey } from '../jobs/names.ts';
import { handleRefundReport, type PayRefundReport } from './pay-refund-result.ts';
import type { PaySettlementDeps } from './pay-settlement.ts';

vi.mock(import('../infra/pay-order-store.ts'), async (original) => ({
  ...(await original()),
  lockBizObject: vi.fn(() => Promise.resolve()),
  findOrderById: vi.fn(),
}));
vi.mock(import('../infra/pay-refund-store.ts'), async (original) => ({
  ...(await original()),
  findRefundById: vi.fn(),
  findRefundByOutRefundNo: vi.fn(),
  markRefundSucceeded: vi.fn(),
  markRefundFailed: vi.fn(),
  addOrderRefundedFen: vi.fn(),
}));

const NOW = new Date('2026-12-01T04:00:00.000Z');
const TRX = { name: 'the caller transaction' } as unknown as Transaction<DB>;
const ORDER = {
  id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a01',
  app_id: 'app_a',
  biz_type: 'test_item',
  biz_ref: 'ref-1',
  pay_channel: 'wechat_pay',
  amount_fen: 12_345n,
  refunded_fen: 0n,
  status: 'PAID',
  out_trade_no: 'P1',
  channel_trade_no: 'T1',
} as unknown as PayOrderRow;
const REFUND = {
  id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01',
  app_id: 'app_a',
  target_type: 'pay_order',
  target_id: ORDER.id,
  out_refund_no: 'R1',
  amount_fen: 345n,
  status: 'PROCESSING',
} as unknown as PayRefundRow;
const REPORT: PayRefundReport = {
  source: 'notify',
  channel: 'wechat_pay',
  appId: 'app_a',
  ours: true,
  outRefundNo: 'R1',
  outTradeNo: 'P1',
  channelTradeNo: 'T1',
  refundFen: 345n,
  channelState: 'SUCCESS',
  channelRefundNo: 'CR1',
};
const STATES = { success: ['SUCCESS'], fail: [] };
const PAYLOAD = {
  app_id: 'app_a',
  biz_type: 'test_item',
  biz_ref: 'ref-1',
  pay_order_id: ORDER.id,
};

/** `answers`: what the queue returns for each send, in order (null: the key is held). */
function harness(answers: readonly (string | null)[]) {
  const left = [...answers];
  const sent: { queue: string; job: string; payload: unknown; options: SendOptions }[] = [];
  const published: string[] = [];
  const deps = {
    clock: new FixedClock(NOW),
    logger: createRootLogger(
      { entry: 'worker', appEnv: 'test', level: 'trace' },
      { write: () => undefined },
    ),
    // The lists come in as an argument; the handler has nothing to read inside the transaction.
    config: { configValue: () => Promise.reject(new Error('read inside the transaction')) },
    queue: {
      send: (queue: string, job: string, payload: unknown, options: SendOptions) => {
        sent.push({ queue, job, payload, options });
        const answer = left.shift();
        if (answer === undefined) return Promise.reject(new Error('one send too many'));
        return Promise.resolve(answer);
      },
    },
    events: {
      publish: (_trx: unknown, event: { readonly name: string }) => {
        published.push(event.name);
        return Promise.resolve();
      },
    },
    ledger: { post: vi.fn(() => Promise.resolve({})) },
  } as unknown as PaySettlementDeps;
  return { deps, sent, published };
}

const objectSend = {
  queue: 'pay',
  job: 'biz.reconcile',
  payload: PAYLOAD,
  options: { trx: TRX, singletonKey: bizReconcileKey('app_a', 'test_item', 'ref-1') },
};
const refundSend = {
  ...objectSend,
  options: { trx: TRX, singletonKey: bizReconcileRefundKey(REFUND.id) },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(findOrderById).mockResolvedValue(ORDER);
  vi.mocked(findRefundByOutRefundNo).mockResolvedValue(REFUND);
  vi.mocked(findRefundById).mockResolvedValue(REFUND);
  vi.mocked(markRefundSucceeded).mockResolvedValue({ ...REFUND, status: 'SUCCESS' });
  vi.mocked(markRefundFailed).mockResolvedValue({ ...REFUND, status: 'FAILED' });
  vi.mocked(addOrderRefundedFen).mockResolvedValue({ ...ORDER, refunded_fen: 345n });
});

describe('the recovery job of a succeeded refund', () => {
  it('[AC-B2-15za-U#6] is sent once, under the key of the business object, when the queue takes it', async () => {
    const h = harness(['job-1']);
    const outcome = await handleRefundReport(h.deps, TRX, REPORT, STATES);
    expect(outcome.verdict).toEqual({ kind: 'succeed' });
    expect(h.sent).toEqual([objectSend]);
    expect(h.sent[0]?.options.trx).toBe(TRX);
    expect(h.published).toEqual(['pay_refund.succeeded']);
  });

  it('[AC-B2-15za-U#7] is sent again under the key of the refund, same transaction and payload, when the first send registers nothing', async () => {
    const h = harness([null, 'job-2']);
    const outcome = await handleRefundReport(h.deps, TRX, REPORT, STATES);
    expect(outcome.verdict).toEqual({ kind: 'succeed' });
    expect(h.sent).toEqual([objectSend, refundSend]);
    expect(h.sent[1]?.options.trx).toBe(TRX);
    expect(h.published).toEqual(['pay_refund.succeeded']);
  });

  it('[AC-B2-15za-U#8] throws when neither send registers a job, so the caller rolls back', async () => {
    const h = harness([null, null]);
    await expect(handleRefundReport(h.deps, TRX, REPORT, STATES)).rejects.toThrow(
      'payment: the recovery job of the refund was not enqueued',
    );
    expect(h.sent).toEqual([objectSend, refundSend]);
    expect(h.published).toEqual([]);
  });
});

describe('the state lists of a refund result', () => {
  it('[AC-B2-15za-U#9] the handler judges by the lists it is given', async () => {
    const lists = { success: ['SPEC_DONE'], fail: ['SPEC_REFUSED'] };
    const judged = async (channelState: string) => {
      const h = harness(channelState === 'SPEC_DONE' ? ['job-1'] : []);
      return (await handleRefundReport(h.deps, TRX, { ...REPORT, channelState }, lists)).verdict;
    };
    expect(await judged('SPEC_DONE')).toEqual({ kind: 'succeed' });
    expect(await judged('SPEC_REFUSED')).toEqual({ kind: 'fail' });
    expect(await judged('SUCCESS')).toEqual({ kind: 'mismatch', reason: 'state_not_listed' });
  });
});

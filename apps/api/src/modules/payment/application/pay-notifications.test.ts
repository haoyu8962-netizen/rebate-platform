// B2-15za: implementer's unit test of when a refund notification reads the refund state lists
// (BR-PAY-04 细则: the configuration at the start of handling a result). No database: the stores and
// the result handler are replaced; the chain is test/spec/payment/result-completion/**.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FixedClock, createRootLogger } from '../../platform/index.ts';
import type { PayRawNotification } from './pay-channel.ts';
import { handlePayNotification, type PayNotificationDeps } from './pay-notifications.ts';
import { handleRefundReport } from './pay-refund-result.ts';

vi.mock(import('../infra/pay-order-store.ts'), async (original) => ({
  ...(await original()),
  insertNotification: vi.fn(() => Promise.resolve(true)),
}));
vi.mock(import('./pay-refund-result.ts'), async (original) => ({
  ...(await original()),
  handleRefundReport: vi.fn(),
}));

const RAW = { headers: {}, body: '{}' } as unknown as PayRawNotification;
const LISTS: Readonly<Record<string, readonly string[]>> = {
  'pay.wechat_pay.refund_success_states': ['SPEC_DONE'],
  'pay.wechat_pay.refund_fail_states': ['SPEC_REFUSED'],
};

function harness() {
  const steps: string[] = [];
  const verified = {
    kind: 'ok',
    notifyId: 'n1',
    merchantRef: 'm',
    appRef: 'a',
    outTradeNo: 'P1',
    outRefundNo: 'R1',
    channelTradeNo: 'T1',
    channelRefundNo: 'CR1',
    amountFen: 12_345n,
    refundFen: 345n,
    state: 'SPEC_DONE',
  };
  const deps = {
    clock: new FixedClock(new Date('2026-12-01T04:00:00.000Z')),
    logger: createRootLogger(
      { entry: 'api', appEnv: 'test', level: 'trace' },
      { write: () => undefined },
    ),
    crypto: { encrypt: () => 'cipher' },
    config: {
      configValue: (_appId: string, key: string) => {
        steps.push(key);
        return Promise.resolve({ value: LISTS[key] });
      },
    },
    channels: {
      of: () => ({
        verifyNotification: () => Promise.resolve(verified),
        ownerAppOf: () => 'app_a',
      }),
    },
    db: {
      transaction: () => ({
        execute: async (run: (trx: object) => Promise<unknown>) => {
          steps.push('begin');
          const result = await run({});
          steps.push('commit');
          return result;
        },
      }),
    },
  } as unknown as PayNotificationDeps;
  return { deps, steps };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(handleRefundReport).mockResolvedValue({
    verdict: { kind: 'succeed' },
    payRefundId: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01',
    targetType: 'pay_order',
    targetId: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a01',
  });
});

describe('a refund notification and the refund state lists', () => {
  it('[AC-B2-15za-U#11] reads both lists before its transaction and judges by what was read', async () => {
    const h = harness();
    await expect(handlePayNotification(h.deps, 'wechat_pay', RAW)).resolves.toBe('ack');
    expect(h.steps).toEqual([...Object.keys(LISTS), 'begin', 'commit']);
    expect(handleRefundReport).toHaveBeenCalledTimes(1);
    expect(vi.mocked(handleRefundReport).mock.calls[0]?.[2]).toMatchObject({
      source: 'notify',
      appId: 'app_a',
      ours: true,
      outRefundNo: 'R1',
      refundFen: 345n,
      channelState: 'SPEC_DONE',
    });
    expect(vi.mocked(handleRefundReport).mock.calls[0]?.[3]).toEqual({
      success: ['SPEC_DONE'],
      fail: ['SPEC_REFUSED'],
    });
  });
});

// Unit tests of the lapsed 大淘客 authorization alert (BR-ID-24): one a day per account, again after a
// recovery, only for that error; results and errors pass through.
import { expect, it, vi } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import { UnionError, type CallCtx, type UnionAdapter } from '../domain/types.ts';
import { withDataokeAuthAlert } from './dataoke-auth-alert.ts';

const ctx = { appId: 'unit', requestId: 'unit', purpose: 'order_sync' } as CallCtx;
const win = { from: '2026-11-06T01:00:00.000Z', to: '2026-11-06T02:00:00.000Z' };
const PAGE = { items: [], nextCursor: null };

function setup(platform: 'taobao' | 'jd' = 'taobao') {
  const clock = new FixedClock('2026-11-06T04:00:00.000Z');
  const error = vi.fn();
  let account: string | null = 'account-1';
  const orders = vi.fn(async () => PAGE);
  const refunds = vi.fn(async () => PAGE);
  const adapter = { platform, listOrders: orders, listRefunds: refunds } as unknown as UnionAdapter;
  const watched = withDataokeAuthAlert(adapter, {
    clock,
    logger: { error },
    account: async () => account,
  });
  const run = async (
    read: 'orders' | 'refunds',
    code?: 'site_auth_invalid' | 'upstream_unavailable',
  ) => {
    const failure = code && new UnionError(code, 'synthetic', 'taobao');
    const mock = read === 'orders' ? orders : refunds;
    if (failure) mock.mockRejectedValueOnce(failure);
    const call =
      read === 'orders'
        ? watched.listOrders(win, { timeBasis: 'update' } as never, ctx)
        : watched.listRefunds!(win, ctx);
    if (failure) await expect(call).rejects.toBe(failure);
    else expect(await call).toBe(PAGE);
  };
  return { adapter, watched, clock, error, run, use: (id: string) => (account = id) };
}

it('授权失效：同一账号同一天只告警一次，换一天或换账号再告警', async () => {
  const s = setup();
  await s.run('orders', 'site_auth_invalid');
  await s.run('orders', 'site_auth_invalid');
  await s.run('refunds', 'site_auth_invalid');
  expect(s.error).toHaveBeenCalledTimes(1);
  expect(s.error.mock.calls[0]![0]).toMatchObject({
    alert: 'P1',
    event: 'dataoke_auth_invalid',
    union_account_id: 'account-1',
  });
  // 2026-11-07 00:00 +08:00.
  s.clock.set(new Date('2026-11-06T16:00:00.000Z'));
  await s.run('orders', 'site_auth_invalid');
  expect(s.error).toHaveBeenCalledTimes(2);
  s.use('account-2');
  await s.run('orders', 'site_auth_invalid');
  expect(s.error).toHaveBeenCalledTimes(3);
});

it('恢复后同一天再失效再告警；只有另一类读取成功不算恢复', async () => {
  const s = setup();
  await s.run('refunds', 'site_auth_invalid');
  await s.run('refunds');
  await s.run('refunds', 'site_auth_invalid');
  expect(s.error).toHaveBeenCalledTimes(2);
  await s.run('orders');
  await s.run('refunds', 'site_auth_invalid');
  expect(s.error).toHaveBeenCalledTimes(2);
});

it('别的错误不告警；别的平台原样返回适配器', async () => {
  const s = setup();
  await s.run('orders', 'upstream_unavailable');
  expect(s.error).not.toHaveBeenCalled();
  const jd = setup('jd');
  expect(jd.watched).toBe(jd.adapter);
});

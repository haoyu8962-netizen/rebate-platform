import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { ActivityOpenService } from '../../../../apps/api/src/modules/linking/application/activity-open.ts';
import { data, traceId, withHttp } from '../../linking/shop-open/http-kit.ts';

// The HTTP kit runs the real platform checks and an API without union credentials or a database.
// Its shop double must never be used to open an activity.
it('[AC-B1-38#357] 会场路由要求登录和签名，拒收自带归因和外链，转链不可用时不返回跳转', async () => {
  await withHttp(async ({ send, open }) => {
    const path = '/v1/campaigns/' + randomUUID() + '/open';
    const body = { installed: 'unknown' };
    const guest = await send(body, { authorization: undefined }, path);
    expect(guest.statusCode).toBe(401);
    expect(guest.json()).toMatchObject({ code: 10001 });
    const unsigned = await send(body, { 'x-sign': undefined }, path);
    expect(unsigned.statusCode).toBe(401);
    expect(unsigned.json()).toMatchObject({ code: 10401 });
    for (const extra of [
      { user_id: randomUUID() },
      { pid: 'synthetic-other' },
      { url: 'https://example.test/venue' },
      { no_rebate: true },
    ]) {
      const invalid = await send({ ...body, ...extra }, { 'idempotency-key': randomUUID() }, path);
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json()).toMatchObject({ code: 20001 });
    }
    const unavailable = await send(body, { 'idempotency-key': randomUUID() }, path);
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.json()).toMatchObject({ code: 50301 });
    expect(unavailable.json()).not.toHaveProperty('data.jump');
    expect(open).not.toHaveBeenCalled();
  });
}, 30_000);

// #357 checks the HTTP gates with unavailable ports. Inject only the use case here, so a wrong
// campaign id, lost client or ignored business refusal cannot pass as a working route.
it('[AC-B1-38#360] 接口原样交给会场服务，保留客户端、幂等键、跳转和关闭原因', async () => {
  const source = new URL(
    '../../../../apps/api/src/modules/linking/http/public/activity-open.controller.ts',
    import.meta.url,
  );
  const { ActivityOpenController } = (await import(source.href)) as {
    ActivityOpenController: new (service: ActivityOpenService) => {
      open(request: unknown): Promise<unknown>;
    };
  };
  const campaignId = randomUUID();
  const idempotencyKey = randomUUID();
  const success = { code: 0, msg: 'ok', trace_id: traceId, data };
  const disabled = {
    code: 30149,
    msg: '活动暂时不能进入',
    trace_id: traceId,
    data: { reason: 'open_disabled' },
  };
  const open = vi
    .fn<ActivityOpenService['open']>()
    .mockResolvedValueOnce({ status: 200, envelope: success })
    .mockResolvedValueOnce({ status: 422, envelope: disabled });
  const route = new ActivityOpenController({ open });
  const request = {
    id: randomUUID(),
    headers: { 'x-trace-id': traceId, 'x-platform': 'android', 'idempotency-key': idempotencyKey },
    params: { campaign_id: campaignId },
    body: { installed: 'false' },
  };
  expect(await route.open(request)).toEqual(success);
  expect(open).toHaveBeenNthCalledWith(1, {
    campaignId,
    idempotencyKey,
    traceId,
    client: 'android',
    body: { installed: 'false' },
  });
  const nextKey = randomUUID();
  const nextId = randomUUID();
  await expect(
    route.open({
      ...request,
      headers: { ...request.headers, 'x-platform': 'ios', 'idempotency-key': nextKey },
      params: { campaign_id: nextId },
      body: {},
    }),
  ).rejects.toMatchObject({ status: 422, response: disabled });
  expect(open).toHaveBeenNthCalledWith(2, {
    campaignId: nextId,
    idempotencyKey: nextKey,
    traceId,
    client: 'ios',
    body: { installed: 'unknown' },
  });
  expect(open).toHaveBeenCalledTimes(2);
});

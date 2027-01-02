import { inspect } from 'node:util';
import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { GovernanceError } from '../../../../apps/api/src/modules/platform/index.ts';
import { UnionError, UnionIdentity } from '../../../../apps/api/src/modules/union/index.ts';
import { databaseFixture } from '../open-requote/kit.ts';
import {
  ACTIVE_PID,
  PROMO,
  codeJump,
  compose,
  failure,
  noAuthState,
  setup,
  success,
  type Fixture,
} from '../open-taobao/kit.ts';
import { COUPON_CLICK_URL, SHORT_URL, TPWD, promotion } from '../promo-url/kit.ts';

const database = databaseFixture(createTestDatabase);

async function active() {
  const f = await setup(database());
  await f.bind('active');
  f.convert.mockResolvedValue(promotion());
  return f;
}

function expectConversion(f: Fixture, nth: number, pid: string, relationId: string) {
  const call = f.convert.mock.calls[nth - 1];
  expect(call?.[0].item).toMatchObject({ platform: 'taobao', item_id: f.row.raw_item_id });
  expect(call?.[1]).toBeInstanceOf(UnionIdentity);
  expect(call?.[1].claims).toMatchObject({
    appId: f.appId,
    platform: 'taobao',
    promotionSlot: pid,
    relationId,
  });
}

function expectUrl(data: ReturnType<typeof success>, url: string) {
  expect(data.jump.primary).toEqual({
    type: 'sdk',
    value: url,
    sdk: { provider: 'baichuan', open_by: 'url', url },
  });
  expect(data.jump.fallbacks).toContainEqual({ type: 'h5', value: url });
  for (const step of data.jump.fallbacks) expect(step.value).toBe(url);
  expect(JSON.stringify(data.jump)).not.toMatch(/"pid"|"taoke"|"relation_id"|rel-A|rel-B/);
}

async function expectCleanLogs(f: Fixture) {
  // Error.message 不可枚举，JSON.stringify 还会漏掉它里面的原文。
  const logs = inspect([f.warn.mock.calls, await f.logs()], { depth: null, maxArrayLength: null });
  for (const raw of [COUPON_CLICK_URL, SHORT_URL, TPWD]) expect(logs).not.toContain(raw);
}

it('[AC-F1-10kg#1] [BR-ATTR-27] iOS 点击才用本人的自购位转链，优先用券链接，价格仍取详情', async () => {
  const f = await active();
  const open = compose(f);
  expect(f.convert).not.toHaveBeenCalled();
  const data = success(await open(f.request({ client: 'ios', installed: 'true' })));
  expect(f.convert).toHaveBeenCalledTimes(1);
  expectConversion(f, 1, ACTIVE_PID.self_buy, 'rel-A');
  expectUrl(data, COUPON_CLICK_URL);
  // promotion() 另带一份 1 分的价格，不能替换 2990 分的详情报价。
  expect(f.f.fetch).toHaveBeenCalledTimes(1);
  expect(data).toMatchObject({
    old_final_price_fen: 2990,
    new_final_price_fen: 2990,
    price_changed: false,
    new_link_id: null,
  });
  await expectCleanLogs(f);
});

it('[AC-F1-10kg#2] [BR-ATTR-27] 没有券链接时百川和网页都打开这次转出的短链', async () => {
  const f = await active();
  f.convert.mockResolvedValue(promotion({ coupon: null, tpwd: null }));
  expectUrl(success(await compose(f)()), SHORT_URL);
  expect(f.convert).toHaveBeenCalledTimes(1);
  expectConversion(f, 1, ACTIVE_PID.self_buy, 'rel-A');
});

const upstreamMessage = `synthetic timeout ${COUPON_CLICK_URL} ${SHORT_URL} ${TPWD}`;

async function recoverAfterFallback(f: Fixture) {
  const open = compose(f);
  const first = codeJump(await open(), f);
  expect(f.convert).toHaveBeenCalledTimes(1);
  expectConversion(f, 1, ACTIVE_PID.self_buy, 'rel-A');
  const remaining = Date.parse(first.jump.expire_at) - f.f.clock.now().getTime();
  expect(remaining).toBeGreaterThan(0);
  expect(remaining).toBeLessThanOrEqual(60_000);
  // 越过三秒内的重复点击合并窗口，再单独检查降级缓存及其到期时间。
  f.f.clock.advanceMs(3001);
  if (remaining > 3001) {
    codeJump(await open(), f);
    expect(f.convert).toHaveBeenCalledTimes(1);
    f.f.clock.advanceMs(remaining - 3001 + 1);
  }
  expectUrl(success(await open()), COUPON_CLICK_URL);
  expectConversion(f, 2, ACTIVE_PID.self_buy, 'rel-A');
  await expectCleanLogs(f);
}

it('[AC-F1-10kg#3] [BR-ATTR-05] 联盟超时时先用商品编号打开，一分钟后再点就重新转链', async () => {
  const f = await active();
  f.convert.mockRejectedValueOnce(new GovernanceError('timeout', 'union.taobao', upstreamMessage));
  await recoverAfterFallback(f);
  expect(f.convert).toHaveBeenCalledTimes(2);
});

it('[AC-F1-10kg#4] [BR-ATTR-05] 熔断时保留本人的推广参数，短暂降级后再点可用券链接', async () => {
  const f = await active();
  f.convert.mockRejectedValueOnce(
    new GovernanceError('circuit_open', 'union.taobao', upstreamMessage),
  );
  await recoverAfterFallback(f);
  expect(f.convert).toHaveBeenCalledTimes(2);
});

it('[AC-F1-10kg#5] [BR-ATTR-05] 配额用完时百川按商品编号打开，恢复后再点重新转链', async () => {
  const f = await active();
  f.convert.mockRejectedValueOnce(
    new GovernanceError('quota_exceeded', 'union.taobao', upstreamMessage),
  );
  await recoverAfterFallback(f);
  expect(f.convert).toHaveBeenCalledTimes(2);
});

it('[AC-F1-10kg#6] [BR-ATTR-27] 联盟没有给推广链接时退回百川转链，最多保留一分钟', async () => {
  const f = await active();
  f.convert.mockResolvedValueOnce({
    kind: 'baichuan',
    item: { platform: 'taobao', item_id: f.row.raw_item_id },
    promotionSlot: ACTIVE_PID.self_buy,
    relationId: 'rel-A',
  });
  await recoverAfterFallback(f);
  expect(f.convert).toHaveBeenCalledTimes(2);
});

it('[AC-F1-10kg#7] [BR-ATTR-27] 正常购买转链后改点无返利购买，只给自购位和商品编号', async () => {
  const f = await active();
  const open = compose(f);
  expectUrl(success(await open()), COUPON_CLICK_URL);
  expect(f.convert).toHaveBeenCalledTimes(1);
  codeJump(await open(f.request({ noRebate: true })), f, 'self_buy', null);
  expect(f.convert).toHaveBeenCalledTimes(1);
});

it('[AC-F1-10kg#8] [BR-ATTR-05] 别人打开分享时先用自带链接，过期后按分享者的身份和分享位转链', async () => {
  const f = await setup(database(), 'share');
  await f.bind('active');
  await f.bind('active', f.b);
  await f.promo();
  f.opener(f.b);
  f.convert.mockResolvedValue(promotion());
  const open = compose(f);
  expectUrl(success(await open()), PROMO);
  expect(f.convert).not.toHaveBeenCalled();
  f.f.clock.set(f.row.expire_at.toISOString());
  f.f.clock.advanceMs(1);
  const data = success(await open());
  expect(f.convert).toHaveBeenCalledTimes(1);
  expectConversion(f, 1, ACTIVE_PID.share, 'rel-A');
  expectUrl(data, COUPON_CLICK_URL);
  expect(data.new_link_id).toBeNull();
  expect(await f.logs()).toContainEqual(
    expect.objectContaining({ user_id: f.a, opener_user_id: f.b, expired: true }),
  );
});

it('[AC-F1-10kg#9] [BR-ATTR-27] H5 和网页转链成功后只下发网页打开步骤', async () => {
  for (const client of ['h5', 'web'] as const) {
    const f = await active();
    const data = success(await compose(f)(f.request({ client })));
    expect(f.convert).toHaveBeenCalledTimes(1);
    expect(data.jump).toMatchObject({
      primary: { type: 'h5', value: COUPON_CLICK_URL },
      fallbacks: [],
    });
  }
});

it('[AC-F1-10kg#10] [BR-ATTR-27] H5 和网页转链失败时返回 50301，不给百川指令', async () => {
  for (const client of ['h5', 'web'] as const) {
    const f = await active();
    f.convert.mockRejectedValue(new UnionError('upstream_unavailable', upstreamMessage, 'taobao'));
    const result = await compose(f)(f.request({ client }));
    await failure(result, f, 50301, 503);
    expect(f.convert).toHaveBeenCalledTimes(1);
    await expectCleanLogs(f);
  }
});

it('[AC-F1-10kg#11] [BR-PRICE-13] 本人再点复用链接但仍复核价格，换人打开同一商品各用各的链接', async () => {
  const f = await active();
  await f.bind('active', f.b);
  const open = compose(f);
  const first = success(await open());
  expectUrl(first, COUPON_CLICK_URL);
  expectConversion(f, 1, ACTIVE_PID.self_buy, 'rel-A');
  f.f.clock.advanceMs(3001);
  const second = success(await open());
  expectUrl(second, COUPON_CLICK_URL);
  expect(second.attempt_id).not.toBe(first.attempt_id);
  expect(f.f.fetch).toHaveBeenCalledTimes(2);
  expect(f.convert).toHaveBeenCalledTimes(1);

  f.opener(f.b);
  const otherUrl = 'https://s.click.example.test/t?e=opener-b';
  f.convert.mockResolvedValue(promotion({ coupon: null, short: otherUrl }));
  const other = success(await open());
  expect(f.convert).toHaveBeenCalledTimes(2);
  expectConversion(f, 2, ACTIVE_PID.self_buy, 'rel-B');
  expectUrl(other, otherUrl);
  expect(await f.links()).toContainEqual(
    expect.objectContaining({ link_id: other.new_link_id, user_id: f.b }),
  );
});

it('[AC-F1-10kg#12] [BR-ATTR-27] 生产环境没有验证路径时拦下淘宝购买，非生产环境点击同一链接转链一次', async () => {
  const f = await active();
  const environment = { ...f.options.environment, appEnv: 'prod' } as const;
  const request = f.request({ client: 'ios' });
  const refused = await compose(f, { appEnv: 'prod', environment })(request);
  await failure(refused, f, 50301, 503);
  await noAuthState(refused, f);
  expect(f.convert).not.toHaveBeenCalled();

  expectUrl(success(await compose(f)(request)), COUPON_CLICK_URL);
  expect(f.convert).toHaveBeenCalledTimes(1);
});

it('[AC-F1-10kg#27] [BR-PRICE-21] 只有普通商品地址和口令时不能把它们当成推广链接', async () => {
  const f = await active();
  const original = 'https://tb.example.test/item/a?other_pid=synthetic-promoter';
  f.convert.mockResolvedValue({ kind: 'url', url: original, tpwd: TPWD });
  const data = codeJump(await compose(f)(), f);
  expect(f.convert).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(data)).not.toContain(original);
  expect(JSON.stringify(data)).not.toContain(TPWD);
  await expectCleanLogs(f);
});

it('[AC-F1-10kg#13] [BR-ATTR-05] 未绑定和绑定失效分别提示 30101 和 30102，恢复授权后才转链', async () => {
  for (const [status, code] of [
    ['absent', 30101],
    ['invalid', 30102],
  ] as const) {
    const f = await setup(database());
    await f.bind(status);
    f.convert.mockResolvedValue(promotion());
    const open = compose(f);
    await failure(await open(), f, code);
    expect(f.convert).not.toHaveBeenCalled();
    if (status === 'absent') await f.bind('active');
    else {
      await f.db
        .updateTable('union_bindings')
        .set({ status: 'active' })
        .where('app_id', '=', f.appId)
        .where('user_id', '=', f.a)
        .execute();
    }
    expectUrl(success(await open()), COUPON_CLICK_URL);
    expect(f.convert).toHaveBeenCalledTimes(1);
    expectConversion(f, 1, ACTIVE_PID.self_buy, 'rel-A');
  }
});

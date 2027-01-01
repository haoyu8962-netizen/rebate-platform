import { inspect } from 'node:util';
import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { GovernanceError } from '../../../../apps/api/src/modules/platform/index.ts';
import { UnionError } from '../../../../apps/api/src/modules/union/index.ts';
import { databaseFixture } from '../open-requote/kit.ts';
import { ACTIVE_PID, codeJump, compose, failure, setup, success } from '../open-taobao/kit.ts';
import { COUPON_CLICK_URL, SHORT_URL, TPWD, promotion } from '../promo-url/kit.ts';
import { pid, stored } from '../register/kit.ts';

const database = databaseFixture(createTestDatabase);

it('[AC-F1-10kg#30] [BR-ATTR-05] 点击转出的链接不写回卡片，换绑定、换推广位或超过十五分钟都要重新转链', async () => {
  const f = await setup(database());
  await f.bind('active');
  const open = compose(f);
  const nextPid = 'mm_401_501_601';
  const nextRelation = 'rel-A-next';
  const urls = [1, 2, 3, 4].map((n) => `${COUPON_CLICK_URL}-${n}`);
  for (const url of urls) f.convert.mockResolvedValueOnce(promotion({ coupon: url }));

  // 每次 request 都换幂等键，复点也都避开三秒内的合并窗口。
  async function click(afterMs: number, conversions: number, slot: string, relationId: string) {
    f.f.clock.advanceMs(afterMs);
    const data = success(await open(f.request()));
    expect(f.convert).toHaveBeenCalledTimes(conversions);
    expect(f.convert.mock.calls.at(-1)?.[1].claims).toMatchObject({
      promotionSlot: slot,
      relationId,
    });
    const url = urls[conversions - 1];
    expect(data.jump.primary.sdk).toMatchObject({ open_by: 'url', url });
    expect(data.jump.fallbacks).toContainEqual({ type: 'h5', value: url });
    const remaining = Date.parse(data.jump.expire_at) - f.f.clock.now().getTime();
    expect(remaining).toBeGreaterThan(0);
    expect(remaining).toBeLessThanOrEqual(900_000);
    expect(await stored(f.db, f.row.link_id)).toMatchObject({
      promo_url: null,
      promo_url_fetched_at: null,
    });
  }

  await click(0, 1, ACTIVE_PID.self_buy, 'rel-A');
  await click(3001, 1, ACTIVE_PID.self_buy, 'rel-A');
  await f.db
    .updateTable('union_bindings')
    .set({ relation_id: nextRelation })
    .where('app_id', '=', f.appId)
    .where('user_id', '=', f.a)
    .where('platform', '=', 'taobao')
    .execute();
  await click(3001, 2, ACTIVE_PID.self_buy, nextRelation);
  f.getActivePid.mockImplementation(async (query) => ({
    ...pid(query),
    union_account_id: f.account,
    pid: query.pidScene === 'self_buy' ? nextPid : ACTIVE_PID[query.pidScene],
  }));
  await click(3001, 3, nextPid, nextRelation);
  await click(900_001, 4, nextPid, nextRelation);
});

const relation = 'synthetic-relation-7138';
const message = `synthetic failure ${relation} ${COUPON_CLICK_URL} ${SHORT_URL} ${TPWD}`;
const errors = [
  new UnionError('upstream_unavailable', message, 'taobao'),
  new UnionError('upstream_rejected', message, 'taobao'),
  new UnionError('rate_limited', message, 'taobao'),
  new UnionError('item_unavailable', message, 'taobao'),
  new UnionError('adapter_unimplemented', message, 'taobao'),
  new GovernanceError('timeout', 'union.taobao', message),
  new GovernanceError('circuit_open', 'union.taobao', message),
  new GovernanceError('quota_exceeded', 'union.taobao', message),
];

async function failedConversion(
  error: UnionError | GovernanceError,
  client: 'ios' | 'android' | 'harmony' | 'h5' | 'web',
) {
  const f = await setup(database());
  await f.bind('active', f.a, relation);
  f.convert.mockRejectedValue(error);
  const result = await compose(f)(f.request({ client }));
  const label = `${client} / ${error.code}`;
  expect(f.convert, label).toHaveBeenCalledTimes(1);
  // 同时检查告警字段和 Error.message 中可能夹带的原文。
  const warnings = inspect(f.warn.mock.calls, { depth: null, maxArrayLength: null });
  for (const raw of [relation, COUPON_CLICK_URL, SHORT_URL, TPWD]) {
    expect(warnings, label).not.toContain(raw);
  }
  return { f, result, label };
}

it('[AC-F1-10kg#31] [BR-ATTR-27] 淘宝转链失败时三端都用本人的推广参数按商品编号打开，最多缓存一分钟', async () => {
  for (const error of errors) {
    for (const client of ['ios', 'android', 'harmony'] as const) {
      const { f, result, label } = await failedConversion(error, client);
      expect(result.envelope.code, label).toBe(0);
      const data = codeJump(result, f, 'self_buy', relation);
      const remaining = Date.parse(data.jump.expire_at) - f.f.clock.now().getTime();
      expect(remaining, label).toBeGreaterThan(0);
      expect(remaining, label).toBeLessThanOrEqual(60_000);
    }
  }
}, 120_000);

it('[AC-F1-10kg#32] [BR-ATTR-27] 淘宝转链失败时 H5 和网页都返回 50301，不下发百川指令', async () => {
  for (const error of errors) {
    for (const client of ['h5', 'web'] as const) {
      const { f, result, label } = await failedConversion(error, client);
      expect(result.envelope.code, label).toBe(50301);
      await failure(result, f, 50301, 503);
    }
  }
}, 120_000);

it('[AC-F1-10kg#33] [BR-ATTR-27] 券链接和短链不安全、格式不对或过长时，iOS 只按商品编号打开', async () => {
  for (const [coupon, short] of [
    ['http://uland.example.test/coupon', 'http://s.click.example.test/short'],
    ['not a coupon URL', 'not a short URL'],
    [COUPON_CLICK_URL.padEnd(2049, 'a'), SHORT_URL.padEnd(2049, 'b')],
  ] as const) {
    const f = await setup(database());
    await f.bind('active');
    f.convert.mockResolvedValue(promotion({ coupon, short }));
    const result = await compose(f)(f.request({ client: 'ios' }));
    expect(f.convert).toHaveBeenCalledTimes(1);
    codeJump(result, f);
    const response = JSON.stringify(result.envelope);
    expect(response).not.toContain(coupon);
    expect(response).not.toContain(short);
  }
});

import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { DemoUnionAdapter } from '../../../../apps/api/src/modules/union/index.ts';
import { COUPON_CLICK_URL, promotion } from '../promo-url/kit.ts';
import { stored } from '../register/kit.ts';
import { setup, snapshot, source } from '../registration-account/accounts.ts';
import { changedPrice, run, success } from '../registration-account/requests.ts';
import { environment } from '../share-filing-and-connections/app.ts';

const env = environment({ createTestDatabase, acquireTestRedis });

async function openAfterRotation(priceChanged: boolean) {
  const f = await setup(env, 'taobao', 'active', true);
  const card = await source(f);
  const original = priceChanged ? await changedPrice(f, card.link) : card.link;
  snapshot(original, f.uid, f.a.pid);
  const next = await f.replace();
  const before = await f.links();

  await run(f, 'open', original, async (send) => {
    const convert = vi.mocked(DemoUnionAdapter.prototype.convert).mockClear();
    convert.mockResolvedValueOnce(promotion());
    const data = await success('open', await send({ installed: 'true' }));
    expect(convert.mock.calls.map(([, identity]) => identity.claims.promotionSlot)).toEqual([next]);
    expect(data.jump.primary.sdk).toEqual({
      provider: 'baichuan',
      open_by: 'url',
      url: COUPON_CLICK_URL,
    });
    expect(data.price_changed).toBe(priceChanged);
    if (priceChanged) {
      expect(data.new_link_id).toEqual(expect.any(String));
      expect(data.new_link_id).not.toBe(original.link_id);
      snapshot(await stored(f.db, data.new_link_id!), f.uid, next);
    } else {
      expect(data.new_link_id).toBeNull();
    }
    expect(await f.logs('open')).toMatchObject([
      {
        link_id: data.new_link_id ?? original.link_id,
        pid: next,
        pid_scene: 'self_buy',
        result_code: 0,
      },
    ]);
  });
  return { f, original, before };
}

it('[AC-F1-10kg#28] [BR-ATTR-05] 淘宝自购位换了但价格没变，点击用新位转链并记入打开日志', async () => {
  const { f, before } = await openAfterRotation(false);
  expect(await f.links()).toEqual(before);
}, 60_000);

it('[AC-F1-10kg#29] [BR-ATTR-05] 淘宝换位后变价，新卡和打开日志都记实际转链的新位，旧卡保持原样', async () => {
  const { f, original } = await openAfterRotation(true);
  expect(await stored(f.db, original.link_id)).toEqual(original);
}, 60_000);

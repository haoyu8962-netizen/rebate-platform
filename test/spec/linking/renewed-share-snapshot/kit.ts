import { randomUUID } from 'node:crypto';
import { addFen, fenToJsonNumber } from '@couli/money';
import { expect, vi } from 'vitest';
import { DemoUnionAdapter } from '../../../../apps/api/src/modules/union/index.ts';
import type { components } from '../../../../packages/contracts-ts/src/index.ts';
import { opened } from '../pdd-auth-link/kit.ts';
import { SHARE_SWITCH, type Client, type PromoHarness } from '../promo-url/kit.ts';
import { added, bodyOf, cardWith, expectShared, type SharePlatform } from '../shares/kit.ts';

type Link = Awaited<ReturnType<PromoHarness['link']>>;

export async function generateShare(h: PromoHarness, platform: SharePlatform) {
  const tenant = await h.tenant({ [SHARE_SWITCH]: true });
  const sharer = await tenant.user();
  const card = cardWith(await sharer.search(platform), true);
  const share = await expectShared(await sharer.share(bodyOf(card)));
  const original = await h.link(share.link_id);
  expect(original).toMatchObject({
    app_id: tenant.appId,
    platform,
    user_id: sharer.uid,
    pid_scene: 'share',
    identity_snapshot: { user_id: sharer.uid, pid_scene: 'share', platform },
  });
  expect(original.quoted_final_price_fen).toBeGreaterThan(0n);
  expect(original.quoted_coupon_fen).toBeGreaterThan(0n);
  if (platform === 'taobao') {
    expect(sharer.relationId).toEqual(expect.any(String));
    expect(original.identity_snapshot).toHaveProperty('relation_id', sharer.relationId);
    expect(original.quoted_coupon_id).toEqual(expect.any(String));
  }
  return { tenant, original };
}

export async function openShare(opener: Client, link: Link) {
  const response = await opener.open(link.link_id);
  await opened(response);
  const { data } = response.json() as components['schemas']['OpenLinkResponse'];
  expect(data.requote_failed).toBe(false);
  expect(data.old_final_price_fen).toBe(fenToJsonNumber(link.quoted_final_price_fen!));
  return data;
}

export async function renew(
  h: PromoHarness,
  opener: Client,
  link: Link,
  change: '涨价' | '降价' | '换券' = '涨价',
) {
  const before = await h.persisted(link.app_id);
  const delta = { 涨价: 200n, 降价: -200n, 换券: 0n }[change];
  const finalFen = addFen(link.quoted_final_price_fen!, delta);
  const couponId = change === '换券' ? randomUUID() : link.quoted_coupon_id;
  h.clock.advanceMs(3001);
  const getItem = DemoUnionAdapter.prototype.getItem;
  const detail = vi.spyOn(DemoUnionAdapter.prototype, 'getItem');
  detail.mockImplementation(async function (this: DemoUnionAdapter, ref, context) {
    const item = await getItem.call(this, ref, context);
    if (change === '换券') return { ...item, coupon_ids: couponId! };
    return {
      ...item,
      price_fen: addFen(finalFen, item.coupon_fen),
      final_price_fen: finalFen,
    };
  });
  try {
    const data = await openShare(opener, link);
    expect(data).toMatchObject({
      new_link_id: expect.any(String),
      new_final_price_fen: fenToJsonNumber(finalFen),
      price_changed: change !== '换券',
      availability: change === '换券' ? 'coupon_gone' : 'ok',
    });
    expect(data.new_link_id).not.toBe(link.link_id);
    const after = await h.persisted(link.app_id);
    const fresh = added(before.links, after.links);
    expect(fresh.map((row) => row.link_id)).toEqual([data.new_link_id]);
    expect(fresh[0]).toMatchObject({
      quoted_final_price_fen: finalFen,
      quoted_coupon_fen: link.quoted_coupon_fen,
      quoted_coupon_id: couponId,
      user_id: link.user_id,
      pid_scene: 'share',
    });
    expect(await h.link(link.link_id)).toEqual(link);
    return fresh[0]!;
  } finally {
    detail.mockRestore();
  }
}

import { randomUUID } from 'node:crypto';
import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { refused } from '../pdd-auth-link/kit.ts';
import { promoHarness } from '../promo-url/kit.ts';
import { generateShare, openShare, renew } from './kit.ts';

const h = promoHarness({ createTestDatabase, acquireTestRedis });

it.each(['jd', 'pdd'] as const)(
  '[AC-B1-06zw#6] 对照：%s 分享变价后新链接应保留分享者的完整身份快照',
  async (platform) => {
    const { tenant, original } = await generateShare(h, platform);
    const renewed = await renew(h, await tenant.user(), original);
    expect(renewed.identity_snapshot).toEqual(original.identity_snapshot);
  },
  120_000,
);

it('[AC-B1-06zw#7] 淘宝分享原快照没有 relation_id 时，对不出分享者是否换绑：他人打开 30102，不续期', async () => {
  const { tenant, original } = await generateShare(h, 'taobao');
  const snapshot = { ...(original.identity_snapshot as Record<string, string | null>) };
  delete snapshot['relation_id'];
  const legacy = await h
    .db()
    .insertInto('links')
    .values({ ...original, link_id: randomUUID(), lk: null, identity_snapshot: snapshot })
    .returningAll()
    .executeTakeFirstOrThrow();
  expect(legacy.identity_snapshot).not.toHaveProperty('relation_id');
  const opener = await tenant.user();
  const before = await h.persisted(tenant.appId);
  h.clock.advanceMs(3001);
  const response = await opener.open(legacy.link_id);
  await refused(response, 422, 30102);
  expect(response.json()).toMatchObject({ data: { reason: 'sharer_auth_invalid' } });
  expect((await h.persisted(tenant.appId)).links).toEqual(before.links);
  expect(await h.link(legacy.link_id)).toEqual(legacy);
}, 120_000);

it('[AC-B1-06zw#8] 对照：淘宝分享价格和券均未变化时应保留原链接，不新增链接', async () => {
  const { tenant, original } = await generateShare(h, 'taobao');
  const opener = await tenant.user();
  const before = await h.persisted(tenant.appId);
  h.clock.advanceMs(3001);
  const data = await openShare(opener, original);
  expect(data).toMatchObject({
    new_link_id: null,
    new_final_price_fen: data.old_final_price_fen,
    price_changed: false,
    availability: 'ok',
  });
  expect((await h.persisted(tenant.appId)).links).toEqual(before.links);
}, 120_000);

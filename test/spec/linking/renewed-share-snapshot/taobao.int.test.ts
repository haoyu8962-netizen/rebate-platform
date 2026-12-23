import { randomUUID } from 'node:crypto';
import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { addFen, fenToJsonNumber } from '@couli/money';
import { expect, it, vi } from 'vitest';
import { DemoUnionAdapter } from '../../../../apps/api/src/modules/union/index.ts';
import type { components } from '../../../../packages/contracts-ts/src/index.ts';
import { opened, refused } from '../pdd-auth-link/kit.ts';
import { promoHarness, relationId, type Client } from '../promo-url/kit.ts';
import { added } from '../shares/kit.ts';
import { generateShare, renew } from './kit.ts';

const h = promoHarness({ createTestDatabase, acquireTestRedis });

it('[AC-B1-06zw#1] 其他登录用户打开淘宝分享遇到涨价，新链接应沿用分享者的完整身份快照', async () => {
  const { tenant, original } = await generateShare(h, 'taobao');
  const member = await tenant.user();
  expect(member.uid).not.toBe(original.user_id);
  const renewed = await renew(h, member, original);
  expect(renewed.identity_snapshot).toEqual(original.identity_snapshot);
}, 120_000);

it('[AC-B1-06zw#2] 游客打开淘宝分享遇到涨价，新链接应沿用分享者的完整身份快照', async () => {
  const { tenant, original } = await generateShare(h, 'taobao');
  const renewed = await renew(h, await tenant.guest(), original);
  expect(renewed.identity_snapshot).toEqual(original.identity_snapshot);
}, 120_000);

it('[AC-B1-06zw#3] 淘宝分享换券且券后价和券面额不变，新链接应沿用分享者的完整身份快照', async () => {
  const { tenant, original } = await generateShare(h, 'taobao');
  const renewed = await renew(h, await tenant.user(), original, '换券');
  expect(renewed.identity_snapshot).toEqual(original.identity_snapshot);
}, 120_000);

it('[AC-B1-06zw#4] 淘宝分享连续两次变价，第三条链接应保留最初的完整身份快照', async () => {
  const { tenant, original } = await generateShare(h, 'taobao');
  const opener = await tenant.user();
  const second = await renew(h, opener, original);
  const third = await renew(h, opener, second);
  expect(await h.link(original.link_id)).toEqual(original);
  expect(third.identity_snapshot).toEqual(original.identity_snapshot);
  expect(second.identity_snapshot).toEqual(original.identity_snapshot);
}, 120_000);

it('[AC-B1-06zw#5] 生成淘宝分享后商品降价，他人打开时新链接应保留含 relation_id 的完整快照', async () => {
  const { tenant, original } = await generateShare(h, 'taobao');
  const renewed = await renew(h, await tenant.user(), original, '降价');
  expect(renewed.identity_snapshot).toEqual(original.identity_snapshot);
}, 120_000);

type Link = Awaited<ReturnType<typeof h.link>>;

async function rebindSharer(original: Link) {
  const db = h.db();
  const { app_id, platform } = original;
  const user_id = original.user_id!;
  const next = relationId();
  h.clock.advanceMs(1000);
  const now = h.clock.now();
  const previous = await db.transaction().execute(async (trx) => {
    const binding = await trx
      .updateTable('union_bindings')
      .set({ status: 'released', released_at: now, cooldown_until: now, updated_at: now })
      .where('app_id', '=', app_id)
      .where('user_id', '=', user_id)
      .where('platform', '=', platform)
      .where('status', '=', 'active')
      .returning(['relation_id', 'union_account_id'])
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('union_bindings')
      .values({
        id: randomUUID(),
        app_id,
        user_id,
        platform,
        union_account_id: binding.union_account_id,
        relation_id: next,
        status: 'active',
        bound_at: now,
        created_at: now,
        updated_at: now,
      })
      .execute();
    return binding;
  });
  const active = await db
    .selectFrom('union_bindings')
    .select(['relation_id', 'union_account_id'])
    .where('app_id', '=', app_id)
    .where('user_id', '=', user_id)
    .where('platform', '=', platform)
    .where('status', '=', 'active')
    .execute();
  expect(active).toEqual([{ relation_id: next, union_account_id: previous.union_account_id }]);
  expect(original.identity_snapshot).toHaveProperty('relation_id', previous.relation_id);
  expect(next).not.toBe(previous.relation_id);
  return { initial: previous.relation_id, next };
}

async function openAfterRebind(opener: Client, original: Link, target: Link) {
  const { initial, next } = await rebindSharer(original);
  const before = await h.persisted(original.app_id);
  const finalFen = addFen(target.quoted_final_price_fen!, 200n);
  h.clock.advanceMs(3001);
  const getItem = DemoUnionAdapter.prototype.getItem;
  const detail = vi.spyOn(DemoUnionAdapter.prototype, 'getItem');
  detail.mockImplementation(async function (this: DemoUnionAdapter, ref, context) {
    const item = await getItem.call(this, ref, context);
    return { ...item, price_fen: addFen(finalFen, item.coupon_fen), final_price_fen: finalFen };
  });
  try {
    const response = await opener.open(target.link_id);
    const after = await h.persisted(original.app_id);
    const fresh = added(before.links, after.links);
    if (response.statusCode === 422) {
      await refused(response, 422, 30102);
      expect(fresh).toEqual([]);
    } else {
      await opened(response);
      const { data } = response.json() as components['schemas']['OpenLinkResponse'];
      expect(data).toMatchObject({
        new_link_id: expect.any(String),
        new_final_price_fen: fenToJsonNumber(finalFen),
      });
      expect(fresh.map((row) => row.link_id)).toEqual([data.new_link_id]);
      const renewed = fresh[0]!;
      expect(renewed.user_id).toBe(original.user_id);
      expect(renewed.identity_snapshot).toEqual(original.identity_snapshot);
      expect(renewed.identity_snapshot).toHaveProperty('relation_id', initial);
    }
    for (const row of after.links) {
      expect(row.identity_snapshot).not.toEqual(expect.objectContaining({ relation_id: next }));
    }
  } finally {
    detail.mockRestore();
  }
}

// #9, #10: whether a share still opens after its sharer rebound is not this ticket's rule, so both
// answers pass (D10-4598):
// - it opens: BR-PRICE-12 — the new link carries the original link's identity_snapshot, never the
//   sharer's current relation_id;
// - it is refused: BR-ATTR-05 细则「别人的分享 link 不可用」— 30102 only, and no link is added.
// When B1-06zr lands, only the refusal stays; narrowing these cases needs the owner's consent.
it.each(['其他登录用户', '游客'])(
  '[AC-B1-06zw#9] 分享者换绑后%s打开涨价的淘宝原分享，若续期应保留原绑定，若拒绝应不新增链接',
  async (role) => {
    const { tenant, original } = await generateShare(h, 'taobao');
    const opener = role === '游客' ? await tenant.guest() : await tenant.user();
    await openAfterRebind(opener, original, original);
    expect(await h.link(original.link_id)).toEqual(original);
  },
  120_000,
);

it('[AC-B1-06zw#10] 淘宝分享首次续期后分享者换绑，他人打开第二条链接遇到再次涨价，若续期应保留最初绑定，若拒绝应不新增链接', async () => {
  const { tenant, original } = await generateShare(h, 'taobao');
  const opener = await tenant.user();
  const second = await renew(h, opener, original);
  await openAfterRebind(opener, original, second);
  expect(await h.link(original.link_id)).toEqual(original);
  expect(await h.link(second.link_id)).toEqual(second);
}, 120_000);

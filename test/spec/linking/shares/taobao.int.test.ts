// B1-15w rule tests: Taobao shares (BR-ATTR-10 细则「淘宝分享实现」; contract createShare; D10-426).
// A Taobao share needs our promotion link and the token of the sharer; when either cannot be
// obtained nothing is generated: no half result, never the original link instead, no link
// registered and no share_materials row. While the data source converts nothing (the token
// generation permission is not granted: adapter_unimplemented), an authorized sharer gets 50301
// data.reason=not_launched, data.platform=taobao — on a retry with a new key as well (F1-10kg: the
// answer comes from the conversion, no switch refuses it before).
import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { UnionError } from '../../../../apps/api/src/modules/union/index.ts';
import { bodyOf, expectRefused, sharesHarness } from './kit.ts';

const h = sharesHarness({ createTestDatabase, acquireTestRedis });

it('[AC-B1-15w#3] 淘宝取不到推广链接或口令 → 50301 data.reason=not_launched、data.platform=taobao，整次不生成：不登记 link、不写 share_materials、不给原链接', async () => {
  const t = await h.tenant();
  const sharer = await t.user({ taobao: 'active' });
  const cards = await sharer.search('taobao');
  const card = cards.find((entry) => entry.product_key !== null);
  expect(card).toBeDefined();
  h.failConvert(new UnionError('adapter_unimplemented', 'synthetic no conversion', 'taobao'));
  const before = await h.persisted(t.appId);
  for (const key of [randomUUID(), randomUUID()]) {
    h.clearObservations();
    const response = await sharer.share(bodyOf(card!), { key });
    const body = await expectRefused(response, 503, 50301);
    expect(body.data).toMatchObject({ reason: 'not_launched', platform: 'taobao' });
    // The refusal is the conversion's own answer: it was asked once, with the sharer's share slot.
    expect(h.converts().map(({ identity }) => identity.claims.promotionSlot)).toEqual([
      t.pid('taobao', 'share'),
    ]);
    for (const field of ['link_id', 'share_url', 'tpwd', 'copy', 'images', 'est_promo']) {
      expect(body).not.toHaveProperty(field);
      expect(body.data ?? {}).not.toHaveProperty(field);
    }
    expect(await h.persisted(t.appId)).toEqual(before);
  }
}, 120_000);

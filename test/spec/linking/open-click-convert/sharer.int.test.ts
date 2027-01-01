import { randomUUID } from 'node:crypto';
import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { addFen } from '@couli/money';
import { expect, it, vi } from 'vitest';
import {
  createTaobaoLinkOpen,
  loadLinkOpenApps,
} from '../../../../apps/api/src/modules/linking/index.ts';
import { createLinkingPidReader } from '../../../../apps/api/src/modules/linking/infra/pid-reader.ts';
import { DemoUnionAdapter } from '../../../../apps/api/src/modules/union/index.ts';
import { fixture } from '../open-requote/kit.ts';
import { TRACE, success } from '../open-taobao/kit.ts';
import { validate } from '../pdd-auth-link/kit.ts';
import { COUPON_CLICK_URL, promoHarness, promotion, relationId, slot } from '../promo-url/kit.ts';
import { input } from '../register/kit.ts';
import { generateShare } from '../renewed-share-snapshot/kit.ts';

const h = promoHarness({ createTestDatabase, acquireTestRedis });
type Link = Awaited<ReturnType<typeof h.link>>;

async function rebind(link: Link, now: Date, change: 'same' | 'relation' | 'account') {
  const db = h.db();
  const app_id = link.app_id;
  const user_id = link.user_id!;
  const platform = 'taobao';
  return db.transaction().execute(async (trx) => {
    const previous = await trx
      .updateTable('union_bindings')
      .set({ status: 'released', released_at: now, cooldown_until: now, updated_at: now })
      .where('app_id', '=', app_id)
      .where('user_id', '=', user_id)
      .where('platform', '=', platform)
      .where('status', '=', 'active')
      .returning(['union_account_id', 'relation_id'])
      .executeTakeFirstOrThrow();
    expect(link.identity_snapshot).toHaveProperty('relation_id', previous.relation_id);
    const relation_id = change === 'relation' ? relationId() : previous.relation_id;
    if (change === 'relation') expect(relation_id).not.toBe(previous.relation_id);
    const union_account_id = change === 'account' ? randomUUID() : previous.union_account_id;
    if (change === 'account') {
      // 新账号也有可用分享位，排除缺少推广位造成的拒绝。
      await trx
        .insertInto('union_accounts')
        .values({
          id: union_account_id,
          app_id,
          platform,
          account_name: 'synthetic-second-account',
          status: 'active',
          auth_status: 'active',
          created_at: now,
          updated_at: now,
        })
        .execute();
      const original = await trx
        .selectFrom('union_pids')
        .selectAll()
        .where('app_id', '=', app_id)
        .where('union_account_id', '=', previous.union_account_id)
        .where('pid_scene', '=', 'share')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('union_pids')
        .values({ ...original, id: randomUUID(), union_account_id, pid: slot() })
        .execute();
    }
    await trx
      .insertInto('union_bindings')
      .values({
        id: randomUUID(),
        app_id,
        user_id,
        platform,
        union_account_id,
        relation_id,
        status: 'active',
        bound_at: now,
        created_at: now,
        updated_at: now,
      })
      .execute();
    return relation_id;
  });
}

// 分享由正常入口生成。打开走同一个服务，注入可观察的缓存，复核时保持价格和券不变。
function openFixture(link: Link, userId: string | null) {
  const db = h.db();
  const appId = link.app_id;
  const f = fixture(db, { appId, userId, deviceId: randomUUID() });
  const { clock } = f;
  clock.set(h.clock.now().toISOString());
  f.config.set('link.open.requote_after_sec', 0);
  const { item, ref } = input();
  const final = link.quoted_final_price_fen!;
  const coupon = link.quoted_coupon_fen!;
  f.fetch.mockImplementation(async () => ({
    kind: 'available' as const,
    input: {
      item: {
        ...item,
        item_id: link.raw_item_id!,
        price_fen: addFen(final, coupon),
        final_price_fen: final,
        coupon_fen: coupon,
        coupon_ids: link.quoted_coupon_id!,
        quoted_at: clock.now().toISOString(),
      },
      ref: {
        ...ref,
        appId,
        productKey: link.product_key!,
        rawItemId: link.raw_item_id!,
        rawFetchedAt: clock.now().toISOString(),
        receivedAt: clock.now().toISOString(),
      },
      entrySource: link.entry_source,
      stale: false,
    },
  }));
  const adapter = new DemoUnionAdapter({
    platform: 'taobao',
    environment: 'test',
    seed: 'synthetic-share',
    clock,
  });
  const service = createTaobaoLinkOpen({
    ...f.options,
    pids: createLinkingPidReader(db, clock),
    registry: { get: () => adapter },
    logger: { warn: vi.fn() },
    appEnv: 'test',
    environment: { appEnv: 'test', apps: loadLinkOpenApps(), verifiedPaths: {} },
    authApps: { resolve: async () => ({ ref: 'synthetic' }) },
  });
  async function open(noRebate = false) {
    clock.advanceMs(3001);
    const request = f.request(link.link_id, { traceId: TRACE, installed: 'true', noRebate });
    const result = await service.open(request);
    const schema = result.envelope.code === 0 ? 'OpenLinkResponse' : 'ErrorEnvelope';
    await validate(result.envelope, schema);
    return result;
  }
  return { ...f, open };
}

it('[AC-F1-10kg#36] [BR-ATTR-05] 分享者换绑或旧分享缺少绑定记录时，其他用户和游客都不能再用这条分享', async () => {
  for (const role of ['其他登录用户', '游客'] as const) {
    for (const change of ['relation', 'expired', 'account', 'missing'] as const) {
      const label = `${role} / ${change}`;
      // 旧实现也要能搜到商品并生成分享，才能测到打开时的校验。
      const { tenant, original } = await generateShare(
        {
          ...h,
          tenant: () => h.tenant({ 'search.enabled.taobao': true, 'share.taobao_enabled': true }),
        },
        'taobao',
      );
      const { appId } = tenant;
      const userId = role === '游客' ? null : (await tenant.user()).uid;
      expect(userId, label).not.toBe(original.user_id);
      const f = openFixture(original, userId);
      const convert = vi.mocked(DemoUnionAdapter.prototype.convert);
      convert.mockClear();
      f.clock.advanceMs(1000);
      await rebind(original, f.clock.now(), 'same');
      const expired = change === 'expired';
      if (expired) f.clock.set(original.expire_at.toISOString());
      // 相同账号和关系重新授权依然可用，过期的推广链接由点击重新转出。
      const refreshed = 'https://promo.example.test/refreshed';
      h.answer(() => promotion({ coupon: refreshed }));
      const warm = success(await f.open());
      expect(warm.new_link_id, label).toBeNull();
      expect(warm.jump.primary.sdk, label).toMatchObject({
        open_by: 'url',
        url: expired ? refreshed : COUPON_CLICK_URL,
      });
      expect(convert, label).toHaveBeenCalledTimes(expired ? 1 : 0);
      expect(await h.link(original.link_id), label).toEqual(original);
      expect(f.cache.put, label).toHaveBeenCalled();
      const remaining = Date.parse(warm.jump.expire_at) - f.clock.now().getTime();
      expect(remaining, label).toBeGreaterThan(6002);
      f.cache.get.mockClear();
      convert.mockClear();

      let currentRelation: string | null = null;
      if (change === 'missing') {
        const snapshot = { ...(original.identity_snapshot as Record<string, string | null>) };
        delete snapshot['relation_id'];
        await h
          .db()
          .updateTable('links')
          .set({ identity_snapshot: snapshot })
          .where('link_id', '=', original.link_id)
          .execute();
        const legacy = await h.link(original.link_id);
        expect(legacy.identity_snapshot).not.toHaveProperty('relation_id');
      } else {
        const kind = change === 'account' ? 'account' : 'relation';
        currentRelation = await rebind(original, f.clock.now(), kind);
      }
      const before = await h.persisted(appId);
      for (const noRebate of [false, true]) {
        const result = await f.open(noRebate);
        expect(result, label).toMatchObject({ status: 422, envelope: { code: 30102 } });
        expect(result.envelope.data, label).toStrictEqual({ reason: 'sharer_auth_invalid' });
        expect(convert, label).not.toHaveBeenCalled();
        expect(f.cache.get, label).not.toHaveBeenCalled();
        expect((await h.persisted(appId)).links, label).toEqual(before.links);
      }
      const sessions = await h
        .db()
        .selectFrom('union_auth_sessions')
        .select('app_id')
        .where('app_id', '=', appId)
        .execute();
      expect(sessions, label).toEqual([]);

      if (change === 'relation') {
        // 本人打开会新登记一条 link，设备必须是已登记的。
        const device = await h
          .db()
          .selectFrom('devices')
          .select('id')
          .where('app_id', '=', appId)
          .executeTakeFirstOrThrow();
        f.current.mockResolvedValue({ appId, userId: original.user_id, deviceId: device.id });
        const self = success(await f.open());
        expect(self.jump.primary.sdk).toMatchObject({ open_by: 'url', url: refreshed });
        expect(self.new_link_id).toEqual(expect.any(String));
        expect(await h.link(self.new_link_id!)).toMatchObject({
          user_id: original.user_id,
          pid_scene: 'self_buy',
          pid: tenant.pid('taobao', 'self_buy'),
        });
        expect(convert).toHaveBeenCalledTimes(1);
        expect(convert.mock.calls[0]?.[1].claims).toMatchObject({
          promotionSlot: tenant.pid('taobao', 'self_buy'),
          relationId: currentRelation,
        });
        expect(await h.link(original.link_id)).toEqual(original);
      }
      h.answer(() => promotion());
    }
  }
}, 120_000);

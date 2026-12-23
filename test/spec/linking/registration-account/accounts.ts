import { randomUUID } from 'node:crypto';
import { addFen } from '@couli/money';
import { expect } from 'vitest';
import { createLinkRegistration } from '../../../../apps/api/src/modules/linking/index.ts';
import { createLinkingPidReader } from '../../../../apps/api/src/modules/linking/infra/pid-reader.ts';
import { relationId, slot } from '../promo-url/kit.ts';
import { input, stored } from '../register/kit.ts';
import type { Environment } from '../share-filing-and-connections/app.ts';
import { cardWith, type SharePlatform } from '../shares/kit.ts';

type Binding = 'active' | 'pending_auth' | 'invalid' | 'blocked' | 'released' | 'absent';
type Scene = 'self_buy' | 'agent' | 'share';

function freshPid(platform: SharePlatform) {
  return platform === 'taobao' ? slot() : `synthetic-${platform}-${randomUUID()}`;
}

export async function setup(
  env: Environment,
  platform: SharePlatform,
  status: Binding = 'active',
  single = false,
) {
  const { h } = env;
  const db = h.db();
  const t = await h.tenant();
  const { appId } = t;
  const { clock } = h;
  const slots = () =>
    db
      .selectFrom('union_pids')
      .selectAll()
      .where('app_id', '=', appId)
      .where('platform', '=', platform)
      .where('status', '=', 'active')
      .orderBy('updated_at');
  const active = (scene: Scene) => slots().where('pid_scene', '=', scene).execute();
  if (platform === 'taobao') {
    for (const row of await slots().execute()) {
      await db.updateTable('union_pids').set({ pid: slot() }).where('id', '=', row.id).execute();
    }
  }
  const a = (await active('self_buy'))[0]!;
  const bId = randomUUID();
  if (!single) {
    clock.advanceMs(1000);
    await db
      .insertInto('union_accounts')
      .values({
        id: bId,
        app_id: appId,
        platform,
        account_name: `synthetic-${bId}`,
        status: 'active',
        auth_status: 'active',
        created_at: clock.now(),
        updated_at: clock.now(),
      })
      .execute();
  }

  async function addSlot(account: string, scene: Scene) {
    clock.advanceMs(100);
    const now = clock.now();
    return db
      .insertInto('union_pids')
      .values({
        ...a,
        id: randomUUID(),
        union_account_id: account,
        pid: freshPid(platform),
        pid_scene: scene,
        created_at: now,
        updated_at: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  const b = single ? a : await addSlot(bId, 'self_buy');
  if (!single) {
    expect(a.union_account_id).not.toBe(b.union_account_id);
    expect(a.pid).not.toBe(b.pid);
    expect(await active('self_buy')).toEqual([a, b]);
    const accounts = await db
      .selectFrom('union_accounts')
      .select('id')
      .where('app_id', '=', appId)
      .where('platform', '=', platform)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    expect(accounts.map((row) => row.id)).toEqual([a.union_account_id, b.union_account_id]);
  }
  const user = await t.user({ taobao: 'absent', pdd: 'absent' });
  const { uid } = user;
  const bindings = () =>
    db
      .selectFrom('union_bindings')
      .select(['union_account_id', 'status'])
      .where('app_id', '=', appId)
      .where('user_id', '=', uid)
      .where('platform', '=', platform)
      .execute();

  async function bind(state: Exclude<Binding, 'absent'>) {
    const now = clock.now();
    const released = state === 'released' ? now : null;
    await db
      .insertInto('union_bindings')
      .values({
        id: randomUUID(),
        app_id: appId,
        platform,
        user_id: uid,
        union_account_id: b.union_account_id,
        status: state,
        relation_id: platform === 'taobao' ? relationId() : null,
        pdd_custom: platform === 'pdd' ? JSON.stringify({ synthetic: uid }) : null,
        bound_at: state === 'pending_auth' ? null : now,
        blocked_reason: state === 'blocked' ? 'admin_disable' : null,
        released_at: released,
        cooldown_until: released,
        created_at: now,
        updated_at: now,
      })
      .execute();
  }
  if (platform === 'jd' || status === 'absent') {
    expect(await bindings()).toEqual([]);
  } else {
    await bind(status);
    expect(await bindings()).toEqual([{ union_account_id: b.union_account_id, status }]);
  }

  async function replace(pid = a.pid) {
    const next = freshPid(platform);
    clock.advanceMs(10);
    const now = clock.now();
    const old = await db.transaction().execute(async (trx) => {
      const row = await trx
        .updateTable('union_pids')
        .set({ status: 'retired', updated_at: now })
        .where('app_id', '=', appId)
        .where('platform', '=', platform)
        .where('pid', '=', pid)
        .where('status', '=', 'active')
        .returningAll()
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('union_pids')
        .values({ ...row, id: randomUUID(), status: 'active', pid: next, created_at: now })
        .execute();
      return row;
    });
    const current = await slots()
      .where('pid_scene', '=', old.pid_scene)
      .where('union_account_id', '=', old.union_account_id)
      .execute();
    expect(next).not.toBe(pid);
    expect(current.map((row) => row.pid)).toEqual([next]);
    return next;
  }

  const links = async () => (await h.persisted(appId)).links;
  const logs = (event: 'convert' | 'open') =>
    db
      .selectFrom('link_logs')
      .select(['link_id', 'pid', 'pid_scene', 'result_code', 'no_rebate'])
      .where('app_id', '=', appId)
      .where('event', '=', event)
      .orderBy('created_at')
      .execute();

  return {
    env,
    db,
    clock,
    appId,
    platform,
    t,
    user,
    uid,
    a,
    b,
    bind,
    bindings,
    active,
    addSlot,
    replace,
    links,
    logs,
  };
}

export type Fixture = Awaited<ReturnType<typeof setup>>;
export type Link = Awaited<ReturnType<typeof stored>>;

export function snapshot(row: Link, uid: string | null, pid: string | null, scene = 'self_buy') {
  expect(row).toMatchObject({
    user_id: uid,
    pid,
    pid_scene: scene,
    identity_snapshot: { user_id: uid, pid, pid_scene: scene },
  });
}

export async function source(f: Fixture, other = false) {
  const owner = other ? await f.t.user() : f.user;
  const card = cardWith(await owner.search(f.platform), true);
  const link = await stored(f.db, card.link_id);
  expect(link.user_id).toBe(owner.uid);
  return { owner, card, link };
}

// Agent 和游客卡经商品登记入口写入，商品原串来自同一应用的搜索结果。
export async function register(f: Fixture, scene: 'agent' | 'search', guest = false) {
  const { db, clock, user, appId, platform } = f;
  const { link } = await source(f);
  const caller = { appId, userId: guest ? null : user.uid, deviceId: null };
  const registrar = createLinkRegistration({
    db,
    clock,
    callerContext: { current: async () => caller },
    attrCodes: { attrCode: async () => user.attrCode },
    config: { configValue: async () => null },
    pids: createLinkingPidReader(db, clock),
    context: { scene, agentSessionId: scene === 'agent' ? randomUUID() : null },
  });
  const { ref, quote } = input();
  const final = link.quoted_final_price_fen!;
  const coupon = link.quoted_coupon_fen!;
  const now = clock.now().toISOString();
  const { linkId } = await registrar.register({
    entrySource: scene,
    quote,
    viewer: caller,
    ref: {
      ...ref,
      appId,
      platform,
      productKey: link.product_key!,
      rawItemId: link.raw_item_id!,
      rawFetchedAt: now,
      receivedAt: now,
    },
    item: {
      title: ref.title,
      commission_rate_bp: 1000n,
      platform,
      ...(platform === 'pdd' ? { goods_sign: link.raw_item_id } : { item_id: link.raw_item_id }),
      price_fen: addFen(final, coupon),
      final_price_fen: final,
      coupon_fen: coupon,
      coupon_ids: link.quoted_coupon_id ?? '',
      quoted_at: now,
    },
  });
  return stored(db, linkId);
}

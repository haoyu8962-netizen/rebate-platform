import { randomUUID } from 'node:crypto';
import { addFen } from '@couli/money';
import { expect } from 'vitest';
import { validate } from '../convert/kit.ts';
import { opened } from '../pdd-auth-link/kit.ts';
import { stored } from '../register/kit.ts';
import { within } from '../share-filing-and-connections/deadline.ts';
import { added, type InjectResponse } from '../shares/kit.ts';
import { snapshot, source, type Fixture, type Link } from './accounts.ts';

export type Route = 'open' | 'convert';
export const routes = ['open', 'convert'] as const;
export const platforms = ['taobao', 'pdd', 'jd'] as const;
export const boundPlatforms = ['taobao', 'pdd'] as const;

export async function changedPrice(f: Fixture, link: Link) {
  const quoted = addFen(link.quoted_final_price_fen!, 500n);
  expect(link.quoted_final_price_fen).not.toBe(quoted);
  return f.db
    .insertInto('links')
    .values({ ...link, link_id: randomUUID(), quoted_final_price_fen: quoted, lk: null })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function shareSource(f: Fixture, other = false) {
  const { owner, link } = await source(f, other);
  const first = (await f.active('share'))[0]!;
  // 淘宝分享的快照带着生成时的 relation_id，与 POST /v1/shares 写的一样（BR-ATTR-05 细则）。
  const bound =
    f.platform === 'taobao'
      ? await f.db
          .selectFrom('union_bindings')
          .select('relation_id')
          .where('app_id', '=', link.app_id)
          .where('user_id', '=', owner.uid)
          .where('platform', '=', f.platform)
          .where('status', '=', 'active')
          .executeTakeFirst()
      : undefined;
  const pid =
    other || f.platform === 'jd' || f.a.union_account_id === f.b.union_account_id
      ? first.pid
      : (await f.addSlot(f.b.union_account_id, 'share')).pid;
  return f.db
    .insertInto('links')
    .values({
      ...link,
      link_id: randomUUID(),
      lk: null,
      scene: 'share',
      pid_scene: 'share',
      pid,
      identity_snapshot: {
        user_id: owner.uid,
        attr_code: owner.attrCode,
        platform: f.platform,
        pid_scene: 'share',
        pid,
        agent_session_id: null,
        ...(bound === undefined ? {} : { relation_id: bound.relation_id }),
      },
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export interface Request {
  key?: string;
  noRebate?: boolean;
  installed?: 'true' | 'false';
}

export type Send = (options?: Request) => Promise<InjectResponse>;

// 每次按商品键转链前，用同一张卡的商品原串和当前时钟刷新详情引用。
async function refreshProduct(f: Fixture, link: Link) {
  const now = f.clock.now();
  const detail = {
    raw_item_id: link.raw_item_id!,
    raw_fetched_at: now,
    refreshed_at: now,
    updated_at: now,
    source: 'detail',
    title: '合成商品',
  };
  await f.db
    .insertInto('product_refs')
    .values({
      app_id: f.appId,
      platform: f.platform,
      product_key: link.product_key!,
      created_at: now,
      ...detail,
    })
    .onConflict((conflict) => conflict.columns(['app_id', 'product_key']).doUpdateSet(detail))
    .execute();
}

export async function run(
  f: Fixture,
  route: Route,
  link: Link,
  check: (send: Send) => Promise<void>,
) {
  const { appId, user, platform, env } = f;
  const url = route === 'open' ? `/v1/links/${link.link_id}/open` : '/v1/links/convert';
  await env.run({ appId, users: [user], route, max: 1, count: 1 }, async ([client]) => {
    await check(async ({ key = randomUUID(), noRebate = false, installed = 'false' } = {}) => {
      f.clock.advanceMs(50);
      if (route === 'convert') await refreshProduct(f, link);
      env.h.clearObservations();
      const body =
        route === 'open'
          ? { installed, no_rebate: noRebate }
          : { platform, product_key: link.product_key, scene: 'h5', installed };
      return within(client!.post(url, body, key), 12000);
    });
  });
}

interface Data {
  link_id?: string;
  new_link_id: string | null;
  price_changed: boolean;
  jump: {
    primary: {
      value: string;
      sdk?: { open_by: string; taoke?: { pid: string } };
    };
    fallbacks: { value: string }[];
  };
}

export async function success(route: Route, response: InjectResponse) {
  if (route === 'open') await opened(response);
  else {
    expect(response.statusCode, response.payload).toBe(200);
    expect(response.json()).toMatchObject({ code: 0 });
    await validate(response.json(), 'ConvertLinkResponse');
  }
  return (response.json() as { data: Data }).data;
}

export function sentPid(f: Fixture, data: Data) {
  const { primary, fallbacks } = data.jump;
  if (f.platform === 'taobao') {
    expect(primary.sdk).toMatchObject({ open_by: 'code', taoke: { pid: expect.any(String) } });
    return primary.sdk!.taoke!.pid;
  }
  const calls = f.env.h.converts();
  expect(calls).toHaveLength(1);
  const { identity, result } = calls[0]!;
  expect(result).toMatchObject({ kind: 'url' });
  expect([primary, ...fallbacks].map((step) => step.value)).toContain(
    result?.kind === 'url' ? result.url : null,
  );
  return identity.claims.promotionSlot;
}

export async function registered(
  f: Fixture,
  route: Route,
  response: InjectResponse,
  before: Link[],
  allowed: string[],
) {
  const data = await success(route, response);
  const pid = sentPid(f, data);
  expect(allowed).toContain(pid);
  const id = route === 'convert' ? data.link_id : data.new_link_id;
  const rows = added(before, await f.links());
  expect(rows.map((row) => row.link_id)).toContain(id);
  for (const row of rows) snapshot(row, f.uid, pid);
  return pid;
}

export async function registration(f: Fixture, route: Route, ownShare = false) {
  const link = ownShare ? await shareSource(f) : (await source(f, route === 'open')).link;
  const before = await f.links();
  await run(f, route, link, async (send) => {
    const pid = await registered(f, route, await send(), before, [f.b.pid]);
    expect(await f.logs(route)).toMatchObject([{ result_code: 0, pid, pid_scene: 'self_buy' }]);
    expect(await stored(f.db, link.link_id)).toEqual(link);
  });
}

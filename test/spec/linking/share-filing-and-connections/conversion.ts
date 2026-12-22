import { randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { expect } from 'vitest';
import { instant } from '../../union/jd-core/kit.ts';
import { validate as validateConvert } from '../convert/kit.ts';
import { opened } from '../pdd-auth-link/kit.ts';
import { file } from '../pdd-pid-filings/kit.ts';
import { expectRefused, expectShared, type InjectResponse, type Sharer } from '../shares/kit.ts';
import type { Environment } from './app.ts';
import { batch } from './pool.ts';
import { products, upstream, type Platform } from './upstream.ts';

export const entries = [
  ['jd', 'open'],
  ['jd', 'convert'],
  ['jd', 'share'],
  ['pdd', 'open'],
  ['pdd', 'convert'],
  ['pdd', 'share'],
] as const;
type Entry = (typeof entries)[number][1];

async function success(route: Entry, response: InjectResponse, source: string) {
  if (route === 'open') {
    await opened(response);
    return source;
  }
  if (route === 'share') return (await expectShared(response)).link_id;
  expect(response.statusCode, response.payload).toBe(200);
  expect(response.json()).toMatchObject({ code: 0 });
  await validateConvert(response.json(), 'ConvertLinkResponse');
  return (response.json() as { data: { link_id: string } }).data.link_id;
}

export async function conversion(
  { h, run }: Environment,
  platform: Platform,
  route: Entry,
  max: number,
  count: number,
  fail = false,
) {
  if (platform === 'jd') h.clock.set(instant);
  const db = h.db();
  const t = await h.tenant();
  const { appId } = t;
  const scene = route === 'share' ? 'share' : route === 'convert' ? 'h5' : 'detail';
  const pidScene = route === 'share' ? 'share' : 'self_buy';
  const jdPid = route === 'share' ? '1234567' : '1234568';
  const pid = platform === 'jd' ? jdPid : t.pid('pdd', pidScene);
  const slot = await db
    .updateTable('union_pids')
    .set({ pid })
    .where('app_id', '=', appId)
    .where('platform', '=', platform)
    .where('pid_scene', '=', pidScene)
    .returning('union_account_id')
    .executeTakeFirstOrThrow();
  const users: Sharer[] = [];
  const requests: {
    url: string;
    body: object;
    key: string;
    source: string;
    snapshot: { user_id: string; attr_code: string };
    product: { key: string; raw: string };
  }[] = [];
  const now = h.clock.now();
  const expires = h.clock.now();
  expires.setTime(now.getTime() + 600_000);
  for (const product of products[platform].slice(0, count)) {
    const user = await t.user();
    users.push(user);
    const { uid, attrCode } = user;
    if (platform === 'pdd') {
      await file({ db, appId, accountId: slot.union_account_id }, uid, pid);
    }
    const ref = {
      platform,
      app_id: appId,
      product_key: product.key,
      raw_item_id: product.raw,
      raw_fetched_at: now,
    };
    await db
      .insertInto('product_refs')
      .values({ ...ref, source: 'detail', refreshed_at: now, title: '合成商品' })
      .execute();
    const snapshot = {
      user_id: uid,
      platform,
      pid,
      pid_scene: pidScene,
      attr_code: attrCode,
      agent_session_id: null,
    };
    const source = randomUUID();
    if (route === 'open') {
      await db
        .insertInto('links')
        .values({
          ...ref,
          link_id: source,
          user_id: uid,
          pid,
          pid_scene: pidScene,
          scene,
          entry_source: 'search',
          identity_snapshot: snapshot,
          quoted_at: now,
          quoted_final_price_fen: platform === 'jd' ? 2990n : 4287n,
          quoted_coupon_fen: platform === 'jd' ? 1000n : 0n,
          expire_at: expires,
          created_at: now,
          updated_at: now,
        })
        .execute();
    }
    const url =
      route === 'open'
        ? `/v1/links/${source}/open`
        : route === 'share'
          ? '/v1/shares'
          : '/v1/links/convert';
    const body =
      route === 'open'
        ? { installed: 'false', no_rebate: false }
        : { platform, product_key: product.key, ...(route === 'convert' ? { scene } : {}) };
    requests.push({ url, body, key: randomUUID(), source, snapshot, product });
  }

  const wire = upstream(fail);
  const before = await h.persisted(appId);
  const attempts = () =>
    db
      .selectFrom('link_open_attempts')
      .select(['attempt_id', 'link_id', 'user_id'])
      .where('app_id', '=', appId)
      .orderBy('attempt_id')
      .execute();
  const options = { route, max, count, appId, users, transport: wire.transport };
  await run(options, async (clients, available) => {
    const send = () =>
      batch(requests.map(({ url, body, key }, i) => clients[i]!.post(url, body, key)));
    const responses = await send();
    const archive = await db
      .selectFrom('union_raw_payloads')
      .select(['payload', 'error_code'])
      .where('app_id', '=', appId)
      .where('platform', '=', platform)
      .where('kind', '=', 'convert')
      .execute();
    expect(wire.conversions, responses.map((r) => r.payload).join('\n')).toHaveLength(count);
    const stored = archive.map((row) => gunzipSync(row.payload).toString());
    expect(stored.sort()).toEqual([...wire.bodies].sort());
    const after = await h.persisted(appId);
    if (fail) {
      await expectRefused(responses[0]!, 503, 50303);
      expect(archive[0]?.error_code).toBe('http_502');
      expect(after).toEqual(before);
      const logs = await db
        .selectFrom('link_logs')
        .select(['result_code', 'user_id'])
        .where('app_id', '=', appId)
        .where('event', '=', route === 'open' ? 'open' : 'convert')
        .execute();
      expect(logs).toContainEqual({ result_code: 50303, user_id: users[0]!.uid });
      return;
    }
    await available();
    expect(after.links).toHaveLength(count);
    expect(after.materials).toHaveLength(route === 'share' ? count : 0);
    const openedLinks = await attempts();
    for (const [i, response] of responses.entries()) {
      const { source, snapshot, product } = requests[i]!;
      const linkId = await success(route, response, source);
      expect(after.links.find((link) => link.link_id === linkId)).toMatchObject({
        app_id: appId,
        platform,
        user_id: snapshot.user_id,
        product_key: product.key,
        pid,
        pid_scene: pidScene,
        scene,
        identity_snapshot: snapshot,
      });
      if (route === 'share') {
        expect(after.materials.some((m) => m.link_id === linkId)).toBe(true);
      } else {
        const { data } = response.json() as { data: { attempt_id: string } };
        expect(openedLinks).toContainEqual({
          link_id: linkId,
          user_id: snapshot.user_id,
          attempt_id: data.attempt_id,
        });
      }
      if (platform === 'jd') {
        expect(wire.conversions).toContainEqual(
          expect.objectContaining({
            materialId: `https://jingfen.jd.com/detail/${product.raw}.html`,
            positionId: Number(pid),
            subUnionId: `n_${snapshot.attr_code}`,
          }),
        );
      } else {
        const call = wire.conversions.find(
          (c) => c['goods_sign_list'] === JSON.stringify([product.raw]),
        );
        expect(call).toMatchObject({ p_id: pid, custom_parameters: expect.any(String) });
        expect(JSON.parse(String(call!['custom_parameters']))).toEqual({
          app: 'n',
          uid: snapshot.attr_code,
          sc: pidScene,
        });
      }
    }
    const repeated = await send();
    // 每次 open 有自己的 trace_id，比较完整业务结果与 HTTP 状态。
    const result = (r: InjectResponse) => {
      const { code, msg, data } = r.json() as { code: number; msg: string; data: unknown };
      return { status: r.statusCode, code, msg, data };
    };
    expect(repeated.map(result)).toEqual(responses.map(result));
    expect(await attempts()).toEqual(openedLinks);
    expect(wire.conversions).toHaveLength(count);
    expect(await h.persisted(appId)).toEqual(after);
  });
}

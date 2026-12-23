import { randomUUID } from 'node:crypto';
import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { DemoUnionAdapter } from '../../../../apps/api/src/modules/union/index.ts';
import { environment } from '../share-filing-and-connections/app.ts';
import { within } from '../share-filing-and-connections/deadline.ts';
import { cardWith, type ConvertCall } from '../shares/kit.ts';
import { converted, expectHit, withLink } from './kit.ts';

const env = environment({ acquireTestRedis, createTestDatabase });

it('[AC-B1-06zu#6] 对照 京东带归因且推广位不变时应命中缓存', async () => {
  await withLink(env, async ({ pid, open }) => {
    const first = await converted(await open(), pid);
    const second = await open();
    expect(Date.parse(first.expire_at)).toBeGreaterThan(env.h.clock.now().getTime());
    await expectHit(second, first);
  });
}, 60_000);

it('[AC-B1-06zu#7] 对照 京东无返利且自购位不变时应命中缓存', async () => {
  await withLink(env, async ({ pid, open }) => {
    const first = await converted(await open(true), pid);
    const second = await open(true);
    expect(Date.parse(first.expire_at)).toBeGreaterThan(env.h.clock.now().getTime());
    await expectHit(second, first);
  });
}, 60_000);

it('[AC-B1-06zu#8] 对照 京东无返利购买不能命中带归因的方案', async () => {
  await withLink(env, async ({ pid, open }) => {
    const first = await converted(await open(), pid);
    const second = await converted(await open(true), pid);
    expect(second.primary.value).not.toBe(first.primary.value);
  });
}, 60_000);

it('[AC-B1-06zu#9] 对照 京东带归因购买不能命中无返利的方案', async () => {
  await withLink(env, async ({ pid, open }) => {
    const first = await converted(await open(true), pid);
    const second = await converted(await open(), pid);
    expect(second.primary.value).not.toBe(first.primary.value);
  });
}, 60_000);

it('[AC-B1-06zu#10] 对照 两位用户打开同一京东自购链接应各自转链', async () => {
  await withLink(
    env,
    async ({ pid, open }) => {
      const first = await converted(await open(), pid);
      const second = await converted(await open(false, 1), pid);
      expect(second.primary.value).not.toBe(first.primary.value);
    },
    true,
  );
}, 60_000);

it('[AC-B1-06zu#14] 两位用户无返利打开各自的京东自购链接应各自转链，只复用本人的方案', async () => {
  const { h, run } = env;
  const tenant = await h.tenant();
  const { appId } = tenant;
  const pid = tenant.pid('jd', 'self_buy');
  const a = await tenant.user();
  const b = await tenant.user();
  const cardA = cardWith(await within(a.search('jd')), true);
  const cardB = (await within(b.search('jd'))).find((c) => c.product_key === cardA.product_key);
  expect(cardB).toBeDefined();
  const linkIds = [cardA.link_id, cardB!.link_id] as const;
  expect(a.uid).not.toBe(b.uid);
  expect(linkIds[0]).not.toBe(linkIds[1]);

  const { links } = await h.persisted(appId);
  const linkA = links.find((row) => row.link_id === linkIds[0]);
  const linkB = links.find((row) => row.link_id === linkIds[1]);
  const common = { platform: 'jd', product_key: cardA.product_key, pid, pid_scene: 'self_buy' };
  expect(linkA).toMatchObject({ ...common, user_id: a.uid, raw_item_id: expect.any(String) });
  expect(linkB).toMatchObject({ ...common, user_id: b.uid, raw_item_id: linkA!.raw_item_id });

  await run({ route: 'open', appId, users: [a, b], max: 2, count: 1 }, async (clients) => {
    // 假联盟每次转链应返回可区分的地址，标记不含用户信息。
    const calls: ConvertCall[] = [];
    const convert = vi.mocked(DemoUnionAdapter.prototype.convert);
    const original = convert.getMockImplementation()!;
    convert.mockImplementation(async function (this: DemoUnionAdapter, request, identity, ctx) {
      const index = calls.length;
      calls.push({ request, identity, result: null });
      const reply = await original.call(this, request, identity, ctx);
      if (reply.kind !== 'url') return reply;
      const url = new URL(reply.url);
      url.searchParams.set('conversion', randomUUID());
      const result = { ...reply, url: url.href };
      calls[index] = { request, identity, result };
      return result;
    });

    async function open(index: 0 | 1) {
      const client = clients[index]!;
      const url = `/v1/links/${linkIds[index]}/open`;
      const body = { installed: 'false', no_rebate: true };
      const response = await within(client.post(url, body, randomUUID()));
      const logs = await h
        .db()
        .selectFrom('link_logs')
        .select(['cache_hit', 'result_code', 'no_rebate'])
        .where('app_id', '=', appId)
        .where('event', '=', 'open')
        .where('opener_user_id', '=', client.uid)
        .where('created_at', '=', h.clock.now())
        .execute();
      return { response, calls: calls.splice(0), attrCode: client.attrCode, noRebate: true, logs };
    }

    try {
      const firstAt = h.clock.now().getTime();
      const first = await converted(await open(0), pid);
      h.clock.advanceMs(3001);
      expect(h.clock.now().getTime() - firstAt).toBeGreaterThan(3000);
      expect(Date.parse(first.expire_at)).toBeGreaterThan(h.clock.now().getTime());
      const second = await converted(await open(1), pid);
      expect(second.primary.value).not.toBe(first.primary.value);

      h.clock.advanceMs(3001);
      expect(Date.parse(first.expire_at)).toBeGreaterThan(h.clock.now().getTime());
      await expectHit(await open(0), first);
    } finally {
      convert.mockImplementation(original);
    }
  });
}, 60_000);

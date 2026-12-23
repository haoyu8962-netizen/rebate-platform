import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { environment } from '../share-filing-and-connections/app.ts';
import { added, expectRefused } from '../shares/kit.ts';
import { register, setup, snapshot, source } from './accounts.ts';
import { boundPlatforms, registration, routes, run } from './requests.ts';
import { activateAAfterB } from './self-buy.ts';

const env = environment({ createTestDatabase, acquireTestRedis });
const states = ['active', 'pending_auth', 'invalid', 'blocked'] as const;

it.each(boundPlatforms.flatMap((platform) => states.map((status) => ({ platform, status }))))(
  '[AC-B1-06zt#1] $platform 搜索卡按 $status 绑定登记 B 的自购位',
  async ({ platform, status }) => {
    const f = await setup(env, platform, status);
    const cards = await f.user.search(platform);
    expect(cards.length).toBeGreaterThan(0);
    const links = await f.links();
    for (const card of cards) {
      const row = links.find((link) => link.link_id === card.link_id);
      expect(row).toBeDefined();
      snapshot(row!, f.uid, f.b.pid);
    }
  },
  60_000,
);

it.each(['absent', 'released'] as const)(
  '[AC-B1-06zt#2] 淘宝 %s 时按最早自购位的账号 A 登记 Agent 位',
  async (status) => {
    const f = await setup(env, 'taobao', status);
    const b = await f.addSlot(f.b.union_account_id, 'agent');
    const a = await f.addSlot(f.a.union_account_id, 'agent');
    expect(b.pid).not.toBe(a.pid);
    expect(await f.active('agent')).toEqual([b, a]);
    snapshot(await register(f, 'agent'), f.uid, a.pid, 'agent');
  },
  60_000,
);

it.each(['absent', 'released'] as const)(
  '[AC-B1-06zt#31] 淘宝 %s 时按最早自购位的账号 B 登记 Agent 位，即使 A 先登记且 Agent 位先启用',
  async (status) => {
    const f = await setup(env, 'taobao', status);
    await activateAAfterB(f);
    const a = await f.addSlot(f.a.union_account_id, 'agent');
    const b = await f.addSlot(f.b.union_account_id, 'agent');
    expect(a.pid).not.toBe(b.pid);
    expect(await f.active('agent')).toEqual([a, b]);
    snapshot(await register(f, 'agent'), f.uid, b.pid, 'agent');
  },
  60_000,
);

it.each(boundPlatforms)(
  '[AC-B1-06zt#3] %s 绑定账号 B 无生效自购位时卡片照常登记，推广位留空',
  async (platform) => {
    const f = await setup(env, platform);
    await f.db
      .updateTable('union_pids')
      .set({ status: 'retired' })
      .where('id', '=', f.b.id)
      .execute();
    expect(await f.active('self_buy')).toEqual([f.a]);
    snapshot((await source(f)).link, f.uid, null);
  },
  60_000,
);

it('[AC-B1-06zt#26] 淘宝未绑定且无生效自购位，按最早登记账号 A 登记 Agent 位', async () => {
  const f = await setup(env, 'taobao', 'absent');
  const b = await f.addSlot(f.b.union_account_id, 'agent');
  const a = await f.addSlot(f.a.union_account_id, 'agent');
  await f.db
    .updateTable('union_pids')
    .set({ status: 'retired' })
    .where('id', 'in', [f.a.id, f.b.id])
    .execute();
  expect(await f.active('self_buy')).toEqual([]);
  expect(await f.active('agent')).toEqual([b, a]);
  expect(b.pid).not.toBe(a.pid);
  snapshot(await register(f, 'agent'), f.uid, a.pid, 'agent');
}, 60_000);

it.each(boundPlatforms.flatMap((platform) => routes.map((route) => ({ platform, route }))))(
  '[AC-B1-06zt#4] $platform $route 新登记与实际转链均用本人的 B 位',
  async ({ platform, route }) => {
    await registration(await setup(env, platform), route);
  },
  60_000,
);

it('[AC-B1-06zt#5] 淘宝分享者打开自己的分享链接时按 B 的自购位重新登记', async () => {
  await registration(await setup(env, 'taobao'), 'open', true);
}, 60_000);

const refusals = [
  { platform: 'taobao', status: 'pending_auth', code: 30101 },
  { platform: 'taobao', status: 'invalid', code: 30102 },
  { platform: 'taobao', status: 'blocked', code: 30153 },
  { platform: 'pdd', status: 'pending_auth', code: 30111 },
  { platform: 'pdd', status: 'blocked', code: 30153 },
] as const;

it.each(refusals.flatMap((entry) => routes.map((route) => ({ ...entry, route }))))(
  '[AC-B1-06zt#6] $platform $route 返回 $code 时保留按 B 位登记的本人链接',
  async ({ platform, route, status, code }) => {
    const f = await setup(env, platform, status);
    const { link } = await source(f, route === 'open');
    const before = await f.links();
    if (code === 30111) env.h.refusePddFiling();
    await run(f, route, link, async (send) => {
      await expectRefused(await send(), 422, code);
      const rows = added(before, await f.links());
      expect(rows).toHaveLength(1);
      snapshot(rows[0]!, f.uid, f.b.pid);
      expect(await f.logs(route)).toMatchObject([
        { result_code: code, link_id: rows[0]!.link_id, pid: f.b.pid },
      ]);
    });
  },
  60_000,
);

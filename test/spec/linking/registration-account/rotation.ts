import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect, vi } from 'vitest';
import { filings } from '../pdd-pid-filings/kit.ts';
import { within } from '../share-filing-and-connections/deadline.ts';
import { expectRefused } from '../shares/kit.ts';
import { setup, source, type Fixture } from './accounts.ts';
import { registered, run, type Route, type Send } from './requests.ts';
import type { Environment } from '../share-filing-and-connections/app.ts';

interface Client {
  query(...args: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

const requireDb = createRequire(new URL('../../../../packages/db/package.json', import.meta.url));
const pg = requireDb('pg') as { Client: { prototype: Client } };

// 请求池只有一条连接。第一次取回目标位时，先由夹具的独立连接换位并提交，
// 再把原结果原样交还。只读一次也能走完，不等第二次读取。
async function duringRead(f: Fixture, send: Send, key: string) {
  const target = pg.Client.prototype;
  const read = target.query;
  let started = false;
  let committed: string | undefined;
  async function observe(this: Client, ...args: unknown[]) {
    const result = await read.apply(this, args);
    const found = result.rows.some((row) => row['pid'] === f.a.pid && row['status'] === 'active');
    if (!started && found) {
      started = true;
      committed = await within(f.replace());
    }
    return result;
  }
  const observer = vi.spyOn(target, 'query').mockImplementation(observe);
  try {
    const response = await send({ key });
    expect(committed).toEqual(expect.any(String));
    expect((await f.active('self_buy')).map((row) => row.pid)).toEqual([committed]);
    return { response, next: committed! };
  } finally {
    observer.mockRestore();
  }
}

export async function rotation(env: Environment, platform: Fixture['platform'], route: Route) {
  const f = await setup(env, platform, 'active', true);
  const { link } = await source(f, route === 'open');
  const before = await f.links();
  const tenant = { db: f.db, appId: f.appId, accountId: f.a.union_account_id };
  const key = randomUUID();
  async function checkFiling(pid: string) {
    if (platform !== 'pdd') return;
    expect(await filings(tenant)).toContainEqual(
      expect.objectContaining({ user_id: f.uid, union_account_id: tenant.accountId, pid }),
    );
  }
  await run(f, route, link, async (send) => {
    const { response, next } = await duringRead(f, send, key);
    if (response.statusCode === 200) {
      const pid = await registered(f, route, response, before, [f.a.pid, next]);
      await checkFiling(pid);
      expect(await f.logs(route)).toMatchObject([{ result_code: 0, pid }]);
    } else {
      await expectRefused(response, 503, 50303);
      expect(await f.links()).toEqual(before);
      expect(await filings(tenant)).toEqual([]);
      expect(await f.logs(route)).toMatchObject([{ result_code: 50303, pid: f.a.pid }]);
      await registered(f, route, await send({ key }), before, [next]);
      await checkFiling(next);
    }

    // 新键请求使用另一种安装状态，保证可以直接观察这次转链发出的位。
    const previous = await f.links();
    const fresh = await send({ installed: 'true' });
    await registered(f, route, fresh, previous, [next]);
    await checkFiling(next);
    expect((await f.logs(route)).at(-1)).toMatchObject({ result_code: 0, pid: next });
  });
}

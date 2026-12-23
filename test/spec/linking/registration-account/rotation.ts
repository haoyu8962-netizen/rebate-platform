import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { sql } from 'kysely';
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

// 第一次读到目标行时，等夹具的独立连接提交后再原样交还结果。只读一次也应能完成。
async function onFirstRead(
  send: Send,
  key: string,
  matches: (row: Record<string, unknown>, statement: unknown, params: unknown) => boolean,
  change: () => Promise<void>,
) {
  const target = pg.Client.prototype;
  const read = target.query;
  let started = false;
  async function observe(this: Client, ...args: unknown[]) {
    const result = await read.apply(this, args);
    if (!started && result.rows.some((row) => matches(row, args[0], args[1]))) {
      started = true;
      await within(change());
    }
    return result;
  }
  const observer = vi.spyOn(target, 'query').mockImplementation(observe);
  try {
    return await send({ key });
  } finally {
    observer.mockRestore();
  }
}

async function duringRead(f: Fixture, send: Send, key: string) {
  let committed: string | undefined;
  const response = await onFirstRead(
    send,
    key,
    (row) => row['pid'] === f.a.pid && row['status'] === 'active',
    async () => {
      committed = await f.replace();
    },
  );
  expect(committed).toEqual(expect.any(String));
  expect((await f.active('self_buy')).map((row) => row.pid)).toEqual([committed]);
  return { response, next: committed! };
}

export async function rebindDuringRead(f: Fixture, send: Send, key: string) {
  const response = await onFirstRead(
    send,
    key,
    (row, statement, params) =>
      typeof statement === 'string' &&
      /\bunion_bindings\b/i.test(statement) &&
      Array.isArray(params) &&
      params.includes(f.uid) &&
      Object.values(row).includes(f.b.union_account_id),
    async () => {
      await f.db.transaction().execute(async (trx) => {
        // 换绑只锁目标绑定行，遇到占用立即失败，其他锁也有时限。
        await sql`SET LOCAL lock_timeout = '1s'`.execute(trx);
        const binding = await trx
          .selectFrom('union_bindings')
          .select('id')
          .where('app_id', '=', f.appId)
          .where('platform', '=', f.platform)
          .where('user_id', '=', f.uid)
          .where('union_account_id', '=', f.b.union_account_id)
          .where('status', '=', 'active')
          .forUpdate()
          .noWait()
          .executeTakeFirstOrThrow();
        await trx
          .updateTable('union_bindings')
          .set((eb) => ({
            union_account_id: f.a.union_account_id,
            row_version: eb('row_version', '+', 1),
            updated_at: f.clock.now(),
          }))
          .where('id', '=', binding.id)
          .execute();
      });
    },
  );
  expect(await f.bindings()).toEqual([
    { status: 'active', union_account_id: f.a.union_account_id },
  ]);
  return response;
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

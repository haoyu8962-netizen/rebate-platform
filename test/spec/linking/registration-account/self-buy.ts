import { expect } from 'vitest';
import type { Fixture } from './accounts.ts';

export async function activateAAfterB(f: Fixture) {
  const next = await f.replace();
  expect(next).not.toBe(f.b.pid);
  expect(await f.active('self_buy')).toMatchObject([
    { union_account_id: f.b.union_account_id, pid: f.b.pid },
    { union_account_id: f.a.union_account_id, pid: next },
  ]);
  const accounts = await f.db
    .selectFrom('union_accounts')
    .select('id')
    .where('app_id', '=', f.appId)
    .where('platform', '=', f.platform)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  expect(accounts.map((row) => row.id)).toEqual([f.a.union_account_id, f.b.union_account_id]);
}

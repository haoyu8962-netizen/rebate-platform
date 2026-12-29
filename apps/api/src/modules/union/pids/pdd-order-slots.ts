// B1-38c（BR-ATTR-02：pending / active / retired 都计入白名单）：按 appId 读 union_pids 中 platform = pdd
// 的全部推广位，返回 pid 原文列表。不缓存、不写；读失败原样抛出。
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';

/** Every pdd PID registered for `appId` in union_pids, whatever its status or scene. */
export async function readPddOrderSlots(db: Kysely<DB>, appId: string): Promise<readonly string[]> {
  const rows = await db
    .withSchema('app')
    .selectFrom('union_pids')
    .select('pid')
    .where('app_id', '=', appId)
    .where('platform', '=', 'pdd')
    .execute();
  return rows.map((row) => row.pid);
}

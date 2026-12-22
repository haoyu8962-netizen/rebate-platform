import { createRequire } from 'node:module';
import { createDb } from '@couli/db';
import { sql, type PostgresPool } from 'kysely';
import { expect } from 'vitest';
import { rendezvous } from '../pdd-pid-filings/kit.ts';
import { within } from './deadline.ts';

export type Route = 'open' | 'convert' | 'share' | 'shop';

interface Pool extends PostgresPool {
  readonly totalCount: number;
  readonly idleCount: number;
  readonly waitingCount: number;
}
const requireDb = createRequire(new URL('../../../../packages/db/package.json', import.meta.url));
const pg = requireDb('pg') as { Pool: new (options: object) => Pool };

// 同步点设在各请求的事务内。进店先登记普通幂等键，再在签发 state 的事务中登记同一键。
function transactionGate(route: Route, parties: number) {
  const meet = rendezvous(parties, 2000);
  const seen = new Set<unknown>();
  return async (statement: string, rows: Record<string, unknown>[]) => {
    if (parties < 2 || !/^insert into /i.test(statement)) return;
    if (route === 'share') {
      if (statement.includes('"links"')) await meet();
    } else if (statement.includes('"idempotency_keys"')) {
      const key = rows[0]?.['key'];
      if (route !== 'shop' || seen.has(key)) await meet();
      seen.add(key);
    }
  };
}

export function requestPool(url: string, max: number, count: number, route: Route) {
  const gate = transactionGate(route, Math.min(count, max));
  let pool: Pool;
  const db = createDb({
    connectionString: url,
    max,
    poolFactory(config) {
      pool = new pg.Pool({ ...config, connectionTimeoutMillis: 5500, statement_timeout: 8000 });
      return {
        options: pool.options,
        end: () => pool.end(),
        async connect() {
          const client = await pool.connect();
          return {
            release: () => client.release(),
            async query(statement: string, parameters: readonly unknown[]) {
              const result = await client.query<Record<string, unknown>>(statement, parameters);
              await gate(statement, result.rows);
              return result;
            },
          };
        },
      } as unknown as PostgresPool;
    },
  });
  async function available() {
    expect(pool.waitingCount).toBe(0);
    expect(pool.idleCount).toBe(pool.totalCount);
    const result = await within(sql<{ ok: number }>`select 1 as ok`.execute(db));
    expect(result.rows).toEqual([{ ok: 1 }]);
  }
  return { db, available };
}

// 独立时限先判定业务应答。清理阶段等本批请求全部退出，再关闭应用与池。
export async function batch<T>(requests: Promise<T>[]) {
  try {
    return await within(Promise.all(requests), 5000);
  } finally {
    await Promise.allSettled(requests);
  }
}

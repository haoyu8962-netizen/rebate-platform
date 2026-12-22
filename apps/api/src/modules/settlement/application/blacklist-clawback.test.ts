// B2-04zzl 源码旁单元测试（不连库）：差错单 ref_id 的拼写与解析、扣回总额的净额口径；
// B2-04zzu：入口开关在确认事务上读，位置在差错单与订单之后、订单键锁之前。
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
  type QueryResult,
  type Transaction,
} from 'kysely';
import { expect, it } from 'vitest';
import type { OrderNets } from '../../ledger/index.ts';
import { FixedClock, type HandlerResult } from '../../platform/index.ts';
import {
  blacklistRefIdOf,
  clawedBackFenOf,
  confirmBlacklistClawback,
  parseBlacklistRef,
  type BlacklistClawbackDeps,
} from './blacklist-clawback.ts';

function nets(rows: readonly (readonly [string, 'self' | 'direct', bigint])[]): OrderNets {
  return {
    beneficiaries: rows.map(([beneficiary_user_id, role, net_fen]) => ({
      beneficiary_user_id,
      role,
      net_fen,
    })),
    platform_net_fen: 0n,
    union_receivable_net_fen: 0n,
  };
}

it('[AC-B2-04zzl#U1] ref_id 的维度按字典序、英文逗号连接并去重，与事件里的顺序无关', () => {
  expect(blacklistRefIdOf('taobao:5550004', ['order_no_suffix', 'channel', 'channel'])).toBe(
    'taobao:5550004#BLACKLIST#channel,order_no_suffix',
  );
  expect(blacklistRefIdOf('taobao:5550004', ['channel'])).toBe('taobao:5550004#BLACKLIST#channel');
});

it('[AC-B2-04zzl#U2] parseBlacklistRef 只认 ref_type order 与 `平台:子订单号#BLACKLIST#…`，其余都是 null', () => {
  expect(parseBlacklistRef('order', 'taobao:5550004#BLACKLIST#channel')).toEqual({
    platform: 'taobao',
    subOrderId: '5550004',
  });
  for (const [refType, refId] of [
    ['bill', 'taobao:5550004#BLACKLIST#channel'],
    ['order', null],
    ['order', 'taobao:5550004'],
    ['order', '#BLACKLIST#channel'],
    ['order', 'taobao#BLACKLIST#channel'],
    ['order', ':5550004#BLACKLIST#channel'],
    ['order', 'taobao:#BLACKLIST#channel'],
    ['order', 'taobao:1:2#BLACKLIST#channel'],
  ] as const) {
    expect(parseBlacklistRef(refType, refId), `${refType} ${String(refId)}`).toBeNull();
  }
});

it('[AC-B2-04zzl#U3] 扣回总额是各受益人净额的下降之和：净额为 0 或未下降的不计，平台净额不计', () => {
  const before = {
    ...nets([
      ['u1', 'self', 425n],
      ['u2', 'direct', 85n],
      ['u3', 'direct', 0n],
    ]),
    platform_net_fen: 448n,
  };
  const after = nets([
    ['u1', 'self', 0n],
    ['u2', 'direct', 0n],
    ['u3', 'direct', 0n],
  ]);
  expect(clawedBackFenOf(before, after)).toBe(510n);
  expect(clawedBackFenOf(before, before)).toBe(0n);
});

/** 一次确认：开关取 value；取到订单键锁即以 LOCKED 中止（锁之后的路径由规则测试覆盖）。 */
async function confirmOnce(value: unknown, type = 'blacklist_after_credit') {
  const steps: string[] = [];
  const id = '019a0000-0000-7000-8000-0000000000e1';
  class ScriptedDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery<R>({ sql }: { sql: string }): Promise<QueryResult<R>> {
          if (sql.includes('"recon_diffs"')) {
            steps.push('diff');
            const ref = { ref_type: 'order', ref_id: 'taobao:5550004#BLACKLIST#channel' };
            return Promise.resolve({ rows: [{ id, type, status: 'open', ...ref } as R] });
          }
          if (sql.includes('from "app"."orders"')) {
            steps.push('order');
            return Promise.resolve({ rows: [{ order_id: 'o-1', attr_at: new Date(0) } as R] });
          }
          return Promise.reject(
            new Error(sql.includes('advisory') ? 'LOCKED' : `unscripted: ${sql}`),
          );
        },
        streamQuery() {
          throw new Error('not used');
        },
      });
    }
  }
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new ScriptedDriver(),
      createIntrospector: (inner) => new PostgresIntrospector(inner),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  let opened: Transaction<DB> | undefined;
  let answer: HandlerResult | undefined;
  const deps = {
    clock: new FixedClock('2032-07-24T10:00:00+08:00'),
    logger: { info: () => undefined, warn: () => undefined },
    idempotency: {
      executeInTransaction: (
        _request: unknown,
        handler: (trx: Transaction<DB>) => Promise<HandlerResult>,
      ) =>
        db.transaction().execute(async (trx) => {
          opened = trx;
          answer = await handler(trx);
        }),
    },
    auditOn: () => {
      throw new Error('not reached');
    },
    clawback: { apply: () => Promise.reject(new Error('not reached')) },
    configOn: (trx: Transaction<DB>) => ({
      get: (_app: string, key: string) => {
        steps.push(`${trx === opened ? 'transaction' : 'other'}:${key}`);
        return Promise.resolve(value);
      },
    }),
  } as unknown as BlacklistClawbackDeps;
  const error = await confirmBlacklistClawback(
    deps,
    { appId: 'unit-app', adminId: 'unit-admin', ip: null },
    id,
    { body: {}, key: 'unit-key', traceId: 'unit-trace' },
  ).then(
    () => null,
    (reason: unknown) => (reason as Error).message,
  );
  return { steps, error, body: answer === undefined ? undefined : JSON.stringify(answer) };
}

const SWITCH_READ = 'transaction:order.blacklist_clawback.enabled';

it('[AC-B2-04zzu-U#19] 确认的入口开关在确认事务上读一次，在差错单与订单之后、订单键锁之前；只有 true 才继续', async () => {
  const on = await confirmOnce(true);
  expect(on.steps).toEqual(['diff', 'order', SWITCH_READ]);
  expect(on.error).toBe('LOCKED');
  for (const value of [false, undefined, null, 'true']) {
    const off = await confirmOnce(value);
    expect(off.steps).toEqual(['diff', 'order', SWITCH_READ]);
    expect(off.error).toBeNull();
    expect(off.body).toContain('blacklist_clawback_disabled');
  }
});

it('[AC-B2-04zzu-U#20] 差错单类型不符先于开关拒绝：不读开关', async () => {
  const other = await confirmOnce(true, 'settle_missing');
  expect(other.steps).toEqual(['diff']);
  expect(other.body).toContain('blacklist_clawback_not_supported');
});

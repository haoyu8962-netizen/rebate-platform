// B2-19a 源码旁单元测试：日跑从旧归档重映射来的 DTO（ctx.archived）在锁内重核；内容没变的同步报文改归档号。
// 不连库：脚本化驱动按语句回行，对 orders 的 UPDATE 照 SQL 的条件改内存里的那一行。
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
  type QueryResult,
} from 'kysely';
import { expect, it, vi } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import type { UnionOrder } from '../../union/index.ts';
import { orderContentHash } from '../domain/content-hash.ts';
import { createOrderPipeline } from './pipeline-port.ts';
import type { OrderPipelineContext, OrderPipelineDeps } from './pipeline-types.ts';

const NOW = '2026-11-21T02:00:00.000Z';
const at = (iso: string) => new FixedClock(iso).now();
const key = { order_id: 'unit-order-id', app_id: 'unit-app', attr_at: at(NOW) };
const stored = {
  ...key,
  platform: 'jd',
  sub_order_id: '9001',
  platform_status: 'RECEIVED',
  raw_payload_id: 7n,
  content_hash: 'old',
  platform_modified_at: null,
};

interface Refused {
  readonly reason: string;
  readonly raw_payload_id: bigint | null;
}

interface Rows {
  readonly key?: readonly unknown[];
  readonly order?: Omit<typeof stored, 'raw_payload_id'> & { raw_payload_id: bigint | null };
  /** 该单一条 open 的待处理。 */
  readonly refused?: Refused;
}

function scriptedDb(rows: Rows) {
  const sqls: string[] = [];
  const orderWrites: { sql: string; parameters: readonly unknown[] }[] = [];
  let row = rows.order ?? stored;
  /** 锁内重核的查询：按 SQL 里写了的原因与比较求值（少写一条就少认一种）。 */
  const matches = (sql: string, parameters: readonly unknown[], refused: Refused): boolean => {
    const id = parameters.find((value) => typeof value === 'bigint');
    if (!parameters.includes(refused.reason)) return false;
    if (refused.reason === 'ORDER_ROW_INVALID') return true;
    const unknown = sql.includes('"raw_payload_id" is null') && refused.raw_payload_id === null;
    const refusedId = refused.raw_payload_id;
    const newer =
      id !== undefined &&
      refusedId !== null &&
      ((sql.includes('"raw_payload_id" > ') && refusedId > id) ||
        (sql.includes('"raw_payload_id" >= ') && refusedId >= id));
    return unknown || newer;
  };
  const answer = (sql: string, parameters: readonly unknown[]): readonly unknown[] => {
    if (sql.includes('"app"."order_keys"')) return rows.key ?? [key];
    if (sql.startsWith('select "id" from "app"."order_sync_pending"')) {
      // 锁内重核的查询带两种原因（or）；解决 ORDER_ROW_INVALID 前的查询只有一种，这里恒有一条 open。
      if (!sql.includes(' or ')) return [{ id: 1n }];
      return rows.refused !== undefined && matches(sql, parameters, rows.refused)
        ? [{ id: 1n }]
        : [];
    }
    if (sql.startsWith('update "app"."orders"')) {
      orderWrites.push({ sql, parameters });
      row = { ...row, raw_payload_id: parameters[0] as bigint | null };
      return [];
    }
    return sql.startsWith('select') && sql.includes('"app"."orders"') ? [row] : [];
  };
  class ScriptedDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery<R>(compiled: {
          sql: string;
          parameters: readonly unknown[];
        }): Promise<QueryResult<R>> {
          sqls.push(compiled.sql);
          return Promise.resolve({ rows: answer(compiled.sql, compiled.parameters) as R[] });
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
      createIntrospector: (handle) => new PostgresIntrospector(handle),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  return { db, sqls, orderWrites, row: () => row };
}

const order: UnionOrder = {
  platform: 'jd',
  order_id: '8001',
  sub_order_id: '9001',
  raw_status: '17',
  paid_fen: 4410n,
  commission_fen: 789n,
  est_commission_fen: 789n,
  settle_commission_fen: 789n,
  settled_at: at('2026-11-19T16:00:00.000Z'),
  raw_payload_id: '7',
};

async function process(
  rows: Rows,
  archived: boolean,
  incoming: UnionOrder = order,
  scripted = scriptedDb(rows),
) {
  const { db, sqls, orderWrites } = scripted;
  const apply = vi.fn<NonNullable<OrderPipelineDeps['updateStep']>['apply']>(() =>
    Promise.resolve({ kind: 'updated', order_id: key.order_id }),
  );
  const find = vi.fn(() => Promise.resolve([]));
  const ctx: OrderPipelineContext = {
    app_id: 'unit-app',
    platform: incoming.platform as OrderPipelineContext['platform'],
    union_account_id: 'unit-account',
    query_kind: 'increment',
    scene: '-',
    window_start: NOW,
    window_end: NOW,
    requestId: 'unit-request',
    ...(archived ? { archived: { raw_payload_id: '7' } } : {}),
  };
  const pipeline = createOrderPipeline({
    db,
    clock: new FixedClock(NOW),
    statusMaps: () => ({ platform: 'jd', entries: new Map() }),
    pids: { find },
    accounts: { syncStartAt: () => Promise.resolve(null) },
    users: { findByAttrCode: () => Promise.resolve(null) },
    bindings: { findByRelation: () => Promise.resolve([]) },
    rebate: { onImported: () => Promise.resolve() },
    updateStep: { apply },
  });
  const result = await pipeline.process(incoming, ctx);
  const writes = sqls.filter((sql) => !sql.startsWith('select'));
  return { result, apply, find, writes, orderWrites };
}

it('[AC-B2-19a-UNIT#9] 归档仍是这张单最后的报文 → 走更新步，但不解决 ORDER_ROW_INVALID（不是新的好行）', async () => {
  const archived = await process({}, true);
  expect(archived.result).toMatchObject({ kind: 'updated' });
  expect(archived.apply).toHaveBeenCalledTimes(1);
  expect(archived.writes).toEqual([]);
  // 对照：同一 DTO 作为同步报文会去解决。
  const synced = await process({}, false);
  expect(synced.writes).toHaveLength(1);
  expect(synced.writes[0]).toContain('order_sync_pending');
});

// 错实现：只在列候选时核对、锁内不重核：旧归档把新报文的金额或失效盖回去。
it.each<[string, Rows]>([
  ['已有新报文', { order: { ...stored, raw_payload_id: 8n } }],
  ['报文没有归档', { order: { ...stored, raw_payload_id: null } }],
  ['已失效', { order: { ...stored, platform_status: 'INVALID' } }],
  ['已结算', { order: { ...stored, platform_status: 'SETTLED' } }],
  ['之后有被拒收的报文', { refused: { reason: 'ILLEGAL_TRANSITION', raw_payload_id: 8n } }],
])('[AC-B2-19a-UNIT#10] 锁内重核不过（%s）→ stale，不走更新步、不写库', async (_name, rows) => {
  const { result, apply, writes } = await process(rows, true);
  expect(result).toEqual({ kind: 'stale', order_id: key.order_id });
  expect(apply).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
});

it('[AC-B2-19a-UNIT#11] 没有订单键：旧归档不建新单', async () => {
  const { result, find, writes } = await process({ key: [] }, true);
  expect(result).toEqual({ kind: 'stale' });
  expect(find).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
});

const REASONS = ['ILLEGAL_TRANSITION', 'UNMAPPED_STATUS'] as const;

// 错实现：只认 ILLEGAL_TRANSITION → UNMAPPED_STATUS 的 8 与「没有归档号」红；不认空号 → 两条「没有归档号」红；比较用 >= →
// 两条「同号」红；只看有没有 open → 6、7 各例红；拿处理时刻比收包时刻 → #25 红（先后只看归档号）。
it.each(
  REASONS.flatMap((reason): [string, string, bigint | null, 'stale' | 'updated'][] => [
    [reason, '归档之后被拒（8）：不处理', 8n, 'stale'],
    [reason, '没有归档号：不处理', null, 'stale'],
    [reason, '同号（同一页里先后两行）：照常处理', 7n, 'updated'],
    [reason, '归档之前被拒（6），处理得再晚也照常处理', 6n, 'updated'],
  ]),
)('[AC-B2-19a-UNIT#24] 旧归档遇到 open 的 %s——%s', async (reason, _name, raw_payload_id, kind) => {
  const { result, apply, writes } = await process({ refused: { reason, raw_payload_id } }, true);
  expect(result).toMatchObject({ kind });
  expect(apply).toHaveBeenCalledTimes(kind === 'updated' ? 1 : 0);
  expect(writes).toEqual([]);
});

// 错实现：比较与别的原因并列（括号错位）：别的原因的旧待处理也会挡住补拉；仍比 detected_at。
it('[AC-B2-19a-UNIT#25] 重核的条件：ORDER_ROW_INVALID，或 ILLEGAL_TRANSITION / UNMAPPED_STATUS 且（归档号为空或更大）', async () => {
  const scripted = scriptedDb({});
  await process({}, true, order, scripted);
  const sql = scripted.sqls.find((text) => text.includes(' or '));
  expect(sql?.replaceAll(/\$\d+/g, '?')).toContain(
    'and ("reason" = ? or ("reason" in (?, ?) and ("raw_payload_id" is null or "raw_payload_id" > ?)))',
  );
  expect(sql).not.toContain('detected_at');
  const others = ['NO_RECEIVED_AT', 'UNFREEZE_SIGNAL', 'AMOUNT_PARSE_FAILED'];
  for (const reason of others) {
    const refused = { reason, raw_payload_id: null };
    expect((await process({ refused }, true)).result).toMatchObject({ kind: 'updated' });
  }
  const refused = { reason: 'ORDER_ROW_INVALID', raw_payload_id: 6n };
  expect((await process({ refused }, true)).result).toMatchObject({ kind: 'stale' });
});

/** 内容相同、只换了归档号的同步报文；未到 payMonth 所以结算字段都空。 */
const unsettled: UnionOrder = {
  ...order,
  settle_commission_fen: null,
  settled_at: null,
  raw_payload_id: '8',
};
const sameContent = { ...stored, content_hash: orderContentHash(unsettled) };

// 错实现：unchanged 不写 → 三例都红（归档号停在 7，补拉按旧 payMonth 结算；或一直为空补不上）；没归档就提前返回 → 「置空」红；
// 原来为空就提前返回 → 「补上」红；顺手改 row_version / updated_at、WHERE 不核旧号与状态 → 三例都红。
it.each<[string, string | null, bigint | null, bigint | null]>([
  ['新号更大：推进', '8', 7n, 8n],
  ['这次没有归档：置空', null, 7n, null],
  ['原来为空：补上', '8', null, 8n],
])(
  '[AC-B2-19a-UNIT#26] 京东 17、RECEIVED、内容没变（%s）：只写归档号，归档 7 随后不再处理',
  async (_name, incoming, before, after) => {
    const row = { ...sameContent, raw_payload_id: before };
    const scripted = scriptedDb({ order: row });
    const synced = await process({}, false, { ...unsettled, raw_payload_id: incoming }, scripted);
    expect(synced.result).toEqual({ kind: 'unchanged', order_id: key.order_id });
    expect(synced.apply).not.toHaveBeenCalled();
    expect(synced.orderWrites).toEqual([
      {
        sql:
          'update "app"."orders" set "raw_payload_id" = $1 where "order_id" = $2 and "attr_at" = $3' +
          ' and "app_id" = $4 and "platform_status" = $5 and "raw_payload_id" is not distinct from $6',
        parameters: [after, key.order_id, key.attr_at, key.app_id, 'RECEIVED', before],
      },
    ]);
    // 除归档号外整行不动；历史、结算记录都不写。
    expect(scripted.row()).toEqual({ ...row, raw_payload_id: after });
    expect(synced.writes.filter((sql) => !sql.includes('"order_sync_pending"'))).toHaveLength(1);
    const late = await process({}, true, order, scripted);
    expect(late.result).toEqual({ kind: 'stale', order_id: key.order_id });
    expect(late.apply).not.toHaveBeenCalled();
  },
);

// 置空之后同内容的报文又归档成功：指针补回，补拉可用。
it('[AC-B2-19a-UNIT#31] 归档失败置空 → 下一份有归档的同内容报文补上 → 补拉照常处理', async () => {
  const scripted = scriptedDb({ order: { ...sameContent, raw_payload_id: 6n } });
  await process({}, false, { ...unsettled, raw_payload_id: null }, scripted);
  expect(scripted.row().raw_payload_id).toBeNull();
  await process({}, false, { ...unsettled, raw_payload_id: '7' }, scripted);
  expect(scripted.row().raw_payload_id).toBe(7n);
  expect((await process({}, true, order, scripted)).result).toMatchObject({ kind: 'updated' });
});

type Stored = NonNullable<Rows['order']>;

const ELSEWHERE: readonly [string, Partial<UnionOrder>, Partial<Stored>][] = [
  ['拼多多', { platform: 'pdd' }, { platform: 'pdd' }],
  ['淘宝', { platform: 'taobao' }, { platform: 'taobao' }],
  ['京东 16', { raw_status: '16' }, {}],
  ['京东没有码', { raw_status: null }, {}],
  ['库内 PAID', {}, { platform_status: 'PAID' }],
  ['库内 SETTLED', {}, { platform_status: 'SETTLED' }],
  ['库内 INVALID', {}, { platform_status: 'INVALID' }],
];

// 错实现：不限平台 / 码 / 状态 → ELSEWHERE 各例红（新号、置空、补上三种都试）；不比新旧号（回退、同号也写）、两边都空也写、
// 补拉自己也写 → 后几例红。
it.each<[string, Partial<UnionOrder>, Partial<Stored>, boolean]>([
  ...ELSEWHERE.flatMap(
    ([name, report, row]): [string, Partial<UnionOrder>, Partial<Stored>, boolean][] => [
      [`${name}，新号`, report, row, false],
      [`${name}，报文没有归档`, { ...report, raw_payload_id: null }, row, false],
      [`${name}，订单没有归档号`, report, { ...row, raw_payload_id: null }, false],
    ],
  ),
  ['旧号', { raw_payload_id: '6' }, {}, false],
  ['位数更少的旧号', { raw_payload_id: '9' }, { raw_payload_id: 10n }, false],
  ['同号', { raw_payload_id: '7' }, {}, false],
  ['两边都没有归档号', { raw_payload_id: null }, { raw_payload_id: null }, false],
  ['补拉自己，新号', { raw_payload_id: '8' }, {}, true],
  ['补拉自己，没有归档', { raw_payload_id: null }, {}, true],
])(
  '[AC-B2-19a-UNIT#27] 内容没变而不该写（%s）：unchanged，orders 一列不写',
  async (_name, report, row, archived) => {
    const incoming: UnionOrder = { ...unsettled, ...report };
    const scripted = scriptedDb({
      order: { ...stored, ...row, content_hash: orderContentHash(incoming) },
    });
    const { result, apply, orderWrites } = await process({}, archived, incoming, scripted);
    expect(result).toEqual({ kind: 'unchanged', order_id: key.order_id });
    expect(apply).not.toHaveBeenCalled();
    expect(orderWrites).toEqual([]);
  },
);

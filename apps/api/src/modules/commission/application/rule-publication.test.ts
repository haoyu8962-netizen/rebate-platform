import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type Driver,
} from 'kysely';
import { afterEach, expect, it, vi } from 'vitest';
import { FixedClock, type AuditPort, type Clock } from '../../platform/index.ts';
import { sampleDigest } from '../domain/rule-trial.ts';
import {
  RulePublicationError,
  createDraft,
  createRulePublicationRunner,
  deleteDraft,
  fieldOfProblem,
  problemsOf,
  publish,
  revoke,
  runTrial,
  validateDraft,
  versionInEffect,
  type RulePublicationDependencies,
} from './rule-publication.ts';
import type { SnapshotBeneficiaries, SnapshotBeneficiaryResolver } from './snapshot.ts';

const PLATFORMS = ['taobao', 'jd', 'pdd'] as const;
const APP = 'unit-app';
const NOW = '2030-06-12T12:00:00+08:00';
const TRIAL_ID = '00000000-0000-4000-8000-0000000000c1';
const PAID_AT = new Date('2030-06-10T10:00:00+08:00');

const handles: Kysely<DB>[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((db) => db.destroy()));
});

type Responder = (query: CompiledQuery) => unknown[];
type TransactionSettings = Parameters<Driver['beginTransaction']>[1];

/**
 * A Kysely handle whose queries are answered by `respond`; every statement is logged, and the
 * settings every transaction began with when `begun` is given.
 */
async function fakeDb(respond: Responder, log: string[], begun: TransactionSettings[] = []) {
  const driver: Driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  driver.beginTransaction = async (_connection, settings) => {
    begun.push(settings);
  };
  connection.executeQuery = async <R>(query: CompiledQuery) => {
    log.push(query.sql);
    return { rows: respond(query) as R[] };
  };
  driver.acquireConnection = async () => connection;
  const db = new Kysely<DB>({
    dialect: {
      createDriver: () => driver,
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (handle) => new PostgresIntrospector(handle),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  handles.push(db);
  return db;
}

function versionRow(over: Record<string, unknown>) {
  return {
    app_id: APP,
    status: 'draft',
    effective_from: new Date('2030-06-13T12:00:00+08:00'),
    indirect_enabled: false,
    base_version_id: null,
    drafter_id: 'drafter',
    publisher_id: null,
    published_at: null,
    revoked_at: null,
    created_at: new Date('2030-06-12T11:00:00+08:00'),
    indirect_approver_id: null,
    indirect_approved_at: null,
    ...over,
  };
}

function rules(indirectBp: number) {
  return PLATFORMS.flatMap((platform) =>
    ['L1', 'L2', 'L3'].flatMap((level) =>
      ['self', 'share'].map((order_type) => ({
        platform,
        level,
        order_type,
        r_own_bp: 5000,
        r_direct_bp: 1000,
        r_indirect_bp: indirectBp,
      })),
    ),
  );
}

const base = versionRow({
  rule_version_id: 'base',
  status: 'published',
  effective_from: new Date('2030-06-01T00:00:00+08:00'),
  published_at: new Date('2030-05-31T00:00:00+08:00'),
});
const draft = versionRow({
  rule_version_id: 'draft',
  indirect_enabled: true,
  base_version_id: 'base',
});

const owner = { userId: 'C', level: 'L1', status: 'active', forfeitReason: null } as const;
const direct = { userId: 'B', level: 'L2', status: 'active', forfeitReason: null } as const;
const grand = { userId: 'A', level: 'L3', status: 'active', forfeitReason: null } as const;

/** A snapshot made under the indirect-off base: only C (self) and B (direct), N = 1000. */
const split = {
  app_id: APP,
  order_id: 'order-1',
  platform: 'taobao',
  rule_version_id: 'base',
  order_type: 'self',
  activity_type: null,
  rebate_mode: null,
  paid_at: PAID_AT,
  paid_at_source: 'platform',
  raw_n_fen: 1000n,
  subsidy_commission_fen: 0n,
  reserve_bp: 0,
  reserve_fen: 0n,
  tlj_deduct_fen: 0n,
  base_fen: 1000n,
  platform_retain_fen: 400n,
  beneficiaries: [
    {
      user_id: 'C',
      role: 'self',
      ratio_bp: 5000,
      level: 'L1',
      initial_status: 'active',
      forfeit_reason: null,
    },
    {
      user_id: 'B',
      role: 'direct',
      ratio_bp: 1000,
      level: 'L2',
      initial_status: 'active',
      forfeit_reason: null,
    },
  ],
  created_at: new Date(NOW),
};

/** Answers the statements of runTrial for the base / draft / one sample above. */
function trialResponder(): Responder {
  return (query) => {
    const sql = query.sql;
    const p = query.parameters;
    if (sql.includes('pg_advisory_xact_lock')) return [];
    if (sql.startsWith('insert into "app"."commission_rule_trials"')) {
      return [
        {
          trial_id: p[0],
          app_id: p[1],
          rule_version_id: p[2],
          base_version_id: p[3],
          sample_from: p[4],
          sample_to: p[5],
          sample_count: p[6],
          sample_hash: p[7],
          report: JSON.parse(String(p[8])),
          created_by: p[9],
          created_at: p[10],
        },
      ];
    }
    if (sql.includes('"commission_rules"')) return rules(p[1] === 'draft' ? 500 : 0);
    if (sql.includes('"commission_rule_reserves"')) {
      return PLATFORMS.map((platform) => ({ platform, reserve_bp: 0 }));
    }
    if (sql.includes('"commission_splits" as "s"')) return [split];
    if (sql.includes('"commission_split_amounts"')) return [];
    if (sql.includes('"commission_rule_versions"')) {
      if (sql.includes('"rule_version_id" = $2')) return [draft];
      return [base, draft];
    }
    throw new Error(`unexpected statement ${sql}`);
  };
}

function deps(resolver?: SnapshotBeneficiaryResolver, clock: Clock = new FixedClock(NOW)) {
  const append = vi.fn<AuditPort['append']>(async () => {});
  const d: RulePublicationDependencies = {
    clock,
    platforms: PLATFORMS,
    audit: { append },
    ...(resolver === undefined ? {} : { beneficiaries: resolver }),
  };
  return { deps: d, append };
}

function resolverOf(answer: () => Promise<SnapshotBeneficiaries>) {
  return { resolve: vi.fn<SnapshotBeneficiaryResolver['resolve']>(answer) };
}

const context = { appId: APP, actor: { adminUserId: 'trialist' }, draftId: 'draft' };

async function expectCode(promise: Promise<unknown>, code: string) {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(RulePublicationError);
  expect((error as RulePublicationError).code).toBe(code);
}

it('[AC-B2-03k-UNIT#7] 草稿开间推而快照无间推人：经解析器按 paid_at 补出间推人，草稿间推 50、留存 350', async () => {
  const log: string[] = [];
  const db = await fakeDb(trialResponder(), log);
  const resolver = resolverOf(async () => ({ owner, direct, indirect: grand, warnings: [] }));
  const { deps: d, append } = deps(resolver);
  const result = await db.transaction().execute((tx) => runTrial(tx, context, d));
  expect(resolver.resolve).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    appId: APP,
    ownerUserId: 'C',
    paidAt: PAID_AT,
  });
  const taobao = result.report.platforms.find((r) => r.platform === 'taobao');
  expect(taobao?.draft).toEqual({
    reserveBp: 0,
    reserveFen: 0,
    ownFen: 500,
    directFen: 100,
    indirectFen: 50,
    platformRetainFen: 350,
  });
  expect(taobao?.current).toEqual({
    reserveBp: 0,
    reserveFen: 0,
    ownFen: 500,
    directFen: 100,
    indirectFen: 0,
    platformRetainFen: 400,
  });
  expect(log.some((sql) => sql.startsWith('insert into "app"."commission_rule_trials"'))).toBe(
    true,
  );
  expect(append).toHaveBeenCalledOnce();
});

it('[AC-B2-03k-UNIT#8] 解析器答「paid_at 时直推人无上级」：间推为 0，份额留给平台', async () => {
  const db = await fakeDb(trialResponder(), []);
  const resolver = resolverOf(async () => ({ owner, direct, indirect: null, warnings: [] }));
  const result = await db.transaction().execute((tx) => runTrial(tx, context, deps(resolver).deps));
  const taobao = result.report.platforms.find((r) => r.platform === 'taobao');
  expect(taobao?.draft.indirectFen).toBe(0);
  expect(taobao?.draft.platformRetainFen).toBe(400);
});

const failing: { name: string; resolver: () => SnapshotBeneficiaryResolver | undefined }[] = [
  { name: '未注入解析器', resolver: () => undefined },
  {
    name: '解析器抛错',
    resolver: () => resolverOf(() => Promise.reject(new Error('relation log unavailable'))),
  },
  {
    name: '解析出的直推人与快照不一致',
    resolver: () =>
      resolverOf(async () => ({
        owner,
        direct: { ...direct, userId: 'X' },
        indirect: grand,
        warnings: [],
      })),
  },
  {
    name: '解析出的直推人等级与快照不一致',
    resolver: () =>
      resolverOf(async () => ({
        owner,
        direct: { ...direct, level: 'L3' },
        indirect: grand,
        warnings: [],
      })),
  },
  {
    name: '解析结果缺直推人',
    resolver: () =>
      resolverOf(async () => ({ owner, direct: null, indirect: grand, warnings: [] })),
  },
  {
    name: '解析出的本人与快照不一致',
    resolver: () =>
      resolverOf(async () => ({
        owner: { ...owner, userId: 'Z' },
        direct,
        indirect: grand,
        warnings: [],
      })),
  },
];

for (const [i, c] of failing.entries()) {
  it(`[AC-B2-03k-UNIT#9.${i + 1}] 间推人无法确定（${c.name}）→ TRIAL_FAILED，不写试算、不记审计`, async () => {
    const log: string[] = [];
    const db = await fakeDb(trialResponder(), log);
    const { deps: d, append } = deps(c.resolver());
    await expectCode(
      db.transaction().execute((tx) => runTrial(tx, context, d)),
      'TRIAL_FAILED',
    );
    expect(log.some((sql) => sql.startsWith('insert into'))).toBe(false);
    expect(append).not.toHaveBeenCalled();
  });
}

it('[AC-B2-03k-UNIT#10] 快照已有间推人或草稿与现行都关间推：不调用解析器', async () => {
  const withIndirect = {
    ...split,
    beneficiaries: [
      ...split.beneficiaries,
      {
        user_id: 'A',
        role: 'indirect',
        ratio_bp: 0,
        level: 'L3',
        initial_status: 'active',
        forfeit_reason: null,
      },
    ],
  };
  const respond = trialResponder();
  const db = await fakeDb(
    (q) => (q.sql.includes('"commission_splits" as "s"') ? [withIndirect] : respond(q)),
    [],
  );
  const resolver = resolverOf(async () => ({ owner, direct, indirect: grand, warnings: [] }));
  const result = await db.transaction().execute((tx) => runTrial(tx, context, deps(resolver).deps));
  expect(resolver.resolve).not.toHaveBeenCalled();
  expect(result.report.platforms.find((r) => r.platform === 'taobao')?.draft.indirectFen).toBe(50);
});

/** A clock that moves forward while the FOR UPDATE statement waits (another writer held the lock). */
function lockWaitingDb(respond: Responder, clock: FixedClock, waitMs: number, log: string[]) {
  return fakeDb((query) => {
    if (query.sql.endsWith('for update')) clock.advanceMs(waitMs);
    return respond(query);
  }, log);
}

it('[AC-B2-03k-UNIT#11] 撤销在取得版本行锁后读 Clock：锁等待期间到了 effective_from → 已生效不可撤销', async () => {
  const clock = new FixedClock('2030-06-13T11:59:00+08:00');
  const published = versionRow({
    rule_version_id: 'v2',
    status: 'published',
    effective_from: new Date('2030-06-13T12:00:00+08:00'),
    published_at: new Date('2030-06-12T12:00:00+08:00'),
  });
  const log: string[] = [];
  const db = await lockWaitingDb(
    (q) => (q.sql.includes('"commission_rule_versions"') ? [published] : []),
    clock,
    120_000,
    log,
  );
  const now = vi.spyOn(clock, 'now');
  const { deps: d, append } = deps(undefined, clock);
  await expectCode(
    db
      .transaction()
      .execute((tx) => revoke(tx, { appId: APP, actor: { adminUserId: 'r' }, versionId: 'v2' }, d)),
    'VERSION_ALREADY_EFFECTIVE',
  );
  expect(now).toHaveBeenCalled();
  expect(log.some((sql) => sql.startsWith('update'))).toBe(false);
  expect(append).not.toHaveBeenCalled();
});

it('[AC-B2-03k-UNIT#12] 发布在取得版本行锁后读 Clock：锁等待使试算超过 10 分钟 → TRIAL_EXPIRED', async () => {
  const clock = new FixedClock('2030-06-12T12:09:00+08:00');
  const first = versionRow({ rule_version_id: 'draft', indirect_enabled: true });
  const trial = {
    trial_id: TRIAL_ID,
    app_id: APP,
    rule_version_id: 'draft',
    base_version_id: null,
    sample_from: new Date('2030-06-05T12:00:00+08:00'),
    sample_to: new Date('2030-06-12T12:00:00+08:00'),
    sample_count: 0,
    sample_hash: 'unused',
    report: {},
    created_by: 'trialist',
    created_at: new Date('2030-06-12T12:00:00+08:00'),
  };
  const log: string[] = [];
  const db = await lockWaitingDb(
    (q) => {
      if (q.sql.includes('"commission_rule_trials"')) return [trial];
      if (q.sql.includes('"commission_rule_versions"')) return [first];
      return [];
    },
    clock,
    120_000,
    log,
  );
  const { deps: d, append } = deps(undefined, clock);
  await expectCode(
    db
      .transaction()
      .execute((tx) =>
        publish(
          tx,
          { appId: APP, actor: { adminUserId: 'p' }, draftId: 'draft', trialId: TRIAL_ID },
          d,
        ),
      ),
    'TRIAL_EXPIRED',
  );
  expect(log.findIndex((sql) => sql.endsWith('for update'))).toBeGreaterThanOrEqual(0);
  expect(log.some((sql) => sql.startsWith('update'))).toBe(false);
  expect(append).not.toHaveBeenCalled();
});

// ---- B2-03l: version_no, note, soft delete, validation audit, current column, content fields ----

const completeDraftInput = {
  appId: APP,
  actor: { adminUserId: 'drafter' },
  effectiveFrom: new Date('2030-06-13T12:00:00+08:00'),
  baseVersionId: null,
  indirectEnabled: false,
  rules: rules(0).map((r) => ({
    platform: r.platform,
    level: r.level as 'L1' | 'L2' | 'L3',
    order_type: r.order_type as 'self' | 'share',
    r_own_bp: BigInt(r.r_own_bp),
    r_direct_bp: BigInt(r.r_direct_bp),
    r_indirect_bp: BigInt(r.r_indirect_bp),
  })),
  reserves: PLATFORMS.map((platform) => ({ platform, reserve_bp: 0n })),
};

/** Answers createDraft: the lock, the app's greatest version_no and the inserts. */
function draftResponder(maxNo: number | null, inserted: unknown[][]): Responder {
  return (query) => {
    const { sql, parameters: p } = query;
    if (sql.includes('pg_advisory_xact_lock')) return [];
    if (sql.endsWith('for update')) return [];
    if (sql.includes('max("version_no")')) return [{ max_no: maxNo }];
    if (sql.startsWith('insert into "app"."commission_rule_versions"')) {
      inserted.push([...p]);
      return [
        versionRow({
          rule_version_id: p[0],
          version_no: p[7],
          note: p[8],
          deleted_at: null,
          created_at: p[9],
        }),
      ];
    }
    if (sql.startsWith('insert into')) return [];
    throw new Error(`unexpected statement ${sql}`);
  };
}

it('[AC-B2-03l-UNIT#1] 起草在 FOR UPDATE 锁内取本 App 历史最大版本号（不滤已删）加一，备注照存', async () => {
  const log: string[] = [];
  const inserted: unknown[][] = [];
  const db = await fakeDb(draftResponder(7, inserted), log);
  const { deps: d, append } = deps();
  const row = await db
    .transaction()
    .execute((tx) => createDraft(tx, { ...completeDraftInput, note: '京东自购上调' }, d));
  expect(row).toMatchObject({ version_no: 8, note: '京东自购上调' });
  const lock = log.findIndex((sql) => sql.endsWith('for update'));
  const max = log.findIndex((sql) => sql.includes('max("version_no")'));
  expect(lock).toBeGreaterThanOrEqual(0);
  expect(max).toBeGreaterThan(lock);
  // 已删草稿的号也算在内：取最大号的语句不带 deleted_at 条件。
  expect(log[max]).not.toContain('deleted_at');
  expect(inserted[0]?.slice(7, 9)).toEqual([8, '京东自购上调']);
  expect(append).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'commission.rule.draft',
      after: expect.objectContaining({ version_no: 8, note: '京东自购上调' }),
    }),
  );
});

it('[AC-B2-03l-UNIT#2] 本 App 尚无版本号时从 1 起；备注缺省存 null；超过 40 字拒绝且不写库', async () => {
  const inserted: unknown[][] = [];
  const db = await fakeDb(draftResponder(null, inserted), []);
  const row = await db
    .transaction()
    .execute((tx) => createDraft(tx, completeDraftInput, deps().deps));
  expect(row).toMatchObject({ version_no: 1, note: null });

  const log: string[] = [];
  const refused = await fakeDb(draftResponder(3, []), log);
  const { deps: d, append } = deps();
  await expectCode(
    refused
      .transaction()
      .execute((tx) => createDraft(tx, { ...completeDraftInput, note: '调'.repeat(41) }, d)),
    'NOTE_TOO_LONG',
  );
  expect(log.some((sql) => sql.startsWith('insert'))).toBe(false);
  expect(append).not.toHaveBeenCalled();
  // 四十个字（按字符计，不按字节）可以保存。
  const ok = await fakeDb(draftResponder(3, []), []);
  const forty = await ok
    .transaction()
    .execute((tx) =>
      createDraft(tx, { ...completeDraftInput, note: '调'.repeat(40) }, deps().deps),
    );
  expect(forty.version_no).toBe(4);
});

it('[AC-B2-03l-UNIT#3] 起草不可存内容带上所在字段：重复规则 → rules，未配置平台的预留 → reserves', async () => {
  const db = await fakeDb(draftResponder(1, []), []);
  const duplicate = [...completeDraftInput.rules, completeDraftInput.rules[0]!];
  const error = await db
    .transaction()
    .execute((tx) => createDraft(tx, { ...completeDraftInput, rules: duplicate }, deps().deps))
    .catch((e: unknown) => e);
  expect(error).toMatchObject({ code: 'DUPLICATE_RULE', fields: ['rules'] });
  const reserves = [...completeDraftInput.reserves, { platform: 'meituan', reserve_bp: 0n }];
  const unknown = await db
    .transaction()
    .execute((tx) => createDraft(tx, { ...completeDraftInput, reserves }, deps().deps))
    .catch((e: unknown) => e);
  expect(unknown).toMatchObject({ code: 'UNKNOWN_PLATFORM', fields: ['reserves'] });
});

it('[AC-B2-03l-UNIT#4] 问题所在字段：规则行、预留行、间推开关、生效时间各归其位', () => {
  const at = (code: string, extra: object = {}) =>
    fieldOfProblem({ code, detail: '', ...extra } as Parameters<typeof fieldOfProblem>[0]);
  expect(at('UNKNOWN_PLATFORM', { platform: 'x', level: 'L1', order_type: 'self' })).toBe('rules');
  expect(at('UNKNOWN_PLATFORM', { platform: 'x' })).toBe('reserves');
  expect(at('MISSING_RULE')).toBe('rules');
  expect(at('TOTAL_RATIO_EXCEEDED')).toBe('rules');
  expect(at('MISSING_RESERVE')).toBe('reserves');
  expect(at('RESERVE_OUT_OF_RANGE')).toBe('reserves');
  expect(at('INDIRECT_DISABLED')).toBe('indirect_enabled');
  expect(at('EFFECTIVE_BEFORE_PUBLISH')).toBe('effective_from');
  expect(at('EFFECTIVE_NOT_INCREASING')).toBe('effective_from');
});

/** Answers deleteDraft: the lock, the app's (not deleted) versions and the soft delete. */
function deleteResponder(rows: unknown[], log: unknown[][]): Responder {
  return (query) => {
    const { sql, parameters: p } = query;
    if (sql.includes('pg_advisory_xact_lock')) return [];
    if (sql.endsWith('for update')) return rows;
    if (sql.startsWith('update "app"."commission_rule_versions"')) {
      log.push([...p]);
      return [
        {
          ...(rows.find(
            (r) => (r as { rule_version_id: string }).rule_version_id === p[2],
          ) as object),
          deleted_at: p[0],
        },
      ];
    }
    if (sql.includes('"commission_rule_versions"')) return rows;
    throw new Error(`unexpected statement ${sql}`);
  };
}

it('[AC-B2-03l-UNIT#5] 删除只软删草稿：锁后只写 deleted_at（条件 draft 且未删），审计 draft_delete', async () => {
  const log: string[] = [];
  const updates: unknown[][] = [];
  const row = { ...draft, version_no: 2, note: null, deleted_at: null };
  const db = await fakeDb(deleteResponder([base, row], updates), log);
  const { deps: d, append } = deps();
  const result = await db
    .transaction()
    .execute((tx) =>
      deleteDraft(tx, { appId: APP, actor: { adminUserId: 'd' }, draftId: 'draft' }, d),
    );
  expect(result).toEqual({ ruleVersionId: 'draft', deletedAt: new Date(NOW) });
  const update = log.find((sql) => sql.startsWith('update'))!;
  expect(update).toContain('set "deleted_at" = $1');
  expect(update).toContain('"status" = $4');
  expect(update).toContain('"deleted_at" is null');
  expect(update).not.toContain('"status" = $1');
  expect(updates[0]).toEqual([new Date(NOW), APP, 'draft', 'draft']);
  expect(log.findIndex((sql) => sql.endsWith('for update'))).toBeLessThan(log.indexOf(update));
  // 读版本的语句排除已删行。
  expect(log.some((sql) => sql.includes('select *') && sql.includes('"deleted_at" is null'))).toBe(
    true,
  );
  expect(append).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      action: 'commission.rule.draft_delete',
      actor: 'd',
      target: 'draft',
      after: expect.objectContaining({ deleted_at: expect.stringMatching(/\+08:00$/) }),
    }),
  );
});

it('[AC-B2-03l-UNIT#6] 已发布或已撤销不能删 → ILLEGAL_TRANSITION；不存在（含已删） → VERSION_NOT_FOUND；均不写', async () => {
  for (const status of ['published', 'revoked']) {
    const log: string[] = [];
    const row = versionRow({
      rule_version_id: 'v',
      status,
      version_no: 2,
      note: null,
      deleted_at: null,
    });
    const db = await fakeDb(deleteResponder([row], []), log);
    const { deps: d, append } = deps();
    await expectCode(
      db
        .transaction()
        .execute((tx) =>
          deleteDraft(tx, { appId: APP, actor: { adminUserId: 'd' }, draftId: 'v' }, d),
        ),
      'ILLEGAL_TRANSITION',
    );
    expect(log.some((sql) => sql.startsWith('update'))).toBe(false);
    expect(append).not.toHaveBeenCalled();
  }
  const db = await fakeDb(deleteResponder([base], []), []);
  await expectCode(
    db
      .transaction()
      .execute((tx) =>
        deleteDraft(tx, { appId: APP, actor: { adminUserId: 'd' }, draftId: 'gone' }, deps().deps),
      ),
    'VERSION_NOT_FOUND',
  );
});

it('[AC-B2-03l-UNIT#7] 校验在 FOR SHARE 后读版本，写一条审计（target 草稿，after 含 valid 与问题），返回领域结果', async () => {
  const log: string[] = [];
  const respond = trialResponder();
  const db = await fakeDb(
    (q) => (q.sql.includes('"commission_rule_reserves"') ? [] : respond(q)),
    log,
  );
  const { deps: d, append } = deps();
  const result = await db.transaction().execute((tx) => validateDraft(tx, context, d));
  expect(result.ok).toBe(false);
  expect(log[0]).toBe('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))');
  expect(log[1]).toMatch(/for share$/);
  expect(append).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      action: 'commission.rule.validate',
      actor: 'trialist',
      target: 'draft',
      before: null,
      after: expect.objectContaining({
        valid: false,
        problems: expect.arrayContaining([{ code: 'missing_reserve', platform: 'pdd' }]),
      }),
    }),
  );
  expect(problemsOf({ ok: true })).toEqual([]);
});

it('[AC-B2-03l-UNIT#8] 生效版本：只看已发布未撤销且生效时刻 ≤ 当时（到秒）者中最晚的，草稿与撤销版不入选', () => {
  const at = new Date('2030-06-12T12:00:00.500+08:00');
  const later = versionRow({
    rule_version_id: 'later',
    status: 'published',
    effective_from: new Date('2030-06-12T12:00:00.900+08:00'),
  });
  const revoked = versionRow({
    rule_version_id: 'revoked',
    status: 'revoked',
    effective_from: new Date('2030-06-10T00:00:00+08:00'),
    revoked_at: new Date('2030-06-09T00:00:00+08:00'),
  });
  const pastDraft = versionRow({
    rule_version_id: 'old-draft',
    effective_from: new Date('2030-06-11T00:00:00+08:00'),
  });
  const future = versionRow({
    rule_version_id: 'future',
    status: 'published',
    effective_from: new Date('2030-06-13T00:00:00+08:00'),
  });
  type Rows = Parameters<typeof versionInEffect>[0];
  const rows = [base, revoked, pastDraft, future] as unknown as Rows;
  expect(versionInEffect(rows, at)?.rule_version_id).toBe('base');
  // 同一秒内毫秒未到也算已生效（BR-CALC-11 到秒比较）。
  expect(versionInEffect([...rows, later] as unknown as Rows, at)?.rule_version_id).toBe('later');
  expect(versionInEffect([pastDraft, future] as unknown as Rows, at)).toBeNull();
});

it('[AC-B2-03l-UNIT#9] 试算现行列取生效版而非草稿的基准；基准已不是最新已发布版 → BASE_VERSION_MISMATCH 且不写', async () => {
  const pending = versionRow({
    rule_version_id: 'pending',
    status: 'published',
    effective_from: new Date('2030-06-13T00:00:00+08:00'),
    published_at: new Date('2030-06-12T10:00:00+08:00'),
  });
  const next = versionRow({
    rule_version_id: 'draft',
    indirect_enabled: true,
    base_version_id: 'pending',
    effective_from: new Date('2030-06-14T00:00:00+08:00'),
  });
  const respond = trialResponder();
  const read: unknown[] = [];
  const db = await fakeDb((q) => {
    if (q.sql.includes('"commission_rules"')) read.push(q.parameters[1]);
    if (q.sql.includes('"commission_rule_versions"') && !q.sql.startsWith('insert')) {
      return [base, pending, next];
    }
    return respond(q);
  }, []);
  const resolver = resolverOf(async () => ({ owner, direct, indirect: grand, warnings: [] }));
  const result = await db.transaction().execute((tx) => runTrial(tx, context, deps(resolver).deps));
  // 现行列读的是生效中的 base，不是草稿的基准 pending（已发布未生效）。
  expect(read).toEqual(['draft', 'base']);
  expect(result.expiresAt).toEqual(new Date('2030-06-12T12:10:00+08:00'));

  const stale = { ...next, base_version_id: 'base' };
  const log: string[] = [];
  const staleDb = await fakeDb((q) => {
    if (q.sql.includes('"commission_rule_versions"') && !q.sql.startsWith('insert')) {
      return [base, pending, stale];
    }
    return respond(q);
  }, log);
  const { deps: d, append } = deps(resolver);
  await expectCode(
    staleDb.transaction().execute((tx) => runTrial(tx, context, d)),
    'BASE_VERSION_MISMATCH',
  );
  expect(log.some((sql) => sql.startsWith('insert'))).toBe(false);
  expect(append).not.toHaveBeenCalled();
});

// ---- B2-03l, money review r1: first-draft lock, read snapshots, trial moment, request text ----

function runnerOf(db: Kysely<DB>, clock: Clock) {
  const append = vi.fn<AuditPort['append']>(async () => {});
  const runner = createRulePublicationRunner({
    db,
    clock,
    auditOn: () => ({ append }),
    configValue: async () => [...PLATFORMS],
  });
  return { runner, append };
}

it('[AC-B2-03l-UNIT#14] 六个用例先取同一把按 App 的咨询锁（写独占、读共享），再锁全部版本行；起草锁后才取最大号', async () => {
  const actor = { adminUserId: 'a' };
  const row = { ...draft, version_no: 2, note: null, deleted_at: null };
  const onDraft = { appId: APP, actor, draftId: 'draft' };
  const published = { appId: APP, actor, versionId: 'base' };
  const d = deps().deps;
  const exclusive = {
    advisory: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
    rows: /^select "rule_version_id" from "app"\."commission_rule_versions" where "app_id" = \$1 order by "rule_version_id" for update$/,
  };
  const shared = {
    advisory: 'SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))',
    rows: /^select "rule_version_id" from "app"\."commission_rule_versions" where "app_id" = \$1 order by "rule_version_id" for share$/,
  };
  type Run = (tx: Parameters<typeof createDraft>[0]) => Promise<unknown>;
  const cases: { name: string; lock: typeof shared; respond: Responder; run: Run }[] = [
    {
      name: '起草',
      lock: exclusive,
      respond: draftResponder(null, []),
      run: (tx) => createDraft(tx, completeDraftInput, d),
    },
    {
      name: '发布',
      lock: exclusive,
      respond: (q) => (q.sql.includes('"commission_rule_trials"') ? [] : trialResponder()(q)),
      run: (tx) => expectCode(publish(tx, { ...onDraft, trialId: TRIAL_ID }, d), 'TRIAL_NOT_FOUND'),
    },
    {
      name: '撤销',
      lock: exclusive,
      respond: trialResponder(),
      run: (tx) => expectCode(revoke(tx, published, d), 'VERSION_ALREADY_EFFECTIVE'),
    },
    {
      name: '删除草稿',
      lock: exclusive,
      respond: deleteResponder([base, row], []),
      run: (tx) => deleteDraft(tx, onDraft, d),
    },
    {
      name: '校验',
      lock: shared,
      respond: trialResponder(),
      run: (tx) => validateDraft(tx, onDraft, d),
    },
    {
      name: '试算',
      lock: shared,
      respond: trialResponder(),
      run: (tx) => expectCode(runTrial(tx, onDraft, d), 'TRIAL_FAILED'),
    },
  ];
  for (const c of cases) {
    const log: string[] = [];
    const parameters: unknown[] = [];
    const db = await fakeDb((q) => {
      parameters.push(q.parameters);
      return c.respond(q);
    }, log);
    await db.transaction().execute(c.run);
    expect(log[0], c.name).toBe(c.lock.advisory);
    expect(log[1], c.name).toMatch(c.lock.rows);
    expect(parameters.slice(0, 2), c.name).toEqual([[`commission.rule_versions:${APP}`], [APP]]);
    // 只有这一把咨询锁，只取一次。
    expect(
      log.filter((sql) => sql.includes('pg_advisory')),
      c.name,
    ).toHaveLength(1);
    if (c.name === '起草') expect(log[2]).toContain('max("version_no")');
  }
});

it('[AC-B2-03l-UNIT#15] 列表与详情各在一个 repeatable read 只读事务里读完；写用例不改隔离级别', async () => {
  const begun: TransactionSettings[] = [];
  const log: string[] = [];
  const db = await fakeDb(
    (q) => {
      if (q.sql.includes('count(*)')) return [{ total: '1' }];
      if (q.sql.startsWith('update')) return [{ ...draft, deleted_at: new Date(NOW) }];
      if (q.sql.includes('"commission_rule_versions"')) return [base, draft];
      return [];
    },
    log,
    begun,
  );
  const { runner } = runnerOf(db, new FixedClock(NOW));
  const list = await runner.list({ appId: APP, status: null, page: 1, pageSize: 20 });
  expect(list.total).toBe(1);
  expect(list.items.map((item) => item.inEffect)).toEqual([true, false]);
  const detail = await runner.detail({ appId: APP, versionId: 'base' });
  expect(detail.inEffect).toBe(true);
  const reading = { isolationLevel: 'repeatable read', accessMode: 'read only' };
  expect(begun).toEqual([reading, reading]);
  // 只读事务里不能有加锁读。
  expect(log.some((sql) => / for (share|update)$/.test(sql))).toBe(false);

  await runner.remove({ appId: APP, actor: { adminUserId: 'd' }, draftId: 'draft' });
  expect(begun).toHaveLength(3);
  expect(begun[2]?.isolationLevel).toBeUndefined();
  expect(begun[2]?.accessMode).toBeUndefined();
});

/** Versions where the wait for the lock crosses two effective times: 12:00:01 and 12:00:02. */
const soon = versionRow({
  rule_version_id: 'soon',
  status: 'published',
  effective_from: new Date('2030-06-12T12:00:01+08:00'),
  published_at: new Date('2030-06-12T10:00:00+08:00'),
});
const onSoon = versionRow({
  rule_version_id: 'draft',
  base_version_id: 'soon',
  indirect_enabled: true,
  effective_from: new Date('2030-06-12T12:00:02+08:00'),
});

/** The trial's statements; waiting for FOR SHARE takes four seconds. */
function waitingTrial(clock: FixedClock) {
  const respond = trialResponder();
  const windows: unknown[][] = [];
  const contents: unknown[] = [];
  const responder: Responder = (q) => {
    if (q.sql.endsWith('for share')) clock.advanceMs(4_000);
    if (q.sql.includes('"commission_splits" as "s"')) windows.push(q.parameters.slice(1, 3));
    if (q.sql.includes('"commission_rules"')) contents.push(q.parameters[1]);
    if (q.sql.includes('"commission_rule_versions"')) return [base, soon, onSoon];
    return respond(q);
  };
  return { responder, windows, contents };
}

it('[AC-B2-03l-UNIT#16] 试算以请求时刻为准：开事务后、等锁期间时钟前进，窗口、现行列、校验与有效期都不动', async () => {
  const requested = new Date(NOW);
  const from = new Date('2030-06-05T12:00:00+08:00');
  const resolver = resolverOf(async () => ({ owner, direct, indirect: grand, warnings: [] }));
  const expires = new Date('2030-06-12T12:10:00+08:00');

  // 直接调用而没带时刻：取锁之前读 Clock。
  const clock = new FixedClock(NOW);
  const own = waitingTrial(clock);
  const unrouted = await fakeDb(own.responder, []);
  const result = await unrouted
    .transaction()
    .execute((tx) => runTrial(tx, context, deps(resolver, clock).deps));
  expect(clock.now()).toEqual(new Date('2030-06-12T12:00:04+08:00'));
  expect(result).toMatchObject({ sampleFrom: from, sampleTo: requested, expiresAt: expires });
  expect(own.windows).toEqual([[from, requested]]);
  // 12:00:01 生效的版本在请求时刻还没生效：现行列仍是 base；草稿 12:00:02 生效也不算早于发布。
  expect(own.contents).toEqual(['draft', 'base']);

  // 经 runner：开事务之前就取定，事务里读配置再花三秒也不影响。
  const routed = new FixedClock(NOW);
  const viaRunner = waitingTrial(routed);
  const db = await fakeDb(viaRunner.responder, []);
  const runner = createRulePublicationRunner({
    db,
    clock: routed,
    auditOn: () => ({ append: async () => {} }),
    configValue: async () => {
      routed.advanceMs(3_000);
      return [...PLATFORMS];
    },
    beneficiaries: () => resolver,
  });
  const trial = await runner.trial(context);
  expect(routed.now()).toEqual(new Date('2030-06-12T12:00:07+08:00'));
  expect(trial).toMatchObject({ sampleFrom: from, sampleTo: requested, expiresAt: expires });
  expect(viaRunner.windows).toEqual([[from, requested]]);
  expect(viaRunner.contents).toEqual(['draft', 'base']);
});

it('[AC-B2-03l-UNIT#17] 起草的 effective_from 原文不带 +08:00 → INVALID_EFFECTIVE_FROM，不写库；+08:00 照存', async () => {
  for (const text of [
    '2030-06-13T04:00:00Z',
    '2030-06-13T04:00:00+00:00',
    '2030-06-13T13:00:00+09:00',
    '2030-02-30T12:00:00+08:00',
  ]) {
    const log: string[] = [];
    const db = await fakeDb(draftResponder(1, []), log);
    const { runner, append } = runnerOf(db, new FixedClock(NOW));
    const refusal = runner.create({ ...completeDraftInput, effectiveFrom: text });
    const error: unknown = await refusal.catch((e: unknown) => e);
    expect(error, text).toMatchObject({
      code: 'INVALID_EFFECTIVE_FROM',
      fields: ['effective_from'],
    });
    expect(log.some((sql) => sql.startsWith('insert'))).toBe(false);
    expect(append).not.toHaveBeenCalled();
  }

  const inserted: unknown[][] = [];
  const respond = draftResponder(1, inserted);
  const db = await fakeDb((q) => {
    if (q.sql.startsWith('select *')) {
      return [versionRow({ rule_version_id: inserted[0]?.[0], version_no: 2 })];
    }
    if (/^select .*"commission_rule(s|_reserves)"/.test(q.sql)) return [];
    return respond(q);
  }, []);
  const { runner } = runnerOf(db, new FixedClock(NOW));
  await runner.create({ ...completeDraftInput, effectiveFrom: '2030-06-13T12:00:00+08:00' });
  expect(inserted).toHaveLength(1);
  expect(inserted[0]).toContainEqual(new Date('2030-06-13T12:00:00+08:00'));
});

it('[AC-B2-03l-UNIT#18] 基准或试算编号不是 UUID：不拿去查库，按不存在拒绝且不写', async () => {
  const seen: unknown[] = [];
  const log: string[] = [];
  const watched = (respond: Responder): Responder => {
    return (q) => {
      seen.push(...q.parameters);
      return respond(q);
    };
  };
  const drafting = await fakeDb(watched(draftResponder(1, [])), log);
  await expectCode(
    drafting
      .transaction()
      .execute((tx) =>
        createDraft(tx, { ...completeDraftInput, baseVersionId: 'unknown' }, deps().deps),
      ),
    'VERSION_NOT_FOUND',
  );
  const first = versionRow({ rule_version_id: 'draft' });
  const publishing = await fakeDb(
    watched((q) => (q.sql.includes('"commission_rule_versions"') ? [first] : [])),
    log,
  );
  await expectCode(
    publishing
      .transaction()
      .execute((tx) =>
        publish(
          tx,
          { appId: APP, actor: { adminUserId: 'p' }, draftId: 'draft', trialId: 'unknown' },
          deps().deps,
        ),
      ),
    'TRIAL_NOT_FOUND',
  );
  expect(seen).not.toContain('unknown');
  expect(log.some((sql) => /^(insert|update)/.test(sql))).toBe(false);
});

// ---- B2-03l, money review r2: the trial's sample is what had appeared when it was requested ----

/**
 * The trial / publish statements over a set of stored snapshots. A sample statement carrying the
 * created_at condition gets only the snapshots created by its last parameter, as PG would answer.
 */
function sampleStore(snapshots: (typeof split)[]) {
  const respond = trialResponder();
  const samples: CompiledQuery[] = [];
  let trial: unknown[] = [];
  const responder: Responder = (q) => {
    if (q.sql.startsWith('insert into "app"."commission_rule_trials"')) {
      trial = respond(q);
      return trial;
    }
    if (q.sql.includes('"commission_rule_trials"')) return trial;
    if (q.sql.startsWith('update "app"."commission_rule_versions"')) {
      return [{ ...draft, status: 'published', published_at: new Date(NOW) }];
    }
    if (q.sql.includes('"commission_splits"')) samples.push(q);
    if (q.sql.includes('"commission_splits" as "s"')) {
      if (!q.sql.includes('"s"."created_at" <=')) return snapshots;
      const by = q.parameters.at(-1) as Date;
      return snapshots.filter((s) => s.created_at.getTime() <= by.getTime());
    }
    return respond(q);
  };
  return { responder, samples };
}

it('[AC-B2-03l-UNIT#24] 试算两条读样本语句都按请求时刻截止 created_at（含等于）；发布复查不截止，请求后才出现的快照 → TRIAL_SAMPLE_CHANGED', async () => {
  const requested = new Date(NOW);
  const from = new Date('2030-06-05T12:00:00+08:00');
  const resolver = resolverOf(async () => ({ owner, direct, indirect: grand, warnings: [] }));
  const actor = { adminUserId: 'p' };
  // split 的 created_at 正好等于请求时刻；late 在付款窗口内付款，请求两秒后才生成快照。
  const late = {
    ...split,
    order_id: 'order-2',
    created_at: new Date('2030-06-12T12:00:02+08:00'),
  };
  const snapshots = [split];
  const store = sampleStore(snapshots);
  const log: string[] = [];
  const db = await fakeDb(store.responder, log);
  const { deps: d, append } = deps(resolver, new FixedClock('2030-06-12T12:00:05+08:00'));
  const runOnce = () =>
    db.transaction().execute((tx) => runTrial(tx, { ...context, requestedAt: requested }, d));
  const publishWith = (trialId: string) =>
    db
      .transaction()
      .execute((tx) => publish(tx, { appId: APP, actor, draftId: 'draft', trialId }, d));

  const unchanged = await runOnce();
  expect(unchanged.sampleCount).toBe(1);
  await expect(publishWith(unchanged.trialId)).resolves.toMatchObject({ status: 'published' });

  snapshots.push(late);
  store.samples.length = 0;
  const trial = await runOnce();
  expect(trial).toMatchObject({ sampleCount: 1, sampleHash: unchanged.sampleHash });
  expect(trial.report).toEqual(unchanged.report);
  const [splits, amounts] = store.samples;
  expect(store.samples).toHaveLength(2);
  expect(splits?.sql).toContain('"s"."created_at" <= $4');
  expect(splits?.parameters).toEqual([APP, from, requested, requested]);
  expect(amounts?.sql.match(/"created_at" <= \$\d/g)).toHaveLength(2);
  expect(amounts?.parameters).toEqual([APP, APP, from, requested, requested, requested]);

  store.samples.length = 0;
  log.length = 0;
  append.mockClear();
  await expectCode(publishWith(trial.trialId), 'TRIAL_SAMPLE_CHANGED');
  expect(store.samples).toHaveLength(2);
  for (const query of store.samples) expect(query.sql).not.toContain('"created_at"');
  expect(store.samples.map((query) => query.parameters)).toEqual([
    [APP, from, requested],
    [APP, APP, from, requested],
  ]);
  expect(log.some((sql) => sql.startsWith('update'))).toBe(false);
  expect(append).not.toHaveBeenCalled();
});

// ---- B2-03zd: a draft without effective_from takes effect on publishing (BR-CALC-11 / 22) ----

const immediateDraft = versionRow({
  rule_version_id: 'draft',
  effective_from: null,
  base_version_id: 'base',
});

/**
 * Validation, trial and publish of `row` over `live`, no sample orders: the trial is made at
 * `trialAt`; the parameters of every version update are kept.
 */
function immediateResponder(
  row: Record<string, unknown>,
  live: Record<string, unknown>[],
  updates: { sql: string; parameters: readonly unknown[] }[],
  trialAt = new Date(NOW),
): Responder {
  const from = new Date(trialAt.getTime() - 7 * 86_400_000);
  return (query) => {
    const { sql, parameters } = query;
    if (sql.startsWith('update "app"."commission_rule_versions"')) {
      updates.push({ sql, parameters });
      return [{ ...row, status: 'published' }];
    }
    if (sql.includes('"commission_rule_trials"')) {
      return [
        {
          trial_id: TRIAL_ID,
          app_id: APP,
          rule_version_id: 'draft',
          base_version_id: row['base_version_id'],
          sample_from: from,
          sample_to: trialAt,
          sample_count: 0,
          sample_hash: sampleDigest({
            fromMs: from.getTime(),
            toMs: trialAt.getTime(),
            splits: [],
            amounts: [],
          }),
          report: {},
          created_by: 'trialist',
          created_at: trialAt,
        },
      ];
    }
    if (sql.includes('"commission_rules"')) return rules(0);
    if (sql.includes('"commission_rule_reserves"')) {
      return PLATFORMS.map((platform) => ({ platform, reserve_bp: 0 }));
    }
    if (sql.includes('"commission_rule_versions"')) return [...live, row];
    return [];
  };
}

const publishDraft = (db: Kysely<DB>, d: RulePublicationDependencies) =>
  db
    .transaction()
    .execute((tx) =>
      publish(
        tx,
        { appId: APP, actor: { adminUserId: 'p' }, draftId: 'draft', trialId: TRIAL_ID },
        d,
      ),
    );

it('[AC-B2-03zd-UNIT#1] 起草 effective_from 为 null：照存 null，不当成无效时刻', async () => {
  const inserted: unknown[][] = [];
  const respond = draftResponder(1, inserted);
  const db = await fakeDb((q) => {
    if (q.sql.startsWith('select *')) {
      return [versionRow({ rule_version_id: inserted[0]?.[0], effective_from: null })];
    }
    if (/^select .*"commission_rule(s|_reserves)"/.test(q.sql)) return [];
    return respond(q);
  }, []);
  const { runner, append } = runnerOf(db, new FixedClock(NOW));
  const saved = await runner.create({ ...completeDraftInput, effectiveFrom: null });
  expect(saved.row.effective_from).toBeNull();
  // insertDraft's values: version id, app, status, effective_from, …
  expect(inserted).toHaveLength(1);
  expect(inserted[0]?.slice(1, 4)).toEqual([APP, 'draft', null]);
  expect(append).toHaveBeenCalledOnce();
});

it.each([
  ['2030-06-12T12:00:03.300+08:00', '2030-06-12T12:00:04+08:00'],
  ['2030-06-12T12:00:03.001+08:00', '2030-06-12T12:00:04+08:00'],
  ['2030-06-12T12:00:03.000+08:00', '2030-06-12T12:00:03+08:00'],
])(
  '[AC-B2-03zd-UNIT#2] 留空草稿在 %s 取得锁后发布：同一条更新写入首个整秒 %s',
  async (lockedAt, effective) => {
    const clock = new FixedClock(NOW);
    const updates: { sql: string; parameters: readonly unknown[] }[] = [];
    const wait = Date.parse(lockedAt) - Date.parse(NOW);
    const db = await lockWaitingDb(
      immediateResponder(immediateDraft, [base], updates),
      clock,
      wait,
      [],
    );
    await publishDraft(db, deps(undefined, clock).deps);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.sql).toMatch(
      /set "status" = \$1, "publisher_id" = \$2, "published_at" = \$3, "effective_from" = \$4 where/,
    );
    expect(updates[0]?.parameters.slice(0, 4)).toEqual([
      'published',
      'p',
      new Date(lockedAt),
      new Date(effective),
    ]);
  },
);

it('[AC-B2-03zd-UNIT#3] 填了时间的草稿发布不写 effective_from；已过该时刻仍拒绝', async () => {
  const updates: { sql: string; parameters: readonly unknown[] }[] = [];
  const timed = { ...immediateDraft, effective_from: new Date('2030-06-12T12:00:05+08:00') };
  const db = await fakeDb(immediateResponder(timed, [base], updates), []);
  await publishDraft(db, deps().deps);
  expect(updates).toHaveLength(1);
  expect(updates[0]?.sql.split(' where ')[0]).not.toContain('effective_from');

  updates.length = 0;
  const late = deps(undefined, new FixedClock('2030-06-12T12:00:06+08:00')).deps;
  await expectCode(publishDraft(db, late), 'EFFECTIVE_BEFORE_PUBLISH');
  expect(updates).toEqual([]);
});

it.each([
  ['同一秒内刚发布的版本', '2030-06-12T12:00:04+08:00'],
  ['还没到生效时间的版本', '2030-06-20T00:00:00+08:00'],
])('[AC-B2-03zd-UNIT#4] 已有%s：留空草稿校验、试算、发布都拒绝，不顺延', async (_name, at) => {
  const updates: { sql: string; parameters: readonly unknown[] }[] = [];
  const live = { ...base, effective_from: new Date(at) };
  const db = await fakeDb(immediateResponder(immediateDraft, [live], updates), []);
  const { deps: d } = deps(undefined, new FixedClock('2030-06-12T12:00:03.300+08:00'));
  const result = await db.transaction().execute((tx) => validateDraft(tx, context, d));
  expect(problemsOf(result)).toEqual([{ code: 'effective_not_increasing' }]);
  await expectCode(
    db.transaction().execute((tx) => runTrial(tx, context, d)),
    'EFFECTIVE_NOT_INCREASING',
  );
  await expectCode(publishDraft(db, d), 'EFFECTIVE_NOT_INCREASING');
  expect(updates).toEqual([]);
});

// B1-22zf (BR-CALC-19; D10-3997 / D10-4128): the console's create / update refuse pid_scene
// taolijin on a non-taobao platform with 20001 [pid_scene], before any write; taobao taolijin is
// not refused by this rule. No database: create's identity check runs before the handle is used,
// and update runs on a scripted driver that answers only the row lock (any other statement is a
// marker, so reaching it shows the identity check passed). Rows, versions and audit under a real
// database are covered by test/spec/union/pids-tlj-taobao-only (integration).
import type { DB } from '@couli/db';
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  type QueryResult,
} from 'kysely';
import { expect, it, vi } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import type { HjyIgnoreEvidenceStore } from '../infra/hjy-ignore-evidence-store.ts';
import { AdminPidFieldsError, AdminUnionPids } from './admin-pids.ts';

const APP = 'unit-app';
const ACTOR = { appId: APP, adminId: '00000000-0000-4000-8000-000000000001', ip: null };
const ACCOUNT = '00000000-0000-4000-8000-0000000000a1';
const OTHER_ACCOUNT = '00000000-0000-4000-8000-0000000000b1';
const PID_ID = '00000000-0000-4000-8000-00000000c001';
const PAST_IDENTITY = 'past identity check';

const evidence = new Proxy({} as HjyIgnoreEvidenceStore, {
  get(_target, key) {
    throw new Error(`evidence store used: ${String(key)}`);
  },
});

function service(db: Kysely<DB> | undefined) {
  const append = vi.fn(async () => undefined);
  const pids = new AdminUnionPids({
    db,
    clock: new FixedClock('2031-01-01T00:00:00Z'),
    auditWriter: () => ({ append }),
    evidence,
  });
  return { pids, append };
}

function pidRow(values: Record<string, unknown>) {
  return {
    id: PID_ID,
    app_id: APP,
    platform: 'jd',
    union_account_id: ACCOUNT,
    site_id: null,
    pid: '4002',
    pid_scene: 'self_buy',
    status: 'pending',
    hjy_ignore_confirmed_at: null,
    hjy_ignore_evidence_path: null,
    row_version: 3,
    created_at: new Date('2030-01-01T00:00:00Z'),
    updated_at: new Date('2030-01-01T00:00:00Z'),
    ...values,
  };
}

/** Answers the row lock (select … from union_pids … for update) with `row`; rejects the rest. */
function scriptedDb(row: Record<string, unknown>) {
  const statements: string[] = [];
  const connection: DatabaseConnection = {
    executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
      statements.push(query.sql);
      if (
        query.sql.startsWith('select') &&
        query.sql.includes('"union_pids"') &&
        query.sql.includes('for update')
      ) {
        return Promise.resolve({ rows: [{ ...row }] as R[] });
      }
      return Promise.reject(new Error(PAST_IDENTITY));
    },
    async *streamQuery() {
      throw new Error('not used');
    },
  };
  const driver: Driver = {
    init: async () => undefined,
    acquireConnection: async () => connection,
    beginTransaction: async () => undefined,
    commitTransaction: async () => undefined,
    rollbackTransaction: async () => undefined,
    releaseConnection: async () => undefined,
    destroy: async () => undefined,
  };
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const writes = () => statements.filter((sql) => !sql.startsWith('select'));
  return { db, statements, writes };
}

async function fieldsOf(promise: Promise<unknown>): Promise<unknown> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  return error instanceof AdminPidFieldsError ? error.fields : error;
}

it('[AC-B1-22zf#U1] 后台登记：京东 / 拼多多 + taolijin 回 20001 [pid_scene]，不碰数据库、不写审计', async () => {
  const { pids, append } = service(undefined);
  for (const platform of ['jd', 'pdd'] as const) {
    expect(
      await fieldsOf(
        pids.create(ACTOR, {
          platform,
          union_account_id: ACCOUNT,
          site_id: null,
          pid: '4002',
          pid_scene: 'taolijin',
        }),
      ),
    ).toEqual(['pid_scene']);
  }
  expect(append).not.toHaveBeenCalled();
});

it('[AC-B1-22zf#U2] 后台登记：淘宝 + taolijin、京东其他场景不被这条规则拒（走到取数据库句柄）', async () => {
  const { pids } = service(undefined);
  const bodies = [
    {
      platform: 'taobao',
      union_account_id: ACCOUNT,
      site_id: '3001',
      pid: '2002',
      pid_scene: 'taolijin',
    },
    { platform: 'jd', union_account_id: ACCOUNT, site_id: null, pid: '4002', pid_scene: 'share' },
  ];
  for (const body of bodies) {
    const outcome = await fieldsOf(pids.create(ACTOR, body));
    expect(outcome).toBeInstanceOf(Error);
    expect(outcome).not.toBeInstanceOf(AdminPidFieldsError);
    expect((outcome as Error).message).toMatch(/needs the database/);
  }
});

it('[AC-B1-22zf#U3] 后台修改：京东行改成 taolijin、淘宝 taolijin 行移到京东 / 拼多多，都回 20001 [pid_scene]，锁行后不再发语句、不写审计', async () => {
  const cases = [
    {
      row: pidRow({}),
      body: { expected_row_version: 3, pid_scene: 'taolijin' },
    },
    {
      row: pidRow({ platform: 'taobao', site_id: '3001', pid_scene: 'taolijin' }),
      body: {
        expected_row_version: 3,
        platform: 'jd',
        union_account_id: OTHER_ACCOUNT,
        site_id: null,
      },
    },
    {
      row: pidRow({ platform: 'taobao', site_id: '3001', pid_scene: 'taolijin' }),
      body: { expected_row_version: 3, platform: 'pdd', site_id: null },
    },
  ];
  for (const { row, body } of cases) {
    const { db, statements, writes } = scriptedDb(row);
    const { pids, append } = service(db);
    expect(await fieldsOf(pids.update(ACTOR, PID_ID, body))).toEqual(['pid_scene']);
    expect(statements).toHaveLength(1);
    expect(writes()).toEqual([]);
    expect(append).not.toHaveBeenCalled();
  }
});

it('[AC-B1-22zf#U4] 后台修改：淘宝行改成 taolijin 不被这条规则拒（越过身份检查，走到锁账号）', async () => {
  const { db, statements, writes } = scriptedDb(
    pidRow({ platform: 'taobao', site_id: '3001', pid_scene: 'self_buy' }),
  );
  const { pids } = service(db);
  const outcome = await fieldsOf(
    pids.update(ACTOR, PID_ID, { expected_row_version: 3, pid_scene: 'taolijin' }),
  );
  expect(outcome).toBeInstanceOf(Error);
  expect((outcome as Error).message).toBe(PAST_IDENTITY);
  expect(statements[1]).toMatch(/"union_accounts"/);
  expect(writes()).toEqual([]);
});

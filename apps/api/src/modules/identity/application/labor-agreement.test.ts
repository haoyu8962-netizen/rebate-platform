// The signature judged on the account as it is under its users row lock (BR-ID-06, BR-ID-27). The
// database is a scripted driver; the signature itself runs in test/spec/identity/labor-agreement/**.
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type QueryResult,
} from 'kysely';
import { expect, it, vi } from 'vitest';
import { FixedClock, type FieldCrypto } from '../../platform/index.ts';
import { createLaborAgreementService, type SignLaborAgreementCommand } from './labor-agreement.ts';

const USER = '019a0000-0000-7000-8000-000000000042';

it.each([
  ['deleted', null, 'merged', { code: 10002 }],
  ['deleted', 'done', 'account_deleted', { code: 10007, data: { stage: 'processing' } }],
  ['normal', 'cooling', null, { code: 10007, data: { stage: 'cooling' } }],
  ['deleting', 'processing', null, { code: 10007, data: { stage: 'processing' } }],
] as const)(
  '[BR-ID-06][BR-ID-27] 签署时账号 %s（注销单 %s，关闭原因 %s）：锁内按账号状态答复，不读配置、不写签署记录',
  async (status, request_status, deleted_reason, answer) => {
    const statements: string[] = [];
    const driver = new DummyDriver();
    const connection = await driver.acquireConnection();
    connection.executeQuery = async <R>(query: CompiledQuery): Promise<QueryResult<R>> => {
      statements.push(query.sql);
      const rows = query.sql.includes('"deletion_requests"')
        ? [{ id: USER, status, request_status }]
        : query.sql.includes('"deleted_reason"')
          ? [{ deleted_reason }]
          : [];
      return { rows } as unknown as QueryResult<R>;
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
    const warn = vi.fn();
    const service = createLaborAgreementService({
      db,
      clock: new FixedClock('2026-10-17T00:00:00.000Z'),
      crypto: {} as FieldCrypto,
      logger: { warn },
      config: null,
    });
    const result = await db.transaction().execute((trx) =>
      service.sign(trx, {
        app_id: 'couli',
        user_id: USER,
        device_id: '019a0000-0000-7000-8000-000000000043',
        body: {} as SignLaborAgreementCommand['body'],
      }),
    );
    expect(result).toEqual(answer);
    expect(warn).not.toHaveBeenCalled();
    expect(statements[0]).toMatch(/ from "users" .* for no key update$/);
    expect(statements.some((text) => text.startsWith('insert'))).toBe(false);
  },
);

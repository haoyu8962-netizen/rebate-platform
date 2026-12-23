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
import { FixedClock } from '../../platform/index.ts';
import { createUpdateNicknameService, type UpdateNicknameOptions } from './update-nickname.ts';

it('[AC-B1-20d#15] constructing the service does not require a database with withSchema', () => {
  // HTTP unit tests assemble identity with a database stub that has no Kysely methods.
  const db = {} as UpdateNicknameOptions['db'];
  expect(() =>
    createUpdateNicknameService({
      db,
      clock: new FixedClock('2026-10-17T00:00:00.000Z'),
      logger: { info: vi.fn(), warn: vi.fn() },
      review: { review: vi.fn(async () => 'pass' as const) },
    }),
  ).not.toThrow();
});

const USER = '019a0000-0000-7000-8000-000000000042';

/** The account's users row and open deletion request; `reviewing` runs while the text is reviewed. */
async function scripted(
  status: string,
  request: string | null,
  reason: string | null,
  reviewing?: () => void,
) {
  const account = { status, request, reason };
  const statements: string[] = [];
  const driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  connection.executeQuery = async <R>(query: CompiledQuery): Promise<QueryResult<R>> => {
    statements.push(query.sql);
    const rows = query.sql.includes('"deletion_requests"')
      ? [{ id: USER, status: account.status, request_status: account.request }]
      : query.sql.startsWith('update')
        ? [{ id: USER }]
        : [
            {
              nickname: '旧昵称',
              nickname_change_month: null,
              nickname_change_count: 0,
              status: account.status,
              deleted_reason: account.reason,
            },
          ];
    return { rows } as QueryResult<R>;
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
  const review = vi.fn(async () => {
    reviewing?.();
    return 'pass' as const;
  });
  const service = createUpdateNicknameService({
    db,
    clock: new FixedClock('2026-10-17T00:00:00.000Z'),
    logger: { info: vi.fn(), warn: vi.fn() },
    review: { review },
  });
  return {
    account,
    review,
    update: () => service.update({ appId: 'couli', userId: USER, nickname: '小狸花' }),
    written: () => statements.filter((text) => text.startsWith('update')).length,
  };
}

it.each([
  ['deleting', null, { code: 10007, data: { stage: 'processing' } }],
  ['deleted', 'account_deleted', { code: 10007, data: { stage: 'processing' } }],
  ['deleted', 'merged', { code: 10002 }],
])(
  '[BR-ID-27][BR-ID-06] 改昵称时账号已是 %s（关闭原因 %s）：不送审、不写库',
  async (status, reason, answer) => {
    const t = await scripted(status, null, reason);
    expect(await t.update()).toEqual(answer);
    expect(t.review).not.toHaveBeenCalled();
    expect(t.written()).toBe(0);
  },
);

it.each([
  ['normal', 'cooling', null, { code: 10007, data: { stage: 'cooling' } }],
  ['deleting', 'processing', null, { code: 10007, data: { stage: 'processing' } }],
  ['deleted', 'done', 'account_deleted', { code: 10007, data: { stage: 'processing' } }],
  ['deleted', null, 'merged', { code: 10002 }],
] as const)(
  '[BR-ID-27][BR-ID-06] 送审期间账号变为 %s（注销单 %s，关闭原因 %s）：保存时按新状态答复，不写库',
  async (status, request, reason, answer) => {
    const t = await scripted('normal', null, null, () => {
      t.account.status = status;
      t.account.request = request;
      t.account.reason = reason;
    });
    expect(await t.update()).toEqual(answer);
    expect(t.review).toHaveBeenCalledTimes(1);
    expect(t.written()).toBe(0);
  },
);

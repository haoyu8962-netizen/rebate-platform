import type { DB } from '@couli/db';
import { Kysely, PostgresDialect, type PostgresPool } from 'kysely';
import { expect, it, vi } from 'vitest';
import { FixedClock, createIdempotency } from '../../../platform/index.ts';
import type { RealnameService, SubmitRealnameResult } from '../../application/realname.ts';
import { RealnameController } from './realname.controller.ts';

const USER = '0199a3b4-5c6d-7e8f-9a0b-000000000001';
const TRACE = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b';

/** The controller over the real idempotency module; the service's judgement runs under `judge`. */
async function submitted(
  result: SubmitRealnameResult,
  judge: RealnameService['refuseClosed'],
): Promise<{ answer: unknown; status: unknown; saved: string[] }> {
  const statements: string[] = [];
  const client = {
    release: vi.fn(),
    async query(text: string) {
      statements.push(text);
      let rows: unknown[] = [];
      if (text.includes('pg_try_advisory_xact_lock')) rows = [{ acquired: true }];
      else if (text.includes('current_setting')) rows = [{ value: '0' }];
      else if (text.startsWith('insert'))
        rows = [{ id: 1n, ownership_created_at: '2031-01-01 00:00:00+00' }];
      else if (/^(update|delete)/.test(text)) rows = [{ id: 1n }];
      return { command: 'SELECT', rowCount: rows.length, rows };
    },
  };
  const pool = { connect: async () => client, end: async () => undefined, options: {} };
  const db = new Kysely<DB>({
    dialect: new PostgresDialect({ pool: pool as unknown as PostgresPool }),
  }).withSchema('app');
  try {
    const idempotency = createIdempotency({
      db,
      clock: new FixedClock('2031-01-01T00:00:00Z'),
      logger: { warn: vi.fn() },
      fieldCrypto: { blindIndex: () => 'a'.repeat(64) },
    });
    const service: RealnameService = {
      submit: async () => result,
      refuseClosed: judge,
    };
    const reply = { code: vi.fn(() => reply), type: vi.fn(() => reply), send: vi.fn() };
    const principal = { uid: USER, app_id: 'couli', sid: 'sid', device_id: USER, scp: 'full' };
    await new RealnameController(service, idempotency).submit(
      {
        id: TRACE,
        principal,
        headers: { 'idempotency-key': 'realname-request' },
        body: { name: '测试姓名', id_no: '11010519491231002X' },
      } as unknown as Parameters<RealnameController['submit']>[0],
      reply as unknown as Parameters<RealnameController['submit']>[1],
    );
    const [body] = reply.send.mock.calls[0] as [string];
    const [status] = reply.code.mock.calls[0] as unknown as [number];
    return {
      answer: JSON.parse(body) as unknown,
      status,
      saved: statements.filter((text) => /^(update|delete)/.test(text)),
    };
  } finally {
    await db.destroy();
  }
}

it.each([
  [{ code: 10007, data: { stage: 'cooling' } }, 403],
  [{ code: 10002 }, 401],
] as const)(
  '[BR-ID-25][BR-ID-27][BR-ID-06] 用例判定之后、结果保存之前账号状态变化：回 %o，不存 3xxxx，键不留记录',
  async (refusal, status) => {
    const judge = vi.fn<RealnameService['refuseClosed']>(async () => refusal);
    const outcome = await submitted({ code: 30406 }, judge);
    expect(outcome.status).toBe(status);
    expect(outcome.answer).toMatchObject({ ...refusal, trace_id: TRACE });
    expect(judge).toHaveBeenCalledTimes(1);
    expect(judge.mock.calls[0]![1]).toEqual({ appId: 'couli', userId: USER });
    expect(outcome.saved.map((text) => text.split(' ')[0])).toEqual(['delete']);
  },
);

it('[BR-ID-25] 对照：账号正常时 30406 照常存；已保存的实名（code 0）先提交、不再判', async () => {
  const judge = vi.fn<RealnameService['refuseClosed']>(async () => null);
  const kept = await submitted({ code: 30406 }, judge);
  expect(kept.answer).toMatchObject({ code: 30406 });
  expect(kept.saved.map((text) => text.split(' ')[0])).toEqual(['update']);
  expect(judge).toHaveBeenCalledTimes(1);

  judge.mockClear();
  const verified = await submitted(
    { code: 0, data: { realname_status: 'verified', masked_name: '***名' } },
    judge,
  );
  expect(verified.answer).toMatchObject({ code: 0 });
  expect(verified.saved.map((text) => text.split(' ')[0])).toEqual(['update']);
  expect(judge).not.toHaveBeenCalled();
});

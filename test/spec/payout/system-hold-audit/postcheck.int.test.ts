import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { TIMEOUT, databaseFixture } from '../../settlement/credit/kit.ts';
import { ADD, creditPostcheck } from './kit.ts';

const p = databaseFixture(createTestDatabase);

it(
  '[AC-B2-05x#1] 入账后复核新增暂缓时保留日志并写一行账务系统审计',
  async () => {
    // 记账时由账本自行指定 schema，只在回读时指定 app。
    const { appId, lines } = await creditPostcheck(p.db);
    const db = p.db.withSchema('app');
    const holds = await db
      .selectFrom('withdraw_holds')
      .selectAll()
      .where('app_id', '=', appId)
      .execute();
    expect(holds).toHaveLength(1);
    const hold = holds[0]!;
    expect(hold.created_by).toBe('system');
    const logged = lines.filter((line) => line['action'] === ADD);
    expect(logged.map((line) => line['target'])).toEqual([hold.id]);

    const rows = await db
      .selectFrom('audit_logs')
      .selectAll()
      .where('app_id', '=', appId)
      .where('action', '=', ADD)
      .execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      app_id: hold.app_id,
      target: hold.id,
      admin_id: null,
      system_actor: 'system:ledger',
      after: {
        user_id: hold.user_id,
        reason: hold.reason,
        source_ref: hold.source_ref,
        hold_until: hold.hold_until?.toISOString() ?? null,
      },
    });
  },
  TIMEOUT,
);

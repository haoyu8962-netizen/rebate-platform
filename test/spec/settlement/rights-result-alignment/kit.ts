import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import { expect } from 'vitest';
import {
  createRightsSyncWriter,
  type RightsSyncItem,
} from '../../../../apps/api/src/modules/orders/application/rights-sync.ts';
import {
  lockOrderKey,
  type RightsCommandPort,
} from '../../../../apps/api/src/modules/orders/index.ts';
import { handleRightsWindow } from '../../../../apps/api/src/modules/orders/jobs/rights-sync.ts';
import { createRootLogger } from '../../../../apps/api/src/modules/platform/index.ts';
import { createRightsCommandPort } from '../../../../apps/api/src/modules/settlement/rights/index.ts';
import { estimatesOf, rebateOf } from '../../commission/estimate-port/kit.ts';
import {
  HOUR_MS,
  NOW_MS,
  RIGHTS_JOB,
  fixture as windowFixture,
  iso,
  job,
  refund,
  rightsWindow,
} from '../../orders/taobao-rights-sync/kit.ts';
import { adminAuditWriter } from '../rights-audit-port/kit.ts';
import { databaseFixture, harness as creditHarness } from '../rights-credit/kit.ts';

export { TIMEOUT } from '../rights-credit/kit.ts';

export function alignmentDatabase(create: Parameters<typeof databaseFixture>[0]) {
  return databaseFixture(async () => {
    const database = await create();
    const url = new URL(database.urlFor('couli_app'));
    url.searchParams.set(
      'options',
      '-c statement_timeout=9000 -c idle_in_transaction_session_timeout=9000',
    );
    return { urlFor: () => url.href, drop: () => database.drop() };
  });
}

// 先断言业务操作按时返回。结束时等正在执行的 SQL 释放连接，数据库会限制语句和空闲事务时长。
export async function completes<T>(result: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const completed = await Promise.race([
      result.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), 7000);
      }),
    ]);
    expect(completed, '业务操作应在 7 秒内完成').toBe(true);
    return await result;
  } finally {
    clearTimeout(timer);
    await result.catch(() => undefined);
  }
}

interface Target {
  readonly platform: string;
  readonly subOrderId: string;
  readonly orderId: string;
  readonly attrAt: Date;
}

type Result = 'PROCESSING' | 'SUCCEEDED' | 'FAILED';
const RAW = { PROCESSING: '4', SUCCEEDED: '13', FAILED: '3' } as const;
const START = iso(NOW_MS - 10 * HOUR_MS);

export function rightsNumber(index = 1): string {
  return refund(index).refund_id;
}

export async function harness(db: Kysely<DB>) {
  const h = await creditHarness(db);
  const { appId, clock } = h;
  const logs: Record<string, unknown>[] = [];
  const logger = createRootLogger(
    { level: 'info', entry: 'test', appEnv: 'test' },
    {
      write(line: string) {
        const entry = JSON.parse(line) as Record<string, unknown>;
        if (Number(entry['level']) >= 40) logs.push(entry);
      },
    },
  );
  const rebate = rebateOf(clock, estimatesOf(clock), { publish: h.publish });
  const rights: RightsCommandPort = createRightsCommandPort({
    clock,
    logger,
    events: { publish: h.publish },
    clawback: h.boot(),
    rebate,
    audit: await adminAuditWriter(clock),
  });
  const writer = createRightsSyncWriter({ db, clock, rights });

  function report(
    o: Target,
    status: Result,
    deduction: bigint,
    options: { index?: number; finishedAt?: Date | null; full?: boolean } = {},
  ) {
    const delivery = windowFixture({
      refundPages: [
        [
          refund(options.index ?? 1, {
            order_id: o.subOrderId,
            rights_status: status,
            refund_status: options.full === true ? '12' : RAW[status],
            refund_fen: deduction,
            base_refund_fen: deduction,
            refund_finished_at: options.finishedAt ?? null,
          }),
        ],
      ],
    });
    return completes(
      handleRightsWindow(job(RIGHTS_JOB, { ...rightsWindow(START), app_id: appId }), {
        ...delivery.handler,
        writer,
      }),
    );
  }

  // 归一退款消息带整数应扣佣金。缺金额的场景从接受空值的订单写入入口投递。
  function withoutDeduction(o: Target) {
    return completes(
      writer.write(
        { app_id: appId, platform: 'taobao', sub_order_id: o.subOrderId },
        item('SUCCEEDED', null),
      ),
    );
  }

  function item(status: Result, deduction: bigint | null): RightsSyncItem {
    return {
      type: 'RIGHTS',
      status,
      amount_fen: null,
      deduction_commission_fen: deduction,
      occurred_at: clock.now(),
      platform_rights_no: rightsNumber(),
    };
  }

  function importResult(o: Target, status: Result, deduction: bigint | null) {
    return completes(
      db.transaction().execute(async (trx) => {
        await lockOrderKey(trx, o.platform, o.subOrderId);
        const before = await trx
          .selectFrom('orders')
          .selectAll()
          .where('app_id', '=', appId)
          .where('order_id', '=', o.orderId)
          .where('attr_at', '=', o.attrAt)
          .forUpdate()
          .executeTakeFirstOrThrow();
        return rights.record(trx, {
          ...item(status, deduction),
          before,
          source: 'IMPORT',
          order_id: o.orderId,
          now: clock.now(),
        });
      }),
    );
  }

  function rightsRows(o: Target) {
    return db
      .selectFrom('order_rights')
      .selectAll()
      .where('app_id', '=', appId)
      .where('order_id', '=', o.orderId)
      .orderBy('platform_rights_no')
      .execute();
  }

  async function onlyRights(o: Target) {
    const [row, ...more] = await rightsRows(o);
    if (row === undefined || more.length > 0) throw new Error('夹具应有一条维权记录');
    return row;
  }

  return {
    ...h,
    rebate,
    report,
    withoutDeduction,
    importResult,
    rightsRows,
    onlyRights,
    logs,
    logger,
  };
}

export type Harness = Awaited<ReturnType<typeof harness>>;

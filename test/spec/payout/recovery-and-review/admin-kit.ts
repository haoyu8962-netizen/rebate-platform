import { randomUUID } from 'node:crypto';
import { createAdminPayoutBatch } from '../../../../apps/api/src/modules/payout/application/admin-payout-batch.ts';
import { batchManualPaidAdminWithdrawals } from '../../../../apps/api/src/modules/payout/application/admin-manual-paid.ts';
import {
  createPayoutExecute,
  type PayoutExecuteOptions,
} from '../../../../apps/api/src/modules/payout/application/payout-execute.ts';
import { createWithdrawalManualPaid } from '../../../../apps/api/src/modules/payout/application/withdrawal-manual-paid.ts';
import { createPayoutAttemptsStore } from '../../../../apps/api/src/modules/payout/infra/payout-attempts-store.ts';
import {
  createIdempotency,
  type IdempotentResponse,
} from '../../../../apps/api/src/modules/platform/idempotency/index.ts';
import { createRootLogger } from '../../../../apps/api/src/modules/platform/logging/index.ts';
import { NOW, type ProcessFixture, type Seeded } from '../process/kit.ts';

function admin(f: ProcessFixture, w: Seeded) {
  return {
    operator: { appId: w.appId, adminId: f.adminId, ip: null },
    request: { key: randomUUID(), traceId: randomUUID() },
    deps: {
      ...f.options,
      idempotency: createIdempotency({ db: f.h.db, clock: f.clock, logger: f.logger }),
      auditOn: () => ({ async append() {} }),
    },
  };
}

export function execute(f: ProcessFixture, w: Seeded, extra?: Partial<PayoutExecuteOptions>) {
  const { deps, operator, request } = admin(f, w);
  const service = createPayoutExecute({
    ...f.options,
    watermark: {
      async latest() {
        return { availableFen: 100_000_000n, measuredAt: NOW };
      },
      async forecast() {
        return 0n;
      },
      async committed() {
        return { payingNetFen: 0n, paidSinceNetFen: 0n };
      },
    },
    ...extra,
  });
  return createAdminPayoutBatch({ ...deps, execute: service }, operator, {
    ...request,
    body: { withdrawal_ids: [w.id] },
  });
}

export function manualPaid(f: ProcessFixture, w: Seeded) {
  const { deps, operator, request } = admin(f, w);
  const service = createWithdrawalManualPaid({
    ...f.options,
    attempts: createPayoutAttemptsStore(),
    identityKey: {
      async readIdentityKey() {
        return null;
      },
    },
  });
  const logger = createRootLogger({ entry: 'admin', appEnv: 'test', level: 'silent' });
  return batchManualPaidAdminWithdrawals({ ...deps, manualPaid: service, logger }, operator, {
    ...request,
    body: {
      items: [
        {
          withdrawal_id: w.id,
          channel_order_id: randomUUID(),
          paid_fen: Number(w.net),
          paid_at: NOW.toISOString(),
        },
      ],
    },
  });
}

export function responseOf(response: IdempotentResponse): unknown {
  return { status: response.status, body: JSON.parse(response.body) as unknown };
}

export function notApproved(w: Seeded) {
  return {
    status: 200,
    body: {
      code: 0,
      data: {
        outcome: 'executed',
        paying: [],
        left: [{ withdrawal_id: w.id, reason: 'not_approved' }],
      },
    },
  };
}

export function manualNotApproved(w: Seeded) {
  return {
    status: 200,
    body: {
      code: 0,
      data: { items: [{ withdrawal_id: w.id, result: 'skipped', reason: 'not_approved' }] },
    },
  };
}

// Unit tests of the review job's lock order and of its check for a transfer attempt on record
// (BR-WDR-13, BR-WDR-14, BR-WDR-17). Kysely runs on a scripted driver; the real PostgreSQL locks
// are covered by the rule tests in test/spec/payout/recovery-and-review.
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
import { createReviewJob, type ReviewJobOptions } from './review-job.ts';

const APP = 'unit-app';
const ID = 'w-1';
const USER = 'user-1';
const RELEASE = [
  'payout',
  'release',
  { app_id: APP, withdrawal_id: ID, execute_seq: 2 },
  { trx: expect.anything(), singletonKey: `${ID}:2:release` },
];

function setup() {
  const steps: string[] = [];
  const row = {
    id: ID,
    app_id: APP,
    user_id: USER,
    status: 'PAYING',
    execute_seq: 2,
    row_version: 5,
    out_biz_no: 'Wunit',
    payout_channel: 'alipay',
    blocked_reason: null as string | null,
  };
  const state = {
    missing: false,
    attempted: false,
    available: 0n,
    settings: new Map<string, unknown>(),
    riskState: 'normal',
    /** Runs when the balance lock is granted: what others committed while the job waited. */
    whileWaiting: () => undefined as void,
  };
  const answer = (text: string, params: readonly unknown[]): QueryResult<unknown> => {
    if (text.startsWith('update "app"."withdrawals"')) {
      steps.push(`hold:${params.includes('APPROVED') ? String(params[1]) : '?'}`);
      return { rows: [], numAffectedRows: 1n };
    }
    if (text.includes('from "app"."withdrawals"')) {
      const lock = text.includes('for no key update');
      steps.push(lock ? 'withdrawal' : 'owner');
      return { rows: state.missing ? [] : [{ ...row }] };
    }
    if (text.includes('from "app"."payout_attempts"')) {
      steps.push('attempts');
      expect(params).toEqual(expect.arrayContaining([APP, ID, 'transfer']));
      expect(text).not.toContain('"result"');
      return { rows: state.attempted ? [{ id: 'attempt' }] : [] };
    }
    if (text.includes('from "app"."withdraw_holds"')) return { rows: [] };
    throw new Error(`unscripted statement: ${text}`);
  };
  const connection: DatabaseConnection = {
    async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
      return answer(compiled.sql, compiled.parameters) as QueryResult<R>;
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
  const send = vi.fn<(...args: unknown[]) => Promise<string>>(async () => 'job');
  const publish = vi.fn(async () => undefined);
  const logger = { info: vi.fn(), warn: vi.fn() };
  const review = createReviewJob({
    db,
    clock: new FixedClock('2026-11-02T02:00:00.000Z'),
    config: {
      configValue: async (_appId: string, key: string) =>
        state.settings.has(key) ? { value: state.settings.get(key), version: 1 } : null,
    },
    risk: {
      read: async () => new Map([[USER, { state: state.riskState, frozen_until: null }]]),
    },
    appeal: { read: async () => null },
    ledger: {
      lockBalances: async (_trx: unknown, input: unknown) => {
        expect(input).toEqual({ appId: APP, userIds: [USER] });
        steps.push('balances');
        state.whileWaiting();
        return [{ user_id: USER, available_fen: state.available }];
      },
    },
    lockUsersForUpdate: async (_trx: unknown, input: unknown) => {
      expect(input).toEqual({ appId: APP, userIds: [USER] });
      steps.push('users');
    },
    queue: { send },
    eventBus: { publish },
    logger,
  } as unknown as ReviewJobOptions);
  return {
    steps,
    row,
    state,
    send,
    publish,
    logger,
    run: () =>
      review({
        id: 'job-1',
        queue: 'payout-review',
        name: 'review',
        payload: { app_id: APP, withdrawal_id: ID, execute_seq: 2 },
        attempt: 1,
      }),
  };
}

it('[AC-B2-06k-U#11] 复核依次锁会员、余额、提现单各一次，再查转账尝试，通过后放行一次', async () => {
  const f = setup();
  await f.run();
  expect(f.steps).toEqual(['owner', 'users', 'balances', 'withdrawal', 'attempts']);
  expect(f.send.mock.calls).toEqual([RELEASE]);
});

it.each([
  ['开关都正常', () => undefined],
  ['payout.enabled=off', (f) => f.state.settings.set('payout.enabled', false)],
  ['payout.queue_paused=true', (f) => f.state.settings.set('payout.queue_paused', true)],
  ['通道关闭', (f) => f.state.settings.set('payout.channel_enabled.alipay', false)],
  ['会员封禁', (f) => (f.state.riskState = 'banned')],
  ['余额为负', (f) => (f.state.available = -1n)],
  ['单上有阻断原因', (f) => (f.row.blocked_reason = 'NEGATIVE_BALANCE')],
] as [string, (f: ReturnType<typeof setup>) => unknown][])(
  '[AC-B2-06k-U#12] 已有转账尝试，%s：不放行也不退回，记一行 info 后正常结束',
  async (_, change) => {
    const f = setup();
    f.state.attempted = true;
    change(f);
    await f.run();
    expect(f.steps).toEqual(['owner', 'users', 'balances', 'withdrawal', 'attempts']);
    expect(f.send).not.toHaveBeenCalled();
    expect(f.publish).not.toHaveBeenCalled();
    expect(f.logger.info.mock.calls).toEqual([
      [{ withdrawal_id: ID, out_biz_no: 'Wunit' }, 'payout_review_already_attempted'],
    ]);
    expect(f.logger.warn).not.toHaveBeenCalled();
  },
);

it.each([
  ['已退回已审核', (f) => (f.row.status = 'APPROVED')],
  ['已是下一次执行', (f) => (f.row.execute_seq = 3)],
] as [string, (f: ReturnType<typeof setup>) => unknown][])(
  '[AC-B2-06k-U#13] 等锁期间单据%s：按锁内读到的单据跳过，不放行也不退回',
  async (_, change) => {
    const f = setup();
    f.state.whileWaiting = () => void change(f);
    await f.run();
    expect(f.steps).toEqual(['owner', 'users', 'balances', 'withdrawal']);
    expect(f.send).not.toHaveBeenCalled();
    expect(f.logger.info.mock.calls.map((call) => call[1])).toEqual(['payout_review_skipped']);
  },
);

it('[AC-B2-06k-U#14] 没有转账尝试时照常复核：锁内余额为负退回待打款，并只投一条负余额复查', async () => {
  const f = setup();
  f.state.whileWaiting = () => void (f.state.available = -1n);
  await f.run();
  expect(f.steps).toEqual([
    'owner',
    'users',
    'balances',
    'withdrawal',
    'attempts',
    'hold:member_blocked',
  ]);
  expect(f.publish).toHaveBeenCalledTimes(1);
  expect(f.send.mock.calls).toEqual([
    [
      'evt.payout-went-negative',
      'account.went_negative',
      { app_id: APP, user_id: USER },
      { trx: expect.anything() },
    ],
  ]);
});

it('[AC-B2-06k-U#15] 提现单不存在：不取会员与余额锁，正常结束', async () => {
  const f = setup();
  f.state.missing = true;
  await f.run();
  expect(f.steps).toEqual(['owner', 'withdrawal']);
  expect(f.send).not.toHaveBeenCalled();
  expect(f.logger.info.mock.calls).toEqual([
    [{ withdrawal_id: ID, execute_seq: 2, status: null }, 'payout_review_skipped'],
  ]);
});

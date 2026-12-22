// Unit tests of the recovery scan's re-send of withdrawals without a transfer attempt (BR-WDR-13).
// Kysely runs on a scripted driver over an in-memory list of withdrawals; the real PostgreSQL
// behaviour (locks, pg-boss, grants) is covered by the rule tests in
// test/spec/payout/recovery-and-review.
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
import type { JobQueue } from '../../platform/index.ts';
import { createQueryRecovery, type QueryRecoveryLogger } from './query-recovery.ts';

const APP = 'unit-app';
const NOW = new Date('2026-11-02T02:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const RECOVERED = 'payout_transfer_recovered';
const OVERDUE = 'payout_transfer_recovery_overdue';
const BILLED = 'payout_transfer_recovery_billed';
const FAILED = 'payout_recovery_withdrawal_failed';

interface Withdrawal {
  readonly id: string;
  readonly app_id: string;
  readonly execute_seq: number;
  readonly out_biz_no: string;
  executed_at: Date;
  /** What the holder of the row commits while the scan waits for the lock. */
  whileWaiting?: (row: Withdrawal) => void;
  status?: string;
  needs_manual?: boolean;
  attempted?: boolean;
  /** The app whose channel bill has its out_biz_no. */
  billedIn?: string;
}

function withdrawal(id: string, age: number, values: Partial<Withdrawal> = {}): Withdrawal {
  return {
    id,
    app_id: APP,
    execute_seq: 3,
    out_biz_no: `W${id}`,
    executed_at: new Date(NOW.getTime() - age),
    ...values,
  };
}

function setup(withdrawals: Withdrawal[], options: { querying?: string[] } = {}) {
  const statements: string[] = [];
  /** Commits and warnings, in order. */
  const events: string[] = [];
  /** Set by a test: throws instead of the statement's answer, or instead of the commit. */
  const faults: {
    statement?: (text: string, params: readonly unknown[]) => void;
    commit?: (lockedId: string | undefined) => void;
  } = {};
  let lockedId: string | undefined;
  const settings = new Map<string, unknown>();
  const jobs = new Set<string>();
  const answer = (text: string, params: readonly unknown[]): unknown[] => {
    const row = withdrawals.find((w) => params.includes(w.id));
    if (text.includes('pgboss.job'))
      return params.some((p) => typeof p === 'string' && jobs.has(p)) ? [{}] : [];
    if (text.includes('"recon_channel"'))
      return withdrawals.some(
        (w) =>
          w.billedIn !== undefined &&
          params.includes(w.out_biz_no) &&
          (params.includes(w.billedIn) || !text.includes('"app_id" = ')),
      )
        ? [{ id: 'bill' }]
        : [];
    if (text.includes('from "app"."withdrawals" as "w"')) {
      if (!text.includes('not exists'))
        return (options.querying ?? []).map((id) => ({
          ...withdrawal(id, 7 * MINUTE),
          row_version: 1,
          first_transfer_at: new Date(NOW.getTime() - 7 * MINUTE),
        }));
      const cutoff = params.find((p) => p instanceof Date)!;
      return withdrawals
        .filter((w) =>
          text.includes('"w"."executed_at" <= ')
            ? w.executed_at.getTime() <= cutoff.getTime()
            : w.executed_at.getTime() < cutoff.getTime(),
        )
        .map((w) => ({ id: w.id, app_id: w.app_id, executed_at: w.executed_at }));
    }
    if (text.includes('from "app"."withdrawals"')) {
      // An ordinary wait for the row: neither SKIP LOCKED nor NOWAIT.
      expect(text).toMatch(/for no key update$/);
      lockedId = row?.id;
      row?.whileWaiting?.(row);
      if (row === undefined) return [];
      const status = row.status ?? 'PAYING';
      if (text.includes('"status" = ') && !params.includes(status)) return [];
      if (text.includes('"needs_manual" = ') && !params.includes(row.needs_manual ?? false))
        return [];
      return [{ ...row }];
    }
    if (text.includes('from "app"."payout_attempts"'))
      return row?.attempted === true ? [{ id: 'attempt' }] : [];
    throw new Error(`unscripted statement: ${text}`);
  };
  const connection: DatabaseConnection = {
    async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
      statements.push(compiled.sql);
      faults.statement?.(compiled.sql, compiled.parameters);
      return { rows: answer(compiled.sql, compiled.parameters) as R[] };
    },
    async *streamQuery() {
      throw new Error('not used');
    },
  };
  const driver: Driver = {
    init: async () => undefined,
    acquireConnection: async () => connection,
    beginTransaction: async () => {
      lockedId = undefined;
    },
    commitTransaction: async () => {
      faults.commit?.(lockedId);
      events.push('commit');
    },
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
  const configValue = vi.fn(async (_appId: string, key: string) =>
    settings.has(key) ? { value: settings.get(key), version: 1 } : null,
  );
  const send = vi.fn<JobQueue['send']>(async () => 'job');
  const logger = {
    info: vi.fn<QueryRecoveryLogger['info']>(),
    warn: vi.fn<QueryRecoveryLogger['warn']>((_fields, message) => void events.push(message)),
  };
  const recovery = createQueryRecovery({
    attemptsDb: db,
    config: { configValue },
    queue: { send },
    logger,
  });
  return {
    statements,
    events,
    faults,
    settings,
    jobs,
    configValue,
    send,
    logger,
    scan: () => recovery.scan(db, NOW),
    sentIds: () => send.mock.calls.map((call) => call[2]['withdrawal_id']),
    warned: (message: string) =>
      logger.warn.mock.calls.filter((call) => call[1] === message).map((call) => call[0]),
  };
}

it('[AC-B2-06k-U#1] 执行恰满 2 小时补投原任务名、载荷与去重键并告警「账单未核」，差 1 毫秒不补投', async () => {
  const f = setup([withdrawal('edge', 2 * HOUR), withdrawal('recent', 2 * HOUR - 1)]);
  await expect(f.scan()).resolves.toEqual({ scanned: 1, enqueued: 1, manual: 0 });
  expect(f.send.mock.calls).toEqual([
    [
      'payout',
      'transfer',
      { withdrawal_id: 'edge', execute_seq: 3, app_id: APP },
      { trx: expect.anything(), singletonKey: 'edge:3' },
    ],
  ]);
  expect(f.logger.warn.mock.calls).toEqual([
    [
      { withdrawal_id: 'edge', out_biz_no: 'Wedge', execute_seq: 3, bill_check: '账单未核' },
      RECOVERED,
    ],
  ]);
  expect(f.statements.every((text) => /^select/i.test(text.trim()))).toBe(true);
});

it.each([
  ['两个开关都没有配置行', {}, true],
  ['只有 payout.enabled=on', { 'payout.enabled': true }, true],
  ['只有 payout.queue_paused=false', { 'payout.queue_paused': false }, true],
  ['payout.enabled=off', { 'payout.enabled': false }, false],
  ['payout.queue_paused=true', { 'payout.queue_paused': true }, false],
  ['payout.enabled 无法识别', { 'payout.enabled': { invalid: true } }, false],
  ['payout.queue_paused 无法识别', { 'payout.queue_paused': 'maybe' }, false],
] as const)(
  '[AC-B2-06k-U#2] %s：没有配置行按登记默认值，无法识别的值按不补投',
  async (_, values, sent) => {
    const f = setup([withdrawal('a', 3 * HOUR)]);
    for (const [key, value] of Object.entries(values)) f.settings.set(key, value);
    await expect(f.scan()).resolves.toEqual({ scanned: 1, enqueued: sent ? 1 : 0, manual: 0 });
    expect(f.sentIds()).toEqual(sent ? ['a'] : []);
    expect(f.warned(RECOVERED)).toHaveLength(sent ? 1 : 0);
    expect(f.statements.every((text) => /^select/i.test(text.trim()))).toBe(true);
  },
);

it('[AC-B2-06k-U#3] 满 24 小时的每轮汇总成一条升级告警（单数、单号、「账单未核」），差 1 毫秒的不列入', async () => {
  const f = setup([
    withdrawal('edge', 24 * HOUR),
    withdrawal('early', 24 * HOUR - 1),
    withdrawal('old', 90 * HOUR),
  ]);
  const summary = { count: 2, withdrawal_ids: ['edge', 'old'], bill_check: '账单未核' };
  for (let round = 1; round <= 3; round += 1) {
    await f.scan();
    expect(f.warned(OVERDUE)).toEqual(Array.from({ length: round }, () => summary));
    expect(f.warned(RECOVERED)).toHaveLength(3 * round);
  }
});

it('[AC-B2-06k-U#4] 当次没有补投也发升级告警：开关关着、任务还在排队、账单里已有该单号', async () => {
  const closed = setup([withdrawal('a', 24 * HOUR), withdrawal('b', 30 * HOUR)]);
  closed.settings.set('payout.enabled', false);
  await closed.scan();
  expect(closed.sentIds()).toEqual([]);
  expect(closed.warned(OVERDUE)).toEqual([
    { count: 2, withdrawal_ids: ['a', 'b'], bill_check: '账单未核' },
  ]);

  const waiting = setup([
    withdrawal('queued', 24 * HOUR),
    withdrawal('billed', 24 * HOUR, { billedIn: APP }),
  ]);
  waiting.jobs.add('queued:3:review');
  await waiting.scan();
  expect(waiting.sentIds()).toEqual([]);
  expect(waiting.warned(OVERDUE)).toEqual([
    { count: 2, withdrawal_ids: ['queued', 'billed'], bill_check: '账单未核' },
  ]);
});

it('[AC-B2-06k-U#5] 没有满 24 小时的单时不发升级告警', async () => {
  const f = setup([withdrawal('a', 3 * HOUR)]);
  await f.scan();
  expect(f.warned(RECOVERED)).toHaveLength(1);
  expect(f.warned(OVERDUE)).toEqual([]);
});

it('[AC-B2-06k-U#6] 账单里已有该商户单号的只告警「账单未核」、不补投，同轮其余单照常', async () => {
  const f = setup([
    withdrawal('billed', 3 * HOUR, { billedIn: APP }),
    withdrawal('b', 3 * HOUR),
    withdrawal('elsewhere', 3 * HOUR, { billedIn: 'other-app' }),
  ]);
  await expect(f.scan()).resolves.toEqual({ scanned: 3, enqueued: 2, manual: 0 });
  expect(f.sentIds()).toEqual(['b', 'elsewhere']);
  expect(f.warned(BILLED)).toEqual([
    { withdrawal_id: 'billed', out_biz_no: 'Wbilled', bill_check: '账单未核' },
  ]);
});

it.each(['a:3', 'a:3:review', 'a:3:release'])(
  '[AC-B2-06k-U#7] 本次执行的任务 %s 还在时不补投，别的执行序号的任务不算',
  async (key) => {
    const live = setup([withdrawal('a', 3 * HOUR)]);
    live.jobs.add(key);
    await live.scan();
    expect(live.sentIds()).toEqual([]);
    expect(live.logger.warn).not.toHaveBeenCalled();

    const other = setup([withdrawal('a', 3 * HOUR)]);
    other.jobs.add(key.replace('a:3', 'a:2'));
    await other.scan();
    expect(other.sentIds()).toEqual(['a']);
  },
);

it('[AC-B2-06k-U#8] 等到行锁后按最新状态重查：期间有了转账尝试、被退回或转人工的不补投也不告警，没变的照常', async () => {
  const f = setup([
    withdrawal('attempted', 30 * HOUR, { whileWaiting: (row) => void (row.attempted = true) }),
    withdrawal('returned', 30 * HOUR, { whileWaiting: (row) => void (row.status = 'APPROVED') }),
    withdrawal('manual', 30 * HOUR, { whileWaiting: (row) => void (row.needs_manual = true) }),
    withdrawal('same', 30 * HOUR),
  ]);
  await expect(f.scan()).resolves.toEqual({ scanned: 4, enqueued: 1, manual: 0 });
  expect(f.sentIds()).toEqual(['same']);
  expect(f.warned(RECOVERED)).toHaveLength(1);
  expect(f.warned(OVERDUE)).toEqual([
    { count: 1, withdrawal_ids: ['same'], bill_check: '账单未核' },
  ]);
  expect(f.logger.warn).toHaveBeenCalledTimes(2);
});

it('[AC-B2-06k-U#9] 队列答已有同键任务时不计数、不发补投告警', async () => {
  const f = setup([withdrawal('a', 3 * HOUR)]);
  f.send.mockResolvedValue(null);
  await expect(f.scan()).resolves.toEqual({ scanned: 1, enqueued: 0, manual: 0 });
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.logger.warn).not.toHaveBeenCalled();
});

it('[AC-B2-06k-U#10] 查询补投与转账补投各有一张出错：其余照常，升级告警仍含出错的单，最后抛第一个错误', async () => {
  const f = setup(
    [withdrawal('unread', 24 * HOUR, { app_id: 'other-app' }), withdrawal('b', 3 * HOUR)],
    { querying: ['q1', 'q2'] },
  );
  const refused = new RangeError('synthetic refusal');
  f.send.mockImplementation(async (_queue, _name, payload) => {
    if (payload['withdrawal_id'] === 'q1') throw refused;
    return 'job';
  });
  f.configValue.mockImplementation(async (appId) => {
    if (appId === 'other-app') throw new TypeError('synthetic read failure');
    return null;
  });

  await expect(f.scan()).rejects.toBe(refused);
  expect(f.send.mock.calls.map((call) => [call[1], call[2]['withdrawal_id']])).toEqual([
    ['query', 'q1'],
    ['query', 'q2'],
    ['transfer', 'b'],
  ]);
  expect(f.warned('payout_recovery_withdrawal_failed')).toEqual([
    { withdrawal_id: 'q1', error_name: 'RangeError' },
    { withdrawal_id: 'unread', error_name: 'TypeError' },
  ]);
  expect(f.warned(OVERDUE)).toEqual([
    { count: 1, withdrawal_ids: ['unread'], bill_check: '账单未核' },
  ]);
});

it('[AC-B2-06k-U#18] 开关逐单读取：一轮扫描途中关掉打款，之后的单不再补投', async () => {
  const f = setup([withdrawal('a', 3 * HOUR), withdrawal('b', 3 * HOUR)]);
  f.send.mockImplementation(async () => {
    f.settings.set('payout.enabled', false);
    return 'job';
  });
  await expect(f.scan()).resolves.toEqual({ scanned: 2, enqueued: 1, manual: 0 });
  expect(f.sentIds()).toEqual(['a']);
});

it.each(['a:3', 'a:3:review', 'a:3:release'])(
  '[AC-B2-06k-U#19] 账单里已有该商户单号的，本次执行的任务 %s 还在时也告警一次，仍不补投',
  async (key) => {
    const f = setup([withdrawal('a', 12 * HOUR, { billedIn: APP })]);
    f.jobs.add(key);
    f.settings.set('payout.enabled', false);
    for (let round = 1; round <= 2; round += 1) {
      await expect(f.scan()).resolves.toEqual({ scanned: 1, enqueued: 0, manual: 0 });
      expect(f.warned(BILLED)).toEqual(
        Array.from({ length: round }, () => ({
          withdrawal_id: 'a',
          out_biz_no: 'Wa',
          bill_check: '账单未核',
        })),
      );
      expect(f.logger.warn).toHaveBeenCalledTimes(round);
    }
    expect(f.sentIds()).toEqual([]);
  },
);

it.each([
  ['取行锁', 'for no key update'],
  ['查转账尝试', 'from "app"."payout_attempts" where'],
] as const)(
  '[AC-B2-06k-U#20] 初筛已满 24 小时、逐单复核时%s失败的，在同一条汇总里与已确认的分开列出',
  async (_, statement) => {
    const f = setup([
      withdrawal('unread', 24 * HOUR),
      withdrawal('early', 24 * HOUR - 1),
      withdrawal('old', 30 * HOUR),
    ]);
    const refused = new TypeError('synthetic read failure');
    f.faults.statement = (text, params) => {
      if (text.includes(statement) && !params.includes('old')) throw refused;
    };
    await expect(f.scan()).rejects.toBe(refused);
    expect(f.sentIds()).toEqual(['old']);
    expect(f.warned(FAILED).map((fields) => fields['withdrawal_id'])).toEqual(['unread', 'early']);
    expect(f.warned(OVERDUE)).toEqual([
      {
        count: 1,
        withdrawal_ids: ['old'],
        unconfirmed_count: 1,
        unconfirmed_withdrawal_ids: ['unread'],
        bill_check: '账单未核',
      },
    ]);
  },
);

it('[AC-B2-06k-U#21] 当轮只有复核失败的单时也有汇总；锁内已读到尝试或状态变化的，之后出错也不列入', async () => {
  const f = setup([
    withdrawal('attempted', 30 * HOUR, { whileWaiting: (row) => void (row.attempted = true) }),
    withdrawal('returned', 30 * HOUR, { whileWaiting: (row) => void (row.status = 'APPROVED') }),
    withdrawal('unread', 30 * HOUR),
  ]);
  const refused = new Error('synthetic failure');
  f.faults.statement = (text, params) => {
    if (text.includes('for no key update') && params.includes('unread')) throw refused;
  };
  f.faults.commit = () => {
    throw refused;
  };
  await expect(f.scan()).rejects.toBe(refused);
  expect(f.warned(FAILED)).toHaveLength(3);
  expect(f.warned(OVERDUE)).toEqual([
    {
      count: 0,
      withdrawal_ids: [],
      unconfirmed_count: 1,
      unconfirmed_withdrawal_ids: ['unread'],
      bill_check: '账单未核',
    },
  ]);
});

it('[AC-B2-06k-U#22] 补投告警写在事务提交之后，提交失败的不写也不计数，其余单照常', async () => {
  const sound = setup([withdrawal('a', 3 * HOUR)]);
  await expect(sound.scan()).resolves.toEqual({ scanned: 1, enqueued: 1, manual: 0 });
  expect(sound.events).toEqual(['commit', RECOVERED]);

  const f = setup([withdrawal('lost', 24 * HOUR), withdrawal('b', 3 * HOUR)]);
  const refused = new Error('synthetic commit failure');
  f.faults.commit = (id) => {
    if (id === 'lost') throw refused;
  };
  await expect(f.scan()).rejects.toBe(refused);
  expect(f.sentIds()).toEqual(['lost', 'b']);
  expect(f.warned(RECOVERED).map((fields) => fields['withdrawal_id'])).toEqual(['b']);
  expect(f.warned(FAILED)).toEqual([{ withdrawal_id: 'lost', error_name: 'Error' }]);
  // Enqueued but not known to be committed: said so, not as sent.
  expect(f.warned('payout_transfer_recovery_unconfirmed')).toEqual([
    expect.objectContaining({ withdrawal_id: 'lost', bill_check: '账单未核' }),
  ]);
  expect(f.warned(OVERDUE)).toEqual([
    { count: 1, withdrawal_ids: ['lost'], bill_check: '账单未核' },
  ]);
});

it('[AC-B2-06k-U#23] 查询恢复与转账补投的清单各自读取：一类读不到时另一类照常，最后抛第一个错误', async () => {
  const querying = new RangeError('synthetic read failure');
  const unsent = new TypeError('synthetic read failure');
  const run = async (broken: { querying: boolean; unsent: boolean }) => {
    const f = setup([withdrawal('old', 24 * HOUR)], { querying: ['q1'] });
    f.faults.statement = (text) => {
      if (!text.includes('from "app"."withdrawals" as "w"')) return;
      if (text.includes('not exists') ? broken.unsent : broken.querying)
        throw text.includes('not exists') ? unsent : querying;
    };
    const error: unknown = await f.scan().then(
      () => undefined,
      (reason: unknown) => reason,
    );
    return { f, error };
  };

  const first = await run({ querying: true, unsent: false });
  expect(first.error).toBe(querying);
  expect(first.f.sentIds()).toEqual(['old']);
  expect(first.f.warned(RECOVERED)).toHaveLength(1);
  expect(first.f.warned(OVERDUE)).toHaveLength(1);
  expect(first.f.warned('payout_recovery_read_failed')).toEqual([
    { part: 'query', error_name: 'RangeError' },
  ]);

  const second = await run({ querying: false, unsent: true });
  expect(second.error).toBe(unsent);
  expect(second.f.sentIds()).toEqual(['q1']);
  expect(second.f.warned('payout_recovery_read_failed')).toEqual([
    { part: 'transfer', error_name: 'TypeError' },
  ]);

  const both = await run({ querying: true, unsent: true });
  expect(both.error).toBe(querying);
  expect(both.f.sentIds()).toEqual([]);
  expect(both.f.warned('payout_recovery_read_failed')).toHaveLength(2);
});

it.each([
  ['payout.enabled', { invalid: true }],
  ['payout.queue_paused', 'maybe'],
] as const)(
  '[AC-B2-06k-U#24] %s 的值无法识别时，日志写明按关闭处理，不写成采用默认值',
  async (key, value) => {
    const f = setup([withdrawal('a', 3 * HOUR)]);
    f.settings.set(key, value);
    await f.scan();
    expect(f.sentIds()).toEqual([]);
    expect(f.logger.warn.mock.calls).toEqual([
      [{ app_id: APP, config_key: key }, 'payout_transfer_recovery_switch_unrecognized'],
    ]);
  },
);

it('[AC-B2-06k-U#25] 补投入队后、事务提交前先记一行 info，提交后才告警；没入队的不记', async () => {
  const f = setup([withdrawal('a', 3 * HOUR), withdrawal('kept', 3 * HOUR)]);
  const enqueued = 'payout_transfer_recovery_enqueued';
  const lines: unknown[] = [];
  f.logger.info.mockImplementation((fields, message) => {
    if (message !== enqueued) return;
    lines.push(fields);
    f.events.push(message);
  });
  f.send.mockImplementation(async (_queue, _job, payload) =>
    payload['withdrawal_id'] === 'kept' ? null : 'job',
  );
  await expect(f.scan()).resolves.toEqual({ scanned: 2, enqueued: 1, manual: 0 });
  expect(f.events).toEqual([enqueued, 'commit', RECOVERED, 'commit']);
  expect(lines).toEqual([{ withdrawal_id: 'a', out_biz_no: 'Wa', execute_seq: 3 }]);
  expect(f.logger.warn).toHaveBeenCalledTimes(1);
});

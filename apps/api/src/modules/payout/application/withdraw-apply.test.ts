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
import { afterEach, expect, it, vi } from 'vitest';
import type { Ledger } from '../../ledger/index.ts';
import { FixedClock } from '../../platform/index.ts';
import { reviewDeadline } from '../domain/review-deadline.ts';
import type { WithdrawRiskFlag } from '../domain/risk-flags.ts';
import {
  CALENDAR_KEYS,
  createWithdrawApply,
  readReviewCalendars,
  type WithdrawAccountGate,
  type WithdrawApplyResult,
  type WithdrawBlockedHits,
  type WithdrawPayeeSnapshot,
} from './withdraw-apply.ts';
import type { OpenPayoutMethodsPort, WithdrawRulesOptions } from './withdraw-rules.ts';

const APP_ID = 'calendar_unit';
// Only passed through to the port.
const HANDLE = {} as Kysely<DB>;
const FROM = new Date('2026-10-01T12:00:00+08:00');
const CALENDAR = {
  holidays: ['2026-10-02', '2026-10-06'],
  makeupWorkdays: ['2026-10-03', '2026-10-04'],
};

/** Per-key reads that pair an old holiday list with the new make-up list (a save in between). */
type Read = (
  appId: string,
  key: string,
  handle: Kysely<DB>,
) => Promise<{ value: unknown; version: number }>;
type BatchRead = (
  appId: string,
  keys: readonly string[],
  handle: Kysely<DB>,
) => Promise<Map<string, { value: unknown; version: number }>>;

const mixedRead: Read = (_appId, key) => {
  return Promise.resolve(
    key === CALENDAR_KEYS.holidays(2026)
      ? { value: ['2026-10-05'], version: 1 }
      : { value: CALENDAR.makeupWorkdays, version: 2 },
  );
};

function batch(values: Readonly<Record<string, unknown>>) {
  return vi.fn<BatchRead>((_appId, keys) =>
    Promise.resolve(
      new Map(
        keys.filter((key) => key in values).map((key) => [key, { value: values[key], version: 2 }]),
      ),
    ),
  );
}

it('[AC-B1-34s#7] with a batch read the year two keys come from one call on the handle, taken whole', async () => {
  const config = {
    configValue: vi.fn<Read>(mixedRead),
    configValues: batch({
      [CALENDAR_KEYS.holidays(2026)]: CALENDAR.holidays,
      [CALENDAR_KEYS.makeupWorkdays(2026)]: CALENDAR.makeupWorkdays,
    }),
  };
  const logger = { warn: vi.fn() };
  expect(await readReviewCalendars({ config, logger }, HANDLE, APP_ID, FROM)).toStrictEqual({
    2026: CALENDAR,
  });
  expect(config.configValues).toHaveBeenCalledExactlyOnceWith(
    APP_ID,
    [CALENDAR_KEYS.holidays(2026), CALENDAR_KEYS.makeupWorkdays(2026)],
    HANDLE,
  );
  expect(config.configValue).not.toHaveBeenCalled();
  expect(logger.warn).not.toHaveBeenCalled();
});

it('[AC-B1-34s#7] a key the batch read does not return leaves the year unconfigured, never read on its own', async () => {
  const config = {
    configValue: vi.fn<Read>(mixedRead),
    configValues: batch({ [CALENDAR_KEYS.holidays(2026)]: CALENDAR.holidays }),
  };
  const logger = { warn: vi.fn() };
  expect(await readReviewCalendars({ config, logger }, HANDLE, APP_ID, FROM)).toStrictEqual({});
  expect(config.configValue).not.toHaveBeenCalled();
  expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
    { app_id: APP_ID, year: 2026 },
    'workday_calendar_unconfigured',
  );
});

it('[AC-B1-34s#7] a deadline reaching into January reads both years in one call', async () => {
  const config = { configValue: vi.fn<Read>(mixedRead), configValues: batch({}) };
  const logger = { warn: vi.fn() };
  const result = await readReviewCalendars(
    { config, logger },
    HANDLE,
    APP_ID,
    new Date('2026-12-31T20:00:00+08:00'),
  );
  expect(result).toStrictEqual({});
  expect(config.configValues.mock.calls.map(([, keys]) => keys)).toEqual([
    [
      CALENDAR_KEYS.holidays(2026),
      CALENDAR_KEYS.makeupWorkdays(2026),
      CALENDAR_KEYS.holidays(2027),
      CALENDAR_KEYS.makeupWorkdays(2027),
    ],
  ]);
  expect(config.configValue).not.toHaveBeenCalled();
  expect(logger.warn.mock.calls).toEqual([
    [{ app_id: APP_ID, year: 2026 }, 'workday_calendar_unconfigured'],
    [{ app_id: APP_ID, year: 2027 }, 'workday_calendar_unconfigured'],
  ]);
});

it('[AC-B1-34s#7] a batch save between the reads of two years is seen whole: the deadline is the old or the new one', async () => {
  // B1-34s (D10-3115). OLD wrongly lists 2026-12-31 as a holiday and misses 2027-01-01; one save
  // corrects both. From Thu 2026-12-31 20:00: whole OLD gives 2027-01-02 00:00, whole NEW
  // 2027-01-04 20:00; OLD 2026 with NEW 2027 (one call per year) drops both days: 2027-01-05 00:00.
  const OLD: Readonly<Record<string, readonly string[]>> = {
    [CALENDAR_KEYS.holidays(2026)]: ['2026-12-31'],
    [CALENDAR_KEYS.makeupWorkdays(2026)]: [],
    [CALENDAR_KEYS.holidays(2027)]: [],
    [CALENDAR_KEYS.makeupWorkdays(2027)]: [],
  };
  const NEW: Readonly<Record<string, readonly string[]>> = {
    [CALENDAR_KEYS.holidays(2026)]: [],
    [CALENDAR_KEYS.makeupWorkdays(2026)]: [],
    [CALENDAR_KEYS.holidays(2027)]: ['2027-01-01'],
    [CALENDAR_KEYS.makeupWorkdays(2027)]: [],
  };
  let calls = 0;
  const configValues = vi.fn<BatchRead>((_appId, keys) => {
    const saved = calls === 0 ? OLD : NEW;
    calls += 1;
    return Promise.resolve(
      new Map(
        keys.filter((key) => key in saved).map((key) => [key, { value: saved[key], version: 2 }]),
      ),
    );
  });
  const config = { configValue: vi.fn<Read>(mixedRead), configValues };
  const logger = { warn: vi.fn() };
  const from = new Date('2026-12-31T20:00:00+08:00');
  const calendars = await readReviewCalendars({ config, logger }, HANDLE, APP_ID, from);
  expect(reviewDeadline(from, calendars).toISOString()).toBe('2027-01-01T16:00:00.000Z');
  expect(calendars).toStrictEqual({
    2026: { holidays: ['2026-12-31'], makeupWorkdays: [] },
    2027: { holidays: [], makeupWorkdays: [] },
  });
  expect(configValues).toHaveBeenCalledTimes(1);
  expect([...configValues.mock.calls[0]![1]].sort()).toEqual(Object.keys(OLD).sort());
  expect(configValues.mock.calls[0]![2]).toBe(HANDLE);
  expect(config.configValue).not.toHaveBeenCalled();
  expect(logger.warn).not.toHaveBeenCalled();
});

it('[AC-B1-34s#7] without a batch read each key of the year is read once on the handle', async () => {
  const configValue = vi.fn<Read>((_appId, key) =>
    Promise.resolve({
      value: key === CALENDAR_KEYS.holidays(2026) ? CALENDAR.holidays : CALENDAR.makeupWorkdays,
      version: 2,
    }),
  );
  const logger = { warn: vi.fn() };
  expect(
    await readReviewCalendars({ config: { configValue }, logger }, HANDLE, APP_ID, FROM),
  ).toStrictEqual({ 2026: CALENDAR });
  expect(configValue.mock.calls).toEqual([
    [APP_ID, CALENDAR_KEYS.holidays(2026), HANDLE],
    [APP_ID, CALENDAR_KEYS.makeupWorkdays(2026), HANDLE],
  ]);
});

// B2-05u (Codex money review r1 S1; BR-WDR-07 ④ re-runs BR-WDR-03 ⑤ under the locks): the
// open-method set is read again under the member's locks. A scripted database records every
// statement; the ports are fakes (nothing of identity).
const METHODS_KEY = 'withdraw.payout_methods';
const APPLY_ACTOR = {
  appId: 'b2_05u_apply_unit',
  userId: '00000000-0000-7000-8000-000000000001',
  deviceId: 'device-1',
};
const PAYEE_HMAC = 'a'.repeat(64);
const applyHandles: Kysely<DB>[] = [];
afterEach(async (): Promise<void> => {
  await Promise.all(applyHandles.splice(0).map((db) => db.destroy()));
});

type ConfigRead = (
  appId: string,
  key: string,
  handle: Kysely<DB>,
) => Promise<{ value: unknown; version: number } | null>;

const BLOCKED_HIT = { dimension: 'payee', value_hmac: 'hmac', rule_id: 'rule-1' };

/** A bound payee account of the scripted member (B2-05v). */
interface BoundAccount {
  method: 'alipay' | 'bank_card';
  hmac: string;
  /** B2-05v (D10-3619): the binding row's id; a rebind back to the same account is a new row. */
  id?: string;
}

/**
 * `methods[i]` is the open set the i-th read of withdraw.payout_methods returns (the last one
 * repeats): the first pass reads it once, the locked re-read once more.
 * B2-05v: `rebinds[k]` becomes the member's current account just before the k-th users lock
 * (0-based) is taken — a rebind committed between the first pass and the locks; identity's
 * subject reader and the snapshot both read the current account. `config` adds values by key.
 * B2-05v (D10-3619): `bindingIds.reader` gives the subject reader a bindingIdOf method (like
 * identity's: it knows the row id of each object its `read` returned, that very object only),
 * `bindingIds.snapshot` makes the snapshot carry binding_id (both the current row's id);
 * `copyRead` makes the subject reader hand back a copy of what it read (bindingIdOf then knows
 * nothing); `riskFlags` wires a risk-flag port. `order` records the subject reads (with the row
 * id read), the bindingIdOf answers and the risk-flag computes; `subjectReads` keeps every object
 * the subject reader returned.
 */
async function applyHarness(
  methods: readonly (readonly string[])[],
  script: {
    rebinds?: readonly (BoundAccount | undefined)[];
    config?: Readonly<Record<string, unknown>>;
    bindingIds?: { reader: boolean; snapshot: boolean };
    riskFlags?: boolean;
    copyRead?: boolean;
    accountGate?: WithdrawAccountGate;
    /** The member is on the blocklist: every read names this hit; the port records it here. */
    blockedHits?: WithdrawBlockedHits;
  } = {},
) {
  const statements: string[] = [];
  const parameters: unknown[] = [];
  const order: string[] = [];
  const driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  connection.executeQuery = async <R>(query: CompiledQuery): Promise<QueryResult<R>> => {
    statements.push(query.sql);
    parameters.push(...query.parameters);
    return {
      rows: [],
      numAffectedRows: query.sql.startsWith('insert') ? 1n : undefined,
    } as QueryResult<R>;
  };
  driver.acquireConnection = async (): Promise<typeof connection> => connection;
  const db = new Kysely<DB>({
    dialect: {
      createDriver: () => driver,
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (handle) => new PostgresIntrospector(handle),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  applyHandles.push(db);
  const clock = new FixedClock('2026-10-01T04:00:00.000Z');
  let methodReads = 0;
  const configValue = vi.fn<ConfigRead>(
    (_appId, key): Promise<{ value: unknown; version: number } | null> => {
      if (key !== METHODS_KEY) {
        const extra = script.config ?? {};
        return Promise.resolve(key in extra ? { value: extra[key], version: 1 } : null);
      }
      const value = methods[Math.min(methodReads, methods.length - 1)];
      methodReads += 1;
      return Promise.resolve({ value, version: 1 });
    },
  );
  const port: OpenPayoutMethodsPort = {
    key: METHODS_KEY,
    defaults: new Set(['alipay', 'bank_card']),
    parse: (value: unknown): ReadonlySet<string> | null =>
      Array.isArray(value) ? new Set<string>(value as string[]) : null,
  };
  let bound: BoundAccount = { method: 'alipay', hmac: PAYEE_HMAC, id: 'binding-1' };
  type Subject = { payout_method: 'alipay' | 'bank_card'; payee_name: string; payee_hmac: string };
  const rowIds = new WeakMap<object, string>();
  const subjectReads: Subject[] = [];
  const readSubject = vi.fn(async (): Promise<Subject> => {
    const answer: Subject = {
      payout_method: bound.method,
      payee_name: '阿·甲',
      payee_hmac: bound.hmac,
    };
    if (bound.id !== undefined) rowIds.set(answer, bound.id);
    order.push(`read:${String(bound.id)}`);
    const handed = script.copyRead === true ? { ...answer } : answer;
    subjectReads.push(handed);
    return handed;
  });
  const bindingIdOf = vi.fn((subject: object): string | undefined => {
    const id = rowIds.get(subject);
    order.push(`bindingIdOf:${String(id)}`);
    return id;
  });
  // Untyped: pino's overloaded warn is what the port declares.
  const warn = vi.fn();
  const rules: WithdrawRulesOptions = {
    clock,
    logger: { warn },
    config: { configValue },
    risk: {
      read: vi.fn(
        async (): Promise<Map<string, { state: 'normal'; frozen_until: null }>> =>
          new Map([[APPLY_ACTOR.userId, { state: 'normal' as const, frozen_until: null }]]),
      ),
    },
    appeal: { read: vi.fn(async (): Promise<null> => null) },
    blocklist: {
      read: vi.fn(async (): Promise<null> => null),
      ...(script.blockedHits === undefined
        ? {}
        : { match: async () => ({ risk_msg_code: 'blocked', hit: BLOCKED_HIT }) }),
    },
    reverify: { check: vi.fn(async (): Promise<null> => null) },
    realname: {
      read: vi.fn(async (): Promise<'verified'> => 'verified' as const),
      verified: vi.fn(
        async (): Promise<{
          name: string;
          birth_date: string;
          provider: string;
          verified_at: Date;
        }> => ({
          name: '阿·甲',
          birth_date: '1990-01-01',
          provider: 'synthetic',
          verified_at: clock.now(),
        }),
      ),
    },
    subject: {
      read: readSubject,
      ...(script.bindingIds?.reader === true ? { bindingIdOf } : {}),
    },
    laborAgreementSigned: vi.fn(async (): Promise<boolean> => true),
    ledger: {
      getBalances: vi.fn(async (): ReturnType<Ledger['getBalances']> => [
        {
          app_id: APPLY_ACTOR.appId,
          user_id: APPLY_ACTOR.userId,
          account_id: 'account-1',
          available_fen: 10000n,
          frozen_fen: 0n,
          version: 1n,
          negative_since: null,
        },
      ]),
    },
    holds: { read: vi.fn(async (): Promise<[]> => []) },
    usage: {
      read: vi.fn(
        async (): Promise<{
          daily_count: number;
          monthly_count: number;
          payee_daily_count: number;
          payee_daily_other_users: number;
          monthly_amount_fen: bigint;
        }> => ({
          daily_count: 0,
          monthly_count: 0,
          payee_daily_count: 0,
          payee_daily_other_users: 0,
          monthly_amount_fen: 0n,
        }),
      ),
    },
    selfPurchase: {
      read: vi.fn(async (): Promise<{ count: number; amount_fen: bigint }> => ({
        count: 0,
        amount_fen: 0n,
      })),
    },
    feeTax: {
      calculate: vi.fn(
        async (
          _handle: Kysely<DB>,
          input: { amountFen: bigint },
        ): Promise<{ fee_fen: bigint; tax_fen: bigint; net_fen: bigint }> => ({
          fee_fen: 0n,
          tax_fen: 0n,
          net_fen: input.amountFen,
        }),
      ),
    },
    openPayoutMethods: port,
  };
  const lockBalances = vi.fn(
    async (): Promise<{ user_id: string; account_id: string; available_fen: bigint }[]> => [
      { user_id: APPLY_ACTOR.userId, account_id: 'account-1', available_fen: 10000n },
    ],
  );
  const post = vi.fn(async (): Promise<void> => undefined);
  const ledger = { lockBalances, post } as unknown as Ledger;
  let locks = 0;
  const lockUsersForUpdate = vi.fn(async (): Promise<ReadonlySet<string>> => {
    const rebind = script.rebinds?.[locks];
    locks += 1;
    if (rebind !== undefined) bound = rebind;
    return new Set([APPLY_ACTOR.userId]);
  });
  const snapshot = (): WithdrawPayeeSnapshot => ({
    payout_method: bound.method,
    payee_name: '阿·甲',
    payee_account_cipher: Buffer.from('cipher'),
    payee_hmac: bound.hmac,
    bank_name: bound.method === 'bank_card' ? '合成银行' : null,
    account: bound.method === 'bank_card' ? '6222020000000001' : '13800138000',
    ...(script.bindingIds?.snapshot === true && bound.id !== undefined
      ? { binding_id: bound.id }
      : {}),
  });
  const compute = vi.fn(async (): Promise<readonly WithdrawRiskFlag[]> => {
    order.push('riskFlags');
    return [];
  });
  const service = createWithdrawApply({
    rules,
    ledger,
    lockUsersForUpdate,
    snapshot: { read: vi.fn(async (): Promise<WithdrawPayeeSnapshot> => snapshot()) },
    outBizNo: (): string => `W${'A'.repeat(20)}`,
    ...(script.riskFlags === true ? { riskFlags: { compute } } : {}),
    ...(script.accountGate === undefined ? {} : { accountGate: script.accountGate }),
    ...(script.blockedHits === undefined ? {} : { blockedHits: script.blockedHits }),
  });
  const apply = (input: { stepUpValid?: boolean } = {}): Promise<WithdrawApplyResult> =>
    db
      .transaction()
      .execute((trx): Promise<WithdrawApplyResult> =>
        service.apply(trx, { ...APPLY_ACTOR, amountFen: 1000n, stepUpValid: true, ...input }),
      );
  const methodReadCount = (): number =>
    configValue.mock.calls.filter(([, key]) => key === METHODS_KEY).length;
  return {
    apply,
    statements,
    parameters,
    order,
    readSubject,
    subjectReads,
    bindingIdOf,
    compute,
    post,
    lockUsersForUpdate,
    lockBalances,
    methodReadCount,
    warn,
  };
}

const insertsWithdrawal = (statements: readonly string[]): boolean =>
  statements.some((text) => text.startsWith('insert into "app"."withdrawals"'));

it('[AC-B2-05u#2] 初判时支付宝开放、锁内重读时已只开放银行卡：返回 30305，不建提现单、不写冻结凭证', async () => {
  const h = await applyHarness([['alipay', 'bank_card'], ['bank_card']]);
  expect(await h.apply()).toStrictEqual({ code: 30305, data: {} });
  // Refused under the locks (the first pass passed): the open set was read twice.
  expect(h.lockUsersForUpdate).toHaveBeenCalledTimes(1);
  expect(h.methodReadCount()).toBe(2);
  expect(insertsWithdrawal(h.statements)).toBe(false);
  expect(h.post).not.toHaveBeenCalled();
});

it('[AC-B2-05u#2] 初判与锁内重读时支付宝都开放：照常建 PENDING_REVIEW 提现单并写冻结凭证', async () => {
  const h = await applyHarness([['alipay', 'bank_card']]);
  const result = await h.apply();
  expect(result).toMatchObject({
    code: 0,
    data: { status: 'PENDING_REVIEW', amount_fen: 1000, payout_channel: 'alipay' },
  });
  expect(h.methodReadCount()).toBe(2);
  expect(insertsWithdrawal(h.statements)).toBe(true);
  expect(h.post).toHaveBeenCalledTimes(1);
  expect(h.post).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ appId: APPLY_ACTOR.appId, bizType: 'withdrawal' }),
  );
});

// B2-05v (D10-3590; rule-test review r1 S2): the account compared with the snapshot is HMAC and
// method together. Same HMAC, method rebound from alipay to bank_card before the users lock: the
// pass is rolled back and run again, and the second first pass judges ⑨ with bank_card's cap.
const PASS_ROLLBACK = 'ROLLBACK TO SAVEPOINT payout_withdrawal_pass';
const BANK_SAME_HMAC: BoundAccount = { method: 'bank_card', hmac: PAYEE_HMAC };
const rollbacks = (statements: readonly string[]): number =>
  statements.filter((text): boolean => text === PASS_ROLLBACK).length;

it('[AC-B2-05v#5] 同一 HMAC 换成银行卡且银行卡上限足够：整遍回滚重跑，users 锁拿两次，按银行卡建单', async (): Promise<void> => {
  const h = await applyHarness([['alipay', 'bank_card']], {
    rebinds: [BANK_SAME_HMAC],
    config: {
      'withdraw.method_max_amount_fen.alipay': 2000,
      'withdraw.method_max_amount_fen.bank_card': 2000,
    },
  });
  const result = await h.apply();
  expect(result).toMatchObject({
    code: 0,
    data: { status: 'PENDING_REVIEW', amount_fen: 1000, payout_channel: 'bank_card' },
  });
  expect(h.lockUsersForUpdate).toHaveBeenCalledTimes(2);
  expect(rollbacks(h.statements)).toBe(1);
  expect(
    h.statements.filter((text): boolean => text.startsWith('insert into "app"."withdrawals"')),
  ).toHaveLength(1);
  expect(h.post).toHaveBeenCalledTimes(1);
});

it('[AC-B2-05v#5] 同一 HMAC 换成银行卡且银行卡上限低于申请额：第二遍初判按银行卡上限返回 30303，不建单不冻结', async (): Promise<void> => {
  const h = await applyHarness([['alipay', 'bank_card']], {
    rebinds: [BANK_SAME_HMAC],
    config: {
      'withdraw.method_max_amount_fen.alipay': 2000,
      'withdraw.method_max_amount_fen.bank_card': 500,
    },
  });
  expect(await h.apply()).toStrictEqual({ code: 30303, data: { reason: 'above_method_max' } });
  // Pass 1 took the users lock and was rolled back; pass 2 refused before any lock.
  expect(h.lockUsersForUpdate).toHaveBeenCalledTimes(1);
  expect(rollbacks(h.statements)).toBe(1);
  expect(insertsWithdrawal(h.statements)).toBe(false);
  expect(h.post).not.toHaveBeenCalled();
});

it('[AC-B2-05v#6] 三遍账号都变（只换方式）：返回 50001，不建单不冻结，只打一条不带账号的 warn', async (): Promise<void> => {
  const h = await applyHarness([['alipay', 'bank_card']], {
    rebinds: [BANK_SAME_HMAC, { method: 'alipay', hmac: PAYEE_HMAC }, BANK_SAME_HMAC],
  });
  expect(await h.apply()).toStrictEqual({ code: 50001, data: {} });
  expect(h.lockUsersForUpdate).toHaveBeenCalledTimes(3);
  expect(rollbacks(h.statements)).toBe(3);
  expect(insertsWithdrawal(h.statements)).toBe(false);
  expect(h.post).not.toHaveBeenCalled();
  expect(
    h.warn.mock.calls.filter(
      ([, message]): boolean => message === 'withdraw_payee_changed_retry_exhausted',
    ),
  ).toEqual([
    [{ user_id: APPLY_ACTOR.userId, passes: 3 }, 'withdraw_payee_changed_retry_exhausted'],
  ]);
  expect(JSON.stringify(h.warn.mock.calls)).not.toContain(PAYEE_HMAC);
});

it('[AC-B2-05v#4] 账号未变：只走一遍，users 锁拿一次，不回滚', async (): Promise<void> => {
  const h = await applyHarness([['alipay', 'bank_card']]);
  expect((await h.apply()).code).toBe(0);
  expect(h.lockUsersForUpdate).toHaveBeenCalledTimes(1);
  expect(rollbacks(h.statements)).toBe(0);
});

// B2-05v (Codex money reviews r1 S1-1 and r2 S1, D10-3619): an account rebound away and back is a
// new binding row with the same HMAC and method. The first pass's binding row id is the one the
// subject reader gives (bindingIdOf) for the very object its `read` returned to the first pass —
// the same SELECT as the account judged — and is compared with the snapshot's binding_id when both
// sides have one; either side without one compares the HMAC and the method only.
const SAME_ACCOUNT_NEW_ROW: BoundAccount = { method: 'alipay', hmac: PAYEE_HMAC, id: 'binding-2' };
const BOTH_IDS = { reader: true, snapshot: true } as const;

it('[AC-B2-05v#11-UNIT#1] 两边都带绑定行 id 且不同（HMAC 与方式相同）：整遍回滚重跑，users 锁拿两次，第二遍按新绑定建单', async (): Promise<void> => {
  const h = await applyHarness([['alipay', 'bank_card']], {
    rebinds: [SAME_ACCOUNT_NEW_ROW],
    bindingIds: BOTH_IDS,
  });
  const result = await h.apply();
  expect(result).toMatchObject({
    code: 0,
    data: { status: 'PENDING_REVIEW', amount_fen: 1000, payout_channel: 'alipay' },
  });
  expect(h.lockUsersForUpdate).toHaveBeenCalledTimes(2);
  expect(rollbacks(h.statements)).toBe(1);
  // Pass 1's first pass read the old row, pass 2's the new one it then created the withdrawal on.
  expect(h.order).toEqual([
    'read:binding-1',
    'bindingIdOf:binding-1',
    'read:binding-2',
    'bindingIdOf:binding-2',
    'read:binding-2',
  ]);
  expect(
    h.statements.filter((text): boolean => text.startsWith('insert into "app"."withdrawals"')),
  ).toHaveLength(1);
  expect(h.post).toHaveBeenCalledTimes(1);
  // The binding row id is neither stored, nor returned, nor logged.
  expect(h.parameters).not.toContain('binding-1');
  expect(h.parameters).not.toContain('binding-2');
  expect(JSON.stringify(result)).not.toContain('binding-');
  expect(
    JSON.stringify(h.post.mock.calls, (_key: string, value: unknown): unknown =>
      typeof value === 'bigint' ? value.toString() : value,
    ),
  ).not.toContain('binding-');
  expect(JSON.stringify(h.warn.mock.calls)).not.toContain('binding-');
});

it('[AC-B2-05v#11-UNIT#2] 两边都带绑定行 id 且相同：只走一遍，users 锁拿一次，不回滚', async (): Promise<void> => {
  const h = await applyHarness([['alipay', 'bank_card']], { bindingIds: BOTH_IDS });
  expect((await h.apply()).code).toBe(0);
  expect(h.lockUsersForUpdate).toHaveBeenCalledTimes(1);
  expect(rollbacks(h.statements)).toBe(0);
  expect(h.bindingIdOf).toHaveBeenCalledTimes(1);
});

it.each([
  ['读口有 bindingIdOf、快照不带 binding_id', { reader: true, snapshot: false }, false, 1],
  ['读口没有 bindingIdOf、快照带 binding_id', { reader: false, snapshot: true }, false, 0],
  ['读口有 bindingIdOf 但 read 交回副本（认不出）、快照带 binding_id', BOTH_IDS, true, 1],
] as const)(
  '[AC-B2-05v#11-UNIT#3] %s：只比 HMAC 与方式，换成同账号的新行也只走一遍',
  async (
    _label: string,
    bindingIds: { reader: boolean; snapshot: boolean },
    copyRead: boolean,
    asked: number,
  ): Promise<void> => {
    const h = await applyHarness([['alipay', 'bank_card']], {
      rebinds: [SAME_ACCOUNT_NEW_ROW],
      bindingIds,
      copyRead,
    });
    expect((await h.apply()).code).toBe(0);
    expect(h.lockUsersForUpdate).toHaveBeenCalledTimes(1);
    expect(rollbacks(h.statements)).toBe(0);
    expect(h.bindingIdOf).toHaveBeenCalledTimes(asked);
  },
);

it('[AC-B2-05v#11-UNIT#4] 第一轮没有额外的读：read 每遍只调用原来的次数（初判一次、通过比较后锁内一次），bindingIdOf 拿到的正是初判 read 返回的那个对象', async (): Promise<void> => {
  const h = await applyHarness([['alipay', 'bank_card']], {
    rebinds: [SAME_ACCOUNT_NEW_ROW],
    bindingIds: BOTH_IDS,
    riskFlags: true,
  });
  expect((await h.apply()).code).toBe(0);
  // Pass 1: its first pass's read only (rolled back before the locked re-check); pass 2: its first
  // pass's read and the locked re-check's read. No query for the id.
  expect(h.readSubject).toHaveBeenCalledTimes(3);
  expect(h.order).toEqual([
    'read:binding-1',
    'bindingIdOf:binding-1',
    'riskFlags',
    'read:binding-2',
    'bindingIdOf:binding-2',
    'riskFlags',
    'read:binding-2',
  ]);
  expect(h.bindingIdOf).toHaveBeenCalledTimes(2);
  // Passes 1 and 2: the very objects the first passes' reads returned (reads #1 and #2), uncopied.
  expect(h.bindingIdOf.mock.calls[0]![0]).toBe(h.subjectReads[0]);
  expect(h.bindingIdOf.mock.calls[1]![0]).toBe(h.subjectReads[1]);
  expect(h.compute).toHaveBeenCalledTimes(2);
});

it('[AC-B2-05v#11-UNIT#5] 资金评审第 2 轮情形：前两遍换绑 A→B、B→C，第三遍初判读到旧 C 行、锁前换出再换回 C（同 HMAC 与方式的新行）：返回 50001，不建单不冻结', async (): Promise<void> => {
  const hmacB = 'c'.repeat(64);
  const hmacC = 'd'.repeat(64);
  const h = await applyHarness([['alipay', 'bank_card']], {
    rebinds: [
      { method: 'alipay', hmac: hmacB, id: 'binding-b' },
      { method: 'alipay', hmac: hmacC, id: 'binding-c-old' },
      { method: 'alipay', hmac: hmacC, id: 'binding-c-new' },
    ],
    bindingIds: BOTH_IDS,
  });
  expect(await h.apply()).toStrictEqual({ code: 50001, data: {} });
  expect(h.lockUsersForUpdate).toHaveBeenCalledTimes(3);
  expect(rollbacks(h.statements)).toBe(3);
  // Pass 3's first pass judged the old C row; the snapshot under the locks is the new C row.
  expect(h.order).toEqual([
    'read:binding-1',
    'bindingIdOf:binding-1',
    'read:binding-b',
    'bindingIdOf:binding-b',
    'read:binding-c-old',
    'bindingIdOf:binding-c-old',
  ]);
  expect(insertsWithdrawal(h.statements)).toBe(false);
  expect(h.post).not.toHaveBeenCalled();
  expect(JSON.stringify(h.warn.mock.calls)).not.toContain('binding-');
});

it.each([
  [{ code: 10002 }, { code: 10002, data: {} }],
  [
    { code: 10007, data: { stage: 'cooling' } },
    { code: 10007, data: { stage: 'cooling' } },
  ],
] as const)(
  '[BR-ID-06][BR-ID-27] 拿到账号行锁后得到账号拒绝 %o：不锁余额、不建提现单、不写冻结凭证',
  async (refusal, answer): Promise<void> => {
    const h = await applyHarness([['alipay', 'bank_card']], { accountGate: async () => refusal });
    expect(await h.apply()).toStrictEqual(answer);
    expect(h.lockUsersForUpdate).toHaveBeenCalledTimes(1);
    expect(h.lockBalances).not.toHaveBeenCalled();
    expect(insertsWithdrawal(h.statements)).toBe(false);
    expect(h.post).not.toHaveBeenCalled();
  },
);

it.each([
  [{ code: 10002 }, { code: 10002, data: {} }],
  [
    { code: 10007, data: { stage: 'processing' } },
    { code: 10007, data: { stage: 'processing' } },
  ],
] as const)(
  '[BR-ID-06][BR-ID-27] 首轮校验回会存结果的 3xxxx、账号此时应回 %o：先锁本人 users 行判账号，按账号状态答复',
  async (refusal, answer): Promise<void> => {
    const steps: string[] = [];
    const h = await applyHarness([['bank_card']], {
      accountGate: async (_trx, member) => {
        steps.push(`gate ${member.userId}`);
        return refusal;
      },
    });
    h.lockUsersForUpdate.mockImplementation(async () => {
      steps.push('lock');
      return new Set([APPLY_ACTOR.userId]);
    });
    expect(await h.apply()).toStrictEqual(answer);
    expect(steps).toEqual(['lock', `gate ${APPLY_ACTOR.userId}`]);
    expect(h.lockBalances).not.toHaveBeenCalled();
    expect(insertsWithdrawal(h.statements)).toBe(false);
  },
);

it('[BR-ID-27][BR-WDR-03] 首轮 3xxxx 且账号正常：锁内判过后仍回原码；不留结果的首轮拒绝不加锁', async () => {
  const gate = vi.fn<WithdrawAccountGate>(async () => null);
  const kept = await applyHarness([['bank_card']], { accountGate: gate });
  expect((await kept.apply()).code).toBe(30305);
  expect(gate).toHaveBeenCalledTimes(1);
  expect(kept.lockUsersForUpdate).toHaveBeenCalledTimes(1);
  expect(kept.lockBalances).not.toHaveBeenCalled();

  gate.mockClear();
  const unkept = await applyHarness([['bank_card']], { accountGate: gate });
  expect((await unkept.apply({ stepUpValid: false })).code).toBe(10003);
  expect(gate).not.toHaveBeenCalled();
  expect(unkept.lockUsersForUpdate).not.toHaveBeenCalled();
});

it.each([
  [{ code: 10002 }, { code: 10002, data: {} }],
  [
    { code: 10007, data: { stage: 'cooling' } },
    { code: 10007, data: { stage: 'cooling' } },
  ],
] as const)(
  '[BR-WDR-07][BR-ID-27][BR-ID-06] 锁内复核回 3xxxx、回退放锁之后账号变为 %o：再锁本人 users 行判一次，按账号状态答复',
  async (refusal, answer): Promise<void> => {
    const gate = vi.fn<WithdrawAccountGate>();
    gate.mockResolvedValueOnce(null).mockResolvedValueOnce(refusal);
    const h = await applyHarness([['alipay', 'bank_card'], ['bank_card']], { accountGate: gate });
    const rolledBack: number[] = [];
    h.lockUsersForUpdate.mockImplementation(async () => {
      rolledBack.push(rollbacks(h.statements));
      return new Set([APPLY_ACTOR.userId]);
    });
    expect(await h.apply()).toStrictEqual(answer);
    // Locked and judged once before the re-check, once more after its rollback gave the lock back.
    expect(rolledBack).toEqual([0, 1]);
    expect(gate).toHaveBeenCalledTimes(2);
    expect(h.lockBalances).toHaveBeenCalledTimes(1);
    expect(insertsWithdrawal(h.statements)).toBe(false);
    expect(h.post).not.toHaveBeenCalled();
  },
);

it('[BR-WDR-07] 对照：锁内复核回 3xxxx、账号正常：再判后仍回原码', async () => {
  const gate = vi.fn<WithdrawAccountGate>(async () => null);
  const h = await applyHarness([['alipay', 'bank_card'], ['bank_card']], { accountGate: gate });
  expect(await h.apply()).toStrictEqual({ code: 30305, data: {} });
  expect(gate).toHaveBeenCalledTimes(2);
  expect(insertsWithdrawal(h.statements)).toBe(false);
});

it.each([
  [{ code: 10002 }, { code: 10002, data: {} }],
  [
    { code: 10007, data: { stage: 'cooling' } },
    { code: 10007, data: { stage: 'cooling' } },
  ],
] as const)(
  '[BR-ID-06][BR-ID-27][BR-ID-36] 首轮命中黑名单、账号此时应回 %o：先锁本人 users 行判账号，按账号状态答复，不带命中记录',
  async (refusal, answer): Promise<void> => {
    const record = vi.fn<WithdrawBlockedHits['record']>(async () => undefined);
    const h = await applyHarness([['alipay', 'bank_card']], {
      accountGate: async () => refusal,
      blockedHits: { record },
    });
    expect(await h.apply()).toStrictEqual(answer);
    expect(h.lockUsersForUpdate).toHaveBeenCalledTimes(1);
    expect(h.lockBalances).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  },
);

it('[BR-ID-36] 对照：首轮命中黑名单、账号正常：仍回 44001，命中记录随答复交给调用方', async () => {
  const record = vi.fn<WithdrawBlockedHits['record']>(async () => undefined);
  const gate = vi.fn<WithdrawAccountGate>(async () => null);
  const h = await applyHarness([['alipay', 'bank_card']], {
    accountGate: gate,
    blockedHits: { record },
  });
  const result = await h.apply();
  expect(result).toMatchObject({ code: 44001 });
  expect(gate).toHaveBeenCalledTimes(1);
  expect(record).not.toHaveBeenCalled();
  await ('recordBlocked' in result ? result.recordBlocked?.() : undefined);
  expect(record).toHaveBeenCalledTimes(1);
  expect(record.mock.calls[0]![0]).toMatchObject({ userId: APPLY_ACTOR.userId, hit: BLOCKED_HIT });
});

it.each([[{ code: 10002 }], [{ code: 10007, data: { stage: 'cooling' } }]] as const)(
  '[BR-WDR-03][BR-ID-27] 提现总开关在请求途中关闭、账号此时应回 %o：仍回 30306，不看账号状态、不加锁、不建单',
  async (refusal): Promise<void> => {
    const gate = vi.fn<WithdrawAccountGate>(async () => refusal);
    const h = await applyHarness([['alipay', 'bank_card']], {
      accountGate: gate,
      config: { 'withdraw.enabled': false },
    });
    expect(await h.apply()).toStrictEqual({ code: 30306, data: {} });
    expect(gate).not.toHaveBeenCalled();
    expect(h.lockUsersForUpdate).not.toHaveBeenCalled();
    expect(insertsWithdrawal(h.statements)).toBe(false);
  },
);

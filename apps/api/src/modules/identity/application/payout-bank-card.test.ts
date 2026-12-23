import { createHash } from 'node:crypto';
import { createDb, type DB } from '@couli/db';
import { normalizeBankCardNo } from '@couli/domain';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type QueryResult,
  type Transaction,
} from 'kysely';
import { afterEach, expect, it, vi } from 'vitest';
import {
  FixedClock,
  createIdempotency,
  createRootLogger,
  type FieldCrypto,
} from '../../platform/index.ts';
import { createBlocklistService } from '../../risk/index.ts';
import { payoutAccountDigest } from '../domain/step-up-digest.ts';
import { PayoutAccountController } from '../http/public/payout-account.controller.ts';
import type { BankCardVerifierPort, CardBinPort } from '../ports/bank-card-verifier.ts';
import { bankCardConcurrency, createBankCardAdmission } from './bank-card-admission.ts';
import {
  createBankCardBinding,
  createPayoutAccountChange,
  settlingOwed,
  type BankCardBindingOptions,
  type BankCardSubmitCommand,
} from './payout-bank-card.ts';
import {
  ATTEMPT_PREDATES_CORRECTION,
  payoutInDeletion,
  type PayoutAccountConfigPort,
  type PayoutAccountService,
  type SaveBankCardResult,
} from './payout-account.ts';

const NOW = '2026-10-18T04:00:00.000Z';
const CARD = '9900010000000019';
const NAME = '阿依古丽·买买提';
const ID_NO = 'demo-id-0001';
const USER = '00000000-0000-7000-8000-000000000001';

const handles: Kysely<DB>[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((db) => db.destroy()));
});

type Event =
  | { readonly on: 'claim' | 'pool'; readonly kind: 'begin' | 'commit' | 'rollback' }
  | { readonly on: 'claim' | 'pool'; readonly kind: 'query'; readonly query: CompiledQuery }
  | { readonly on: 'vendor' | 'service'; readonly kind: string };

type Responder = (query: CompiledQuery, connection?: number) => QueryResult<unknown> | undefined;

async function scripted(on: 'claim' | 'pool', events: Event[], respond: Responder) {
  const driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  connection.executeQuery = async <R>(query: CompiledQuery): Promise<QueryResult<R>> => {
    events.push({ on, kind: 'query', query });
    return (respond(query) ?? { rows: [] }) as QueryResult<R>;
  };
  driver.acquireConnection = async () => connection;
  driver.beginTransaction = async () => void events.push({ on, kind: 'begin' });
  driver.commitTransaction = async () => void events.push({ on, kind: 'commit' });
  driver.rollbackTransaction = async () => void events.push({ on, kind: 'rollback' });
  const db = new Kysely<DB>({
    dialect: {
      createDriver: () => driver,
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (handle) => new PostgresIntrospector(handle),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  handles.push(db);
  return db;
}

/** What the pool database holds for the reservation reads. */
interface Store {
  own?: Record<string, unknown>;
  latest: Record<string, unknown>[];
  occupied: number;
  current?: Record<string, unknown>;
  updated: bigint;
  /** The verified realname row's verified_at and row_version (B1-27a: a corrected row). */
  realname?: { readonly verified_at: Date; readonly row_version: number };
  /** The submitted card is on the blocklist (read by the real blocklist service only). */
  blocked?: boolean;
  /** Statements that fail: matched against the SQL, `on` limits it to one of the two handles. */
  fails?: {
    readonly sql: RegExp;
    readonly error: Error;
    readonly on?: 'claim' | 'pool';
    /** The failure aborts the transaction: every later statement of that handle gets this error. */
    readonly aborts?: Error;
  };
  /** The account of the stage read; absent: the stage is not judged. */
  account?: { status: string; request_status: string | null; deleted_reason?: string };
  /** No key can be kept (route() only). */
  keysDown?: boolean;
  /** Every other record, by id (the ones attemptById reads). */
  byId?: Record<string, unknown>[];
}

function attemptRow(status: string, overrides: Record<string, unknown> = {}) {
  return {
    id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b',
    app_id: 'app_a',
    user_id: USER,
    verify_date: '2026-10-18',
    status,
    vendor_request_id: '0199a3b4-0000-7000-8000-00000000abcd',
    request_fingerprint: fingerprintOf(CARD),
    reserved_at: new Date(NOW),
    unknown_at: status === 'unknown' ? new Date(NOW) : null,
    resolved_at: status === 'matched' ? new Date(NOW) : null,
    idempotency_key: 'other-key-1',
    row_version: 1,
    ...overrides,
  };
}

function responder(store: Store, on?: 'claim' | 'pool'): Responder {
  return (query) => {
    const text = query.sql;
    const { fails } = store;
    if (fails?.sql.test(text) === true && (fails.on ?? on) === on) {
      if (fails.aborts !== undefined) store.fails = { ...fails, sql: /./, error: fails.aborts };
      throw fails.error;
    }
    if (text.includes('from "app"."blocklist"')) {
      return { rows: store.blocked === true ? [{ violation_type: 'other' }] : [] };
    }
    if (text.startsWith('update')) return { rows: [], numAffectedRows: store.updated };
    if (text.startsWith('insert')) return { rows: [], numAffectedRows: 1n };
    if (text.includes('"deletion_requests"')) return { rows: [{ id: USER, ...store.account }] };
    if (text.includes('from "app"."users"')) {
      return {
        rows: [{ phone_cipher: null, deleted_reason: store.account?.deleted_reason ?? null }],
      };
    }
    if (text.includes('from "app"."realname"')) {
      return {
        rows: [
          {
            id: 'rn-1',
            name_cipher: Buffer.from(NAME),
            id_no_cipher: Buffer.from(ID_NO),
            birth_date_cipher: Buffer.from('1990-01-01'),
            provider: 'demo',
            ...(store.realname ?? {
              verified_at: new Date('2026-03-01T00:00:00Z'),
              row_version: 0,
            }),
          },
        ],
      };
    }
    if (text.includes('from "app"."payout_account_changes"')) return { rows: [{ n: '0' }] };
    if (text.startsWith('select "id" from "app"."payout_accounts"')) return { rows: [] };
    if (text.includes('from "app"."payout_accounts"')) {
      return { rows: store.current === undefined ? [] : [store.current] };
    }
    if (text.includes('count(*)')) return { rows: [{ n: String(store.occupied) }] };
    if (text.includes('"idempotency_key" =')) {
      return { rows: store.own === undefined ? [] : [store.own] };
    }
    if (text.includes('"request_fingerprint" =')) {
      const next = store.latest.shift();
      return { rows: next === undefined ? [] : [next] };
    }
    if (text.includes('from "app"."payout_account_verify_attempts"')) {
      return { rows: (store.byId ?? []).filter((row) => query.parameters.includes(row['id'])) };
    }
    return undefined;
  };
}

const crypto = {
  blindIndex: (value: string, context: string) =>
    createHash('sha256').update(`${context}\0${value}`).digest('hex'),
  decrypt: (cipher: string) => cipher,
  encrypt: (plain: string) => plain,
} as unknown as FieldCrypto;

/** B1-02zzzb: the payout_account_change step-up digest of a card (as the token would carry it). */
function cardDigest(cardNo: string): string {
  return payoutAccountDigest(
    'bank_card',
    crypto.blindIndex(normalizeBankCardNo(cardNo), 'payout_accounts.bank_card'),
  );
}

/** The request fingerprint the flow builds: realname record id and the card's blind index. */
function fingerprintOf(cardNo: string, realnameId = 'rn-1'): string {
  return `${realnameId}:${crypto.blindIndex(cardNo, 'payout_accounts.bank_card')}`;
}

/** A Luhn-valid demo card number of the 990001 BIN (serial varies the account digits). */
function demoCard(serial: number): string {
  const prefix = `990001${String(serial).padStart(9, '0')}`;
  const sum = [...prefix].reverse().reduce((total, digit, i) => {
    const n = Number(digit) * (i % 2 === 0 ? 2 : 1);
    return total + (n > 9 ? n - 9 : n);
  }, 0);
  return prefix + String((10 - (sum % 10)) % 10);
}

/** An Alipay logon id in its normalised form, and the digest a token of it carries. */
const LOGON = 'demo.user@example.com';
const LOGON_DIGEST = payoutAccountDigest(
  'alipay',
  crypto.blindIndex(LOGON, 'payout_accounts.alipay'),
);

const command: BankCardSubmitCommand = {
  appId: 'app_a',
  userId: USER,
  cardNo: `${CARD.slice(0, 4)} ${CARD.slice(4, 8)}-${CARD.slice(8)}`,
  payeeName: NAME,
  idempotencyKey: 'this-key-001',
  // B1-02zzzb: the token's digest binds the submitted card (submit() recomputes it per card).
  stepUpSummary: cardDigest(CARD),
};

const SAVED: SaveBankCardResult = {
  code: 0,
  data: {
    payout_account_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a81',
    payout_method: 'bank_card',
    masked_account: '尾号 0019',
    bank_name: '示例银行',
    masked_payee_name: '*******提',
    change_remaining_this_month: 2,
  },
};

async function harness(
  store: Partial<Store> = {},
  options: {
    config?: Readonly<Record<string, unknown>>;
    verify?: BankCardVerifierPort['verify'];
    query?: BankCardVerifierPort['query'];
    save?: SaveBankCardResult;
    bin?: CardBinPort | null;
    verifier?: null;
    blocked?: boolean;
    /** Idempotency-Key → id of the record it rechecked; shared by the harnesses of one test. */
    keys?: Map<string, string>;
    keysFail?: 'find' | 'remember';
  } = {},
) {
  const events: Event[] = [];
  const state: Store = { latest: [], occupied: 0, updated: 1n, ...store };
  const pool = await scripted('pool', events, responder(state, 'pool'));
  const claim = await scripted('claim', events, responder(state, 'claim'));
  const lines: Record<string, unknown>[] = [];
  const logger = createRootLogger(
    { level: 'trace', entry: 'api', appEnv: 'test' },
    { write: (line: string) => void lines.push(JSON.parse(line) as Record<string, unknown>) },
  );
  const verify = vi.fn<BankCardVerifierPort['verify']>(async (input) => {
    events.push({ on: 'vendor', kind: 'verify' });
    return options.verify === undefined ? 'match' : options.verify(input);
  });
  const query = vi.fn<BankCardVerifierPort['query']>(async (id) => {
    events.push({ on: 'vendor', kind: 'query' });
    return options.query === undefined ? 'unknown' : options.query(id);
  });
  const saveBankCard = vi.fn<PayoutAccountService['saveBankCard']>(async () => {
    events.push({ on: 'service', kind: 'save' });
    return options.save ?? SAVED;
  });
  const lookup = vi.fn<CardBinPort['lookup']>(async () => ({
    card_type: 'debit' as const,
    bank_name: '示例银行',
    bin: '990001',
  }));
  const values = options.config ?? {};
  const config: PayoutAccountConfigPort = {
    configValue: (_appId, key) =>
      Promise.resolve(Object.hasOwn(values, key) ? { value: values[key] } : null),
  };
  const check = vi.fn(async () =>
    options.blocked === true
      ? { code: 44001 as const, data: { risk_msg_code: 'blocklist.other' }, ref_id: 'ref' }
      : null,
  );
  const bindingOptions: BankCardBindingOptions = {
    db: pool,
    clock: new FixedClock(NOW),
    crypto,
    logger,
    blocklist: { check },
    accounts: { saveBankCard },
    cardBin: options.bin === undefined ? { lookup } : options.bin,
    verifier: options.verifier === null ? null : { verify, query },
    config,
    vendorTimeoutMs: 20,
    recheckedKeys: {
      find: async (_owner, key) => {
        if (options.keysFail === 'find') throw new Error('redis down');
        return options.keys?.get(key) ?? null;
      },
      remember: async (_owner, key, attemptId) => {
        events.push({ on: 'service', kind: 'remember' });
        if (options.keysFail === 'remember') throw new Error('redis down');
        options.keys?.set(key, attemptId);
      },
    },
    ...(state.account === undefined ? {} : { inDeletion: payoutInDeletion }),
  };
  const binding = createBankCardBinding(bindingOptions);
  // As the controller: the claim, then what it left owed (B1-13p).
  const submit = (input: Partial<BankCardSubmitCommand> = {}) =>
    settlingOwed(bindingOptions, (owed) =>
      claim.transaction().execute((trx) =>
        binding.submit(
          trx as Transaction<DB>,
          {
            ...command,
            // B1-02zzzb: a token for the card submitted, unless the test gives its own digest.
            stepUpSummary: cardDigest(input.cardNo ?? command.cardNo),
            ...input,
          },
          owed,
        ),
      ),
    );
  const writes = (on: 'claim' | 'pool') =>
    events.flatMap((event) =>
      event.on === on &&
      event.kind === 'query' &&
      'query' in event &&
      /^(update|insert into) "app"\."payout_account_verify_attempts"/.test(event.query.sql)
        ? [event.query]
        : [],
    );
  const index = (predicate: (event: Event) => boolean) => events.findIndex(predicate);
  return {
    events,
    state,
    submit,
    verify,
    query,
    saveBankCard,
    lookup,
    check,
    lines,
    writes,
    index,
  };
}

const isInsert = (event: Event) =>
  'query' in event &&
  event.query.sql.startsWith('insert into "app"."payout_account_verify_attempts"');

it.each([
  [
    'payout_methods without bank_card',
    { config: { 'withdraw.payout_methods': ['alipay'] } },
    {},
    {
      code: 20001,
      data: { fields: ['payout_method'] },
    },
  ],
  ['11 digits', {}, { cardNo: CARD.slice(0, 11) }, { code: 20001, data: { fields: ['card_no'] } }],
  [
    'a broken Luhn digit',
    {},
    { cardNo: `${CARD.slice(0, -1)}8` },
    {
      code: 20001,
      data: { fields: ['card_no'] },
    },
  ],
  ['a plus sign', {}, { cardNo: `+${CARD}` }, { code: 20001, data: { fields: ['card_no'] } }],
  ['no BIN source', { bin: null }, {}, { code: 50301 }],
  ['no verifier', { verifier: null }, {}, { code: 50301 }],
] as const)(
  '[AC-B1-13f] %s is refused before any lock or reservation',
  async (_name, options, input, result) => {
    const f = await harness({}, options);
    expect(await f.submit(input)).toEqual(result);
    // Only the claim's own begin / commit: no query on either database, nothing reserved.
    expect(f.events.filter((event) => event.kind === 'query')).toEqual([]);
    expect(f.events.filter((event) => event.on === 'pool')).toEqual([]);
    expect(f.verify).not.toHaveBeenCalled();
  },
);

it.each([
  ['credit', { card_type: 'credit' as const, bank_name: '示例银行', bin: '990009' }],
  ['unrecognised', null],
])('[AC-B1-13f] a %s BIN is 20001 card_no without a reservation', async (_name, answer) => {
  const lookup = vi.fn<CardBinPort['lookup']>(async () => answer);
  const f = await harness({}, { bin: { lookup } });
  expect(await f.submit()).toEqual({ code: 20001, data: { fields: ['card_no'] } });
  expect(lookup).toHaveBeenCalledExactlyOnceWith(CARD);
  expect(f.events.filter((event) => event.on === 'pool')).toEqual([]);
});

it('[AC-B1-13f] a failing BIN lookup is 50301 and its error is not logged', async () => {
  const lookup = vi.fn<CardBinPort['lookup']>(() => Promise.reject(new Error(`bin ${CARD}`)));
  const f = await harness({}, { bin: { lookup } });
  expect(await f.submit()).toEqual({ code: 50301 });
  expect(JSON.stringify(f.lines)).not.toContain(CARD);
});

it.each([
  ['a token for another card', (): string | null => cardDigest(demoCard(3))],
  ['an Alipay digest', (): string | null => 'p:alipay:h1'],
  ['a WeChat digest', (): string | null => 'p:wechat:019a0000-0000-7000-8000-0000000000aa'],
  ['no digest (null)', (): string | null => null],
] as const)(
  '[AC-B1-02zzzb#4] submit with %s: 10003 without data under the users lock, nothing reserved, verified or saved',
  async (_name, digest) => {
    const f = await harness();
    expect(await f.submit({ stepUpSummary: digest() })).toEqual({ code: 10003 });
    expect(f.writes('pool')).toEqual([]);
    expect(f.writes('claim')).toEqual([]);
    expect(f.verify).not.toHaveBeenCalled();
    expect(f.saveBankCard).not.toHaveBeenCalled();
  },
);

it('[AC-B1-13f] new verification: reserve in a committed pool transaction, then the vendor, then matched with the save', async () => {
  const f = await harness();
  expect(await f.submit()).toEqual(SAVED);
  const insert = f.index(isInsert);
  const reserveCommit = f.events.findIndex(
    (event, at) => at > insert && event.on === 'pool' && event.kind === 'commit',
  );
  const verify = f.index((event) => event.on === 'vendor');
  const save = f.index((event) => event.on === 'service');
  const settle = f.index(
    (event) => event.on === 'claim' && 'query' in event && event.query.sql.startsWith('update'),
  );
  expect(insert).toBeGreaterThan(-1);
  expect(reserveCommit).toBeGreaterThan(insert);
  expect(verify).toBeGreaterThan(reserveCommit);
  expect(save).toBeGreaterThan(verify);
  expect(settle).toBeGreaterThan(save);
  // The users lock was taken by the pool transaction only, before the reservation.
  const locks = f.events.filter(
    (event) => 'query' in event && event.query.sql.endsWith('for no key update'),
  );
  expect(locks.map((event) => event.on)).toEqual(['pool']);
  const [input] = f.verify.mock.calls[0]!;
  expect(Object.keys(input).sort()).toEqual(['card_no', 'id_no', 'name', 'vendor_request_id']);
  expect(input).toMatchObject({ card_no: CARD, name: NAME, id_no: ID_NO });
  const inserted = f.writes('pool')[0]!;
  expect(inserted.parameters).toContain('this-key-001');
  expect(inserted.parameters).toContain(input.vendor_request_id);
  expect(inserted.parameters).toContain('2026-10-18');
  expect(f.writes('claim')[0]!.parameters.slice(0, 2)).toEqual(['matched', 1]);
  expect(f.saveBankCard).toHaveBeenCalledWith(expect.anything(), {
    appId: 'app_a',
    userId: USER,
    cardNo: CARD,
    payeeName: NAME,
    bankName: '示例银行',
    cardBin: '990001',
    attemptReservedAt: new Date(NOW),
    stepUpSummary: cardDigest(CARD),
  });
  const text = JSON.stringify(f.lines);
  for (const secret of [CARD, ID_NO, NAME]) expect(text).not.toContain(secret);
});

it.each([
  [{ code: 30303, data: { reason: 'payout_account_change_limit' } } as const, 'claim'],
  [{ code: 30308 } as const, 'claim'],
  [{ code: 44001, data: { risk_msg_code: 'blocklist.other' } } as const, 'pool'],
  [{ code: 20001, data: { fields: ['payout_method'] } } as const, 'pool'],
] as const)(
  '[AC-B1-13f] a save answer %j keeps matched (written on the %s handle)',
  async (answer, on) => {
    const f = await harness({}, { save: answer });
    expect(await f.submit()).toEqual(answer);
    const other = on === 'claim' ? 'pool' : 'claim';
    expect(f.writes(on).filter((q) => q.sql.startsWith('update'))[0]!.parameters[0]).toBe(
      'matched',
    );
    expect(f.writes(other).filter((q) => q.sql.startsWith('update'))).toEqual([]);
  },
);

it('[AC-B1-13f] a stored save whose record another writer ended answers 40901', async () => {
  // Every CAS loses and the reread finds no reserved / unknown row any more.
  const f = await harness({ updated: 0n });
  expect(await f.submit()).toEqual({ code: 40901 });
  expect(f.saveBankCard).toHaveBeenCalledTimes(1);
});

it('[AC-B1-13f] mismatch: users lock on the claim, then mismatched, 30307', async () => {
  const f = await harness({}, { verify: async () => 'mismatch' });
  expect(await f.submit()).toEqual({ code: 30307 });
  const claimQueries = f.events.flatMap((event) =>
    event.on === 'claim' && 'query' in event ? [event.query.sql] : [],
  );
  expect(claimQueries).toHaveLength(2);
  expect(claimQueries[0]).toMatch(
    /^select "phone_cipher" from "app"\."users" .* for no key update$/,
  );
  expect(claimQueries[1]).toMatch(/^update "app"\."payout_account_verify_attempts" /);
  expect(f.writes('claim')[0]!.parameters.slice(0, 2)).toEqual(['mismatched', 1]);
  expect(f.saveBankCard).not.toHaveBeenCalled();
});

it.each([
  ['a hang', () => new Promise<'match'>(() => undefined)],
  ['an error', () => Promise.reject(new Error(`vendor ${CARD} ${ID_NO}`))],
])(
  '[AC-B1-13f] %s of verify: unknown on the pool, 50401, nothing logged of the input',
  async (_name, verify) => {
    const f = await harness({}, { verify });
    expect(await f.submit()).toEqual({ code: 50401 });
    expect(f.writes('pool').map((q) => q.parameters[0])).toContain('unknown');
    expect(f.writes('claim')).toEqual([]);
    expect(f.saveBankCard).not.toHaveBeenCalled();
    const text = JSON.stringify(f.lines);
    for (const secret of [CARD, ID_NO, NAME]) expect(text).not.toContain(secret);
  },
);

it.each([
  [
    'reserved within its lease',
    attemptRow('reserved', { idempotency_key: 'this-key-001' }),
    {
      code: 40901,
    },
    0,
  ],
  [
    'reserved past its lease',
    attemptRow('reserved', {
      idempotency_key: 'this-key-001',
      reserved_at: new Date('2026-10-18T03:58:00Z'),
    }),
    { code: 40901 },
    1,
  ],
  ['unknown', attemptRow('unknown', { idempotency_key: 'this-key-001' }), { code: 40901 }, 0],
  [
    'mismatched',
    attemptRow('mismatched', { idempotency_key: 'this-key-001' }),
    {
      code: 30307,
    },
    0,
  ],
  [
    'expired_unresolved',
    attemptRow('expired_unresolved', { idempotency_key: 'this-key-001' }),
    {
      code: 50401,
    },
    0,
  ],
] as const)(
  "[AC-B1-13f] the key's own %s record answers without vendor, quota or a new record",
  async (_name, own, result, updates) => {
    const f = await harness({ own, occupied: 99 });
    expect(await f.submit()).toEqual(result);
    expect(f.verify).not.toHaveBeenCalled();
    expect(f.query).not.toHaveBeenCalled();
    expect(f.events.some(isInsert)).toBe(false);
    expect(f.writes('pool').filter((q) => q.sql.startsWith('update'))).toHaveLength(updates);
  },
);

it("[AC-B1-13f] the key's own matched record saves whatever its age, without settling it again", async () => {
  const own = attemptRow('matched', {
    idempotency_key: 'this-key-001',
    resolved_at: new Date('2026-10-01T00:00:00Z'),
  });
  const f = await harness({ own, occupied: 99 });
  expect(await f.submit()).toEqual(SAVED);
  expect(f.writes('claim')).toEqual([]);
  expect(f.writes('pool')).toEqual([]);
});

it("[AC-B1-13f] the fingerprint's matched record within the reuse period is reused before the quota", async () => {
  const f = await harness({ latest: [attemptRow('matched')], occupied: 99 });
  expect(await f.submit()).toEqual(SAVED);
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.events.some(isInsert)).toBe(false);
});

it('[AC-B1-13f] a full day answers 30303 verify_limit without a vendor call', async () => {
  const f = await harness({ latest: [attemptRow('mismatched')], occupied: 3 });
  expect(await f.submit()).toEqual({
    code: 30303,
    data: { reason: 'payout_account_verify_limit' },
  });
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.events.some(isInsert)).toBe(false);
});

it.each([
  ['match', SAVED, 'matched'],
  ['mismatch', { code: 30307 }, 'mismatched'],
  ['unknown', { code: 40901 }, undefined],
] as const)(
  "[AC-B1-13f] the fingerprint's unknown record is queried outside the lock: %s",
  async (answer, result, status) => {
    const f = await harness({ latest: [attemptRow('unknown')] }, { query: async () => answer });
    expect(await f.submit()).toEqual(result);
    expect(f.query).toHaveBeenCalledExactlyOnceWith('0199a3b4-0000-7000-8000-00000000abcd');
    expect(f.verify).not.toHaveBeenCalled();
    const lastPoolCommit = f.events
      .map((event) => event.on === 'pool' && event.kind === 'commit')
      .lastIndexOf(true);
    expect(f.index((event) => event.on === 'vendor')).toBeGreaterThan(lastPoolCommit);
    expect(f.writes('claim').map((q) => q.parameters[0])).toEqual(
      status === undefined ? [] : [status],
    );
  },
);

it('[AC-B1-13f] not_found ends the old record, then a new reservation and verification', async () => {
  const f = await harness(
    { latest: [attemptRow('unknown'), attemptRow('expired_unresolved')] },
    { query: async () => 'not_found' },
  );
  expect(await f.submit()).toEqual(SAVED);
  const pool = f.writes('pool');
  expect(pool[0]!.sql.startsWith('update')).toBe(true);
  expect(pool[0]!.parameters[0]).toBe('expired_unresolved');
  expect(pool[1]!.sql.startsWith('insert')).toBe(true);
  expect(f.verify).toHaveBeenCalledTimes(1);
  expect(f.verify.mock.calls[0]![0].vendor_request_id).not.toBe(
    '0199a3b4-0000-7000-8000-00000000abcd',
  );
  expect(f.lines.filter((line) => line['level'] === 50)).toEqual([]);
});

it('[AC-B1-13f] an unknown record past its recheck deadline ends with one alarm line, then a new verification', async () => {
  const old = attemptRow('unknown', { unknown_at: new Date('2026-10-18T03:30:00Z') });
  const f = await harness({ latest: [old, attemptRow('expired_unresolved')] });
  expect(await f.submit()).toEqual(SAVED);
  expect(f.query).toHaveBeenCalledTimes(1);
  expect(f.verify).toHaveBeenCalledTimes(1);
  const errors = f.lines.filter((line) => line['level'] === 50);
  expect(errors).toHaveLength(1);
  expect(errors[0]).toMatchObject({ vendor_request_id: old.vendor_request_id, user_id: USER });
});

it("[AC-B1-13f] the fingerprint's reserved record past its lease is taken over and queried", async () => {
  const f = await harness(
    { latest: [attemptRow('reserved', { reserved_at: new Date('2026-10-18T03:58:00Z') })] },
    { query: async () => 'match' },
  );
  expect(await f.submit()).toEqual(SAVED);
  expect(f.writes('pool').map((q) => q.parameters[0])).toEqual(['unknown']);
  // The settle CAS starts from the taken-over state (row_version + 1).
  expect(f.writes('claim')[0]!.parameters.slice(0, 2)).toEqual(['matched', 3]);
  expect(f.verify).not.toHaveBeenCalled();
});

it('[AC-B1-13f] the same card as the current binding answers it without any verification read', async () => {
  const current = {
    id: 'acc-1',
    payout_method: 'bank_card',
    alipay_hmac: null,
    alipay_logon_id_cipher: null,
    bank_card_hmac: crypto.blindIndex(CARD, 'payout_accounts.bank_card'),
    bank_card_no_cipher: Buffer.from(CARD),
    bank_name: '示例银行',
    payee_name: NAME,
    row_version: 0,
  };
  const f = await harness({ current });
  expect(await f.submit()).toEqual({
    code: 0,
    data: {
      payout_account_id: 'acc-1',
      payout_method: 'bank_card',
      masked_account: '尾号 0019',
      bank_name: '示例银行',
      masked_payee_name: '*******提',
      change_remaining_this_month: 2,
    },
  });
  expect(
    f.events.some(
      (event) => 'query' in event && event.query.sql.includes('payout_account_verify_attempts'),
    ),
  ).toBe(false);
  expect(f.verify).not.toHaveBeenCalled();
});

it('[AC-B1-13f] a blocklisted card is 44001 inside the lock, before any record read', async () => {
  const f = await harness({}, { blocked: true });
  expect(await f.submit()).toEqual({ code: 44001, data: { risk_msg_code: 'blocklist.other' } });
  expect(f.check).toHaveBeenCalledWith(
    expect.objectContaining({
      dimension: 'bank_card',
      value_hmac: crypto.blindIndex(CARD, 'payout_accounts.bank_card'),
      request_type: 'payout_account',
    }),
  );
  expect(
    f.events.some(
      (event) => 'query' in event && event.query.sql.includes('payout_account_verify_attempts'),
    ),
  ).toBe(false);
});

const CARD_B = demoCard(2);

it('[AC-B1-13f] demo card numbers of the tests are Luhn-valid and distinct', () => {
  expect(demoCard(1)).toBe(CARD);
  expect(CARD_B).not.toBe(CARD);
  expect(CARD_B).toHaveLength(16);
});

it('[AC-B1-13f] S0: after 50401 the key keeps only its record; once that record matched, the key with another card is 20901 and nothing is saved', async () => {
  // 1) Key K, card A: the vendor hangs → unknown, 50401 (the claim stores nothing for 5xxxx).
  const f = await harness({}, { verify: () => new Promise<'match'>(() => undefined) });
  expect(await f.submit()).toEqual({ code: 50401 });
  const reserved = f.writes('pool').find((q) => q.sql.startsWith('insert'))!;
  expect(reserved.parameters).toContain('this-key-001');
  expect(reserved.parameters).toContain(fingerprintOf(CARD));
  expect(f.saveBankCard).not.toHaveBeenCalled();
  // 2) Another key's recheck turned K's record into matched (still bound to K, card A).
  f.state.own = attemptRow('matched', { idempotency_key: 'this-key-001' });
  const before = f.events.length;
  // 3) K again, now with card B of somebody else: refused, never saved, no vendor, no quota.
  expect(await f.submit({ cardNo: CARD_B })).toEqual({ code: 20901 });
  const after = f.events.slice(before);
  expect(f.saveBankCard).not.toHaveBeenCalled();
  expect(after.some((event) => event.on === 'vendor')).toBe(false);
  expect(after.some(isInsert)).toBe(false);
  expect(
    after.some(
      (event) =>
        'query' in event && /^update "app"\."payout_account_verify_attempts"/.test(event.query.sql),
    ),
  ).toBe(false);
  expect(f.verify).toHaveBeenCalledTimes(1);
  // 4) K with card A itself still reuses its own matched record and saves card A.
  expect(await f.submit()).toEqual(SAVED);
  expect(f.saveBankCard).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    expect.objectContaining({ cardNo: CARD }),
  );
  expect(f.verify).toHaveBeenCalledTimes(1);
});

it.each([
  ['reserved within its lease', 'reserved', {}],
  ['reserved past its lease', 'reserved', { reserved_at: new Date('2026-10-18T03:58:00Z') }],
  ['unknown', 'unknown', {}],
  ['matched', 'matched', {}],
  ['mismatched', 'mismatched', {}],
  ['expired_unresolved', 'expired_unresolved', {}],
] as const)(
  "[AC-B1-13f] the key's own %s record of another card answers 20901 before its status",
  async (_name, status, overrides) => {
    const own = attemptRow(status, { idempotency_key: 'this-key-001', ...overrides });
    const f = await harness({ own, occupied: 99 });
    expect(await f.submit({ cardNo: CARD_B })).toEqual({ code: 20901 });
    expect(f.verify).not.toHaveBeenCalled();
    expect(f.query).not.toHaveBeenCalled();
    expect(f.saveBankCard).not.toHaveBeenCalled();
    // No takeover, no new record, no quota read for the refused key.
    expect(f.writes('pool')).toEqual([]);
    expect(f.writes('claim')).toEqual([]);
    const quotaRead = (event: (typeof f.events)[number]) =>
      'query' in event &&
      event.query.sql.includes('count(*)') &&
      event.query.sql.includes('"payout_account_verify_attempts"');
    expect(f.events.some(quotaRead)).toBe(false);
  },
);

it("[AC-B1-13f] the key's own matched record under another real-name record is 20901 too", async () => {
  const own = attemptRow('matched', {
    idempotency_key: 'this-key-001',
    request_fingerprint: fingerprintOf(CARD, 'rn-earlier'),
  });
  const f = await harness({ own });
  expect(await f.submit()).toEqual({ code: 20901 });
  expect(f.saveBankCard).not.toHaveBeenCalled();
});

it('[AC-B1-13f] reuse by fingerprint saves exactly the card of that fingerprint', async () => {
  // The fingerprint query is keyed by this request's card, so card B never sees card A's record.
  const f = await harness({ latest: [attemptRow('matched')] });
  expect(await f.submit()).toEqual(SAVED);
  const lookup = f.events.find(
    (event) => 'query' in event && event.query.sql.includes('"request_fingerprint" ='),
  );
  expect(lookup !== undefined && 'query' in lookup && lookup.query.parameters).toContain(
    fingerprintOf(CARD),
  );
  expect(f.saveBankCard).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ cardNo: CARD }),
  );
});

it("[AC-B1-13f] a record whose fingerprint is not the request's is never applied (invariant)", async () => {
  // A fingerprint-path answer carrying a foreign record is a broken invariant: refused loudly.
  const f = await harness({
    latest: [attemptRow('matched', { request_fingerprint: fingerprintOf(CARD_B) })],
  });
  await expect(f.submit()).rejects.toThrow(/another card or real name/);
  expect(f.saveBankCard).not.toHaveBeenCalled();
});

/** B1-27a: the realname row was corrected (rewritten in place) one hour before NOW. */
const CORRECTED = { verified_at: new Date('2026-10-18T03:00:00Z'), row_version: 2 };
const BEFORE_CORRECTION = new Date('2026-10-18T02:59:59Z');

it("[AC-B1-27a] after a real-name correction the key's own matched record of the old identity is 20901 (whatever its age), nothing saved", async () => {
  const own = attemptRow('matched', {
    idempotency_key: 'this-key-001',
    reserved_at: BEFORE_CORRECTION,
    resolved_at: BEFORE_CORRECTION,
  });
  const f = await harness({ own, realname: CORRECTED });
  expect(await f.submit()).toEqual({ code: 20901 });
  expect(f.saveBankCard).not.toHaveBeenCalled();
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.events.some(isInsert)).toBe(false);
  // Control: the key's record of the current identity still saves, whatever its age.
  const fresh = await harness({
    own: attemptRow('matched', {
      idempotency_key: 'this-key-001',
      reserved_at: CORRECTED.verified_at,
      resolved_at: new Date('2026-10-18T03:00:01Z'),
    }),
    realname: CORRECTED,
  });
  expect(await fresh.submit()).toEqual(SAVED);
});

it("[AC-B1-27a] after a real-name correction the fingerprint's matched record of the old identity is not reused: a new paid verification", async () => {
  const old = attemptRow('matched', {
    reserved_at: BEFORE_CORRECTION,
    resolved_at: BEFORE_CORRECTION,
  });
  const f = await harness({ latest: [old], realname: CORRECTED });
  expect(await f.submit()).toEqual(SAVED);
  expect(f.events.some(isInsert)).toBe(true);
  expect(f.verify).toHaveBeenCalledTimes(1);
  expect(f.verify.mock.calls[0]![0]).toMatchObject({ name: NAME, id_no: ID_NO });
  expect(f.query).not.toHaveBeenCalled();
  // Control: within the reuse period and after the correction it is reused.
  const fresh = await harness({
    latest: [attemptRow('matched', { reserved_at: CORRECTED.verified_at })],
    realname: CORRECTED,
  });
  expect(await fresh.submit()).toEqual(SAVED);
  expect(fresh.verify).not.toHaveBeenCalled();
});

it.each(['unknown', 'reserved'] as const)(
  "[AC-B1-27a] after a real-name correction the fingerprint's %s record of the old identity is neither taken over nor rechecked",
  async (status) => {
    const old = attemptRow(status, { reserved_at: BEFORE_CORRECTION });
    const f = await harness({ latest: [old], realname: CORRECTED }, { query: async () => 'match' });
    expect(await f.submit()).toEqual(SAVED);
    expect(f.query).not.toHaveBeenCalled();
    expect(f.verify).toHaveBeenCalledTimes(1);
    const pool = f.writes('pool');
    expect(pool.filter((q) => q.sql.startsWith('update'))).toEqual([]);
    expect(pool.some((q) => q.sql.startsWith('insert'))).toBe(true);
  },
);

it('[AC-B1-27a] a realname row never rewritten after its insert (row_version 0) keeps every record of its id', async () => {
  const own = attemptRow('matched', {
    idempotency_key: 'this-key-001',
    reserved_at: new Date('2026-01-01T00:00:00Z'),
  });
  const f = await harness({
    own,
    realname: { verified_at: new Date('2026-10-18T03:00:00Z'), row_version: 0 },
  });
  expect(await f.submit()).toEqual(SAVED);
});

/** saveBankCard's internal answer; the harness option is typed for the public results only. */
const PREDATES = ATTEMPT_PREDATES_CORRECTION as unknown as SaveBankCardResult;

it('[AC-B1-27l] verify path: the save is told the reserved_at and a record predating a correction is matched alone, 40901', async () => {
  const f = await harness({}, { save: PREDATES });
  expect(await f.submit()).toEqual({ code: 40901 });
  expect(f.saveBankCard.mock.calls[0]![1].attemptReservedAt).toEqual(new Date(NOW));
  expect(f.writes('pool').filter((q) => q.sql.startsWith('update'))[0]!.parameters[0]).toBe(
    'matched',
  );
  expect(f.writes('claim')).toEqual([]);
});

it('[AC-B1-27l] recheck path: a record predating a correction is matched alone, 40901, no new verification', async () => {
  const reservedAt = new Date('2026-10-18T03:59:50Z');
  const f = await harness(
    { latest: [attemptRow('unknown', { reserved_at: reservedAt })] },
    { save: PREDATES, query: async () => 'match' },
  );
  expect(await f.submit()).toEqual({ code: 40901 });
  expect(f.saveBankCard.mock.calls[0]![1].attemptReservedAt).toEqual(reservedAt);
  expect(f.query).toHaveBeenCalledTimes(1);
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.writes('pool').filter((q) => q.sql.startsWith('update'))[0]!.parameters[0]).toBe(
    'matched',
  );
  expect(f.writes('claim')).toEqual([]);
});

it('[AC-B1-27l] a reused matched record predating a later correction is 40901 and is not settled again', async () => {
  const f = await harness({ latest: [attemptRow('matched')] }, { save: PREDATES });
  expect(await f.submit()).toEqual({ code: 40901 });
  expect(f.writes('pool')).toEqual([]);
  expect(f.writes('claim')).toEqual([]);
});

// ---- B1-13p: admission, the connections of one request, and the answer kept on its own ----

interface Sent {
  /** One number per lease of a pooled connection. */
  readonly connection: number;
  readonly sql: string;
  readonly parameters: readonly unknown[];
  /** Connections leased at that moment, this one included. */
  readonly open: number;
}

/** createDb on a pool of `max` connections answered by `respond`; every statement is counted. */
function countedDb(
  max: number,
  respond: Responder,
  before?: (sql: string, connection: number) => Promise<void>,
) {
  const sent: Sent[] = [];
  const waiting: (() => void)[] = [];
  let open = 0;
  let leases = 0;
  const connect = async () => {
    if (open < max) open += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    leases += 1;
    const connection = leases;
    return {
      query: async (text: string, parameters: readonly unknown[] = []) => {
        sent.push({ connection, sql: text, parameters, open });
        await before?.(text, connection);
        const result = respond({ sql: text, parameters } as CompiledQuery, connection) ?? {
          rows: [],
        };
        return {
          command: text.split(' ')[0]!.toUpperCase(),
          rowCount: Number(result.numAffectedRows ?? result.rows.length),
          rows: result.rows,
        };
      },
      release: () => {
        const next = waiting.shift();
        if (next === undefined) open -= 1;
        else next();
      },
    };
  };
  const db = createDb({
    connectionString: 'postgres://couli_app@127.0.0.1:1/unused',
    max,
    poolFactory: () => ({ connect, end: async () => undefined, options: { max } }) as never,
  });
  handles.push(db);
  return { db, sent, open: () => open };
}

type Row = Record<string, unknown>;

/** Where a claim fails after the vendor answered, by the statement of its connection. */
const FAULTS = {
  'the users lock': /for no key update$/,
  'the account': /^insert into "app"\."payout_accounts"/,
  'the record': /^update "app"\."payout_account_verify_attempts"/,
  "the key's result": /^update "app"\."idempotency_keys"/,
  'the commit': /^commit$/,
} as const;

/**
 * The rows the answer is about (verification records, key records, accounts) as committed, with
 * each open transaction's own writes beside them; every other statement is left to `responder`.
 */
function tables(...records: Row[]) {
  const committed = new Map<string, Row>();
  const open = new Map<number, Map<string, Row>>();
  const lost = new Map<number, Error>();
  const of = (table: string) =>
    [...committed].filter(([id]) => id.startsWith(`${table}/`)).map(([, row]) => row);
  for (const row of records) {
    committed.set(`payout_account_verify_attempts/${String(row['id'])}`, row);
  }
  let claim: number | undefined;
  const self = {
    /** One failure on the claim's connection: `lost` also fails everything after it. */
    fault: undefined as
      | {
          readonly at: RegExp;
          readonly error: Error;
          readonly how: 'live' | 'lost' | 'committed';
        }
      | undefined,
    /** The next matching statement of any other connection waits for this; a rejection fails it. */
    elsewhere: undefined as
      { readonly at: RegExp; readonly until: () => Promise<void> } | undefined,
    /** Time that passes while each matching statement of any connection runs. */
    slow: undefined as { readonly at: RegExp; readonly pass: (sql: string) => void } | undefined,
    attempts: () => of('payout_account_verify_attempts'),
    keys: () => of('idempotency_keys'),
    accounts: () => of('payout_accounts'),
    /** The next statement opens a new request: its first connection is its claim's. */
    nextRequest: () => void (claim = undefined),
    async before(sql: string, connection: number) {
      const { elsewhere, slow } = self;
      if (slow?.at.test(sql) === true) slow.pass(sql);
      if (connection === claim || elsewhere?.at.test(sql) !== true) return;
      self.elsewhere = undefined;
      await elsewhere.until();
    },
    respond({ sql, parameters }: CompiledQuery, connection: number) {
      claim ??= connection;
      const gone = lost.get(connection);
      if (gone !== undefined) throw gone;
      const own = open.get(connection);
      const { fault } = self;
      if (connection === claim && fault?.at.test(sql) === true) {
        self.fault = undefined;
        if (fault.how !== 'live') lost.set(connection, fault.error);
        if (fault.how === 'committed') for (const [id, row] of own!) committed.set(id, row);
        throw fault.error;
      }
      if (/^(begin|start transaction)/.test(sql)) return void open.set(connection, new Map());
      if (sql === 'commit') for (const [id, row] of own!) committed.set(id, row);
      if (sql === 'commit' || sql === 'rollback') return void open.delete(connection);
      const [, verb, table] =
        /^(insert into|update|select .*? from) "app"\."(payout_account_verify_attempts|idempotency_keys|payout_accounts)"/.exec(
          sql,
        ) ?? [];
      if (table === undefined || sql.includes('count(*)')) return undefined;
      const rows = new Map([...committed, ...(own ?? [])]);
      const write = (row: Row) =>
        void (own ?? committed).set(`${table}/${String(row['id'] ?? row['key'])}`, row);
      const seen = [...rows].filter(([id]) => id.startsWith(`${table}/`)).map(([, row]) => row);
      if (verb === 'insert into') {
        const columns = /\(([^)]*)\) values/.exec(sql)![1]!.split(', ');
        const values = /values \((.*?)\)(?: on conflict| returning|$)/.exec(sql)![1]!.split(', ');
        const row = Object.fromEntries(
          columns.map((name, i) => {
            const parameter = /^\$(\d+)$/.exec(values[i]!)?.[1];
            return [name.slice(1, -1), parameter ? parameters[Number(parameter) - 1] : null];
          }),
        );
        write(row);
        return { rows: [{ ...row, id: row['id'] ?? row['key'] }], numAffectedRows: 1n };
      }
      if (verb === 'update' && table === 'idempotency_keys') {
        const [status, response, key] = parameters;
        write({ ...seen.find((row) => row['key'] === key)!, status, response });
        return { rows: [], numAffectedRows: 1n };
      }
      if (verb === 'update' && table === 'payout_account_verify_attempts') {
        const [status, version, , at, , id, from, fromVersion] = parameters;
        const row = seen.find(
          (r) => r['id'] === id && r['status'] === from && r['row_version'] === fromVersion,
        );
        if (row === undefined) return { rows: [], numAffectedRows: 0n };
        const stamp = sql.includes('"unknown_at"') ? 'unknown_at' : 'resolved_at';
        write({ ...row, status, row_version: version, [stamp]: at });
        return { rows: [], numAffectedRows: 1n };
      }
      if (table === 'payout_accounts') return { rows: [] };
      const key = parameters.at(-1);
      if (table === 'idempotency_keys') return { rows: seen.filter((row) => row['key'] === key) };
      const by = /"(idempotency_key|request_fingerprint|id)" = \$\d+(?: order by| limit|$)/.exec(
        sql,
      );
      const value = by![1] === 'request_fingerprint' ? parameters.at(-2) : key;
      return { rows: seen.filter((row) => row[by![1]!] === value) };
    },
  };
  return self;
}
type Tables = ReturnType<typeof tables>;

const POOL = 7;
const LIMIT = 2;

/** PUT /v1/me/payout-account below the guards: controller, admission, claim, binding, save, risk. */
function route(tables?: Tables) {
  const state: Store = { latest: [], occupied: 0, updated: 1n };
  const answer = responder(state);
  const respond: Responder = (query, connection) => {
    const held = tables?.respond(query, connection!);
    if (held !== undefined) return held;
    if (query.sql.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: true }] };
    if (query.sql.includes('current_setting')) return { rows: [{ value: '0' }] };
    if (query.sql.startsWith('insert into "app"."idempotency_keys"')) {
      return { rows: [{ id: 'claim', status: 'processing' }], numAffectedRows: 1n };
    }
    return answer(query);
  };
  const pool = countedDb(POOL, respond, tables?.before);
  const { db } = pool;
  const clock = new FixedClock(NOW);
  const lines: Record<string, unknown>[] = [];
  const logger = createRootLogger(
    { level: 'warn', entry: 'api', appEnv: 'test' },
    { write: (line: string) => void lines.push(JSON.parse(line) as Record<string, unknown>) },
  );
  const verify = vi.fn<BankCardVerifierPort['verify']>(async () => 'match');
  const query = vi.fn<BankCardVerifierPort['query']>(async () => 'unknown');
  /** Idempotency-Key → id of the other key's record it is kept with. */
  const keys = new Map<string, string>();
  /** For every key kept: the connections leased and the statements sent by then. */
  const kept: { readonly open: number; readonly after: number }[] = [];
  const change = createPayoutAccountChange({
    db,
    clock,
    crypto,
    logger,
    blocklist: createBlocklistService({ db, clock, crypto, logger }),
    cardBin: {
      lookup: async () => ({ card_type: 'debit', bank_name: '示例银行', bin: '990001' }),
    },
    verifier: { verify, query },
    config: { configValue: async () => null },
    vendorTimeoutMs: 60_000,
    reverify: { check: async () => null },
    bankCardAdmission: createBankCardAdmission({ db, logger }),
    recheckedKeys: {
      find: async (_owner, key) => keys.get(key) ?? null,
      remember: async (_owner, key, attemptId) => {
        if (state.keysDown === true) throw new Error(`redis down ${key}`);
        kept.push({ open: pool.open(), after: pool.sent.length });
        keys.set(key, attemptId);
      },
    },
  });
  const controller = new PayoutAccountController(
    null,
    {
      ...change,
      // Stage ⑫ is not part of this route: the digest a judged token of this account would carry.
      saveAlipay: (trx, input, owed) =>
        change.saveAlipay(trx, { ...input, stepUpSummary: LOGON_DIGEST }, owed),
      submitBankCard: (trx, input, owed) =>
        change.submitBankCard(trx, { ...input, stepUpSummary: cardDigest(input.cardNo) }, owed),
    },
    createIdempotency({ db, clock, logger, fieldCrypto: crypto }),
  );
  let serial = 0;
  const submit = async (
    key = `route-key-${String((serial += 1)).padStart(4, '0')}`,
    method: 'bank_card' | 'alipay' = 'bank_card',
  ) => {
    const headers: Record<string, string> = {};
    let status = 0;
    let body = '';
    const reply: Parameters<PayoutAccountController['savePayoutAccount']>[1] = {
      header(name: string, value: string): typeof reply {
        headers[name.toLowerCase()] = value;
        return reply;
      },
      code(value: number): typeof reply {
        status = value;
        return reply;
      },
      type: (): typeof reply => reply,
      send: (value: string) => void (body = value),
    };
    const failed: unknown = await controller
      .savePayoutAccount(
        {
          id: `trace-${key}`,
          headers: { 'idempotency-key': key },
          body: {
            payout_method: method,
            ...(method === 'alipay' ? { alipay_logon_id: LOGON } : { card_no: CARD }),
            payee_name: NAME,
          },
          principal: { uid: USER, app_id: 'app_a', sid: 's-1', device_id: 'd-1', scp: 'full' },
        } as unknown as Parameters<typeof controller.savePayoutAccount>[0],
        reply,
      )
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    const code = body === '' ? undefined : (JSON.parse(body) as { code: number }).code;
    return { status, code, headers, failed };
  };
  const inserts = (table: string) =>
    pool.sent.filter(({ sql }) => sql.startsWith(`insert into "app"."${table}"`));
  return { ...pool, state, clock, verify, query, submit, inserts, lines, keys, kept };
}

/** Lets everything that needs no timer run. */
async function settled(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

type Route = ReturnType<typeof route>;

it.each([
  ['0', 0, () => undefined],
  [
    '40901 from a recheck without an answer',
    40901,
    (r: Route): void => {
      r.state.latest.push(attemptRow('unknown'));
    },
  ],
  [
    '44001 before the vendor',
    44001,
    (r: Route): void => {
      r.state.blocked = true;
    },
  ],
  [
    '44001 at the save',
    44001,
    (r: Route) =>
      r.verify.mockImplementation(async () => {
        r.state.blocked = true;
        return 'match';
      }),
  ],
  ['30307', 30307, (r: Route) => r.verify.mockResolvedValue('mismatch')],
  ['50401', 50401, (r: Route) => r.verify.mockRejectedValue(new Error('vendor outage'))],
  [
    'a save that throws',
    'payout_accounts unavailable',
    (r: Route) => {
      const error = new Error('payout_accounts unavailable');
      r.state.fails = { sql: /^insert into "app"\."payout_accounts"/, error };
    },
  ],
  [
    'a hit record that throws',
    'risk_hits unavailable',
    (r: Route) => {
      r.state.blocked = true;
      const error = new Error('risk_hits unavailable');
      r.state.fails = { sql: /^insert into "app"\."risk_hits"/, error };
    },
  ],
] as const)(
  '[AC-B1-13p-U#1] as many bank cards as there are slots ending with %s: every slot is free again',
  async (_name, ending, arrange) => {
    expect(bankCardConcurrency(POOL)).toBe(LIMIT);
    const r = route();
    for (let i = 0; i < LIMIT; i += 1) {
      delete r.state.blocked;
      arrange(r);
      const response = await r.submit();
      if (typeof ending === 'number') {
        expect(response.failed).toBeUndefined();
        expect(response.code).toBe(ending);
      } else {
        expect(response.failed).toMatchObject({ message: ending });
      }
    }
    // Every hit has its own record (BR-ID-36), also when it is written after the save.
    const hits = r.inserts('risk_hits');
    expect(hits).toHaveLength(r.state.blocked === true ? LIMIT : 0);
    expect(r.open()).toBe(0);
    // One request at a time: its claim and one more connection, whatever it ended with.
    expect(Math.max(...r.sent.map(({ open }) => open))).toBe(2);

    delete r.state.blocked;
    delete r.state.fails;
    const release = Promise.withResolvers<'match'>();
    r.verify.mockClear();
    r.verify.mockImplementation(() => release.promise);
    const requests = Array.from({ length: LIMIT }, () => r.submit());
    try {
      await settled();
      expect(r.verify).toHaveBeenCalledTimes(LIMIT);
    } finally {
      release.resolve('match');
    }
    expect((await Promise.all(requests)).map(({ code }) => code)).toEqual([0, 0]);
    expect(r.open()).toBe(0);
  },
);

it.each(['timeout', 'full'] as const)(
  '[AC-B1-13p-U#2] a bank card waiting for a slot or refused with 42901 (%s) sends no statement and calls no vendor; the same key succeeds later',
  async (how) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const release = Promise.withResolvers<'match'>();
    try {
      const r = route();
      r.verify.mockImplementation(() => release.promise);
      const running = Array.from({ length: LIMIT }, () => r.submit());
      await settled();
      expect(r.verify).toHaveBeenCalledTimes(LIMIT);
      expect(r.open()).toBe(LIMIT);
      expect(r.inserts('idempotency_keys')).toHaveLength(LIMIT);
      expect(r.inserts('payout_account_verify_attempts')).toHaveLength(LIMIT);
      const before = r.sent.length;

      const others = how === 'full' ? Array.from({ length: 16 }, () => r.submit()) : [];
      const pending = r.submit('refused-key-1');
      await settled();
      // Waiting: no claim, no reservation, no quota read, no connection, no vendor call.
      expect(r.sent).toHaveLength(before);
      if (how === 'timeout') await vi.advanceTimersByTimeAsync(2_000);
      const refused = await pending;
      expect(refused.headers).toEqual({ 'retry-after': '2' });
      const error = refused.failed as { getStatus(): number; getResponse(): unknown };
      expect(error.getStatus()).toBe(429);
      expect(error.getResponse()).toEqual({
        code: 42901,
        msg: '操作太频繁，请稍后再试',
        trace_id: 'trace-refused-key-1',
      });
      expect(r.sent).toHaveLength(before);
      expect(r.open()).toBe(LIMIT);
      expect(r.verify).toHaveBeenCalledTimes(LIMIT);

      release.resolve('match');
      for (const { code } of await Promise.all([...running, ...others])) expect(code).toBe(0);
      expect((await r.submit('refused-key-1')).code).toBe(0);
      const own = r
        .inserts('payout_account_verify_attempts')
        .filter(({ parameters }) => parameters.includes('refused-key-1'));
      expect(own).toHaveLength(1);
      expect(r.open()).toBe(0);
    } finally {
      release.resolve('match');
      vi.useRealTimers();
    }
  },
);

it('[AC-B1-13p-U#3] the reservation reads rule status and blocklist on its own transaction, after the users lock; the hit is written once no connection is held', async () => {
  const r = route();
  r.state.blocked = true;
  expect((await r.submit()).code).toBe(44001);
  const at = (part: string) => {
    const found = r.sent.filter(({ sql }) => sql.includes(part));
    expect(found, part).toHaveLength(1);
    return { ...found[0]!, index: r.sent.indexOf(found[0]!) };
  };
  const lock = at('for no key update');
  const status = at('from "app"."risk_rules"');
  const entry = at('from "app"."blocklist"');
  expect([status.connection, entry.connection]).toEqual([lock.connection, lock.connection]);
  expect(status.index).toBeGreaterThan(lock.index);
  expect(entry.index).toBeGreaterThan(status.index);
  // The claim and the reservation, never a third connection.
  expect(Math.max(...r.sent.map(({ open }) => open))).toBe(2);
  const hit = at('insert into "app"."risk_hits"');
  expect(hit.open).toBe(1);
  const claim = r.sent[0]!.connection;
  expect(claim).not.toBe(lock.connection);
  const rollback = r.sent.findIndex((s) => s.connection === claim && s.sql === 'rollback');
  expect(rollback).toBeGreaterThan(entry.index);
  expect(hit.index).toBeGreaterThan(rollback);
  expect(r.verify).not.toHaveBeenCalled();
  expect(r.inserts('payout_account_verify_attempts')).toEqual([]);
});

const statement = (event: Event) => ('query' in event ? event.query.sql : '');

it.each([
  ['44001', { save: { code: 44001, data: { risk_msg_code: 'blocklist.other' } } }],
  ['a record of the identity before a correction', { save: PREDATES }],
] as const)(
  '[AC-B1-13p-U#4] a save refused with %s: the claim has ended, and the users lock with it, before the record is written alone',
  async (_name, options) => {
    const f = await harness({}, options);
    await f.submit();
    const save = f.index((e) => e.on === 'service');
    const ended = f.index(
      (e) => e.on === 'claim' && (e.kind === 'commit' || e.kind === 'rollback'),
    );
    const alone = f.index((e) => e.on === 'pool' && statement(e).startsWith('update'));
    expect(save).toBeGreaterThan(-1);
    expect(ended).toBeGreaterThan(save);
    expect(alone).toBeGreaterThan(ended);
    expect(f.writes('pool').at(-1)!.parameters[0]).toBe('matched');
  },
);

it.each([
  ['verify', 'match', 'matched'],
  ['verify', 'mismatch', 'mismatched'],
  ['query', 'match', 'matched'],
  ['query', 'mismatch', undefined],
] as const)(
  '[AC-B1-13p-U#5] %s answers %s after the claim lost its connection: the request fails and what is recorded alone is %s',
  async (call, answer, status) => {
    const error = new Error('Connection terminated unexpectedly');
    const store: Partial<Store> = call === 'query' ? { latest: [attemptRow('unknown')] } : {};
    const f = await harness(store, {
      [call]: async () => {
        f.state.fails = { sql: /./, error, on: 'claim' };
        return answer;
      },
    });
    await expect(f.submit()).rejects.toBe(error);
    expect(f.writes('claim').length).toBeLessThanOrEqual(1);
    const updates = f.writes('pool').filter((q) => q.sql.startsWith('update'));
    expect(updates.map((q) => q.parameters[0])).toEqual(status === undefined ? [] : [status]);
    expect(f.verify).toHaveBeenCalledTimes(call === 'verify' ? 1 : 0);
  },
);

it.each([
  ['[AC-B1-13p-U#6]', 'fails on a live claim', undefined],
  [
    '[AC-B1-13p-U#7]',
    'fails and aborts the live claim (25P02)',
    Object.assign(new Error('current transaction is aborted'), { code: '25P02' }),
  ],
] as const)(
  '%s a mismatch whose record %s: written alone only after the claim rolled back; the first error is the one thrown',
  async (_id, _name, aborts) => {
    const f = await harness({}, { verify: async () => 'mismatch' });
    const error = new Error('statement failed');
    f.state.fails = {
      sql: /^update "app"\."payout_account_verify/,
      error,
      on: 'claim',
      ...(aborts === undefined ? {} : { aborts }),
    };
    await expect(f.submit()).rejects.toBe(error);
    expect(f.writes('claim').map((q) => q.parameters[0])).toEqual(['mismatched']);
    const rollback = f.index((e) => e.on === 'claim' && e.kind === 'rollback');
    const alone = f.index((e) => e.on === 'pool' && statement(e).startsWith('update'));
    expect(rollback).toBeGreaterThan(-1);
    expect(alone).toBeGreaterThan(rollback);
    const updates = f.writes('pool').filter((q) => q.sql.startsWith('update'));
    expect(updates.map((q) => q.parameters[0])).toEqual(['mismatched']);
  },
);

it('[AC-B1-13p-U#8] a blocklisted Alipay account is 44001 with exactly one hit, written once no connection is held', async () => {
  const r = route();
  r.state.blocked = true;
  expect(await r.submit('alipay-key-1', 'alipay')).toMatchObject({
    failed: undefined,
    code: 44001,
  });
  const hits = r.inserts('risk_hits');
  expect(hits).toHaveLength(1);
  expect(hits[0]!.parameters).toContain('alipay');
  expect(hits[0]!.open).toBe(1);
  expect(r.inserts('payout_accounts')).toEqual([]);
  expect(r.open()).toBe(0);
});

it('[AC-B1-13p-U#9] an Alipay account is saved while bank cards hold every slot', async () => {
  const r = route();
  const release = Promise.withResolvers<'match'>();
  r.verify.mockImplementation(() => release.promise);
  const cards = Array.from({ length: LIMIT }, () => r.submit());
  try {
    await settled();
    expect(r.verify).toHaveBeenCalledTimes(LIMIT);
    expect(await r.submit('alipay-key-1', 'alipay')).toMatchObject({ failed: undefined, code: 0 });
    // Saved beside the bank cards, which are still at the vendor.
    expect(r.inserts('payout_accounts')).toHaveLength(1);
    expect(r.open()).toBe(LIMIT);
  } finally {
    release.resolve('match');
  }
  expect((await Promise.all(cards)).map(({ code }) => code)).toEqual([0, 0]);
  expect(r.open()).toBe(0);
});

it.each(['bank_card', 'alipay'] as const)(
  '[AC-B1-13p-U#10] a blocklisted %s whose claim fails to roll back: the request fails and the hit is written exactly once',
  async (method) => {
    const r = route();
    r.state.blocked = true;
    const error = new Error('Connection terminated unexpectedly');
    r.state.fails = { sql: /^rollback$/, error };
    const response = await r.submit('rollback-key-1', method);
    expect(response.failed).toBe(error);
    expect(response.code).toBeUndefined();
    const rollbacks = r.sent.filter(({ sql }) => sql === 'rollback');
    expect(rollbacks.map(({ connection }) => connection)).toEqual([r.sent[0]!.connection]);
    expect(r.inserts('risk_hits')).toHaveLength(1);
    expect(r.open()).toBe(0);
  },
);

/** Fails once the statement it is given to. */
const failing = (error: Error) => () => Promise.reject(error);

it('[AC-B1-13p-U#11] a hit judged by a reservation whose commit fails: written exactly once with no connection held; the request fails with that error', async () => {
  const rows = tables();
  const r = route(rows);
  r.state.blocked = true;
  const error = new Error('Connection terminated unexpectedly');
  rows.elsewhere = { at: /^commit$/, until: failing(error) };
  const response = await r.submit();
  expect(response.failed).toBe(error);
  expect(response.code).toBeUndefined();
  const hits = r.inserts('risk_hits');
  expect(hits).toHaveLength(1);
  expect(hits[0]!.open).toBe(1);
  expect(r.verify).not.toHaveBeenCalled();
  expect(r.open()).toBe(0);
});

it('[AC-B1-13p-U#12] that hit cannot be written either: the request keeps its own error and one warning without personal data is logged', async () => {
  const rows = tables();
  const r = route(rows);
  r.state.blocked = true;
  const error = new Error('Connection terminated unexpectedly');
  rows.elsewhere = { at: /^commit$/, until: failing(error) };
  r.state.fails = { sql: /^insert into "app"\."risk_hits"/, error: new Error(`hit ${CARD}`) };
  expect((await r.submit()).failed).toBe(error);
  const warned = r.lines.filter(({ msg }) => msg === 'payout_account_hit_record_failed');
  expect(warned).toHaveLength(1);
  expect(warned[0]).toMatchObject({ user_id: USER });
  for (const secret of [CARD, ID_NO, NAME]) expect(JSON.stringify(r.lines)).not.toContain(secret);
  expect(r.open()).toBe(0);
});

const ANSWERS = [
  ['verify', 'match'],
  ['verify', 'mismatch'],
  ['query', 'match'],
  ['query', 'mismatch'],
] as const;
/** live: only that statement fails; lost: the connection is gone; committed: only the reply is. */
const ENDINGS = [
  ['the users lock', 'live'],
  ['the users lock', 'lost'],
  ['the account', 'live'],
  ['the account', 'lost'],
  ['the record', 'live'],
  ['the record', 'lost'],
  ["the key's result", 'live'],
  ["the key's result", 'lost'],
  ['the commit', 'live'],
  ['the commit', 'lost'],
  ['the commit', 'committed'],
] as const;

/** A route whose vendor gives `answer` to the first verification, or to the recheck of a record. */
function answered(call: 'verify' | 'query', answer: 'match' | 'mismatch') {
  const rows = call === 'query' ? tables(attemptRow('unknown')) : tables();
  const r = route(rows);
  r[call].mockResolvedValue(answer);
  return { rows, r };
}
const updates = (r: Route) =>
  r.sent.filter(({ sql }) => sql.startsWith('update "app"."payout_account_verify_attempts"'));

it.each(
  ANSWERS.flatMap(([call, answer]) =>
    ENDINGS.filter(([at]) => answer === 'match' || at !== 'the account').map(
      ([at, how]) => [call, answer, at, how] as const,
    ),
  ),
)(
  '[AC-B1-13p-U#13] %s answers %s and the claim fails at %s (%s): the answer is on the record, written with no other connection held (a mismatch of another key’s record: left unknown), and the same key gets it without a new verification',
  async (call, answer, at, how) => {
    const { rows, r } = answered(call, answer);
    const error = new Error('Connection terminated unexpectedly');
    rows.fault = { at: FAULTS[at], error, how };
    const key = 'answered-key-1';
    const { failed, code } = await r.submit(key);
    if (at === 'the commit') expect(failed).toMatchObject({ code: 'outcome_unknown' });
    else expect(failed).toBe(error);
    expect(code).toBeUndefined();

    const status = answer === 'match' ? 'matched' : 'mismatched';
    const kept = how === 'committed';
    // The mismatch of a recheck is another key's record: only the claim writes it.
    const claimOnly = call === 'query' && answer === 'mismatch';
    const left = claimOnly && !kept;
    const [record, ...others] = rows.attempts();
    expect(others).toEqual([]);
    // Moved exactly once, whether the claim's own write was kept or not; or not at all.
    expect(record).toMatchObject(
      left
        ? { status: 'unknown', row_version: 1 }
        : { status, row_version: call === 'verify' ? 1 : 2 },
    );
    expect(rows.accounts()).toHaveLength(kept && answer === 'match' ? 1 : 0);
    expect(rows.keys().map((row) => row['status'])).toEqual(kept ? ['completed'] : []);

    const claim = r.sent[0]!.connection;
    const alone = updates(r).filter(({ connection }) => connection !== claim);
    expect(alone.map(({ parameters, open }) => [parameters[0], open])).toEqual(
      claimOnly ? [] : [[status, 1]],
    );
    const last = r.sent.findLastIndex(({ connection }) => connection === claim);
    for (const write of alone) expect(r.sent.indexOf(write)).toBeGreaterThan(last);
    expect(Math.max(...r.sent.map(({ open }) => open))).toBe(2);
    expect(r.open()).toBe(0);
    expect(r.lines.map(({ msg }) => msg)).not.toContain('payout_account_verify_settle_failed');

    rows.nextRequest();
    const again = await r.submit(key);
    expect(again.failed).toBeUndefined();
    expect(again.code).toBe(answer === 'match' ? 0 : 30307);
    expect(r.verify).toHaveBeenCalledTimes(call === 'verify' ? 1 : 0);
    // Left unknown, it is asked for once more by its own request id, never verified anew.
    expect(r.query.mock.calls).toEqual(
      Array.from({ length: call === 'verify' ? 0 : left ? 2 : 1 }, () => [
        record!['vendor_request_id'],
      ]),
    );
    expect(rows.attempts()).toHaveLength(1);
    expect(rows.attempts()[0]).toMatchObject({ status });
    expect(rows.accounts()).toHaveLength(answer === 'match' ? 1 : 0);
  },
);

it.each(ANSWERS)(
  '[AC-B1-13p-U#14] %s answers %s and the claim commits: the record is written once, by the claim',
  async (call, answer) => {
    const { rows, r } = answered(call, answer);
    expect((await r.submit()).code).toBe(answer === 'match' ? 0 : 30307);
    const claim = r.sent[0]!.connection;
    expect(updates(r).map(({ connection }) => connection)).toEqual([claim]);
    expect(rows.attempts()[0]).toMatchObject({
      status: answer === 'match' ? 'matched' : 'mismatched',
    });
  },
);

it.each(ANSWERS.filter(([call, answer]) => call === 'verify' || answer === 'match'))(
  '[AC-B1-13p-U#15] %s answers %s, the claim fails and so does the write alone: the claim’s error, one warning without personal data, the record left for the recheck',
  async (call, answer) => {
    const { rows, r } = answered(call, answer);
    const error = new Error('Connection terminated unexpectedly');
    rows.fault = { at: FAULTS["the key's result"], error, how: 'lost' };
    rows.elsewhere = { at: FAULTS['the record'], until: failing(new Error(`${CARD} ${ID_NO}`)) };
    expect((await r.submit()).failed).toBe(error);
    const [record] = rows.attempts();
    expect(record!['status']).toBe(call === 'verify' ? 'reserved' : 'unknown');
    const warned = r.lines.filter(({ msg }) => msg === 'payout_account_verify_settle_failed');
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatchObject({
      user_id: USER,
      vendor_request_id: record!['vendor_request_id'],
      status: answer === 'match' ? 'matched' : 'mismatched',
    });
    for (const secret of [CARD, ID_NO, NAME]) expect(JSON.stringify(r.lines)).not.toContain(secret);
    expect(r.open()).toBe(0);
  },
);

it.each([
  ['unknown', 'match', { status: 'matched', row_version: 2 }],
  ['unknown', 'mismatch', { status: 'mismatched', row_version: 2 }],
  ['expired_unresolved', 'match', { status: 'expired_unresolved', row_version: 1 }],
  ['mismatched', 'match', { status: 'mismatched', row_version: 1 }],
] as const)(
  '[AC-B1-13p-U#16] another writer moved the record to %s during the vendor call, then %s and a failed claim: only a record without a result takes the answer',
  async (status, answer, expected) => {
    const { rows, r } = answered('verify', answer);
    r.verify.mockImplementation(async () => {
      Object.assign(rows.attempts()[0]!, { status, row_version: 1 });
      return answer;
    });
    const error = new Error('Connection terminated unexpectedly');
    rows.fault = { at: FAULTS['the users lock'], error, how: 'lost' };
    expect((await r.submit()).failed).toBe(error);
    expect(rows.attempts()).toHaveLength(1);
    expect(rows.attempts()[0]).toMatchObject(expected);
  },
);

it('[AC-B1-13p-U#17] a request writing its answer alone still holds its slot: the next bank card waits without a connection', async () => {
  const { rows, r } = answered('verify', 'match');
  const written = Promise.withResolvers<void>();
  const release = Promise.withResolvers<'match'>();
  const error = new Error('Connection terminated unexpectedly');
  rows.fault = { at: FAULTS["the key's result"], error, how: 'lost' };
  rows.elsewhere = { at: FAULTS['the record'], until: () => written.promise };
  const requests = [r.submit()];
  try {
    await settled();
    expect(updates(r)).toHaveLength(2);
    expect(r.open()).toBe(1);
    r.verify.mockImplementation(() => release.promise);
    // The next ones are of another card: the first record is not theirs to wait for.
    Object.assign(rows.attempts()[0]!, { request_fingerprint: fingerprintOf(CARD_B) });
    rows.nextRequest();
    requests.push(r.submit());
    await settled();
    const before = r.sent.length;
    requests.push(r.submit());
    await settled();
    expect(r.sent).toHaveLength(before);
    expect(r.open()).toBe(LIMIT);
  } finally {
    written.resolve();
    release.resolve('match');
  }
  expect((await Promise.all(requests)).map(({ failed }) => failed)).toEqual([
    error,
    undefined,
    undefined,
  ]);
  expect(r.open()).toBe(0);
});

it.each(ENDINGS.filter(([at, how]) => at !== 'the account' && how !== 'committed'))(
  '[AC-B1-13p-U#24] another key’s record rechecked as a mismatch, the claim fails at %s (%s), the day’s quota is full: the same key sent again is 30307, not the limit',
  async (at, how) => {
    const { rows, r } = answered('query', 'mismatch');
    r.state.occupied = 3;
    const error = new Error('Connection terminated unexpectedly');
    rows.fault = { at: FAULTS[at], error, how };
    const key = 'answered-key-1';
    expect((await r.submit(key)).failed).toBeDefined();
    expect(rows.attempts()).toMatchObject([{ status: 'unknown', row_version: 1 }]);

    rows.nextRequest();
    expect(await r.submit(key)).toMatchObject({ failed: undefined, code: 30307 });
    expect(r.verify).not.toHaveBeenCalled();
    expect(r.inserts('payout_account_verify_attempts')).toEqual([]);
    expect(rows.attempts()).toMatchObject([{ status: 'mismatched', row_version: 2 }]);
    expect(rows.keys().map((row) => row['status'])).toEqual(['completed']);
    // Control: the quota is full for a request that needs a new verification.
    rows.nextRequest();
    expect((await r.submit('another-key-1')).code).toBe(30303);
  },
);

/** PostgreSQL's answer when lock_timeout runs out. */
const lockTimedOut = () =>
  Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
const LOCK_WAIT = ["SELECT set_config('lock_timeout', $1, true)", ['2s']] as const;
/** What the connection that sent the statement matching `part` sent, in order. */
const alongside = (r: Route, part: RegExp) => {
  const { connection } = r.sent.findLast(({ sql }) => part.test(sql))!;
  return r.sent.filter((s) => s.connection === connection);
};

it.each([
  ['a failed claim', 'written', 'mismatched'],
  ['a failed claim', 'out of time', 'reserved'],
  ['50401', 'written', 'unknown'],
  ['50401', 'out of time', 'reserved'],
] as const)(
  '[AC-B1-13p-U#25] the record’s result written alone after %s waits a bounded time for the lock (%s): the request keeps its outcome, the record is %s',
  async (outcome, how, status) => {
    const { rows, r } = answered('verify', 'mismatch');
    const error = new Error('Connection terminated unexpectedly');
    if (outcome === '50401') r.verify.mockRejectedValue(new Error('vendor outage'));
    else rows.fault = { at: FAULTS["the key's result"], error, how: 'lost' };
    if (how === 'out of time') {
      rows.elsewhere = { at: FAULTS['the record'], until: failing(lockTimedOut()) };
    }
    expect(await r.submit()).toMatchObject(
      outcome === '50401' ? { failed: undefined, code: 50401 } : { failed: error },
    );
    const alone = alongside(r, FAULTS['the record']);
    expect(alone).toHaveLength(4);
    expect([alone[1]!.sql, alone[1]!.parameters]).toEqual(LOCK_WAIT);
    expect(alone[2]!.sql).toMatch(FAULTS['the record']);
    expect(alone[3]!.sql).toBe(how === 'written' ? 'commit' : 'rollback');
    expect(rows.attempts()).toMatchObject([{ status }]);
    const warned = r.lines.filter(({ msg }) => msg === 'payout_account_verify_settle_failed');
    expect(warned).toHaveLength(how === 'written' ? 0 : 1);
    expect(r.open()).toBe(0);
  },
);

it.each(['written', 'out of time', 'out of time after a failed claim'] as const)(
  '[AC-B1-13p-U#26] the hit written after the claim waits a bounded time for a lock (%s): out of time, a 44001 fails with it, a failed request keeps its own error',
  async (how) => {
    const rows = tables();
    const r = route(rows);
    r.state.blocked = true;
    const timeout = lockTimedOut();
    const lost = new Error('Connection terminated unexpectedly');
    const at = /^insert into "app"\."risk_rules"/;
    if (how !== 'written') r.state.fails = { sql: at, error: timeout };
    if (how === 'out of time after a failed claim') {
      rows.fault = { at: /^rollback$/, error: lost, how: 'lost' };
    }
    expect(await r.submit()).toMatchObject(
      how === 'written'
        ? { failed: undefined, code: 44001 }
        : { failed: how === 'out of time' ? timeout : lost },
    );
    const alone = alongside(r, at);
    expect([alone[1]!.sql, alone[1]!.parameters]).toEqual(LOCK_WAIT);
    expect(alone[2]!.sql).toMatch(at);
    expect(alone.at(-1)!.sql).toBe(how === 'written' ? 'commit' : 'rollback');
    expect(r.inserts('risk_hits')).toHaveLength(how === 'written' ? 1 : 0);
    const warned = r.lines.filter(({ msg }) => msg === 'payout_account_hit_record_failed');
    expect(warned).toHaveLength(how === 'out of time after a failed claim' ? 1 : 0);
    expect(r.open()).toBe(0);
  },
);

/** The vendor answers 3 s after the request; each later statement of `LATE` takes another 15 s. */
const ANSWERED_AT = new Date(Date.parse(NOW) + 3_000);
const WAIT_MS = 15_000;
const LATE = {
  'by the claim at once': undefined,
  'by the claim after a wait for the users lock': FAULTS['the users lock'],
  'alone after a failed claim and a wait for the lock':
    /for no key update$|^SELECT set_config|^update "app"\."payout_account_verify_attempts"/,
} as const;
const WRITTEN = ANSWERS.flatMap(([call, answer]) =>
  (Object.keys(LATE) as (keyof typeof LATE)[])
    // The mismatch of a recheck is never written alone.
    .filter((how) => how.startsWith('by') || call === 'verify' || answer === 'match')
    .map((how) => [call, answer, how] as const),
);

/** One request answered at ANSWERED_AT whose record is written as `how` says. */
async function writtenLate([call, answer, how]: (typeof WRITTEN)[number]) {
  const { rows, r } = answered(call, answer);
  r[call].mockImplementationOnce(async () => {
    r.clock.set(ANSWERED_AT);
    const at = LATE[how];
    if (at !== undefined) rows.slow = { at, pass: () => r.clock.advanceMs(WAIT_MS) };
    return answer;
  });
  const alone = how.startsWith('alone');
  const error = new Error('Connection terminated unexpectedly');
  if (alone) rows.fault = { at: FAULTS["the key's result"], error, how: 'lost' };
  expect(await r.submit('answered-key-1')).toMatchObject(
    alone ? { failed: error } : { failed: undefined, code: answer === 'match' ? 0 : 30307 },
  );
  // It was written as late, and on the connection, that `how` says.
  const waited = r.clock.now().getTime() - ANSWERED_AT.getTime();
  if (LATE[how] === undefined) expect(waited).toBe(0);
  else expect(waited).toBeGreaterThanOrEqual(WAIT_MS);
  expect(updates(r).at(-1)!.connection === r.sent[0]!.connection).toBe(!alone);
  rows.slow = undefined;
  rows.nextRequest();
  return { rows, r };
}

it.each(WRITTEN)(
  '[AC-B1-13p-U#27] %s answers %s and the record is written %s: resolved_at is the instant of the answer',
  async (...written) => {
    const { rows } = await writtenLate(written);
    expect(rows.attempts()).toMatchObject([
      { status: written[1] === 'match' ? 'matched' : 'mismatched', resolved_at: ANSWERED_AT },
    ]);
  },
);

it.each(
  WRITTEN.filter(([, answer]) => answer === 'match').flatMap(([call, answer, how]) =>
    [-1, 0, 1].map((ms) => [call, answer, how, ms] as const),
  ),
)(
  '[AC-B1-13p-U#28] %s answers %s, the record is written %s: a new key 24 hours after the answer %i ms reuses it only before the 24 hours are over',
  async (call, answer, how, ms) => {
    const { rows, r } = await writtenLate([call, answer, how]);
    r.verify.mockClear();
    r.clock.set(new Date(ANSWERED_AT.getTime() + 24 * 3_600_000 + ms));
    expect(await r.submit('later-key-1')).toMatchObject({ failed: undefined, code: 0 });
    expect(r.verify).toHaveBeenCalledTimes(ms < 0 ? 0 : 1);
    expect(rows.attempts()).toHaveLength(ms < 0 ? 1 : 2);
  },
);

it('[AC-B1-13p-U#29] no answer: unknown_at is when the record becomes unknown, however long after the call, and it has no resolved_at', async () => {
  const { rows, r } = answered('verify', 'match');
  r.verify.mockImplementation(async () => {
    r.clock.set(ANSWERED_AT);
    rows.slow = { at: /^SELECT set_config/, pass: () => r.clock.advanceMs(WAIT_MS) };
    throw new Error('vendor outage');
  });
  expect(await r.submit()).toMatchObject({ failed: undefined, code: 50401 });
  expect(rows.attempts()).toMatchObject([
    {
      status: 'unknown',
      unknown_at: new Date(ANSWERED_AT.getTime() + WAIT_MS),
      resolved_at: null,
    },
  ]);
});

it.each([
  ['a bank card at the reservation', 'bank_card'],
  ['a bank card at the save', 'bank_card'],
  ['an Alipay account', 'alipay'],
] as const)(
  '[AC-B1-13p-U#30] %s is blocklisted: the hit written after the claim is dated when it was judged',
  async (name, method) => {
    const rows = tables();
    const r = route(rows);
    r.state.blocked = name !== 'a bank card at the save';
    r.verify.mockImplementation(async () => {
      r.state.blocked = true;
      return 'match';
    });
    // Every transaction boundary and lock bound takes its time; the last read of the list judges.
    let judgedAt: Date | undefined;
    rows.slow = {
      at: /from "app"\."blocklist"|^(rollback|SELECT set_config.*)$/,
      pass: (sql) => {
        if (sql.startsWith('select')) judgedAt = r.clock.now();
        else r.clock.advanceMs(WAIT_MS);
      },
    };
    expect(await r.submit('blocked-key-1', method)).toMatchObject({ code: 44001 });
    expect(r.clock.now().getTime()).toBeGreaterThanOrEqual(judgedAt!.getTime() + 2 * WAIT_MS);
    const hits = r.inserts('risk_hits');
    expect(hits).toHaveLength(1);
    expect(hits[0]!.parameters.filter((value) => value instanceof Date)).toEqual([judgedAt]);
  },
);

// ---- B1-15ze: the account judged again under its row lock, and the key of another key's record ----

it.each([
  ['进入冷静期', 'normal', 'cooling', undefined, { code: 10007, data: { stage: 'cooling' } }],
  [
    '注销完成',
    'deleted',
    'done',
    'account_deleted',
    { code: 10007, data: { stage: 'processing' } },
  ],
  ['并入另一账号', 'deleted', null, 'merged', { code: 10002 }],
] as const)(
  '[BR-WDR-02][BR-ID-27][BR-ID-06] 核验期间账号%s、核验不一致：按账号状态答复，核验记录单独记 mismatched',
  async (_name, status, request_status, deleted_reason, answer) => {
    const f = await harness(
      { account: { status: 'normal', request_status: null } },
      {
        verify: async () => {
          f.state.account = {
            status,
            request_status,
            ...(deleted_reason === undefined ? {} : { deleted_reason }),
          };
          return 'mismatch';
        },
      },
    );
    expect(await f.submit()).toEqual(answer);
    expect(f.writes('claim')).toEqual([]);
    expect(f.writes('pool').at(-1)!.parameters.slice(0, 1)).toEqual(['mismatched']);
    expect(f.saveBankCard).not.toHaveBeenCalled();
  },
);

const NORMAL = { status: 'normal', request_status: null } as const;
const COOLING = { code: 10007, data: { stage: 'cooling' } } as const;
const THREE_DAYS_AGO = new Date('2026-10-15T04:00:00.000Z');

/** This key's request rechecks another key's unknown record while its account enters deletion. */
async function recheckedInDeletion(outcome: 'match' | 'mismatch', keys: Map<string, string>) {
  const f = await harness(
    { account: NORMAL, latest: [attemptRow('unknown')] },
    {
      keys,
      save: COOLING,
      query: async () => {
        f.state.account = { status: 'normal', request_status: 'cooling' };
        return outcome;
      },
    },
  );
  expect(await f.submit()).toEqual(COOLING);
  expect(f.verify).not.toHaveBeenCalled();
  return f;
}

it.each([
  ['match', 'matched', SAVED],
  ['mismatch', 'mismatched', { code: 30307 }],
] as const)(
  '[BR-WDR-02][BR-ID-27] 复核别的键的记录得到 %s 时账号已进入注销 → 10007，结果记 %s；撤回后同键重提按已有结果应答，不再核验、不占次数',
  async (outcome, status, later) => {
    const keys = new Map<string, string>();
    const f = await recheckedInDeletion(outcome, keys);
    expect(f.writes('claim')).toEqual([]);
    expect(f.writes('pool').map((write) => write.parameters[0])).toEqual([status]);
    // The key is kept before the record leaves unknown: no moment with the answer but not the key.
    const remembered = f.index((event) => event.kind === 'remember');
    const written = f.index(
      (event) => 'query' in event && event.query.sql.startsWith('update "app"."payout_account_v'),
    );
    expect(remembered).toBeGreaterThanOrEqual(0);
    expect(written).toBeGreaterThan(remembered);

    // Withdrawn three days later, past the reuse period of a matched record.
    const record = attemptRow(status, { reserved_at: THREE_DAYS_AGO, resolved_at: THREE_DAYS_AGO });
    const stored = { account: NORMAL, latest: [record], byId: [record] };
    const retried = await harness(stored, { keys });
    expect(await retried.submit()).toEqual(later);
    expect(retried.verify).not.toHaveBeenCalled();
    expect(retried.query).not.toHaveBeenCalled();
    expect(retried.events.some(isInsert)).toBe(false);
  },
);

it('[BR-WDR-02] 对照：另一个没有复核过这条记录的键仍是一次新的核验', async () => {
  const keys = new Map<string, string>();
  await recheckedInDeletion('mismatch', keys);
  const record = attemptRow('mismatched', { resolved_at: THREE_DAYS_AGO });
  const f = await harness({ account: NORMAL, latest: [record], byId: [record] }, { keys });
  expect(await f.submit({ idempotencyKey: 'third-key-01' })).toEqual(SAVED);
  expect(f.verify).toHaveBeenCalledTimes(1);
});

it('[BR-WDR-02][BR-ID-27] 复用别的键已一致的记录、保存时账号已进入注销：撤回后同键重提不受复用有效期限制，不再核验', async () => {
  const keys = new Map<string, string>();
  const f = await harness(
    { account: NORMAL, latest: [attemptRow('matched')] },
    { keys, save: COOLING },
  );
  expect(await f.submit()).toEqual(COOLING);
  expect(f.writes('pool')).toEqual([]);

  const record = attemptRow('matched', {
    reserved_at: THREE_DAYS_AGO,
    resolved_at: THREE_DAYS_AGO,
  });
  const retried = await harness({ account: NORMAL, latest: [record], byId: [record] }, { keys });
  expect(await retried.submit()).toEqual(SAVED);
  expect(retried.verify).not.toHaveBeenCalled();
});

it('[BR-WDR-02] 复核过别的键记录的键换一张卡再提交：按一次新的核验处理，不回 20901', async () => {
  const keys = new Map<string, string>();
  await recheckedInDeletion('mismatch', keys);
  const f = await harness({ account: NORMAL, byId: [attemptRow('mismatched')] }, { keys });
  const other = demoCard(7);
  expect(await f.submit({ cardNo: other })).toEqual(SAVED);
  expect(f.verify).toHaveBeenCalledTimes(1);
  expect(f.verify.mock.calls[0]![0]).toMatchObject({ card_no: other });
  const reserved = f.writes('pool').find((write) => write.sql.startsWith('insert'));
  expect(reserved!.parameters).toEqual(
    expect.arrayContaining([fingerprintOf(other), command.idempotencyKey]),
  );
});

it('[BR-WDR-02][BR-ID-25] 复核过别的键记录、实名更正后用这个键同卡重提：按一次新的核验处理，不回 20901', async () => {
  const keys = new Map<string, string>();
  await recheckedInDeletion('match', keys);
  const old = attemptRow('matched', {
    reserved_at: BEFORE_CORRECTION,
    resolved_at: BEFORE_CORRECTION,
  });
  const f = await harness(
    { account: NORMAL, latest: [old], byId: [old], realname: CORRECTED },
    { keys },
  );
  expect(await f.submit()).toEqual(SAVED);
  expect(f.verify).toHaveBeenCalledTimes(1);
  expect(f.query).not.toHaveBeenCalled();
  expect(f.events.some(isInsert)).toBe(true);
});

it('[BR-WDR-02] 对照：账号没有进入注销时，复核别的键的记录不留键', async () => {
  const keys = new Map<string, string>();
  const f = await harness(
    { account: NORMAL, latest: [attemptRow('unknown')] },
    { keys, query: async () => 'mismatch' },
  );
  expect(await f.submit()).toEqual({ code: 30307 });
  expect(f.writes('claim').map((write) => write.parameters[0])).toEqual(['mismatched']);
  expect(keys.size).toBe(0);
});

it('[BR-WDR-02] 读不到复核过的键：50301，不预占、不核验；记不下键：不回 10007、请求失败、记录保留 unknown，日志不含键', async () => {
  const unread = await harness({ account: NORMAL }, { keysFail: 'find' });
  expect(await unread.submit()).toEqual({ code: 50301 });
  expect(unread.verify).not.toHaveBeenCalled();
  expect(unread.events.some(isInsert)).toBe(false);

  const unkept = await harness(
    { account: NORMAL, latest: [attemptRow('unknown')] },
    {
      keysFail: 'remember',
      query: async () => {
        unkept.state.account = { status: 'normal', request_status: 'cooling' };
        return 'mismatch';
      },
    },
  );
  await expect(unkept.submit()).rejects.toThrow('could not be kept');
  expect(unkept.verify).not.toHaveBeenCalled();
  expect(unkept.events.some(isInsert)).toBe(false);
  expect(unkept.writes('pool')).toEqual([]);
  expect(unkept.writes('claim')).toEqual([]);
  const text = JSON.stringify([...unread.lines, ...unkept.lines]);
  expect(text).toContain('payout_account_rechecked_key');
  expect(text).not.toContain(command.idempotencyKey);
});

it('[BR-WDR-02][BR-ID-27] 记不下键、复核得到不一致：记录保留 unknown；撤回后同键重提按原请求号查询，不重新核验', async () => {
  const keys = new Map<string, string>();
  const f = await harness(
    { account: NORMAL, latest: [attemptRow('unknown')] },
    {
      keys,
      keysFail: 'remember',
      save: COOLING,
      query: async () => {
        f.state.account = { status: 'normal', request_status: 'cooling' };
        return 'mismatch';
      },
    },
  );
  await expect(f.submit()).rejects.toThrow('could not be kept');
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.query).toHaveBeenCalledTimes(1);
  expect(f.writes('pool')).toEqual([]);

  const record = attemptRow('unknown');
  const retried = await harness(
    { account: NORMAL, latest: [record] },
    { keys, query: async () => 'mismatch' },
  );
  expect(await retried.submit()).toEqual({ code: 30307 });
  expect(retried.query).toHaveBeenCalledExactlyOnceWith(record.vendor_request_id);
  expect(retried.verify).not.toHaveBeenCalled();
  expect(retried.events.some(isInsert)).toBe(false);
  expect(retried.writes('claim').map((write) => write.parameters[0])).toEqual(['mismatched']);
});

it('[BR-WDR-02][BR-ID-27] 复用别的键已匹配的记录、保存时账号已进入注销、键记不下：请求失败，不回 10007，供应商一次都不调用', async () => {
  const matched = { ...attemptRow('matched'), resolved_at: new Date('2026-10-18T03:00:00Z') };
  const f = await harness(
    { account: NORMAL, latest: [matched] },
    { keysFail: 'remember', save: COOLING },
  );
  await expect(f.submit()).rejects.toThrow('could not be kept');
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.query).not.toHaveBeenCalled();
  expect(f.events.some(isInsert)).toBe(false);
  expect(f.writes('pool')).toEqual([]);

  const kept = await harness({ account: NORMAL, latest: [matched] }, { save: COOLING });
  expect(await kept.submit()).toEqual(COOLING);
  expect(kept.verify).not.toHaveBeenCalled();
});

it('[BR-WDR-02][BR-ID-27] 记不下键、当场核验的是本键自己的记录：结果照记，按记录找得到', async () => {
  const f = await harness(
    { account: NORMAL },
    {
      keysFail: 'remember',
      verify: async () => {
        f.state.account = { status: 'normal', request_status: 'cooling' };
        return 'mismatch';
      },
    },
  );
  expect(await f.submit()).toEqual(COOLING);
  expect(f.writes('pool').at(-1)!.parameters[0]).toBe('mismatched');
});

/** The reservation's kept answers: given before the vendor call, stored with the key. */
const RESERVATION_ANSWERS = [
  [
    '当日核验次数已满 30303',
    { occupied: 3 },
    { code: 30303, data: { reason: 'payout_account_verify_limit' } },
  ],
  [
    '本键核验不一致 30307',
    { own: attemptRow('mismatched', { idempotency_key: 'this-key-001' }) },
    { code: 30307 },
  ],
] as const;

it.each(
  RESERVATION_ANSWERS.flatMap(([label, store, kept]) =>
    (
      [
        ['cooling', { status: 'normal', request_status: 'cooling' }, COOLING],
        [
          'merged',
          { status: 'deleted', request_status: null, deleted_reason: 'merged' },
          { code: 10002 },
        ],
      ] as const
    ).map(([state, account, refused]) => ({ label, state, store, kept, account, refused })),
  ),
)(
  '[BR-WDR-02][BR-ID-27][BR-ID-06] 预占判定之后、保存之前账号变为 $state（$label）：锁内再判，按账号状态答复',
  async ({ store, kept, account, refused }) => {
    const f = await harness({ account: NORMAL, ...store });
    // The account changes once the reservation's transaction committed and gave its lock back.
    const push = f.events.push.bind(f.events);
    f.events.push = (...events: Event[]) => {
      if (events.some((event) => event.on === 'pool' && event.kind === 'commit'))
        f.state.account = account;
      return push(...events);
    };
    expect(await f.submit()).toEqual(refused);
    const statements = f.events.flatMap((event) =>
      event.on === 'claim' && 'query' in event ? [event.query.sql] : [],
    );
    const locked = statements.findIndex((text) => text.endsWith('for no key update'));
    const judged = statements.findIndex((text) => text.includes('"deletion_requests"'));
    expect(locked).toBeGreaterThanOrEqual(0);
    expect(judged).toBeGreaterThan(locked);
    // The claim takes its lock only after the reservation gave its own back.
    const committed = f.index((event) => event.on === 'pool' && event.kind === 'commit');
    const claimLock = f.index(
      (event) =>
        event.on === 'claim' && 'query' in event && event.query.sql.endsWith('for no key update'),
    );
    expect(claimLock).toBeGreaterThan(committed);
    expect(f.writes('claim')).toEqual([]);

    const open = await harness({ account: NORMAL, ...store });
    expect(await open.submit()).toEqual(kept);
  },
);

it('[BR-WDR-02][BR-ID-27] 沿用别的键的不一致记录、答复前账号又进入注销：回 10007 并重新记下这个键；本键自己的记录不记', async () => {
  for (const [record, remembered] of [
    [attemptRow('mismatched'), 1],
    [attemptRow('mismatched', { idempotency_key: command.idempotencyKey }), 0],
  ] as const) {
    const keys = new Map([[command.idempotencyKey, record.id]]);
    const own = remembered === 0 ? { own: record } : {};
    const f = await harness({ account: NORMAL, byId: [record], ...own }, { keys });
    const push = f.events.push.bind(f.events);
    f.events.push = (...events: Event[]) => {
      if (events.some((event) => event.on === 'pool' && event.kind === 'commit'))
        f.state.account = { status: 'normal', request_status: 'cooling' };
      return push(...events);
    };
    expect(await f.submit()).toEqual(COOLING);
    expect(f.events.filter((event) => event.kind === 'remember')).toHaveLength(remembered);
    expect(keys.get(command.idempotencyKey)).toBe(record.id);
    expect(f.verify).not.toHaveBeenCalled();
  }
});

it('[BR-WDR-02] 不存结果的答复（40901）不为再判账号状态在外层事务加锁', async () => {
  const f = await harness({ account: NORMAL, latest: [attemptRow('reserved')] });
  expect(await f.submit()).toEqual({ code: 40901 });
  expect(
    f.events.some(
      (event) =>
        event.on === 'claim' && 'query' in event && event.query.sql.endsWith('for no key update'),
    ),
  ).toBe(false);
});

const CLOSINGS = [
  ['in its cooling period', { status: 'normal', request_status: 'cooling' }, 10007],
  [
    'deleted',
    { status: 'deleted', request_status: 'done', deleted_reason: 'account_deleted' },
    10007,
  ],
  ['merged away', { status: 'deleted', request_status: null, deleted_reason: 'merged' }, 10002],
] as const;
const CLOSED_KEY = 'closed-key-01';

/** A route whose vendor gives `answer` at ANSWERED_AT, while the account becomes `account`. */
function answeredClosing(
  call: 'verify' | 'query',
  answer: 'match' | 'mismatch',
  account: Store['account'] = CLOSINGS[0][1],
) {
  const { rows, r } = answered(call, answer);
  r[call].mockImplementationOnce(async () => {
    r.clock.set(ANSWERED_AT);
    r.state.account = account!;
    return answer;
  });
  return { rows, r };
}

/** The deletion is withdrawn three days later, with the day's quota used up. */
function withdrawn({ rows, r }: ReturnType<typeof answered>) {
  delete r.state.account;
  r.state.occupied = 3;
  r.clock.set(new Date(Date.parse(NOW) + 3 * 86_400_000));
  rows.nextRequest();
}

it.each(
  ANSWERS.flatMap(([call, answer]) =>
    CLOSINGS.map(([name, account, code]) => [call, answer, name, code, account] as const),
  ),
)(
  '[AC-B1-15ze-U#1] %s answers %s and the account is %s by then: %i, nothing stored with the key; the record takes the answer alone after the claim, dated when it arrived',
  async (call, answer, _name, code, account) => {
    const { rows, r } = answeredClosing(call, answer, account);
    rows.slow = { at: FAULTS['the users lock'], pass: () => r.clock.advanceMs(WAIT_MS) };
    expect(await r.submit(CLOSED_KEY)).toMatchObject({ failed: undefined, code });
    rows.slow = undefined;

    const status = answer === 'match' ? 'matched' : 'mismatched';
    expect(rows.keys()).toEqual([]);
    expect(rows.accounts()).toEqual([]);
    expect(rows.attempts()).toMatchObject([{ status, resolved_at: ANSWERED_AT }]);
    const claim = r.sent[0]!.connection;
    const own = r.sent.filter(({ connection }) => connection === claim).map(({ sql }) => sql);
    const lock = own.findIndex((sql) => sql.endsWith('for no key update'));
    expect(lock).toBeGreaterThan(-1);
    expect(own.findIndex((sql) => sql.includes('"deletion_requests"'))).toBeGreaterThan(lock);
    const written = updates(r);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ open: 1 });
    const ended = r.sent.findLastIndex(({ connection }) => connection === claim);
    expect(r.sent[ended]!.sql).toBe('rollback');
    expect(r.sent.indexOf(written[0]!)).toBeGreaterThan(ended);
    expect(Math.max(...r.sent.map(({ open }) => open))).toBe(2);
    expect(r.open()).toBe(0);

    // Another key's record: this key is kept with it, between the claim's end and the write.
    const keeps = call === 'query' && code === 10007;
    expect([...r.keys]).toEqual(keeps ? [[CLOSED_KEY, rows.attempts()[0]!['id']]] : []);
    expect(r.kept).toEqual(keeps ? [{ open: 0, after: ended + 1 }] : []);
  },
);

it.each(ANSWERS)(
  '[AC-B1-15ze-U#2] %s answered %s to an account in its cooling period: once that is withdrawn, past the reuse period and with the quota full, the same key gets the answer without the vendor; another key does not',
  async (call, answer) => {
    const f = answeredClosing(call, answer);
    const { rows, r } = f;
    expect((await r.submit(CLOSED_KEY)).code).toBe(10007);
    r.verify.mockClear();
    r.query.mockClear();
    withdrawn(f);
    expect((await r.submit('another-key-1')).code).toBe(30303);
    rows.nextRequest();
    expect(await r.submit(CLOSED_KEY)).toMatchObject({
      failed: undefined,
      code: answer === 'match' ? 0 : 30307,
    });
    expect(r.verify).not.toHaveBeenCalled();
    expect(r.query).not.toHaveBeenCalled();
    expect(rows.attempts()).toHaveLength(1);
    expect(rows.keys().map(({ key }) => key)).toEqual(['another-key-1', CLOSED_KEY]);
  },
);

it.each(ANSWERS)(
  '[AC-B1-15ze-U#3] %s answers %s, the account is in its cooling period and the claim fails to roll back: the request fails, the key and the record keep the answer all the same',
  async (call, answer) => {
    const f = answeredClosing(call, answer);
    const { rows, r } = f;
    const error = new Error('Connection terminated unexpectedly');
    rows.fault = { at: /^rollback$/, error, how: 'lost' };
    expect(await r.submit(CLOSED_KEY)).toMatchObject({ failed: error, code: undefined });
    expect(rows.attempts()).toMatchObject([
      { status: answer === 'match' ? 'matched' : 'mismatched', resolved_at: ANSWERED_AT },
    ]);
    expect(r.keys.has(CLOSED_KEY)).toBe(call === 'query');
    withdrawn(f);
    expect((await r.submit(CLOSED_KEY)).code).toBe(answer === 'match' ? 0 : 30307);
    expect(r[call]).toHaveBeenCalledTimes(1);
  },
);

it.each([
  ['the users lock', /for no key update$/],
  ['the account state', /"deletion_requests"/],
] as const)(
  '[AC-B1-15ze-U#4] a mismatch of another key’s record and a claim that fails at %s, the account in its cooling period: no 10007, so no key is kept and the record stays unknown; the same key gets 30307 later by the original request id',
  async (_name, at) => {
    const f = answeredClosing('query', 'mismatch');
    const { rows, r } = f;
    const error = new Error('Connection terminated unexpectedly');
    rows.fault = { at, error, how: 'lost' };
    expect(await r.submit(CLOSED_KEY)).toMatchObject({ failed: error, code: undefined });
    expect(rows.attempts()).toMatchObject([{ status: 'unknown', row_version: 1 }]);
    expect(r.kept).toEqual([]);
    withdrawn(f);
    expect((await r.submit(CLOSED_KEY)).code).toBe(30307);
    const [record] = rows.attempts();
    expect(r.query.mock.calls).toEqual([
      [record!['vendor_request_id']],
      [record!['vendor_request_id']],
    ]);
    expect(r.verify).not.toHaveBeenCalled();
    expect(rows.attempts()).toHaveLength(1);
  },
);

it('[AC-B1-15ze-U#5] the key is kept but its record cannot be written: 10007 all the same, one warning; the key waits for the recheck of that record (40901), then answers by it', async () => {
  const f = answeredClosing('query', 'mismatch');
  const { rows, r } = f;
  rows.elsewhere = { at: FAULTS['the record'], until: failing(lockTimedOut()) };
  expect(await r.submit(CLOSED_KEY)).toMatchObject({ failed: undefined, code: 10007 });
  expect(rows.attempts()).toMatchObject([{ status: 'unknown', row_version: 1 }]);
  const warned = r.lines.filter(({ msg }) => msg === 'payout_account_verify_settle_failed');
  expect(warned).toHaveLength(1);
  withdrawn(f);
  expect((await r.submit(CLOSED_KEY)).code).toBe(40901);
  Object.assign(rows.attempts()[0]!, { status: 'mismatched', row_version: 2 });
  rows.nextRequest();
  expect((await r.submit(CLOSED_KEY)).code).toBe(30307);
  expect(r.query).toHaveBeenCalledTimes(1);
  expect(r.verify).not.toHaveBeenCalled();
});

it.each([
  ['a bank card at the reservation', 'bank_card'],
  ['a bank card at the save', 'bank_card'],
  ['an Alipay account', 'alipay'],
] as const)(
  '[AC-B1-15ze-U#6] %s is blocklisted and the account is in its cooling period: 10007 under the users lock, the list is not read and no hit is written',
  async (name, method) => {
    const rows = tables();
    const r = route(rows);
    const close = () => {
      r.state.blocked = true;
      r.state.account = CLOSINGS[0][1];
      return r.sent.length;
    };
    let from = 0;
    if (name === 'a bank card at the save') {
      r.verify.mockImplementation(async () => {
        from = close();
        return 'match';
      });
    } else close();
    expect(await r.submit(CLOSED_KEY, method)).toMatchObject({ failed: undefined, code: 10007 });
    const after = r.sent.slice(from).map(({ sql }) => sql);
    const lock = after.findIndex((sql) => sql.endsWith('for no key update'));
    expect(lock).toBeGreaterThan(-1);
    expect(after.findIndex((sql) => sql.includes('"deletion_requests"'))).toBeGreaterThan(lock);
    expect(after.filter((sql) => sql.includes('"blocklist"'))).toEqual([]);
    expect(r.inserts('risk_hits')).toEqual([]);
    expect(rows.accounts()).toEqual([]);
    expect(rows.keys()).toEqual([]);
    expect(r.verify).toHaveBeenCalledTimes(name === 'a bank card at the save' ? 1 : 0);
  },
);

it('[AC-B1-15ze-U#7] a card refused with 44001 by the reservation stays 44001 with its one hit when the account enters deletion right after; the claim takes no lock for it', async () => {
  const rows = tables();
  const r = route(rows);
  r.state.blocked = true;
  rows.elsewhere = {
    at: /^commit$/,
    until: async () => void (r.state.account = CLOSINGS[0][1]),
  };
  expect(await r.submit(CLOSED_KEY)).toMatchObject({ failed: undefined, code: 44001 });
  expect(r.inserts('risk_hits')).toHaveLength(1);
  const locks = r.sent.filter(({ sql }) => sql.endsWith('for no key update'));
  expect(locks).toHaveLength(1);
  expect(locks[0]!.connection).not.toBe(r.sent[0]!.connection);
});

it('[AC-B1-15ze-U#8] an account already in its cooling period is 10007 at the reservation whatever digest the token carries: no record read, nothing reserved, called or kept; a recheck that found nothing still ends its record', async () => {
  const cooling = CLOSINGS[0][1];
  const keys = new Map<string, string>();
  const f = await harness({ account: cooling, latest: [attemptRow('unknown')] }, { keys });
  expect(await f.submit({ stepUpSummary: null })).toEqual(COOLING);
  expect(
    f.events.some((event) => statement(event).includes('"payout_account_verify_attempts"')),
  ).toBe(false);
  expect(f.events.some((event) => event.on === 'vendor')).toBe(false);

  const ended = await harness(
    { account: NORMAL, latest: [attemptRow('unknown'), attemptRow('expired_unresolved')] },
    {
      keys,
      query: async () => {
        ended.state.account = cooling;
        return 'not_found';
      },
    },
  );
  expect(await ended.submit()).toEqual(COOLING);
  expect(ended.writes('pool').map((write) => write.parameters[0])).toEqual(['expired_unresolved']);
  expect(ended.writes('claim')).toEqual([]);
  expect(ended.verify).not.toHaveBeenCalled();
  expect(keys.size).toBe(0);
});

it.each([
  [23, 0],
  [24, 1],
] as const)(
  '[AC-B1-15ze-U#9] a match of another key’s record for an account in its cooling period, and this key cannot be kept: the request fails, never 10007, with one warning, the record is matched as of the answer; %i hours after it the same key makes %i new verifications',
  async (hours, verified) => {
    const { rows, r } = answeredClosing('query', 'match');
    r.state.keysDown = true;
    rows.slow = { at: FAULTS['the users lock'], pass: () => r.clock.advanceMs(WAIT_MS) };
    expect(await r.submit(CLOSED_KEY)).toMatchObject({
      failed: new Error('identity: the key of a refused bank card could not be kept'),
      code: undefined,
    });
    expect(r.verify).not.toHaveBeenCalled();
    expect(r.query).toHaveBeenCalledTimes(1);
    rows.slow = undefined;
    expect(rows.attempts()).toMatchObject([
      { status: 'matched', row_version: 2, resolved_at: ANSWERED_AT },
    ]);
    expect(rows.accounts()).toEqual([]);
    expect(rows.keys()).toEqual([]);
    expect(r.keys.size).toBe(0);
    const warned = r.lines.filter(({ msg }) => msg === 'payout_account_rechecked_key_not_kept');
    expect(warned).toHaveLength(1);
    expect(JSON.stringify(r.lines)).not.toContain(CLOSED_KEY);

    delete r.state.account;
    r.clock.set(new Date(ANSWERED_AT.getTime() + hours * 3_600_000));
    rows.nextRequest();
    expect(await r.submit(CLOSED_KEY)).toMatchObject({ failed: undefined, code: 0 });
    expect(r.verify).toHaveBeenCalledTimes(verified);
    expect(r.query).toHaveBeenCalledTimes(1);
  },
);

/** A card with a mismatch on record; `kept`: this key is kept with it only after its first read. */
function mismatchedMeanwhile(kept: boolean) {
  const rows = tables(attemptRow('mismatched'));
  const r = route(rows);
  if (kept) r.keys.set(CLOSED_KEY, String(rows.attempts()[0]!['id']));
  const get = r.keys.get.bind(r.keys);
  const reads = vi.spyOn(r.keys, 'get').mockImplementationOnce(() => undefined);
  reads.mockImplementation(get);
  return { rows, r, reads };
}

it('[AC-B1-15ze-U#10] the key is kept with a mismatch between its read and the reservation: read once more, it answers 30307 and pays nothing', async () => {
  const { rows, r, reads } = mismatchedMeanwhile(true);
  expect(await r.submit(CLOSED_KEY)).toMatchObject({ failed: undefined, code: 30307 });
  expect(reads).toHaveBeenCalledTimes(2);
  expect(r.verify).not.toHaveBeenCalled();
  expect(rows.attempts()).toHaveLength(1);
});

it('[AC-B1-15ze-U#10] a key never kept with that mismatch is a new verification, after one more read', async () => {
  const { rows, r, reads } = mismatchedMeanwhile(false);
  expect(await r.submit(CLOSED_KEY)).toMatchObject({ failed: undefined, code: 0 });
  expect(reads).toHaveBeenCalledTimes(2);
  expect(r.verify).toHaveBeenCalledTimes(1);
  expect(rows.attempts()).toHaveLength(2);
});

it('[AC-B1-15ze-U#10] the second read fails: 50301, no vendor call and nothing reserved', async () => {
  const { rows, r, reads } = mismatchedMeanwhile(true);
  reads.mockImplementation(() => {
    throw new Error('redis down');
  });
  expect((await r.submit(CLOSED_KEY)).code).toBe(50301);
  expect(r.verify).not.toHaveBeenCalled();
  expect(rows.attempts()).toHaveLength(1);
});

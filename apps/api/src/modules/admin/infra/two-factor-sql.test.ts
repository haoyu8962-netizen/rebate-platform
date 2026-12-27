// The SQL of the login second step's switch and of a password-only login, compiled by the real
// Kysely query builder over an in-memory driver (no database): what is written, under which
// conditions, in which order, and that nothing is written when nothing changes. Row locks and
// grants need PG and are not covered here.
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
} from 'kysely';
import { afterEach, expect, it } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import { createAdminAccountWrites } from './admin-account-writes.ts';
import { createAdminAccounts, type AdminAccount } from './admin-accounts.ts';

const APP = 'couli';
const ACTOR = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b00';
const TARGET = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01';

const handles: Kysely<DB>[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((db) => db.destroy()));
});

/** `row` (or rows) answers every read of admin_users; updates touch `updated` rows. */
function fixture(
  row: Record<string, unknown> | readonly Record<string, unknown>[] | undefined,
  updated = 1n,
  voidedAtMs: number | null = null,
) {
  const found = row === undefined ? [] : [row].flat();
  /** Statements, transaction ends and voiding instants, in order. */
  const log: string[] = [];
  const queries: CompiledQuery[] = [];
  const onQuery: Record<string, () => void> = {};
  const driver = new DummyDriver();
  driver.beginTransaction = async () => void log.push('begin');
  driver.commitTransaction = async () => void log.push('commit');
  driver.rollbackTransaction = async () => void log.push('rollback');
  driver.acquireConnection = async () => ({
    executeQuery: async <R>(query: CompiledQuery) => {
      queries.push(query);
      const verb = query.sql.split(' ')[0]!;
      const table = /"app"\."(\w+)"/.exec(query.sql)?.[1] ?? '?';
      log.push(`${verb} ${table}`);
      onQuery[verb]?.();
      if (verb === 'update') return { rows: [] as R[], numAffectedRows: updated };
      const rows = verb === 'select' && table === 'admin_users' ? found : [];
      return { rows: rows as R[] };
    },
    streamQuery: async function* () {
      throw new Error('not used');
    },
  });
  const db = new Kysely<DB>({
    dialect: {
      createDriver: () => driver,
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (handle) => new PostgresIntrospector(handle),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  }).withSchema('app');
  handles.push(db);
  const clock = new FixedClock('2026-12-26T02:00:00.000Z');
  const voids: unknown[] = [];
  const writes = createAdminAccountWrites({
    db,
    clock,
    sensitiveKeys: [],
    exports: {} as never,
    revocations: {
      voidBefore: async (account, atMs) => {
        voids.push({ ...account, atMs });
        log.push('void');
      },
      voidedAt: async (account) => {
        log.push(`voidedAt ${account.adminId}`);
        return voidedAtMs;
      },
    },
  });
  const accounts = createAdminAccounts({ db, clock, sensitiveKeys: [] });
  const sqlOf = (start: string) => queries.filter((query) => query.sql.startsWith(start));
  return { writes, accounts, log, voids, sqlOf, clock, onQuery, nowMs: clock.now().getTime() };
}

const locked = (id: string, login_2fa_enabled: boolean, is_super = false) => ({
  id,
  app_id: APP,
  is_super,
  status: 'active',
  password_must_change: false,
  totp_bound_at: null,
  display_name: null,
  login_2fa_enabled,
  locked_until: null,
  row_version: 3,
});

/** The issuance of the waived caller's session. */
const ISSUED = Date.parse('2026-12-26T01:00:00.000Z');
const WAIVED = { issuedAtMs: ISSUED };

const change = (
  adminId: string,
  enabled: boolean,
  reason: string | null,
  waiver: { readonly issuedAtMs: number | undefined } | null = null,
) => ({
  appId: APP,
  actor: ACTOR,
  ip: null,
  adminId,
  enabled,
  reason,
  waiver,
});

it('[AC-B1-34x-UNIT#21] a switch locks the row, writes only the flag with row_version + 1, audits, and voids last before the commit', async () => {
  for (const [adminId, reason, enabled, changedBy] of [
    [ACTOR, null, false, 'self'],
    [TARGET, '联调', false, 'super_admin'],
    [TARGET, '恢复', true, 'super_admin'],
  ] as const) {
    const f = fixture(locked(adminId, !enabled, true));
    expect(await f.writes.setTwoFactor(change(adminId, enabled, reason))).toMatchObject({
      kind: 'written',
    });
    expect(f.log.slice(0, 5)).toEqual([
      'begin',
      'select admin_users',
      'update admin_users',
      'insert audit_logs',
      'void',
    ]);
    expect(f.log.at(-1)).toBe('commit');
    expect(f.sqlOf('select')[0]!.sql).toContain('for update');
    const update = f.sqlOf('update')[0]!;
    expect(update.sql).toMatch(
      /set "login_2fa_enabled" = \$1, "row_version" = \$2, "updated_at" = \$3 where/,
    );
    expect(update.parameters.slice(0, 2)).toEqual([enabled, 4]);
    const audit = JSON.stringify(f.sqlOf('insert')[0]!.parameters);
    expect(audit).toContain(enabled ? 'admin_two_factor_enable' : 'admin_two_factor_disable');
    expect(audit).toContain(changedBy);
    expect(audit).toContain(reason ?? 'self');
    expect(f.voids).toEqual([{ appId: APP, adminId, atMs: f.nowMs }]);
  }
});

it('[AC-B1-34x-UNIT#22] an unchanged switch writes, audits and voids nothing', async () => {
  for (const enabled of [true, false]) {
    const f = fixture(locked(ACTOR, enabled));
    expect(await f.writes.setTwoFactor(change(ACTOR, enabled, null))).toMatchObject({
      kind: 'written',
      row: { login2faEnabled: enabled },
    });
    expect([...f.sqlOf('update'), ...f.sqlOf('insert'), ...f.voids]).toEqual([]);
  }
});

it('[AC-B1-34x-UNIT#34] a disable that passed on the waiver writes nothing once the caller is switched on under the lock', async () => {
  for (const [adminId, reason, rows] of [
    [ACTOR, null, [locked(ACTOR, true)]],
    [TARGET, '代办', [locked(ACTOR, true, true), locked(TARGET, true)]],
    // The caller's row is gone: no waiver either.
    [TARGET, '代办', [locked(TARGET, true)]],
  ] as const) {
    const f = fixture(rows);
    expect(await f.writes.setTwoFactor(change(adminId, false, reason, WAIVED))).toEqual({
      kind: 'waiver_gone',
    });
    expect(f.log).toEqual(['begin', 'select admin_users', 'rollback']);
    expect(f.voids).toEqual([]);
    // Both rows in one statement and in id order, so that no two requests wait for each other.
    const lock = f.sqlOf('select')[0]!;
    expect(lock.sql).toMatch(/"id" in \(\$2, \$3\) order by "id" for update$/);
    expect(lock.parameters).toEqual([APP, adminId, ACTOR]);
  }
});

it('[AC-B1-34x-UNIT#35] a waiver that still holds, or a disable on a strict token, goes through', async () => {
  const waived = fixture([locked(ACTOR, false, true), locked(TARGET, true)]);
  expect(await waived.writes.setTwoFactor(change(TARGET, false, '代办', WAIVED))).toMatchObject({
    kind: 'written',
  });
  expect(waived.voids).toMatchObject([{ adminId: TARGET }]);
  const stepped = fixture(locked(ACTOR, true));
  expect(await stepped.writes.setTwoFactor(change(ACTOR, false, null))).toMatchObject({
    kind: 'written',
  });
  expect(stepped.sqlOf('select')[0]!.parameters).toEqual([APP, ACTOR]);
  // Repeated by its holder on the waiver: nothing to write, not refused.
  const again = fixture(locked(ACTOR, false));
  expect(await again.writes.setTwoFactor(change(ACTOR, false, null, WAIVED))).toMatchObject({
    kind: 'written',
  });
  expect([...again.sqlOf('update'), ...again.voids]).toEqual([]);
});

it('[AC-B1-34x-UNIT#37] a waived caller switched on and off again, or disabled, or locked while its request waited writes nothing', async () => {
  // The switch reads off in every case: what tells is the rest of the entry's rules.
  const actor = locked(ACTOR, false, true);
  const until = (at: string) => ({ ...actor, locked_until: new Date(at) });
  for (const [caller, voidedAtMs, waiver] of [
    [actor, ISSUED + 1, WAIVED],
    [{ ...actor, status: 'disabled' }, null, WAIVED],
    [until('2026-12-26T02:00:00.001Z'), null, WAIVED],
    // A session whose issuance is unknown cannot be judged: refused.
    [actor, null, { issuedAtMs: undefined }],
  ] as const) {
    // The target's switch is on (a real change), or off already (refused before that is looked at).
    for (const targetOn of [true, false]) {
      const f = fixture([caller, locked(TARGET, targetOn)], 1n, voidedAtMs);
      expect(await f.writes.setTwoFactor(change(TARGET, false, '代办', waiver))).toEqual({
        kind: 'waiver_gone',
      });
      expect(f.log.filter((line) => !line.startsWith('voidedAt'))).toEqual([
        'begin',
        'select admin_users',
        'rollback',
      ]);
      expect(f.voids).toEqual([]);
    }
    const own = fixture(caller, 1n, voidedAtMs);
    expect(await own.writes.setTwoFactor(change(ACTOR, false, null, waiver))).toEqual({
      kind: 'waiver_gone',
    });
  }
  // The entry's comparison: issued at the voiding instant, or a lock that has run out, passes.
  for (const f of [
    fixture([actor, locked(TARGET, true)], 1n, ISSUED),
    fixture([until('2026-12-26T02:00:00.000Z'), locked(TARGET, true)]),
  ]) {
    expect(await f.writes.setTwoFactor(change(TARGET, false, '代办', WAIVED))).toMatchObject({
      kind: 'written',
    });
  }
});

it('[AC-B1-34x-UNIT#38] the voiding instant is read under the row locks, for the caller, and only for a waived request', async () => {
  const waived = fixture([locked(ACTOR, false, true), locked(TARGET, true)]);
  await waived.writes.setTwoFactor(change(TARGET, false, '代办', WAIVED));
  expect(waived.log.slice(0, 4)).toEqual([
    'begin',
    'select admin_users',
    `voidedAt ${ACTOR}`,
    'update admin_users',
  ]);
  // A strict token was judged by the gate; its request is not judged again here.
  const stepped = fixture({ ...locked(ACTOR, true), status: 'disabled' }, 1n, ISSUED + 1);
  expect(await stepped.writes.setTwoFactor(change(ACTOR, false, null))).toMatchObject({
    kind: 'written',
  });
  expect(stepped.log.some((line) => line.startsWith('voidedAt'))).toBe(false);
});

it('[AC-B1-34x-UNIT#23] the super route refuses the own account, the own route any other, an unknown account is unknown', async () => {
  for (const [adminId, reason] of [
    [ACTOR, '自己'],
    [TARGET, null],
  ] as const) {
    const f = fixture(locked(adminId, true));
    expect(await f.writes.setTwoFactor(change(adminId, false, reason))).toEqual({
      kind: 'refused',
      reason: 'forbidden',
    });
    expect(f.log).toEqual(['begin', 'select admin_users', 'rollback']);
  }
  const gone = fixture(undefined);
  expect(await gone.writes.setTwoFactor(change(TARGET, false, '无'))).toEqual({
    kind: 'refused',
    reason: 'unknown',
  });
});

it('[AC-B1-34x-UNIT#31] an upper-case account id in the request still voids and audits under the stored id', async () => {
  for (const act of ['setTwoFactor', 'resetTotp'] as const) {
    const f = fixture(locked(TARGET, true));
    const input = { ...change(TARGET.toUpperCase(), false, '联调'), reason: '联调' };
    expect(await f.writes[act](input)).toMatchObject({ kind: 'written' });
    expect(f.voids).toEqual([{ appId: APP, adminId: TARGET, atMs: f.nowMs }]);
    const audit = JSON.stringify(f.sqlOf('insert')[0]!.parameters);
    expect(audit).toContain(TARGET);
    expect(audit).not.toContain(TARGET.toUpperCase());
  }
});

it('[AC-B1-34x-UNIT#32] the voiding instant is taken when it is written: a token issued during the switch is older', async () => {
  const f = fixture(locked(ACTOR, false));
  f.onQuery['insert'] = () => f.clock.advanceMs(40);
  expect(await f.writes.setTwoFactor(change(ACTOR, true, null))).toMatchObject({ kind: 'written' });
  expect(f.voids).toEqual([{ appId: APP, adminId: ACTOR, atMs: f.nowMs + 40 }]);
});

const ACCOUNT: AdminAccount = {
  id: TARGET,
  appId: APP,
  loginName: 'ops',
  passwordHash: 'x',
  totpSecretCipher: null,
  totpBoundAt: null,
  isSuper: false,
  status: 'active',
  passwordMustChange: false,
  failedLoginCount: 4,
  lockedUntil: null,
  login2faEnabled: false,
  rowVersion: 3,
};
const LOGIN = {
  action: 'admin.login',
  target: `admin_users:${TARGET}`,
  before: null,
  after: { via: 'password' },
  ip: null,
};

it('[AC-B1-34x-UNIT#24] a password-only login clears the counter and an expired lock and is conditional on the status, row_version and lock', async () => {
  const f = fixture(undefined);
  expect(await f.accounts.completeLogin(ACCOUNT, [LOGIN])).toEqual({ kind: 'written' });
  expect(f.log).toEqual(['begin', 'update admin_users', 'insert audit_logs', 'commit']);
  const [set, where] = f.sqlOf('update')[0]!.sql.split(' where ');
  expect(set).toBe(
    'update "app"."admin_users" set "failed_login_count" = $1, "locked_until" = $2, "updated_at" = $3',
  );
  for (const column of ['status', 'row_version', 'locked_until']) {
    expect(where).toContain(`"${column}"`);
  }
  // Matching nothing: no audit row, conflict or the lock in force.
  const moved = fixture({ locked_until: null }, 0n);
  expect(await moved.accounts.completeLogin(ACCOUNT, [LOGIN])).toEqual({
    kind: 'conflict',
  });
  const until = new Date('2026-12-26T02:10:00.000Z');
  const lock = fixture({ locked_until: until }, 0n);
  expect(await lock.accounts.completeLogin(ACCOUNT, [LOGIN])).toEqual({
    kind: 'locked',
    lockedUntil: until,
  });
  expect([...moved.sqlOf('insert'), ...lock.sqlOf('insert')]).toEqual([]);
});

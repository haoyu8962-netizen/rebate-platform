// Unit tests of the login second step's switch over a recording write; the SQL is checked in
// ../infra/admin-account-writes.test.ts.
import { expect, it, vi } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import type { AdminAccountWrites, TwoFactorWriteResult } from '../infra/admin-account-writes.ts';
import type { AdminDirectoryRow } from '../infra/admin-directory.ts';
import { createAdminTwoFactorService } from './admin-two-factor.ts';
import { isOutcomeUnknown } from './step-up-outcome.ts';

const ACTOR = {
  appId: 'couli',
  adminId: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b00',
  ip: '127.0.0.1',
};
const TARGET = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01';
const WAIVER = { issuedAtMs: 1_800_000_000_000 };

const row = (patch: Partial<AdminDirectoryRow> = {}): AdminDirectoryRow => ({
  id: TARGET,
  appId: 'couli',
  loginName: 'cs',
  displayName: null,
  isSuper: false,
  status: 'active',
  totpBoundAt: null,
  verifyPhoneCipher: null,
  lockedUntil: null,
  login2faEnabled: false,
  createdAt: new Date('2026-10-01T00:00:00.000Z'),
  rowVersion: 1,
  permissionKeys: [],
  ...patch,
});

function setup(appEnv?: string, result: TwoFactorWriteResult = { kind: 'written', row: row() }) {
  const setTwoFactor = vi.fn<AdminAccountWrites['setTwoFactor']>(async () => result);
  const service = createAdminTwoFactorService({
    clock: new FixedClock('2026-12-26T02:00:00.000Z'),
    writes: { setTwoFactor },
    crypto: {
      decrypt: () => {
        throw new Error('synthetic decrypt failure');
      },
    },
    ...(appEnv === undefined ? {} : { appEnv }),
  });
  return { service, setTwoFactor };
}

it('[AC-B1-34x-UNIT#18] switching off is refused in prod, an unknown or a missing environment without a write; switching on is not', async () => {
  for (const env of ['prod', 'preview', undefined]) {
    const { service, setTwoFactor } = setup(env);
    expect(service.canDisable).toBe(false);
    expect(await service.disableMine(ACTOR, null)).toEqual({ kind: 'unsupported' });
    expect(await service.disableFor(ACTOR, TARGET, '原因', null)).toEqual({ kind: 'unsupported' });
    expect(setTwoFactor).not.toHaveBeenCalled();
    expect(await service.enableMine(ACTOR)).toEqual({ kind: 'ok' });
    expect(await service.enableFor(ACTOR, TARGET, '原因')).toMatchObject({ kind: 'ok' });
  }
});

it('[AC-B1-34x-UNIT#36] only a disable hands the waiver to the write; a waiver gone there is an expired caller', async () => {
  const { service, setTwoFactor } = setup('test', { kind: 'waiver_gone' });
  expect(await service.disableMine(ACTOR, WAIVER)).toEqual({ kind: 'expired' });
  expect(await service.disableFor(ACTOR, TARGET, '联调', WAIVER)).toEqual({ kind: 'expired' });
  await service.enableMine(ACTOR);
  await service.enableFor(ACTOR, TARGET, '联调');
  expect(setTwoFactor.mock.calls.map(([input]) => input.waiver)).toEqual([
    WAIVER,
    WAIVER,
    null,
    null,
  ]);
});

it('[AC-B1-34x-UNIT#19] the own switch targets the caller without a reason, the other one carries it', async () => {
  const { service, setTwoFactor } = setup('staging');
  expect(await service.disableMine(ACTOR, null)).toEqual({ kind: 'ok' });
  expect(await service.disableFor(ACTOR, TARGET, '联调', null)).toMatchObject({
    kind: 'ok',
    account: { adminId: TARGET, twoFactorOff: true },
  });
  const base = {
    appId: 'couli',
    actor: ACTOR.adminId,
    ip: ACTOR.ip,
    enabled: false,
    waiver: null,
  };
  expect(setTwoFactor.mock.calls.map(([input]) => input)).toEqual([
    { ...base, adminId: ACTOR.adminId, reason: null },
    { ...base, adminId: TARGET, reason: '联调' },
  ]);
});

it('[AC-B1-34x-UNIT#20] a blank reason or a malformed id writes nothing; refusals of the write are mapped', async () => {
  const { service, setTwoFactor } = setup('local');
  for (const call of [service.disableFor, service.enableFor]) {
    expect(await call(ACTOR, TARGET, '  ', null)).toEqual({ kind: 'fields', fields: ['reason'] });
    expect(await call(ACTOR, 'nope', '原因', null)).toEqual({
      kind: 'fields',
      fields: ['admin_id'],
    });
  }
  expect(setTwoFactor).not.toHaveBeenCalled();
  const own = setup('local', { kind: 'refused', reason: 'forbidden' }).service;
  expect(await own.disableFor(ACTOR, ACTOR.adminId, '原因', null)).toEqual({ kind: 'forbidden' });
  const gone = setup('local', { kind: 'refused', reason: 'unknown' }).service;
  expect(await gone.enableFor(ACTOR, TARGET, '原因')).toEqual({
    kind: 'fields',
    fields: ['admin_id'],
  });
  expect(await gone.disableMine(ACTOR, null)).toEqual({ kind: 'expired' });
});

it('[AC-B1-34x-UNIT#20] a view that fails after the committed write is the outcome-unknown error', async () => {
  const { service } = setup('local', {
    kind: 'written',
    row: row({ verifyPhoneCipher: Buffer.from('cipher') }),
  });
  const thrown: unknown = await service
    .disableFor(ACTOR, TARGET, '原因', null)
    .catch((error: unknown) => error);
  expect(isOutcomeUnknown(thrown)).toBe(true);
});

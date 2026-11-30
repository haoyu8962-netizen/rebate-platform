import type { Schema } from '@couli/contracts-ts';
import { expect, it } from 'vitest';
import { createAccessControl, permissionsFromMe, type StepUpTier } from './index.ts';

type Grant = Schema<'AdminPermissionGrant'>;

// Legacy totp / sms and the BR-ID-34 sudo / strict, written out so a dropped word fails here.
const TIERS = ['totp', 'sms', 'sudo', 'strict'] as const satisfies readonly StepUpTier[];
const UNKNOWN_TIERS: readonly unknown[] = ['otp', '', null, 1, 'SUDO', 'none'];

function me(permissions: Grant[]): Schema<'AdminMe'> {
  return {
    admin_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c01',
    username: 'tier-check',
    is_super: false,
    verify_phone_masked: null,
    permissions,
  };
}

/** Puts a value outside the contract enum where the generated type expects a tier. */
function anyTier(value: unknown): StepUpTier {
  return value as StepUpTier;
}

it('[AC-F1-06zx-UNIT#1] every contract tier as a default tier keeps its name', () => {
  for (const tier of TIERS) {
    const input = me([{ key: 'fund.adjust', step_up_tier: tier, step_up_operations: [] }]);
    const before = structuredClone(input);
    const snapshot = permissionsFromMe(input);
    expect(snapshot.permissions, tier).toEqual(['fund.adjust']);
    expect(snapshot.stepUp?.['fund.adjust'], tier).toEqual({ tier, operations: {} });
    expect(input, tier).toEqual(before);
  }
});

it('[AC-F1-06zx-UNIT#2] every contract tier as an operation exception keeps its name', () => {
  const input = me([
    {
      key: 'fund.recon',
      step_up_tier: null,
      step_up_operations: TIERS.map((tier) => ({ operation: `op.${tier}`, tier })),
    },
  ]);
  const before = structuredClone(input);
  const snapshot = permissionsFromMe(input);
  expect(snapshot.stepUp?.['fund.recon']).toEqual({
    tier: null,
    operations: { 'op.totp': 'totp', 'op.sms': 'sms', 'op.sudo': 'sudo', 'op.strict': 'strict' },
  });
  expect(input).toEqual(before);
});

it('[AC-F1-06zx-UNIT#3] an unknown default tier becomes null', () => {
  for (const value of UNKNOWN_TIERS) {
    const snapshot = permissionsFromMe(
      me([{ key: 'fund.adjust', step_up_tier: anyTier(value), step_up_operations: [] }]),
    );
    expect(snapshot.permissions, String(value)).toEqual(['fund.adjust']);
    expect(snapshot.stepUp?.['fund.adjust'], String(value)).toEqual({ tier: null, operations: {} });
  }
});

it('[AC-F1-06zx-UNIT#4] an operation exception with an unknown tier is dropped', () => {
  const snapshot = permissionsFromMe(
    me([
      {
        key: 'fund.recon',
        step_up_tier: 'strict',
        step_up_operations: [
          ...UNKNOWN_TIERS.map((value, index) => ({
            operation: `op.unknown.${index}`,
            tier: anyTier(value),
          })),
          { operation: 'op.kept', tier: 'sudo' },
        ],
      },
    ]),
  );
  expect(snapshot.stepUp?.['fund.recon']).toEqual({
    tier: 'strict',
    operations: { 'op.kept': 'sudo' },
  });
});

it('[AC-F1-06zx-UNIT#5] unknown permission keys are still dropped with their tiers', () => {
  const snapshot = permissionsFromMe(
    me([
      { key: 'fund.unknown_point', step_up_tier: 'sudo', step_up_operations: [] },
      { key: 'fund.adjust', step_up_tier: 'strict', step_up_operations: [] },
    ]),
  );
  expect(snapshot.permissions).toEqual(['fund.adjust']);
  expect(Object.keys(snapshot.stepUp ?? {})).toEqual(['fund.adjust']);
});

it('[AC-F1-06zx-UNIT#6] stepUpTier returns sudo / strict, the exception before the default', () => {
  const access = createAccessControl(
    permissionsFromMe(
      me([
        {
          key: 'fund.adjust',
          step_up_tier: 'strict',
          step_up_operations: [{ operation: 'fund.adjust.reject', tier: 'sudo' }],
        },
        {
          key: 'content.app_version',
          step_up_tier: 'sudo',
          step_up_operations: [
            { operation: 'content.app_version.raise_min_supported_version', tier: 'strict' },
          ],
        },
      ]),
    ),
  );
  expect(access.stepUpTier('fund.adjust')).toBe('strict');
  expect(access.stepUpTier('fund.adjust', 'fund.adjust.reject')).toBe('sudo');
  expect(access.stepUpTier('fund.adjust', 'fund.adjust.other')).toBe('strict');
  expect(access.stepUpTier('content.app_version')).toBe('sudo');
  expect(
    access.stepUpTier('content.app_version', 'content.app_version.raise_min_supported_version'),
  ).toBe('strict');
  expect(access.stepUpTier('withdraw.review')).toBeNull();
});

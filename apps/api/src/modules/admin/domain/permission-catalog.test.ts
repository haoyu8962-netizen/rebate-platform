import { readFile } from 'node:fs/promises';
import { enums } from '@couli/contracts-ts';
import { expect, it } from 'vitest';
import {
  permissionsGenFile,
  permissionsSource,
  permissionsSpecFile,
} from '../scripts/generate-permissions.ts';
import { stepUpGenFile, stepUpSource } from '../scripts/generate-step-up.ts';
import { getAdminPermissionCatalog, grantedPermissions } from './permission-catalog.ts';
import { adminStepUpEntries } from './step-up-catalog.ts';

it('[AC-F1-06l#2] the generated snapshot matches specs/permissions.yaml', async () => {
  expect(await readFile(permissionsGenFile, 'utf8')).toBe(
    await permissionsSource(permissionsSpecFile),
  );
});

it('[AC-B1-18l-UNIT#1] the generated step-up snapshot matches specs/step-up.yaml and the contract', async () => {
  expect(await readFile(stepUpGenFile, 'utf8')).toBe(await stepUpSource());
});

it('[AC-F1-06l#1] the catalog keys are the admin_permission enum, in enum order', () => {
  expect(getAdminPermissionCatalog().map((entry) => entry.key)).toEqual([
    ...enums.admin_permission,
  ]);
});

it('[AC-F1-06l#22] display tiers: the highest tier of the operations listed under the point', () => {
  const tierOf = (key: string) =>
    getAdminPermissionCatalog().find((entry) => entry.key === key)?.step_up_tier;
  expect(tierOf('fund.adjust')).toBe('strict');
  expect(tierOf('config.business')).toBe('strict');
  expect(tierOf('withdraw.review')).toBe('sudo');
  expect(tierOf('fund.recon')).toBe('sudo');
  expect(tierOf('risk.freeze')).toBe('sudo');
  expect(tierOf('fund.view')).toBeNull();
  expect(tierOf('content.app_version')).toBeNull();
  expect(tierOf('risk.ban')).toBeNull();
  for (const entry of getAdminPermissionCatalog()) {
    expect(entry.operations, entry.key).toEqual([]);
    const listed = adminStepUpEntries()
      .filter((item) => item.permissions.includes(entry.key))
      .map((item) => item.tier);
    const highest = listed.includes('strict') ? 'strict' : listed.includes('sudo') ? 'sudo' : null;
    expect(entry.step_up_tier, entry.key).toBe(highest);
  }
});

it('[AC-F1-06l#3] [AC-F1-06l#4] grants: every point for a super admin, ticked known points otherwise', () => {
  expect(grantedPermissions(true, [])).toEqual(getAdminPermissionCatalog());
  expect(
    grantedPermissions(false, ['fund.recon', 'retired.unknown', 'user.list']).map((p) => p.key),
  ).toEqual(['user.list', 'fund.recon']);
  expect(grantedPermissions(false, [])).toEqual([]);
});

// The admin permission points and their display step-up tiers (F1-06l; 04 §11 step-up column;
// 08 BR-ID-34 「二次验证分三档」: sudo / strict / null = none). The table is specs/permissions.yaml,
// snapshotted at build time into ./permissions.gen.ts (admin/scripts/generate-permissions.ts);
// nothing parses YAML at run time. The tiers here are display only (GET me/permissions: the
// highest tier of the point's operations); the guard decides by operationId (./step-up-catalog.ts).
// Its keys are exactly contracts/enums/admin.yaml `admin_permission`, in enum order
// (permission-catalog.test.ts).
//
// Pure module (no decorators, erasable syntax).
import { ADMIN_PERMISSIONS } from './permissions.gen.ts';

export type AdminStepUpTier = 'sudo' | 'strict';
/** Second-factor method of a step-up (record only: a token serves any sudo / strict operation). */
export type AdminStepUpMethod = 'totp' | 'sms';

/** One point of the catalog as generated: display tier sudo / strict / null (none). */
export interface AdminPermissionEntry {
  readonly key: string;
  readonly step_up_tier: AdminStepUpTier | null;
  readonly operations: readonly {
    readonly operation: string;
    readonly tier: AdminStepUpTier | null;
  }[];
}

/**
 * The shape of a point as other readers describe it (the specification file, older fixtures):
 * the former tier words totp / sms are still accepted in the type so those readers compile; the
 * catalog itself only ever holds AdminPermissionEntry values.
 */
export interface AdminPermissionDefinition {
  readonly key: string;
  readonly step_up_tier: AdminStepUpTier | AdminStepUpMethod | null;
  readonly operations: readonly {
    readonly operation: string;
    readonly tier: AdminStepUpTier | AdminStepUpMethod | null;
  }[];
}

const CATALOG: readonly AdminPermissionEntry[] = ADMIN_PERMISSIONS.permissions;

/** Runtime view of the generated permissions snapshot; never parses YAML at runtime. */
export function getAdminPermissionCatalog(): readonly AdminPermissionEntry[] {
  return CATALOG;
}

/**
 * The account's permission points in catalog (enum) order: every point for a super admin, the
 * ticked points otherwise; a ticked key outside the catalog is ignored.
 */
export function grantedPermissions(
  isSuper: boolean,
  ticked: Iterable<string>,
): readonly AdminPermissionEntry[] {
  if (isSuper) return CATALOG;
  const wanted = new Set(ticked);
  return CATALOG.filter((entry) => wanted.has(entry.key));
}

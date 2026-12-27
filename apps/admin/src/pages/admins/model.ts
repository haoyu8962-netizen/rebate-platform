// 权限点的分组、名称与勾选前后的差异。
import { admin_permission } from '@couli/contracts-ts';
import { adminsTexts } from '../../texts/admins.ts';

export interface PermissionGroup {
  readonly title: string;
  readonly points: readonly string[];
}

const GROUPS = adminsTexts.permissionGroups;
const NAMES: ReadonlyMap<string, string> = new Map(
  GROUPS.flatMap(({ points }) => Object.entries(points)),
);

/** 名称；没有登记的显示编码本身。 */
export function permissionName(point: string): string {
  return NAMES.get(point) ?? point;
}

/** 契约里的全部权限点按组排列；没有分组的，以及账号持有而界面不认识的，归「其他」。 */
export function permissionGroups(held: readonly string[]): readonly PermissionGroup[] {
  const known = new Set<string>(admin_permission);
  const groups = GROUPS.map(({ title, points }) => ({
    title,
    points: Object.keys(points).filter((point) => known.has(point)),
  }));
  const others = [...new Set([...admin_permission, ...held])].filter(
    (point) => !NAMES.has(point) || !known.has(point),
  );
  return others.length === 0
    ? groups
    : [...groups, { title: adminsTexts.permissionsEdit.otherGroup, points: others }];
}

export interface PermissionChange {
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

export function permissionChange(
  before: readonly string[],
  after: ReadonlySet<string>,
): PermissionChange {
  const held = new Set(before);
  return {
    added: [...after].filter((point) => !held.has(point)),
    removed: before.filter((point) => !after.has(point)),
  };
}

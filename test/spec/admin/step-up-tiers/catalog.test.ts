import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';
import {
  ROOT,
  conditionalRequests,
  contractOperations,
  rules,
  type Entry,
  type Permission,
} from './catalog.ts';

it('[AC-B1-18l#1] 清单只登记确认的 24 个操作，按键或条件分档，契约与权限展示双向一致', async () => {
  const file = new URL('specs/step-up.yaml', ROOT);
  expect(existsSync(file), '缺少后台二次验证机读清单').toBe(true);
  const { operations } = parseYamlLite(readFileSync(file, 'utf8')) as { operations: Entry[] };
  expect(Array.isArray(operations)).toBe(true);
  expect(operations.map((entry) => entry.operation_id).sort()).toEqual(Object.keys(rules).sort());
  const entries = new Map(operations.map((entry) => [entry.operation_id, entry]));
  for (const [id, rule] of Object.entries(rules)) {
    const entry = entries.get(id)!;
    expect(entry.tier, id).toBe(rule.tier);
    expect([...entry.permissions].sort(), id).toEqual([...rule.permissions].sort());
    if (conditionalRequests.includes(id)) {
      expect(entry.when, id).toEqual([expect.stringMatching(/\S/)]);
    } else {
      expect(entry.when?.slice().sort(), id).toEqual(rule.when?.slice().sort());
    }
  }
  const contract = await contractOperations();
  expect(new Set(contract.map((op) => op.id)).size).toBe(contract.length);
  const marked = contract.filter((op) => op.tier !== undefined).map((op) => op.id);
  expect(marked.sort()).toEqual([...entries.keys()].sort());
  for (const op of contract) expect(op.tier, op.id).toBe(entries.get(op.id)?.tier);

  const rawPermissions = readFileSync(new URL('specs/permissions.yaml', ROOT), 'utf8');
  const { permissions } = parseYamlLite(rawPermissions) as { permissions: Permission[] };
  const shown = new Map(permissions.map((permission) => [permission.key, permission.step_up_tier]));
  for (const entry of operations) {
    for (const key of entry.permissions) expect(shown.has(key), key).toBe(true);
  }
  for (const permission of permissions) {
    const tiers = operations
      .filter((entry) => entry.permissions.includes(permission.key))
      .map((entry) => entry.tier);
    const highest = tiers.includes('strict') ? 'strict' : tiers.includes('sudo') ? 'sudo' : null;
    expect(permission.step_up_tier, permission.key).toBe(highest);
    expect(permission.operations, permission.key).toEqual([]);
  }
});

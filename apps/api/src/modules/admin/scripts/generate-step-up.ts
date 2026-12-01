// Build-time only. Run from the repository root with:
// node apps/api/src/modules/admin/scripts/generate-step-up.ts
// Writes ../domain/step-up.gen.ts (ADMIN_STEP_UP) from specs/step-up.yaml, the machine-readable
// list of 08 BR-ID-34 「白名单制与防漂移」③: every admin operation that needs sudo or strict, by
// operationId (keyed ones to the config key or switch name, `when`); anything not listed is none.
// It also writes the method + Fastify path template → operationId of every /admin/v1 contract
// operation (planned ones included), so the guard finds the operation of the matched route.
// The generation stops when:
//   - an entry is malformed, duplicated, or names an operation that is not an /admin/v1 operation;
//   - an entry's tier differs from the operation's contract `x-step-up`, or a contract operation
//     marks `x-step-up` without an entry (either direction is drift);
//   - specs/permissions.yaml's display tiers (step_up_tier = highest tier of the point's entries,
//     operations = its entries of a lower tier) are not what this list gives.
// Rerun after changing the list, the contract or specs/permissions.yaml.
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '@readme/openapi-parser';

export const stepUpSpecFile = new URL('../../../../../../specs/step-up.yaml', import.meta.url);
export const stepUpGenFile = new URL('../domain/step-up.gen.ts', import.meta.url);
const permissionsSpecFile = new URL('../../../../../../specs/permissions.yaml', import.meta.url);
const contractFile = new URL('../../../../../../contracts/openapi.yaml', import.meta.url);

const TIERS: ReadonlySet<unknown> = new Set(['sudo', 'strict']);
const RANK: Readonly<Record<string, number>> = { sudo: 1, strict: 2 };
const METHODS = ['get', 'put', 'post', 'delete', 'patch'] as const;
const ADMIN_PREFIX = '/admin/v1/';

interface Entry {
  readonly operation_id: string;
  readonly tier: 'sudo' | 'strict';
  readonly category: string;
  readonly permissions: readonly string[];
  readonly when?: readonly string[];
}

function fail(file: URL, message: string): never {
  throw new Error(`${fileURLToPath(file)}: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string' && item.length > 0);

/** Build-time renderer: read the list, the contract and the permissions file; emit the source. */
export async function stepUpSource(): Promise<string> {
  const spec: unknown = await parse(fileURLToPath(stepUpSpecFile));
  if (!isRecord(spec)) fail(stepUpSpecFile, 'top level must be a mapping');
  if (typeof spec['version'] !== 'string') fail(stepUpSpecFile, 'version must be a string');
  const listed = spec['operations'];
  if (!Array.isArray(listed)) fail(stepUpSpecFile, 'operations must be a list');

  const contract: unknown = await parse(fileURLToPath(contractFile));
  if (!isRecord(contract) || !isRecord(contract['paths'])) fail(contractFile, 'no paths');
  const routes: { method: string; path: string; operation_id: string }[] = [];
  const marked = new Map<string, unknown>();
  for (const [path, item] of Object.entries(contract['paths'])) {
    if (!path.startsWith(ADMIN_PREFIX) || !isRecord(item)) continue;
    for (const method of METHODS) {
      const operation = item[method];
      if (!isRecord(operation)) continue;
      const id = operation['operationId'];
      if (typeof id !== 'string') fail(contractFile, `${method} ${path}: no operationId`);
      routes.push({
        method: method.toUpperCase(),
        path: path.replace(/\{([^}]+)\}/g, ':$1'),
        operation_id: id,
      });
      marked.set(id, operation['x-step-up']);
    }
  }

  const permissionsSpec: unknown = await parse(fileURLToPath(permissionsSpecFile));
  if (!isRecord(permissionsSpec) || !Array.isArray(permissionsSpec['permissions'])) {
    fail(permissionsSpecFile, 'permissions must be a list');
  }
  const points = new Set(
    (permissionsSpec['permissions'] as unknown[]).map((entry) =>
      isRecord(entry) ? entry['key'] : undefined,
    ),
  );

  const seen = new Set<string>();
  const entries: Entry[] = listed.map((entry: unknown, index): Entry => {
    const where = `operations[${String(index)}]`;
    if (
      !isRecord(entry) ||
      typeof entry['operation_id'] !== 'string' ||
      !TIERS.has(entry['tier']) ||
      typeof entry['category'] !== 'string' ||
      !isStringList(entry['permissions']) ||
      (entry['when'] !== undefined && (!isStringList(entry['when']) || entry['when'].length === 0))
    ) {
      fail(
        stepUpSpecFile,
        `${where} must be {operation_id, tier: sudo | strict, category, permissions, when?}`,
      );
    }
    const id = entry['operation_id'];
    if (seen.has(id)) fail(stepUpSpecFile, `${where}: duplicate operation_id ${id}`);
    seen.add(id);
    if (!marked.has(id)) fail(stepUpSpecFile, `${where}: ${id} is not an /admin/v1 operation`);
    if (marked.get(id) !== entry['tier']) {
      fail(
        stepUpSpecFile,
        `${where}: ${id} is ${String(entry['tier'])} here but x-step-up ${String(marked.get(id) ?? 'none')} in the contract`,
      );
    }
    for (const point of entry['permissions']) {
      if (!points.has(point)) fail(stepUpSpecFile, `${where}: unknown permission point ${point}`);
    }
    return {
      operation_id: id,
      tier: entry['tier'] as Entry['tier'],
      category: entry['category'],
      permissions: entry['permissions'],
      ...(entry['when'] === undefined ? {} : { when: entry['when'] }),
    };
  });
  for (const [id, tier] of marked) {
    if (tier !== undefined && !seen.has(id)) {
      fail(
        stepUpSpecFile,
        `${id} marks x-step-up ${String(tier)} in the contract but is not listed`,
      );
    }
  }

  // specs/permissions.yaml display tiers must be what this list gives.
  (permissionsSpec['permissions'] as unknown[]).forEach((point: unknown, index) => {
    if (!isRecord(point)) return;
    const mine = entries.filter((entry) => entry.permissions.includes(point['key'] as string));
    let highest: string | null = null;
    for (const entry of mine) {
      if (highest === null || RANK[entry.tier]! > RANK[highest]!) highest = entry.tier;
    }
    const lower = mine
      .filter((entry) => entry.tier !== highest)
      .map((entry) => ({ operation: entry.operation_id, tier: entry.tier }));
    const shown = JSON.stringify({ tier: point['step_up_tier'], operations: point['operations'] });
    const expected = JSON.stringify({ tier: highest, operations: lower });
    if (shown !== expected) {
      fail(
        permissionsSpecFile,
        `permissions[${String(index)}] ${String(point['key'])}: shows ${shown}, specs/step-up.yaml gives ${expected}`,
      );
    }
  });

  const output = { version: spec['version'], operations: entries, routes };
  return (
    '// Generated from specs/step-up.yaml and contracts/openapi.yaml by\n' +
    '// admin/scripts/generate-step-up.ts. Do not edit by hand; regenerate after changing either.\n' +
    `export const ADMIN_STEP_UP = ${JSON.stringify(output, null, 2)} as const;\n`
  );
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await writeFile(stepUpGenFile, await stepUpSource());
}

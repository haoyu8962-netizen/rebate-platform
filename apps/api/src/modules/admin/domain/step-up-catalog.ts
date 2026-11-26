// The step-up tier of every admin operation, by operationId (08 BR-ID-34 「二次验证分三档」,
// 「白名单制与防漂移」③). The list is specs/step-up.yaml, snapshotted at build time with the
// contract's /admin/v1 routes into ./step-up.gen.ts (admin/scripts/generate-step-up.ts, which
// also checks it against the contract's x-step-up); nothing parses YAML at run time. An operation
// that is not listed is none: no step-up, the token header is never read.
//
// Pure module (no decorators, erasable syntax).
import { ADMIN_STEP_UP } from './step-up.gen.ts';
import type { AdminStepUpTier } from './permission-catalog.ts';

export interface AdminStepUpEntry {
  readonly operation_id: string;
  readonly tier: AdminStepUpTier;
  readonly category: string;
  readonly permissions: readonly string[];
  /** Only these config keys / switch names / request conditions need the tier; absent = always. */
  readonly when?: readonly string[];
}

const ENTRIES: readonly AdminStepUpEntry[] = ADMIN_STEP_UP.operations;
const BY_ID: ReadonlyMap<string, AdminStepUpEntry> = new Map(
  ENTRIES.map((entry) => [entry.operation_id, entry]),
);
const routeKey = (method: string, path: string): string => `${method} ${path}`;
const ROUTES: ReadonlyMap<string, string> = new Map(
  ADMIN_STEP_UP.routes.map((route) => [routeKey(route.method, route.path), route.operation_id]),
);
const KNOWN: ReadonlySet<string> = new Set(ADMIN_STEP_UP.routes.map((r) => r.operation_id));

/** Every listed (sudo / strict) operation, in list order. */
export function adminStepUpEntries(): readonly AdminStepUpEntry[] {
  return ENTRIES;
}

/** operationId of the /admin/v1 contract operation at a Fastify route (method + template). */
export function adminOperationIdOf(method: unknown, template: unknown): string | undefined {
  if (typeof method !== 'string' || typeof template !== 'string') return undefined;
  return ROUTES.get(routeKey(method.toUpperCase(), template));
}

/**
 * The tier the operation needs for this call. `when` entries need it only when the call site
 * names one of the listed keys / conditions (a list: any one of them); otherwise, and for every
 * operation not listed, none (null). An operationId outside the contract is a programming error
 * of the calling route, never a pass.
 */
export function adminStepUpTierOf(
  operationId: string,
  condition?: string | readonly string[],
): AdminStepUpTier | null {
  if (!KNOWN.has(operationId)) throw new Error(`admin: unknown admin operation ${operationId}`);
  const entry = BY_ID.get(operationId);
  if (entry === undefined) return null;
  if (entry.when === undefined) return entry.tier;
  const named =
    condition === undefined ? [] : typeof condition === 'string' ? [condition] : condition;
  return named.some((item) => entry.when!.includes(item)) ? entry.tier : null;
}

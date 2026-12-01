// Implementation unit tests (B1-18l; 08 BR-ID-34 「白名单制与防漂移」): every specs/step-up.yaml entry
// with `when`, and every key / condition in it, is judged by the guard from what the real
// controller hands over. The generator's self-check compares the list, the permission catalog and
// the contract, never what a controller passes, so a controller that drops its config key, switch
// name or condition would silently run the operation as none; these tests catch that.
//
// The controllers are the classes the modules mount on the admin entry, taken from their
// forAdmin() modules (another module is reachable only through its index.ts); admin's exports
// controller is imported directly. The guard is admin's real chain (AdminOperationGuardImpl over
// createAdminPermissionGuard) behind a wrapper that records each input, with a super account, no
// sessions (so no sudo window) and a step-up Redis that fails every call, and no X-Step-Up-Token
// is sent: a call the list puts on sudo / strict answers 10003 with that tier before the write
// runs; a call that is none runs the write. The request carries the method and Fastify template of
// the operation's /admin/v1 route, from which the guard derives the operationId as in production.
import type { DynamicModule } from '@nestjs/common';
import { HttpException } from '@nestjs/common';
import type { Schema } from '@couli/contracts-ts';
import { expect, it } from 'vitest';
import {
  ContentAdminModule,
  configRegistry,
  switchRegistry,
  switchSpecOf,
  type ConfigItemSpec,
} from '../../../content/index.ts';
import { LedgerAdminModule } from '../../../ledger/index.ts';
import {
  FixedClock,
  type AdminOperationGuard,
  type RedisNamespace,
} from '../../../platform/index.ts';
import { RiskAdminModule, RiskAppealsAdminModule } from '../../../risk/index.ts';
import type { AdminExports } from '../../application/admin-exports.ts';
import { ADMIN_ACTIVE_STATUS } from '../../application/admin-login.ts';
import { AdminOperationGuardImpl } from '../../application/admin-operation-guard.ts';
import {
  createAdminPermissionGuard,
  type AdminPermissionGuard,
} from '../../application/permission-guard.ts';
import type { AdminStepUpTier } from '../../domain/permission-catalog.ts';
import {
  adminStepUpEntries,
  adminStepUpTierOf,
  type AdminStepUpEntry,
} from '../../domain/step-up-catalog.ts';
import { ADMIN_STEP_UP } from '../../domain/step-up.gen.ts';
import type { AdminProfiles } from '../../infra/admin-profiles.ts';
import { AdminExportsController } from './exports.controller.ts';

const APP = 'b1_18l_unit';
const ADMIN = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c01';
const SESSION = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c02';
const TARGET = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c03';
const TRACE = 'trace-b1-18l-unit';

const CONFIG_OPERATIONS = [
  'adminUpdateConfigItem',
  'adminBatchUpdateConfigItems',
  'adminRollbackConfigItem',
] as const;
type ConfigOperation = (typeof CONFIG_OPERATIONS)[number];
const KILL_SWITCH_OPERATION = 'adminUpdateKillSwitch';

// ---- the controllers, as far as these tests call them -------------------------------------

interface BatchItem {
  readonly key: string;
  readonly value: unknown;
  readonly expected_version: number;
}
interface ConfigItemsController {
  update(
    request: object,
    key: string,
    body: { readonly value: unknown; readonly expected_version: number },
  ): Promise<unknown>;
  batch(request: object, body: { readonly items: readonly BatchItem[] }): Promise<unknown>;
  rollback(
    request: object,
    key: string,
    body: { readonly to_version: number; readonly expected_version: number },
  ): Promise<unknown>;
}
interface KillSwitchesController {
  update(
    request: object,
    key: string,
    body: { readonly value: unknown; readonly expected_version: number },
  ): Promise<unknown>;
}
interface RiskStateController {
  update(
    request: object,
    userId: string,
    body: { readonly action: string; readonly reason: string },
  ): Promise<unknown>;
}
interface AppealsWriteController {
  resolve(request: object, appealId: string, body: unknown): Promise<unknown>;
}
interface RawReply {
  code(statusCode: number): RawReply;
  type(contentType: string): RawReply;
  send(payload: string): unknown;
}
interface ReconDiffCloseController {
  close(
    request: object,
    reconDiffId: string,
    body: { readonly reason: string },
    reply: RawReply,
  ): Promise<void>;
}

type Mounted<T> = new (guard: AdminOperationGuard, dependency: unknown) => T;

/** The controller class `name` among those the dynamic module mounts. */
function mounted<T>(module: DynamicModule, name: string): Mounted<T> {
  const found = module.controllers?.find((controller) => controller.name === name);
  if (found === undefined) throw new Error(`${name} is not mounted by its admin module`);
  return found as Mounted<T>;
}

// forAdmin only wires lazy factories: the options are never read until Nest resolves a provider.
const CONTENT = ContentAdminModule.forAdmin({} as never);
const RISK = RiskAdminModule.forAdmin({} as never);
const APPEALS = RiskAppealsAdminModule.forAdmin({} as never);
const LEDGER = LedgerAdminModule.forAdmin({} as never);

// ---- the guard ----------------------------------------------------------------------------

interface Seen {
  readonly operationId: string | undefined;
  readonly operation: string | readonly string[] | undefined;
}

function harness() {
  const clock = new FixedClock('2026-11-26T02:00:00.000Z');
  const untouched: RedisNamespace = {
    get: () => Promise.reject(new Error('step-up Redis read')),
    set: () => Promise.reject(new Error('step-up Redis written')),
    eval: () => Promise.reject(new Error('step-up Redis script')),
  };
  const real = createAdminPermissionGuard({ clock, redis: untouched });
  const seen: Seen[] = [];
  const recording: AdminPermissionGuard = {
    run: (request, business) => {
      seen.push({ operationId: request.operationId, operation: request.operation });
      return real.run(request, business);
    },
  };
  const profiles: AdminProfiles = {
    byId: async (appId, id) => ({
      id,
      appId,
      loginName: 'ops01',
      isSuper: true,
      status: ADMIN_ACTIVE_STATUS,
      verifyPhoneCipher: null,
    }),
    permissionKeys: async () => [],
  };
  const guard = new AdminOperationGuardImpl({ profiles: () => profiles, guard: recording });
  /** Names of the writes that ran (a refused call runs none). */
  const ran: string[] = [];
  const write =
    <T>(name: string, value: T) =>
    async (): Promise<T> => {
      ran.push(name);
      return value;
    };
  return { guard, seen, ran, write };
}

type Harness = ReturnType<typeof harness>;

/** The request as the admin entry hands it over at the operation's matched route. */
function requestFor(operationId: string): object {
  const route = ADMIN_STEP_UP.routes.find((item) => item.operation_id === operationId);
  if (route === undefined) throw new Error(`${operationId} has no /admin/v1 route`);
  return {
    id: TRACE,
    ip: '127.0.0.1',
    method: route.method,
    routeOptions: { url: route.path },
    headers: {},
    query: {},
    adminPrincipal: { adminId: ADMIN, appId: APP, sessionId: SESSION, isSuper: true },
  };
}

type Answer =
  | { readonly kind: 'ran' }
  | { readonly kind: 'refused'; readonly code: unknown; readonly tier: unknown };

async function answerOf(call: () => Promise<unknown>): Promise<Answer> {
  try {
    await call();
    return { kind: 'ran' };
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    const body = error.getResponse() as { code?: unknown; data?: { tier?: unknown } };
    return { kind: 'refused', code: body.code, tier: body.data?.tier };
  }
}

/**
 * The guard saw `operationId` with inputs from which the list gives `expected` (null = none), and
 * the call ended accordingly: 10003 with that tier and no write, or the write ran.
 */
async function expectTier(
  h: Harness,
  operationId: string,
  call: () => Promise<unknown>,
  expected: AdminStepUpTier | null,
): Promise<void> {
  h.seen.length = 0;
  h.ran.length = 0;
  const answer = await answerOf(call);
  const inputs = h.seen.filter((input) => input.operationId === operationId);
  expect(inputs.length).toBeGreaterThan(0);
  const tiers = inputs.map((input) => adminStepUpTierOf(operationId, input.operation));
  expect(tiers.find((tier) => tier !== null) ?? null).toBe(expected);
  if (expected === null) {
    expect(answer).toEqual({ kind: 'ran' });
    expect(h.ran.length).toBeGreaterThan(0);
  } else {
    expect(answer).toEqual({ kind: 'refused', code: 10003, tier: expected });
    expect(h.ran).toEqual([]);
  }
}

/** A call refused 20001 before any guard call (the key cannot be written at all). */
async function expectRefusedBeforeGuard(h: Harness, call: () => Promise<unknown>): Promise<void> {
  h.seen.length = 0;
  h.ran.length = 0;
  expect(await answerOf(call)).toMatchObject({ kind: 'refused', code: 20001 });
  expect(h.seen).toEqual([]);
  expect(h.ran).toEqual([]);
}

function entryOf(operationId: string): AdminStepUpEntry & { readonly when: readonly string[] } {
  const entry = adminStepUpEntries().find((item) => item.operation_id === operationId);
  const when = entry?.when;
  if (entry === undefined || when === undefined) throw new Error(`${operationId} is not keyed`);
  return { ...entry, when };
}

// ---- configuration items ------------------------------------------------------------------

/** A value the item's registered type accepts (number items at their lower bound). */
function valueFor(spec: ConfigItemSpec): unknown {
  switch (spec.valueType) {
    case 'boolean':
      return true;
    case 'number':
      return spec.range?.min ?? 0;
    case 'enum':
      return spec.options?.[0];
    case 'string':
      return 'b1-18l';
    case 'object':
      return {};
  }
}

function configController(h: Harness): ConfigItemsController {
  const Controller = mounted<ConfigItemsController>(CONTENT, 'AdminConfigItemsController');
  return new Controller(h.guard, {
    update: h.write('update', {}),
    batch: h.write('batch', []),
    rollback: h.write('rollback', {}),
  });
}

function configCall(
  operationId: ConfigOperation,
  controller: ConfigItemsController,
  specs: readonly ConfigItemSpec[],
): () => Promise<unknown> {
  const request = requestFor(operationId);
  const [first] = specs;
  if (first === undefined) throw new Error('no configuration item to write');
  switch (operationId) {
    case 'adminUpdateConfigItem':
      return () =>
        controller.update(request, first.key, { value: valueFor(first), expected_version: 1 });
    case 'adminRollbackConfigItem':
      return () => controller.rollback(request, first.key, { to_version: 1, expected_version: 2 });
    case 'adminBatchUpdateConfigItems':
      return () =>
        controller.batch(request, {
          items: specs.map((spec) => ({
            key: spec.key,
            value: valueFor(spec),
            expected_version: 1,
          })),
        });
  }
}

/**
 * The batch write of `specs` in this order: judged as `expected`, and every guard input of the
 * operation carries exactly the submitted keys in the submitted order (none dropped, none moved).
 */
async function expectBatch(
  h: Harness,
  controller: ConfigItemsController,
  specs: readonly ConfigItemSpec[],
  expected: AdminStepUpTier | null,
): Promise<void> {
  const operationId = 'adminBatchUpdateConfigItems';
  await expectTier(h, operationId, configCall(operationId, controller, specs), expected);
  const inputs = h.seen.filter((input) => input.operationId === operationId);
  expect(inputs.length).toBeGreaterThan(0);
  for (const input of inputs) expect(input.operation).toEqual(specs.map((spec) => spec.key));
}

it('[AC-B1-18l-UNIT#13] config item writes: each listed cap key reaches the guard as strict, a same-point key outside the list as none, a batch with one listed key as strict whether it comes last or first, the guard seeing every key of the batch in order', async () => {
  for (const operationId of CONFIG_OPERATIONS) {
    const entry = entryOf(operationId);
    const listed = entry.when.map((key) => ({
      key,
      spec: configRegistry().find((item) => item.key === key && item.adminEditable),
    }));
    const writable = listed.flatMap(({ spec }) => (spec === undefined ? [] : [spec]));
    const [anchor] = writable;
    if (anchor === undefined) throw new Error(`${operationId}: no listed key is writable`);
    const sibling = configRegistry().find(
      (item) =>
        item.permission === anchor.permission &&
        item.adminEditable &&
        item.valueType === 'boolean' &&
        !entry.when.includes(item.key),
    );
    if (sibling === undefined) {
      throw new Error(`${operationId}: no unlisted ${anchor.permission} key`);
    }

    for (const { key, spec } of listed) {
      const h = harness();
      const controller = configController(h);
      if (spec === undefined) {
        // Listed but not a writable registered item: the controller refuses it before the guard,
        // so it can never be written without (or with) a token.
        const ghost: ConfigItemSpec = { ...anchor, key };
        await expectRefusedBeforeGuard(h, configCall(operationId, controller, [ghost]));
        continue;
      }
      await expectTier(h, operationId, configCall(operationId, controller, [spec]), entry.tier);
      if (operationId === 'adminBatchUpdateConfigItems') {
        // Mixed batches in both orders (the listed key last, then first): the whole batch is
        // judged, whatever the place of the listed key.
        await expectBatch(h, controller, [sibling, spec], entry.tier);
        await expectBatch(h, controller, [spec, sibling], entry.tier);
      }
    }
    const h = harness();
    await expectTier(h, operationId, configCall(operationId, configController(h), [sibling]), null);
  }
});

// ---- emergency switches -------------------------------------------------------------------

it('[AC-B1-18l-UNIT#14] emergency switch write: each listed switch reaches the guard as strict, a same-point switch outside the list as none', async () => {
  const entry = entryOf(KILL_SWITCH_OPERATION);
  const request = requestFor(KILL_SWITCH_OPERATION);
  const controllerOf = (h: Harness): KillSwitchesController => {
    const Controller = mounted<KillSwitchesController>(CONTENT, 'AdminKillSwitchesController');
    return new Controller(h.guard, { update: h.write('update', {}) });
  };
  const body = { value: false, expected_version: 0 };
  let anchor: readonly string[] | undefined;
  for (const key of entry.when) {
    const h = harness();
    const spec = switchSpecOf(key);
    const call = () => controllerOf(h).update(request, key, body);
    if (spec === null || !spec.adminEditable) {
      await expectRefusedBeforeGuard(h, call);
      continue;
    }
    anchor ??= spec.permissions;
    await expectTier(h, KILL_SWITCH_OPERATION, call, entry.tier);
  }
  if (anchor === undefined) throw new Error('no listed switch is writable');
  const points = anchor;
  const sibling = switchRegistry().find(
    (spec) =>
      !spec.pattern.includes('<') &&
      spec.adminEditable &&
      spec.permissions.join(',') === points.join(',') &&
      !entry.when.includes(spec.pattern),
  );
  if (sibling === undefined) throw new Error('no unlisted switch of the same points');
  const h = harness();
  const call = () => controllerOf(h).update(request, sibling.pattern, body);
  await expectTier(h, KILL_SWITCH_OPERATION, call, null);
});

// ---- request conditions -------------------------------------------------------------------

/** One call of the operation's real controller, on a fresh harness. */
type Scenario = (h: Harness) => () => Promise<unknown>;

interface ConditionCases {
  /** Calls in which the condition holds: the entry's tier. */
  readonly met: readonly Scenario[];
  /** Calls in which it does not: none. */
  readonly unmet: readonly Scenario[];
}

const riskState =
  (action: string): Scenario =>
  (h) => {
    const Controller = mounted<RiskStateController>(RISK, 'AdminRiskStateController');
    const controller = new Controller(h.guard, { apply: h.write('apply', {}) });
    const request = requestFor('adminUpdateUserRiskState');
    return () => controller.update(request, TARGET, { action, reason: '核实无误' });
  };

interface Requirement {
  readonly permission: string | null;
  readonly step_up: 'sudo' | null;
}

const resolveAppeal =
  (requirement: Requirement): Scenario =>
  (h) => {
    const Controller = mounted<AppealsWriteController>(APPEALS, 'AdminAppealsWriteController');
    const controller = new Controller(h.guard, {
      prepareResolve: async () => ({ requirement, run: h.write('resolve', {}) }),
    });
    const request = requestFor('adminResolveAppeal');
    return () => controller.resolve(request, TARGET, { decision: 'approved', note: '核实无误' });
  };

const closeReconDiff =
  (holds: boolean | 'no-check'): Scenario =>
  (h) => {
    const Controller = mounted<ReconDiffCloseController>(LEDGER, 'AdminReconDiffCloseController');
    const close = h.write('close', {
      status: 200,
      body: JSON.stringify({ code: 0, msg: '', data: {}, trace_id: TRACE }),
      source: 'handler',
    });
    const controller = new Controller(h.guard, {
      db: {},
      clock: new FixedClock('2026-11-26T02:00:00.000Z'),
      idempotency: { executeInTransaction: close },
      auditOn: () => ({}),
      holds: {
        releaseBySource: () => Promise.reject(new Error('no hold is released in this test')),
        ...(holds === 'no-check' ? {} : { hasUnreleasedBySource: async () => holds }),
      },
    });
    const reply: RawReply = { code: () => reply, type: () => reply, send: () => undefined };
    const request = requestFor('closeAdminReconDiff');
    return () => controller.close(request, TARGET, { reason: '核对无误' }, reply);
  };

interface ExportsFixture {
  readonly controller: AdminExportsController;
  readonly request: never;
}

function exportsFixture(h: Harness, operationId: string, masked: boolean): ExportsFixture {
  const exports = {
    checkCreate: async () => ({ masked }),
    create: h.write('create', { id: 'exp_Kd3Qw8Rt5Ym1Zx7N' }),
    checkRetry: async () => ({
      task: { masked, resource: 'users' },
      reason: masked ? null : '核验',
    }),
    retry: h.write('retry', { id: 'exp_Kd3Qw8Rt5Ym1Zx7N' }),
  } as unknown as AdminExports;
  return {
    controller: new AdminExportsController(h.guard, exports),
    request: requestFor(operationId) as never,
  };
}

const EXPORT_USERS: Schema<'AdminExportCreateRequest'> = { resource: 'users', filters: {} };
const EXPORT_USERS_FULL: Schema<'AdminExportCreateRequest'> = {
  resource: 'users',
  filters: {},
  unmasked: true,
  reason: '核验',
};
const EXPORT_TAX_FULL: Schema<'AdminExportCreateRequest'> = {
  resource: 'tax_withdrawals',
  filters: { quarter: '2026Q3' },
  unmasked: true,
  reason: '核验',
};

/** `masked`: what the use case's check finds for the body. */
const createExport =
  (body: Schema<'AdminExportCreateRequest'>, masked: boolean): Scenario =>
  (h) => {
    const { controller, request } = exportsFixture(h, 'adminCreateExport', masked);
    return () => controller.create(request, body);
  };

/** `masked`: whether the task being retried is a masked one. */
const retryExport =
  (masked: boolean): Scenario =>
  (h) => {
    const { controller, request } = exportsFixture(h, 'adminRetryExport', masked);
    const body: Schema<'AdminExportRetryRequest'> = masked ? {} : { reason: '核验' };
    return () => controller.retry(request, 'exp_Kd3Qw8Rt5Ym1Zx7N', body);
  };

/** Per conditional operation and condition of specs/step-up.yaml: the controller calls. */
const CONDITIONS: Readonly<Record<string, Readonly<Record<string, ConditionCases>>>> = {
  adminUpdateUserRiskState: {
    'risk.freeze.unfreeze': {
      met: [riskState('unfreeze')],
      unmet: [riskState('freeze'), riskState('ban'), riskState('unban')],
    },
  },
  adminResolveAppeal: {
    'risk.freeze.unfreeze': {
      met: [resolveAppeal({ permission: 'risk.freeze', step_up: 'sudo' })],
      unmet: [
        resolveAppeal({ permission: 'risk.freeze', step_up: null }),
        resolveAppeal({ permission: 'risk.ban', step_up: null }),
        resolveAppeal({ permission: null, step_up: null }),
      ],
    },
  },
  closeAdminReconDiff: {
    'fund.recon.close_releasing_hold': {
      // Without payout's check the close counts as releasing (fail closed).
      met: [closeReconDiff(true), closeReconDiff('no-check')],
      unmet: [closeReconDiff(false)],
    },
  },
  adminCreateExport: {
    'export.unmasked': {
      met: [createExport(EXPORT_USERS_FULL, false), createExport(EXPORT_TAX_FULL, false)],
      unmet: [createExport(EXPORT_USERS, true)],
    },
  },
  adminRetryExport: {
    'export.unmasked': {
      met: [retryExport(false)],
      unmet: [retryExport(true)],
    },
  },
};

it('[AC-B1-18l-UNIT#15] conditional operations: the real controller hands the condition to the guard exactly when it holds (export unmasked, unfreeze, appeal revoking a freeze, recon close releasing a hold)', async () => {
  for (const [operationId, byCondition] of Object.entries(CONDITIONS)) {
    const entry = entryOf(operationId);
    for (const cases of Object.values(byCondition)) {
      for (const scenario of cases.met) {
        const h = harness();
        await expectTier(h, operationId, scenario(h), entry.tier);
      }
      for (const scenario of cases.unmet) {
        const h = harness();
        await expectTier(h, operationId, scenario(h), null);
      }
    }
  }
});

it('[AC-B1-18l-UNIT#16] every keyed / conditional entry of specs/step-up.yaml is covered by these controller tests', () => {
  const keyed = adminStepUpEntries().filter((entry) => entry.when !== undefined);
  const covered = new Set<string>([
    ...CONFIG_OPERATIONS,
    KILL_SWITCH_OPERATION,
    ...Object.keys(CONDITIONS),
  ]);
  expect(keyed.map((entry) => entry.operation_id).sort()).toEqual([...covered].sort());
  for (const [operationId, byCondition] of Object.entries(CONDITIONS)) {
    expect([...entryOf(operationId).when].sort()).toEqual(Object.keys(byCondition).sort());
  }
});

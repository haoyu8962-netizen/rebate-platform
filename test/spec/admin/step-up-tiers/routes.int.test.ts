import { expect, it } from 'vitest';
import {
  answer,
  fixture as payoutFixture,
  payee,
  suite as payoutSuite,
  unknownWithdrawal,
  withUnknownAdmin,
} from '../../payout/admin-unknown-payouts/unknown-harness.ts';
import { factory, useHarness } from '../auth/kit.ts';
import { contractOperations, expectedDisplayTier } from './catalog.ts';
import { advancePastSudoWindow, setup, success } from './kit.ts';

const h = useHarness();
const payout = payoutSuite();

it('[AC-B1-18l#15] 后台挂载路由逐个匹配契约 operationId，普通开关不走档位兜底', async () => {
  const s = await setup(h);
  const app = await (await factory())('admin', s.overrides);
  h.apps.push(app);
  const mounted = new Set<string>();
  type Route = { method: string | string[]; url: string };
  const server = app.getHttpAdapter().getInstance() as unknown as {
    addHook(name: 'onRoute', hook: (route: Route) => void): void;
  };
  const byRoute = new Map(
    (await contractOperations()).map((operation) => [operation.route, operation.id]),
  );
  server.addHook('onRoute', ({ method, url }) => {
    if (!url.startsWith('/admin/v1/')) return;
    for (const verb of [method].flat()) mounted.add(`${verb} ${url}`);
  });
  await expect(app.init()).resolves.toBeDefined();
  expect(mounted.size).toBeGreaterThan(0);
  for (const route of mounted) {
    const [method, url] = route.split(' ');
    // Fastify's automatic HEAD runs the GET handler for the same contract route.
    const operationId =
      byRoute.get(route) ?? (method === 'HEAD' ? byRoute.get(`GET ${url}`) : undefined);
    expect(operationId, route).toMatch(/^[a-z][A-Za-z0-9]+$/);
  }

  await advancePastSudoWindow(s.clock, s.keepAlive);
  success(
    await s.send('PUT', '/admin/v1/kill-switches/withdraw.enabled', {
      value: false,
      expected_version: 0,
    }),
  );
}, 30_000);

it('[AC-B1-18l#21] 窗口外未列入清单的真实写操作不按权限点展示档兜底', async () => {
  const s = await setup(h);
  await advancePastSudoWindow(s.clock, s.keepAlive);
  expect(
    success(
      await s.send('POST', '/admin/v1/union-accounts/alert-phones', {
        phone: '13900002222',
        expected_version: 0,
      }),
    ),
  ).toMatchObject({
    version: 1,
    items: [{ phone_masked: '139****2222' }],
  });

  const f = payoutFixture(payout);
  await withUnknownAdmin(f, async (admin) => {
    const withdrawal = await unknownWithdrawal(f, admin, await payee(f, admin));
    await advancePastSudoWindow(f.clock, () => admin.list());
    await answer(await admin.query(withdrawal.id, { stepUp: null }), 0, {
      withdrawal_id: withdrawal.id,
      result: 'submitted',
    });
  });
}, 30_000);

it('[AC-B1-18l#16] me/permissions 只展示各点最高档和空操作例外', async () => {
  const s = await setup(h);
  const profile = success(await s.keepAlive());
  const grants = profile?.['permissions'] as {
    key: string;
    step_up_tier: string | null;
    step_up_operations: unknown[];
  }[];
  expect(grants).toEqual(
    expect.arrayContaining([
      { key: 'config.business', step_up_tier: 'strict', step_up_operations: [] },
      { key: 'risk.freeze', step_up_tier: 'sudo', step_up_operations: [] },
      { key: 'risk.ban', step_up_tier: null, step_up_operations: [] },
    ]),
  );
  for (const grant of grants) {
    expect(grant.step_up_tier, grant.key).toBe(expectedDisplayTier(grant.key));
    expect(grant.step_up_operations, grant.key).toEqual([]);
  }
}, 30_000);

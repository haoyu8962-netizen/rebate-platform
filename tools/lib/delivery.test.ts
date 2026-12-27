import { expect, it } from 'vitest';
import {
  deliveryProfile,
  deliveryScope,
  isPlainCompanion,
  isPlainSource,
  isStrictBusiness,
  taskDelivery,
} from './delivery.ts';
import type { DeliveryLedger } from './delivery.ts';

const PAGE = 'apps/admin/src/pages/app-versions/CreateDialog.tsx';

it('#1348: a dialog, its dictionary, its new rule tests and its own task files are ordinary', () => {
  expect(
    deliveryProfile([
      PAGE,
      'apps/admin/src/pages/app-versions/CreateDialog.test.tsx',
      'apps/admin/src/pages/app-versions/model.ts',
      'apps/admin/src/texts/app-versions.ts',
      'test/spec/frontend/admin-app-versions-create/choices.ts',
      'test/spec/frontend/admin-app-versions-create/create.test.ts',
      'ops/tasks/F1-10ha.yaml',
      'ops/evidence/F1-10ha.json',
    ]),
  ).toBe('ordinary');
});

it('#1387: style sheets, the theme and their tests are presentation', () => {
  expect(
    deliveryProfile([
      'apps/admin/src/components/search/search.css',
      'apps/admin/src/pages/dashboard/dashboard.css',
      'apps/admin/src/theme.ts',
      'test/spec/frontend/admin-closeout-looks/theme.test.ts',
      'test/spec/frontend/admin-dark/fixtures.ts',
      'test/spec/frontend/admin-dark/theme.test.ts',
    ]),
  ).toBe('presentation');
});

it('presentation covers plain and base style sheets and plain dictionaries only', () => {
  for (const path of [
    'apps/admin/src/components/id-text/id-text.css',
    'apps/admin/src/styles/admin.css',
    'apps/h5/src/shared/styles/index.css',
    'apps/h5/src/entries/app/pages/help/help.css',
    'apps/admin/src/texts/dashboard.ts',
    'apps/h5/src/texts/notices.ts',
  ]) {
    expect(deliveryProfile([path]), path).toBe('presentation');
  }
  for (const path of [
    'apps/admin/src/texts/withdrawals.ts',
    'apps/admin/src/texts/login.ts',
    'apps/admin/src/texts/shell.ts',
    'apps/h5/src/texts/agreements.ts',
    'apps/h5/src/texts/guide.ts',
    'apps/api/src/x.css',
    // Sensitive pages and names, and places nobody has called plain.
    'apps/admin/src/pages/login/login.css',
    'apps/admin/src/components/step-up/step-up.css',
    'apps/admin/src/components/otp-input/otp-input.css',
    'apps/admin/src/pages/withdrawals/list.css',
    'apps/admin/src/pages/dashboard/amount.css',
    'apps/h5/src/entries/app/pages/invite/invite-ticket.css',
    'apps/h5/src/entries/app/pages/agreements/page.css',
    'apps/h5/src/styles/x.css',
    'apps/h5/src/plan.css',
    'apps/admin/src/pages/brand-new/page.css',
  ]) {
    expect(deliveryProfile([path]), path).toBe('strict');
  }
});

it('ordinary covers the plain pages, components and API modules', () => {
  for (const path of [
    PAGE,
    'apps/admin/src/pages/dashboard/model.ts',
    'apps/admin/src/pages/messages/SmsDrawer.tsx',
    'apps/admin/src/pages/home-config/EditorView.tsx',
    'apps/admin/src/pages/platform-icons/assets/jd.png',
    'apps/admin/src/components/search/AdminSearch.tsx',
    'apps/h5/src/entries/app/pages/help/guide.tsx',
    'apps/h5/src/entries/app/pages/messages/format.ts',
    'apps/h5/src/entries/app/pages/notices/notice-page.tsx',
    'apps/h5/src/components/base/Button.tsx',
    'apps/h5/src/texts/help.ts',
    'apps/api/src/modules/health/index.ts',
    'apps/api/src/modules/feedback/application/submit.ts',
  ]) {
    expect(deliveryProfile([path]), path).toBe('ordinary');
    // One strict path makes the whole change strict.
    expect(deliveryProfile([path, 'packages/money/src/index.ts']), path).toBe('strict');
  }
});

it('sensitive, shared, generated and unknown paths are strict', () => {
  for (const path of [
    'apps/admin/src/App.tsx',
    'apps/admin/src/pages/login/LoginPage.tsx',
    'apps/admin/src/pages/users/UsersPage.tsx',
    'apps/admin/src/pages/withdrawals/model.ts',
    'apps/admin/src/pages/adjustments/index.ts',
    'apps/admin/src/pages/config-center/model.ts',
    'apps/admin/src/pages/messages/useStepUp.tsx',
    'apps/admin/src/pages/app-versions/withdrawals/List.tsx',
    'apps/admin/src/components/otp-input/OtpInput.tsx',
    'apps/admin/src/pages/brand-new/Page.tsx',
    'apps/admin/src/pages/app-versions/vitest.config.ts',
    'apps/admin/package.json',
    'apps/h5/src/entries/app/pages/agreements/agreement-page.tsx',
    'apps/h5/src/shared/api/app-api.ts',
    'apps/h5/src/components/article-body/sanitize.ts',
    'apps/api/src/modules/identity/index.ts',
    'apps/api/src/modules/risk/index.ts',
    'apps/api/src/modules/feedback/application/deletion.ts',
    'apps/api/src/modules/health/http/public/health.schema.gen.ts',
    'contracts/openapi.yaml',
    'db/migrations/0002_x.sql',
    'tools/lib/delivery.ts',
    '.github/workflows/ci.yml',
    'ops/approvals.yaml',
    'docs/README.md',
    'SPEC_REF',
  ]) {
    expect(deliveryProfile([PAGE, path]), path).toBe('strict');
  }
});

it('malformed paths and globs standing in for changed files are strict', () => {
  for (const path of [
    '',
    `/${PAGE}`,
    `./${PAGE}`,
    'apps/admin/src/pages/app-versions/../withdrawals/model.ts',
    'apps\\admin\\src\\theme.ts',
    'apps/admin//src/theme.ts',
    'apps/admin/src/pages/app-versions/.env',
    'apps/admin/src/pages/app-versions/版本.tsx',
    'apps/admin/src/pages/app-versions/a b.tsx',
    'apps/admin/src/pages/app-versions/**',
    'apps/admin/src/pages/app-versions/{model,index}.ts',
    'apps/admin/src/pages/app-versions/a.tsx\n',
    'Apps/admin/src/theme.ts',
  ]) {
    expect(deliveryProfile([PAGE, path]), JSON.stringify(path)).toBe('strict');
  }
});

it('tests and task files accompany a change, never make one, and belong to one task', () => {
  const test = 'test/spec/frontend/admin-app-versions-create/create.test.ts';
  expect(deliveryProfile([])).toBe('strict');
  expect(deliveryProfile([test])).toBe('strict');
  expect(deliveryProfile(['ops/tasks/F1-10ha.yaml', 'ops/evidence/F1-10ha.json'])).toBe('strict');
  expect(deliveryProfile(['apps/admin/src/pages/app-versions/model.test.ts'])).toBe('strict');
  expect(deliveryProfile([PAGE, test])).toBe('ordinary');
  expect(deliveryProfile([PAGE, 'ops/tasks/F1-10ha.yaml', 'ops/evidence/F1-10h.json'])).toBe(
    'strict',
  );
  for (const path of [
    'test/spec/frontend/admin-withdrawals/list.test.ts',
    'test/spec/frontend/admin-closeout-looks/adjustments.test.ts',
    'test/spec/frontend/admin-messages/permission.test.ts',
    'test/spec/frontend/h5-auth-callback/entry.test.ts',
    'test/spec/frontend/visual-baseline/pages.ts',
    'test/spec/money/round.test.ts',
    'test/acceptance/x.test.ts',
    'packages/testing/src/index.ts',
    'ops/evidence/README.md',
  ]) {
    expect(deliveryProfile([PAGE, path]), path).toBe('strict');
  }
});

it('isPlainSource tells application code from the files beside it', () => {
  expect(isPlainSource(PAGE)).toBe(true);
  expect(isPlainSource('apps/admin/src/theme.ts')).toBe(true);
  expect(isPlainSource('apps/admin/src/pages/app-versions/model.test.ts')).toBe(false);
  expect(isPlainSource('ops/tasks/F1-10ha.yaml')).toBe(false);
  expect(isPlainSource('packages/money/src/index.ts')).toBe(false);
});

it('isPlainCompanion takes plain tests and the files of the task itself', () => {
  const is = (path: string): boolean => isPlainCompanion(path, 'F1-10ha');
  expect(is('apps/admin/src/pages/app-versions/model.test.ts')).toBe(true);
  expect(is('test/spec/frontend/admin-app-versions-create/create.test.ts')).toBe(true);
  expect(is('ops/tasks/F1-10ha.yaml')).toBe(true);
  expect(is('ops/evidence/F1-10ha.json')).toBe(true);
  expect(is('ops/tasks/F1-10h.yaml')).toBe(false);
  expect(is(PAGE)).toBe(false);
  expect(is('test/spec/frontend/admin-withdrawals/list.test.ts')).toBe(false);
});

it('taskDelivery: only an impl task without a rule-test author or a declared exception is plain', () => {
  const ledger: DeliveryLedger = {
    repo: 'rebate-platform',
    type: 'impl',
    tester: 'none',
    paths: [
      'apps/admin/src/pages/app-versions/**',
      'test/spec/frontend/admin-app-versions-create/**',
    ],
    test_paths: [],
    mechanical_paths: [],
    protected_paths: [],
    modify_existing: [],
    owner_approval: null,
  };
  expect(taskDelivery(ledger)).toBe('ordinary');
  const strict: Partial<DeliveryLedger>[] = [
    { repo: 'ios' },
    { type: 'test-change' },
    { tester: 'codex' },
    { tester: 'claude' },
    { tester: 'claude-independent' },
    { test_paths: ['test/spec/frontend/admin-app-versions-create/**'] },
    { mechanical_paths: ['contracts/openapi.yaml'] },
    { protected_paths: ['turbo.json'] },
    { modify_existing: [{}] },
    { owner_approval: 1 },
    { paths: ['test/spec/frontend/admin-app-versions-create/**'] },
    { paths: [...ledger.paths, 'apps/admin/src/pages/login/**'] },
  ];
  for (const fields of strict) {
    expect(taskDelivery({ ...ledger, ...fields }), JSON.stringify(fields)).toBe('strict');
  }
});

it('deliveryScope takes a plain subtree and refuses wide or unclear globs', () => {
  expect(
    deliveryScope(['apps/admin/src/pages/app-versions/**', 'apps/admin/src/texts/app-versions.ts']),
  ).toBe('ordinary');
  expect(deliveryScope(['apps/h5/src/entries/app/pages/help/**'])).toBe('ordinary');
  expect(deliveryScope(['apps/api/src/modules/health/**'])).toBe('ordinary');
  expect(deliveryScope(['apps/admin/src/theme.ts'])).toBe('presentation');
  expect(
    deliveryScope(['apps/admin/src/theme.ts', 'test/spec/frontend/admin-app-versions-create/**']),
  ).toBe('presentation');
  for (const glob of [
    '**',
    'apps/**',
    'apps/admin/**',
    'apps/admin/src/**',
    'apps/admin/src/pages/**',
    'apps/admin/src/pages/app-*/**',
    'apps/admin/src/pages/app-versions/*',
    'apps/admin/src/pages/{app-versions,withdrawals}/**',
    'apps/admin/src/pages/withdrawals/**',
    'apps/admin/src/pages/app-versions/withdrawals/**',
    'apps/admin/src/pages/app-versions/../**',
    'apps/admin/src/texts/**',
    'apps/api/src/modules/**',
    'apps/api/src/modules/identity/**',
    'test/spec/frontend/**',
    'test/spec/frontend/admin-closeout-looks/**',
    'ops/evidence/**',
    'tools/**',
  ]) {
    expect(deliveryScope([PAGE, glob]), glob).toBe('strict');
  }
  expect(deliveryScope([])).toBe('strict');
});

it('isStrictBusiness knows the dangerous businesses by place and by name', () => {
  for (const path of [
    'packages/money/src/index.ts',
    'packages/domain/src/period.ts',
    'db/schema.sql',
    'apps/api/src/modules/identity/index.ts',
    'apps/api/src/modules/risk/index.ts',
    'apps/api/src/modules/orders/index.ts',
    'apps/api/src/modules/linking/index.ts',
    'apps/api/src/modules/admin/index.ts',
    'apps/admin/src/pages/pay-orders/model.ts',
    'apps/admin/src/pages/PayOrders.tsx',
    'apps/admin/src/pages/Withdrawal/List.tsx',
    'apps/admin/src/pages/WITHDRAWALS/List.tsx',
    'apps/admin/src/pages/with-drawal/List.tsx',
    'apps/admin/src/pages/x/adjustment-list.tsx',
    'apps/admin/src/components/OTPInput.tsx',
    'apps/admin/src/components/step_up/index.ts',
    'apps/admin/src/components/session-expiry/index.ts',
    'apps/admin/src/providers/auth/index.ts',
    'apps/admin/src/providers/access-control/index.ts',
    'apps/h5/src/entries/app/pages/find-order/submit.ts',
    'apps/h5/src/entries/app/pages/amount.tsx',
    'apps/h5/src/entries/app/pages/earnings/model.ts',
    'apps/h5/src/entries/auth-callback/callback.ts',
    'apps/admin/src/pages/版本/index.ts',
    'apps/admin/src/**',
    '../secrets',
    '/etc/passwd',
    '',
  ]) {
    expect(isStrictBusiness(path), path).toBe(true);
  }
  for (const path of [
    PAGE,
    'apps/admin/src/pages/app-versions/**',
    'apps/admin/src/theme.ts',
    'apps/h5/src/entries/app/pages/notices/withdrawn.test.tsx',
    'apps/h5/src/entries/app/pages/help/lesson-progress.ts',
    'apps/x/border.ts',
    'apps/x/payload.ts',
    'apps/x/authors.ts',
    'apps/x/reconnect.ts',
    'tools/guard/ledger-writers.ts',
    'tools/**',
    'docs/规划/提现.md',
    'ops/tasks/B2-05a.yaml',
  ]) {
    expect(isStrictBusiness(path), path).toBe(false);
  }
});

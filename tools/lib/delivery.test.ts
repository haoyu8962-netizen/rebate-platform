import { expect, it } from 'vitest';
import {
  deliveryProfile,
  deliveryScope,
  isMixedPath,
  isPlainCompanion,
  isPlainDocumentation,
  isPlainSource,
  isStrictBusiness,
  isUncollectedTest,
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

it('a front-end rule test counts only under a name a Vitest project collects', () => {
  const dir = 'test/spec/frontend/admin-app-versions-create';
  for (const name of ['a.test.ts', 'a.browser.test.ts', 'a.browser.test.tsx', 'fixtures.tsx']) {
    expect(isUncollectedTest(`${dir}/${name}`), name).toBe(false);
    expect(isPlainCompanion(`${dir}/${name}`, 'F1-10ha'), name).toBe(true);
    expect(deliveryProfile([PAGE, `${dir}/${name}`]), name).toBe('ordinary');
  }
  for (const name of ['a.test.tsx', 'a.int.test.tsx', 'a.browser.test.tsx/b.test.tsx']) {
    expect(isUncollectedTest(`${dir}/${name}`), name).toBe(true);
    expect(isPlainCompanion(`${dir}/${name}`, 'F1-10ha'), name).toBe(false);
    expect(deliveryProfile([PAGE, `${dir}/${name}`]), name).toBe('strict');
  }
  // Unit tests beside the components stay *.test.tsx.
  for (const path of [
    'apps/admin/src/pages/app-versions/CreateDialog.test.tsx',
    'apps/h5/src/entries/app/pages/help/page.test.tsx',
  ]) {
    expect(isUncollectedTest(path), path).toBe(false);
    expect(isPlainCompanion(path, 'F1-10ha'), path).toBe(true);
  }
});

it('an integration test beside the front-end sources runs nowhere; the other test names do', () => {
  for (const dir of [
    'apps/admin/src/pages/app-versions',
    'apps/h5/src/entries/app/pages/help',
    'apps/admin/src',
  ]) {
    const path = `${dir}/a.int.test.ts`;
    expect(isUncollectedTest(path), path).toBe(true);
    expect(isPlainCompanion(path, 'F1-10ha'), path).toBe(false);
    expect(deliveryProfile([PAGE, path]), path).toBe('strict');
    for (const name of ['a.test.ts', 'a.test.tsx', 'a.int.test.tsx', 'print.test.ts']) {
      expect(isUncollectedTest(`${dir}/${name}`), `${dir}/${name}`).toBe(false);
    }
  }
  for (const path of [
    'test/spec/frontend/admin-live/live.int.test.ts',
    'test/spec/identity/a.int.test.ts',
    'apps/api/src/modules/health/a.int.test.ts',
    'packages/db/src/a.int.test.ts',
  ]) {
    expect(isUncollectedTest(path), path).toBe(false);
  }
});

it('a front-end test named *.spec.ts(x) runs nowhere; helpers and other places are not judged', () => {
  for (const dir of [
    'test/spec/frontend/admin-app-versions-create',
    'apps/admin/src/pages/app-versions',
    'apps/h5/src/entries/app/pages/help',
  ]) {
    for (const name of ['a.spec.ts', 'a.spec.tsx', 'a.browser.spec.tsx', 'a.int.spec.ts']) {
      const path = `${dir}/${name}`;
      expect(isUncollectedTest(path), path).toBe(true);
      expect(isPlainSource(path), path).toBe(false);
      expect(isPlainCompanion(path, 'F1-10ha'), path).toBe(false);
      expect(deliveryProfile([PAGE, path]), path).toBe('strict');
    }
    for (const name of ['spec.ts', 'spec-data.ts', 'a.spec.fixtures.ts', 'a.spec.test.ts']) {
      expect(isUncollectedTest(`${dir}/${name}`), `${dir}/${name}`).toBe(false);
    }
  }
  for (const path of [
    'test/spec/money/a.spec.ts',
    'apps/api/src/modules/health/a.spec.ts',
    'packages/db/src/a.spec.ts',
  ]) {
    expect(isUncollectedTest(path), path).toBe(false);
  }
});

it('plain documents alone, with the files of their task, are presentation', () => {
  const DOCS = ['docs/guide.md', 'docs/README.md', 'docs/qa/QA-12-读屏与无障碍检查清单.md'];
  for (const path of DOCS) {
    expect(isPlainDocumentation(path), path).toBe(true);
    expect(deliveryProfile([path]), path).toBe('presentation');
    expect(deliveryScope([path]), path).toBe('presentation');
    // No application code and no companion of it.
    expect(isPlainSource(path), path).toBe(false);
    expect(isPlainCompanion(path, 'F1-10ha'), path).toBe(false);
  }
  const own = ['ops/tasks/F1-10ha.yaml', 'ops/evidence/F1-10ha.json'];
  expect(deliveryProfile([...DOCS, ...own])).toBe('presentation');
  expect(deliveryProfile(own)).toBe('strict');
  // Beside anything else they lower nothing.
  for (const path of [
    PAGE,
    'apps/admin/src/theme.ts',
    'apps/admin/src/pages/app-versions/model.test.ts',
    'test/spec/frontend/admin-app-versions-create/create.test.ts',
    'ops/tasks/F1-10h.yaml',
    'tools/README.md',
    'package.json',
  ]) {
    expect(deliveryProfile(['docs/guide.md', own[0] ?? '', path]), path).toBe('strict');
  }
});

it('research, handbooks, agent rules, scripts, sensitive or unclear documents are not plain', () => {
  for (const path of [
    'docs/research/README.md',
    'docs/Research/a.md',
    'docs/runbooks/redis.md',
    'docs/AGENTS.md',
    'docs/qa/CLAUDE.md',
    'docs/qa/claude.local.md',
    'docs/privacy.md',
    'docs/withdrawals/guide.md',
    'docs/规划/提现.md',
    'docs/用户协议.md',
    'docs/deploy.md',
    'docs/setup.sh',
    'docs/page.html',
    'docs/guide.mdx',
    'docs/guide',
    'docs/.hidden.md',
    'docs/../AGENTS.md',
    'docs//guide.md',
    'docs/a b.md',
    'docs/$(id).md',
    'docs/guide.md\n',
    'docs/*.md',
    'apps/docs/guide.md',
    'README.md',
  ]) {
    expect(isPlainDocumentation(path), JSON.stringify(path)).toBe(false);
    expect(deliveryProfile(['docs/guide.md', path]), JSON.stringify(path)).toBe('strict');
  }
  for (const glob of ['docs/*.md', 'docs/qa/*.md', 'docs/qa/**/*.md']) {
    expect(deliveryScope([glob]), glob).toBe('presentation');
    expect(deliveryScope([glob, PAGE]), glob).toBe('strict');
  }
  for (const glob of [
    'docs/**',
    'docs/**/*.md',
    'docs/qa/**',
    'docs/research/*.md',
    'docs/runbooks/**/*.md',
    'docs/{qa,research}/*.md',
    'docs/*/*.md',
  ]) {
    expect(deliveryScope([glob]), glob).toBe('strict');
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
  // A task of plain documents only, under the same conditions.
  const documents = { ...ledger, paths: ['docs/guide.md'] };
  expect(taskDelivery(documents)).toBe('presentation');
  const raised: Partial<DeliveryLedger>[] = [
    { tester: 'codex' },
    { type: 'guard-change' },
    { protected_paths: ['docs/guide.md'] },
    { owner_approval: 1 },
    { paths: ['docs/guide.md', 'docs/research/a.md'] },
    { paths: ['docs/guide.md', ...ledger.paths] },
  ];
  for (const fields of raised) {
    expect(taskDelivery({ ...documents, ...fields }), JSON.stringify(fields)).toBe('strict');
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

it('mixed files are candidates by their exact name only, and stay strict business', () => {
  const UNION = 'apps/api/src/modules/union/infra';
  const ORDERS = 'apps/admin/src/texts/orders.ts';
  for (const [path, kind] of [
    [ORDERS, 'presentation'],
    [`${UNION}/pdd/goods.ts`, 'ordinary'],
    [`${UNION}/jd/goods.ts`, 'ordinary'],
    [`${UNION}/taobao/goods.ts`, 'ordinary'],
  ] as const) {
    expect(isMixedPath(path), path).toBe(true);
    expect(isStrictBusiness(path), path).toBe(true);
    expect(deliveryScope([path]), path).toBe(kind);
    expect(deliveryProfile([path, `${UNION}/pdd/goods-image.test.ts`]), path).toBe(kind);
    expect(deliveryProfile([path, `${UNION}/pdd/orders.ts`]), path).toBe('strict');
  }
  const tests = [
    `${UNION}/pdd/goods-image.test.ts`,
    'apps/admin/src/pages/orders/title.test.tsx',
    'apps/admin/src/texts/orders.test.ts',
  ];
  for (const path of tests) expect(isPlainCompanion(path, 'F1-10ha'), path).toBe(true);
  expect(deliveryProfile(tests)).toBe('strict');
  for (const path of [
    `${UNION}/**`,
    `${UNION}/pdd/**`,
    `${UNION}/pdd/orders.ts`,
    `${UNION}/pdd/orders.test.ts`,
    `${UNION}/pdd/goods.int.test.ts`,
    `${UNION}/demo/goods.ts`,
    'apps/api/src/modules/union/domain/types.ts',
    'apps/admin/src/pages/orders/**',
    'apps/admin/src/pages/orders/model.ts',
    'apps/admin/src/pages/orders/a.int.test.ts',
    'apps/admin/src/texts/pay-orders.ts',
    'test/spec/union/pdd-images/mapping.test.ts',
  ]) {
    expect(isMixedPath(path), path).toBe(false);
    expect(deliveryScope([ORDERS, path]), path).toBe('strict');
  }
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

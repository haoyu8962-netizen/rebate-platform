import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('[AC-F1-08czc-MODELS#1] 开发构建里 14 个页面模型查不到名字时都告警一次、告警带完整键名', async () => {
  vi.stubEnv('DEV', true);
  vi.stubEnv('PROD', false);
  vi.resetModules();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const adjustments = await import('../../../../apps/admin/src/pages/adjustments/model.ts');
  const appVersions = await import('../../../../apps/admin/src/pages/app-versions/model.ts');
  const exports = await import('../../../../apps/admin/src/pages/exports/model.ts');
  const fundLedger = await import('../../../../apps/admin/src/pages/fund-ledger/model.ts');
  const ledger = await import('../../../../apps/admin/src/pages/ledger/model.ts');
  const messages = await import('../../../../apps/admin/src/pages/messages/model.ts');
  const orders = await import('../../../../apps/admin/src/pages/orders/model.ts');
  const payOrders = await import('../../../../apps/admin/src/pages/pay-orders/model.ts');
  const recon = await import('../../../../apps/admin/src/pages/recon/model.ts');
  const risk = await import('../../../../apps/admin/src/pages/risk/model.ts');
  const settleBills = await import('../../../../apps/admin/src/pages/settle-bills/model.ts');
  const unions = await import('../../../../apps/admin/src/pages/unions/model.ts');
  const withdrawals = await import('../../../../apps/admin/src/pages/withdrawals/model.ts');
  const usersTabs = await import('../../../../apps/admin/src/pages/users/tabs/model.ts');

  const cases: {
    model: string;
    call: (code: string) => string | undefined;
    key: (code: string) => string;
  }[] = [
    {
      model: 'adjustments',
      call: (code) => adjustments.statusLabel(code),
      key: (code) => `admin_dict.admin_adjustments.status.${code}`,
    },
    {
      model: 'app-versions',
      call: (code) => appVersions.codeLabel('client_platform', code),
      key: (code) => `admin_dict.client_platform.${code}`,
    },
    {
      model: 'exports',
      call: (code) => exports.statusLabel(code),
      key: (code) => `admin_dict.export_status.${code}`,
    },
    {
      model: 'fund-ledger',
      call: (code) => fundLedger.platformLabel(code),
      key: (code) => `admin_dict.platform.${code}`,
    },
    {
      model: 'ledger',
      call: (code) => ledger.ledgerTypeName(code),
      key: (code) => `admin_dict.ledger_type.${code}`,
    },
    {
      model: 'messages',
      call: (code) => messages.templateName(code),
      key: (code) => `admin_dict.notify_template_code.${code}`,
    },
    {
      model: 'orders',
      call: (code) => orders.syncStatusName(code),
      key: (code) => `admin_dict.order_sync_requests.status.${code}`,
    },
    {
      model: 'pay-orders',
      call: (code) => payOrders.orderStatusLabel(code),
      key: (code) => `admin_dict.pay_order_status.${code}`,
    },
    {
      model: 'recon',
      call: (code) => recon.statusLabel(code),
      key: (code) => `admin_dict.recon_diff_status.${code}`,
    },
    {
      model: 'risk',
      call: (code) => risk.statusLabel(code),
      key: (code) => `admin_dict.risk_rule_status.${code}`,
    },
    {
      model: 'settle-bills',
      call: (code) => settleBills.billStatusLabel(code),
      key: (code) => `admin_dict.settle_bill.status.${code}`,
    },
    {
      model: 'unions',
      call: (code) => unions.pidStatusLabel(code),
      key: (code) => `admin_dict.union_pids.status.${code}`,
    },
    {
      model: 'withdrawals',
      call: (code) => withdrawals.statusLabel(code),
      key: (code) => `admin_dict.withdrawal_status.${code}`,
    },
    {
      model: 'users/tabs',
      call: (code) => usersTabs.dictLabel('claim_status', code),
      key: (code) => `admin_dict.claim_status.${code}`,
    },
  ];

  const counts: Record<string, number> = {};
  for (const { model, call, key } of cases) {
    const code = `F1_08CZC_FAKE_${model.toUpperCase().replace(/[-/]/g, '_')}`;
    call(code);
    call(code);
    const warnings = warn.mock.calls.map((args) => args.map((arg) => String(arg)).join(' '));
    counts[model] = warnings.filter((message) => message.includes(key(code))).length;
  }

  expect(counts).toEqual({
    adjustments: 1,
    'app-versions': 1,
    exports: 1,
    'fund-ledger': 1,
    ledger: 1,
    messages: 1,
    orders: 1,
    'pay-orders': 1,
    recon: 1,
    risk: 1,
    'settle-bills': 1,
    unions: 1,
    withdrawals: 1,
    'users/tabs': 1,
  });
});

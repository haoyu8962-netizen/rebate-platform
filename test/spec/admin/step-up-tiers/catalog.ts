import { fileURLToPath } from 'node:url';
import { apiRequire } from '../auth/kit.ts';

export type Tier = 'sudo' | 'strict';
export type Entry = { operation_id: string; tier: Tier; permissions: string[]; when?: string[] };
export type Permission = { key: string; step_up_tier: Tier | null; operations: unknown[] };
type Operation = { operationId: string; 'x-step-up'?: Tier };
export const ROOT = new URL('../../../../', import.meta.url);
const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];
const CAP_KEYS = [
  'withdraw.auto_payout.max_amount_fen',
  'withdraw.auto_payout.platform_daily_max_fen',
  'withdraw.auto_payout.payee_daily_max_count',
  'withdraw.auto_payout.payee_monthly_max_count',
  'withdraw.auto_payout.user_daily_max_count',
  'withdraw.auto_payout.user_monthly_max_count',
  'payout.single_cap_fen',
  'payout.daily_cap_fen',
  'payout.wechat.single_cap_fen',
  'payout.wechat.daily_cap_fen',
];
export const rules: Record<string, { tier: Tier; permissions: string[]; when?: string[] }> = {
  adminRevealUserField: { tier: 'sudo', permissions: ['pii.reveal_phone'] },
  adminResetUserUnionBinding: { tier: 'sudo', permissions: ['union.binding_reset'] },
  adminStartUnionReauthorization: { tier: 'sudo', permissions: ['union.account_auth'] },
  adminPutUnionCredential: { tier: 'sudo', permissions: ['union.account_auth'] },
  adminCreateUnionPid: { tier: 'sudo', permissions: ['union.pid'] },
  adminUpdateUnionPid: { tier: 'sudo', permissions: ['union.pid'] },
  adminActivateUnionPid: { tier: 'sudo', permissions: ['union.pid'] },
  adminRetireUnionPid: { tier: 'sudo', permissions: ['union.pid'] },
  adminBatchApproveWithdrawals: { tier: 'sudo', permissions: ['withdraw.review'] },
  adminRejectWithdrawal: { tier: 'sudo', permissions: ['withdraw.review'] },
  adminCreateExport: { tier: 'sudo', permissions: ['pii.reveal_phone', 'tax.export_full'] },
  adminRetryExport: { tier: 'sudo', permissions: ['pii.reveal_phone', 'tax.export_full'] },
  adminUpdateUserRiskState: { tier: 'sudo', permissions: ['risk.freeze'] },
  adminResolveAppeal: { tier: 'sudo', permissions: ['risk.freeze'] },
  closeAdminReconDiff: { tier: 'sudo', permissions: ['fund.recon'] },
  adminSaveAdminPermissions: { tier: 'strict', permissions: [] },
  adminCreateAdjustment: { tier: 'strict', permissions: ['fund.adjust'] },
  adminApproveAdjustment: { tier: 'strict', permissions: ['fund.adjust'] },
  adminApproveBadDebtWriteoff: { tier: 'strict', permissions: ['fund.writeoff'] },
  adminCreatePayoutBatch: { tier: 'strict', permissions: ['payout.execute'] },
  adminUpdateKillSwitch: {
    tier: 'strict',
    permissions: ['switch.all'],
    when: ['withdraw.auto_payout.enabled'],
  },
  adminBatchUpdateConfigItems: { tier: 'strict', permissions: ['config.business'], when: CAP_KEYS },
  adminUpdateConfigItem: { tier: 'strict', permissions: ['config.business'], when: CAP_KEYS },
  adminRollbackConfigItem: { tier: 'strict', permissions: ['config.business'], when: CAP_KEYS },
  adminChangeMyVerifyPhone: { tier: 'strict', permissions: [] },
  adminResetAdminTotp: { tier: 'strict', permissions: [] },
  adminRegenerateAdminInitialPassword: { tier: 'strict', permissions: [] },
  adminDisableMyTwoFactor: { tier: 'strict', permissions: [] },
  adminDisableAdminTwoFactor: { tier: 'strict', permissions: [] },
};
export const conditionalRequests = [
  'adminCreateExport',
  'adminRetryExport',
  'adminUpdateUserRiskState',
  'adminResolveAppeal',
  'closeAdminReconDiff',
];

export async function contractOperations() {
  const parser = apiRequire('@readme/openapi-parser') as {
    parse(file: string): Promise<{ paths: Record<string, Partial<Record<string, Operation>>> }>;
  };
  const contract = await parser.parse(fileURLToPath(new URL('contracts/openapi.yaml', ROOT)));
  return Object.entries(contract.paths)
    .filter(([path]) => path.startsWith('/admin/v1/'))
    .flatMap(([path, item]) =>
      METHODS.flatMap((method) => {
        const operation = item[method];
        if (operation === undefined) return [];
        return [
          {
            route: `${method.toUpperCase()} ${path.replace(/\{([^}]+)\}/g, ':$1')}`,
            id: operation.operationId,
            tier: operation['x-step-up'],
          },
        ];
      }),
    );
}

export function expectedDisplayTier(key: string): Tier | null {
  const tiers = Object.values(rules)
    .filter((rule) => rule.permissions.includes(key))
    .map((rule) => rule.tier);
  if (tiers.includes('strict')) return 'strict';
  return tiers.includes('sudo') ? 'sudo' : null;
}

import { expect, it } from 'vitest';
import {
  deriveAudit,
  permissionMatch,
  targetIdMatch,
  targetTypeMatch,
  type AuditCondition,
} from '../../../../apps/api/src/modules/admin/domain/audit-log-view.ts';

const CONFIG = new Map<string, string>();
const ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c01';
const SHA256 = 'a7'.repeat(32);

function matches(
  plans: readonly AuditCondition[],
  row: { action: string; target: string | null; after: unknown },
): boolean {
  return plans.some((plan) => {
    if (!plan.actions.includes(row.action)) return false;
    switch (plan.kind) {
      case 'actions':
        return true;
      case 'targetEquals':
        return row.target === plan.target;
      case 'targetIn':
        return row.target !== null && plan.targets.includes(row.target);
      case 'target': {
        const prefix = plan.prefix ?? '';
        if (row.target === null || !row.target.startsWith(prefix)) return false;
        const length = Array.from(row.target).length;
        return length > prefix.length && length <= prefix.length + 128;
      }
      case 'afterField': {
        const after = row.after as Record<string, unknown> | null;
        if (typeof after !== 'object' || after === null || Array.isArray(after)) return false;
        // Match the JSON value by type as well as value.
        return plan.values.some((value) => value === after[plan.field]);
      }
    }
  });
}

const FIXED = [
  ['union_account_credential', ID, 'union_account', ID, 'union.account_auth'],
  ['union_account_reauthorize_start', ID, 'union_account', ID, 'union.account_auth'],
  ['union_account_reauthorize', ID, 'union_account', ID, 'union.account_auth'],
  ['union_alert_phone_add', ID, 'union_alert_phone', ID, 'union.account_auth'],
  ['union_alert_phone_remove', ID, 'union_alert_phone', ID, 'union.account_auth'],
  ['union_pid_create', `union_pids:${ID}`, 'union_pid', ID, 'union.pid'],
  ['union_pid_update', `union_pids:${ID}`, 'union_pid', ID, 'union.pid'],
  ['union_pid_activate', `union_pids:${ID}`, 'union_pid', ID, 'union.pid'],
  ['union_pid_retire', `union_pids:${ID}`, 'union_pid', ID, 'union.pid'],
  ['commission.rule.validate', ID, 'commission_rule_version', ID, 'config.business'],
  ['commission.rule.draft_delete', ID, 'commission_rule_version', ID, 'config.business'],
  ['agreement_publish', 'privacy:3', 'agreement', 'privacy:3', 'content.agreement'],
  ['app_version_save', 'ios/appstore', 'app_version', 'ios/appstore', 'content.app_version'],
  ['article_create', ID, 'article', ID, 'content.article'],
  ['article_draft_save', ID, 'article', ID, 'content.article'],
  ['article_publish', ID, 'article', ID, 'content.article'],
  ['article_offline', ID, 'article', ID, 'content.article'],
  ['dict_items_denied', 'dict_items', 'dict_item', 'dict_items', 'content.fund_terms'],
  ['page_version_create', 'home', 'page', 'home', 'content.page'],
  ['page_publish', 'home', 'page', 'home', 'content.page'],
  ['page_publish_schedule', 'home', 'page', 'home', 'content.page'],
  ['page_gray_update', 'home', 'page', 'home', 'content.page'],
  ['page_rollback', 'home', 'page', 'home', 'content.page'],
  ['page_schedule_cancel', 'home', 'page', 'home', 'content.page'],
  ['page_popup_asset_upload', SHA256, 'popup_asset', SHA256, 'content.page'],
  ['version_create', 'platform_icons:jd', 'platform_icon', 'jd', 'content.platform_icon'],
  ['version_source', 'platform_icons:jd', 'platform_icon', 'jd', 'content.platform_icon'],
  ['publish', 'platform_icons:jd', 'platform_icon', 'jd', 'content.platform_icon'],
  ['rollback', 'platform_icons:jd', 'platform_icon', 'jd', 'content.platform_icon'],
  ['restore_builtin', 'platform_icons:jd', 'platform_icon', 'jd', 'content.platform_icon'],
  ['product_pool_create', 'product_pool:audit', 'product_pool', 'audit', 'content.pool'],
  ['product_pool_update', 'product_pool:audit', 'product_pool', 'audit', 'content.pool'],
  ['pool_item_add', 'pool_item:audit:tb:A', 'pool_item', 'audit:tb:A', 'content.pool'],
  ['pool_item_update', 'pool_item:audit:tb:A', 'pool_item', 'audit:tb:A', 'content.pool'],
  ['pool_item_remove', 'pool_item:audit:tb:A', 'pool_item', 'audit:tb:A', 'content.pool'],
  ['notify_channel_switch', 'WD_FAILED', 'notify_template', 'WD_FAILED', 'notify.channels'],
  [
    'notify_sms_test',
    'WD_FAILED:default',
    'notify_template',
    'WD_FAILED:default',
    'notify.channels',
  ],
  [
    'notify_sms_discard',
    'WD_FAILED:default',
    'notify_template',
    'WD_FAILED:default',
    'notify.channels',
  ],
  ['risk_rule_enable', 'R003', 'risk_rule', 'R003', 'config.risk'],
  ['risk_rule_disable', 'R003', 'risk_rule', 'R003', 'config.risk'],
] as const;

it.each(FIXED)(
  '[AC-B1-34w-VALUES#1] %s 推出三栏并命中三项筛选',
  (action, target, targetType, targetId, permission) => {
    const row = { action, target, after: null };
    expect(deriveAudit(row, CONFIG)).toEqual({ targetType, targetId, permission });
    expect(matches(targetTypeMatch(targetType), row)).toBe(true);
    expect(matches(targetIdMatch(targetId), row)).toBe(true);
    expect(matches(permissionMatch(permission, CONFIG), row)).toBe(true);
  },
);

const CONDITIONAL = [
  ['notify_sms_register', 'WD_FAILED:default', 'notify_template', 'notify.channels'],
  ['notify_sms_enable', 'WD_FAILED:default', 'notify_template', 'notify.channels'],
  ['dict_items_save', 'dict_items', 'dict_item', null],
  ['dict_items_rollback', 'dict_items', 'dict_item', null],
] as const;

it.each(CONDITIONAL)(
  '[AC-B1-34w-VALUES#2] %s 只按 JSON 布尔值推导及筛选权限点',
  (action, target, targetType, whenFalse) => {
    const cases = [
      { after: { fund_terms: true }, permission: 'content.fund_terms' },
      { after: { fund_terms: false }, permission: whenFalse },
      { after: null, permission: null },
      { after: {}, permission: null },
      { after: { fund_terms: 'true' }, permission: null },
      { after: { fund_terms: 1 }, permission: null },
      { after: { fund_terms: null }, permission: null },
    ];

    for (const { after, permission } of cases) {
      const row = { action, target, after };
      const label = JSON.stringify(after);
      expect(deriveAudit(row, CONFIG), label).toEqual({ targetType, targetId: target, permission });
      expect(matches(targetTypeMatch(targetType), row), label).toBe(true);
      expect(matches(targetIdMatch(target), row), label).toBe(true);
      for (const point of ['content.fund_terms', 'notify.channels']) {
        expect(matches(permissionMatch(point, CONFIG), row), `${point} after=${label}`).toBe(
          permission === point,
        );
      }
    }
  },
);

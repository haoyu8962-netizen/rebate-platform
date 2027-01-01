import { expect, it } from 'vitest';
import {
  AUDIT_NOT_REGISTERED,
  AUDIT_PENDING_REGISTRATION,
  REGISTERED_AUDIT_ACTIONS,
  deriveAudit,
  permissionMatch,
  systemActorName,
  targetIdMatch,
  targetTypeMatch,
  type AuditCondition,
} from './audit-log-view.ts';

const USER = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c01';
const CONFIG = new Map([
  ['external_page.union_host_block', 'config.risk'],
  ['growth.example', 'config.business'],
  ['broken.example', 'not.a.point'],
]);

/** Evaluates a plan the way the SQL side does, to check derivation and filters agree. */
function matches(
  plans: readonly AuditCondition[],
  row: { action: string; target: string | null; after: unknown; systemActor?: string | null },
): boolean {
  return plans.some((plan) => {
    if (!plan.actions.includes(row.action)) return false;
    // `l.system_actor is null` (audit-log-store.ts).
    if (plan.accountRowsOnly === true && row.systemActor != null) return false;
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
        const value = after[plan.field];
        // jsonb_typeof(field) is the value's type and its ->> text is listed (audit-log-store.ts).
        return (
          (typeof value === 'string' || typeof value === 'boolean') && plan.values.includes(value)
        );
      }
    }
  });
}

const ROWS = [
  { action: 'admin.login', target: `admin_users:${USER}`, after: null },
  { action: 'admin.login', target: 'admin_users:', after: null },
  { action: 'admin.login', target: USER, after: null },
  { action: 'user_risk_state_change', target: USER, after: { action: 'ban' } },
  { action: 'user_risk_state_change', target: USER, after: { action: 'unfreeze' } },
  { action: 'user_risk_state_change', target: USER, after: { action: ['ban'] } },
  { action: 'user_risk_state_change', target: USER, after: ['ban'] },
  { action: 'user_risk_state_change', target: 'x'.repeat(129), after: { action: 'ban' } },
  { action: 'user_pii_reveal', target: USER, after: { field: 'phone' } },
  { action: 'config_item_change', target: 'external_page.union_host_block', after: null },
  { action: 'config_item_rollback', target: 'growth.example', after: null },
  { action: 'config_item_change', target: 'broken.example', after: null },
  { action: 'config_item_change', target: 'external_page.unregistered', after: null },
  { action: 'kill_switch_change', target: 'withdraw.enabled', after: null },
  { action: 'export_unmasked', target: `export_tasks:${USER}`, after: { resource: 'users' } },
  { action: 'export_unmasked', target: `export_tasks:${USER}`, after: { resource: 'orders' } },
  { action: 'export_create', target: `export_tasks:${USER}`, after: null },
  { action: 'claim_item_reject', target: `claim_items:${USER}`, after: null },
  { action: 'union.account.register', target: `union_accounts:${USER}`, after: null },
  { action: 'union_binding_enable', target: USER, after: null },
  { action: 'legacy.no_object', target: null, after: 7 },
  { action: 'legacy.no_object', target: `admin_users:${USER}`, after: null },
];

it('[AC-B1-34a] derives target and permission from the action table; the rest is null', () => {
  const derive = (index: number) => deriveAudit(ROWS[index]!, CONFIG);
  expect(derive(0)).toEqual({ targetType: 'admin_user', targetId: USER, permission: null });
  expect(derive(1)).toEqual({ targetType: null, targetId: null, permission: null });
  expect(derive(2)).toEqual({ targetType: null, targetId: null, permission: null });
  expect(derive(3)).toEqual({ targetType: 'user', targetId: USER, permission: 'risk.ban' });
  expect(derive(4).permission).toBe('risk.freeze');
  expect(derive(5).permission).toBeNull();
  expect(derive(6).permission).toBeNull();
  expect(derive(7)).toEqual({ targetType: null, targetId: null, permission: 'risk.ban' });
  expect(derive(8).permission).toBe('pii.reveal_phone');
  expect(derive(9)).toMatchObject({ targetType: 'config_item', permission: 'config.risk' });
  expect(derive(10).permission).toBe('config.business');
  expect(derive(11).permission).toBeNull();
  expect(derive(12).permission).toBeNull();
  expect(derive(13)).toMatchObject({ targetType: 'switch', permission: null });
  expect(derive(14)).toMatchObject({ targetType: 'export_task', permission: 'pii.reveal_phone' });
  expect(derive(15).permission).toBeNull();
  expect(derive(16).permission).toBe('export');
  expect(derive(17)).toMatchObject({ targetType: 'claim_item', permission: 'order.claim' });
  expect(derive(18)).toMatchObject({ targetType: 'union_account', permission: null });
  expect(derive(19)).toMatchObject({ targetType: 'user', permission: 'union.binding_disable' });
  expect(derive(20)).toEqual({ targetType: null, targetId: null, permission: null });
  expect(derive(21)).toEqual({ targetType: null, targetId: null, permission: null });
});

it('[AC-B1-34a] every filter plan matches exactly the rows whose derived value equals it', () => {
  const derived = ROWS.map((row) => deriveAudit(row, CONFIG));
  const values = (pick: (d: (typeof derived)[number]) => string | null) => [
    ...new Set(derived.map(pick).filter((v): v is string => v !== null)),
  ];
  const check = (
    plansOf: (value: string) => AuditCondition[],
    pick: (d: (typeof derived)[number]) => string | null,
    extra: string[],
  ) => {
    for (const value of [...values(pick), ...extra]) {
      const plans = plansOf(value);
      ROWS.forEach((row, index) => {
        expect([value, index, matches(plans, row)]).toEqual([
          value,
          index,
          pick(derived[index]!) === value,
        ]);
      });
    }
  };
  check(targetTypeMatch, (d) => d.targetType, ['use', 'User', 'nothing']);
  check(targetIdMatch, (d) => d.targetId, ['null', USER.slice(0, -1), 'x'.repeat(129)]);
  check(
    (p) => permissionMatch(p, CONFIG),
    (d) => d.permission,
    ['switch.all', 'switch.payout', 'config.general', 'audit.view_all'],
  );
  expect(permissionMatch('invented.permission', CONFIG)).toEqual([]);
  expect(permissionMatch('not.a.point', CONFIG)).toEqual([]);
});

it('[AC-B1-34p] order_auto_hold derives the order and no point; order_hold derives order.hold', () => {
  const record = { action: 'order_auto_hold', target: `orders:${USER}`, after: null };
  expect(deriveAudit(record, CONFIG)).toEqual({
    targetType: 'order',
    targetId: USER,
    permission: null,
  });
  expect(matches(targetTypeMatch('order'), record)).toBe(true);
  expect(matches(targetIdMatch(USER), record)).toBe(true);
  // B1-34v registers the manual hold (orders module): same object, its own point.
  expect(deriveAudit({ ...record, action: 'order_hold' }, CONFIG)).toEqual({
    targetType: 'order',
    targetId: USER,
    permission: 'order.hold',
  });
});

it('[AC-B1-34p] the enum names a system identity; anything else has no name', () => {
  expect(systemActorName('system:risk')).toBe('系统（风控）');
  expect(systemActorName('system:new_engine')).toBeNull();
  expect(systemActorName('toString')).toBeNull();
});

/**
 * B1-34v: every action this task registers, as its writer stores it. Each row: the stored target
 * (`prefix` + id, null prefix = the bare id), the `after` the point reads (when it reads one), and
 * the derived target_type / permission. Comment: write site → guard (paths under modules/).
 */
type Registered = {
  readonly action: string;
  readonly prefix: string | null;
  readonly targetType: string;
  readonly permission: string | null;
  readonly after?: Record<string, unknown>;
};
const FUNDS: readonly Registered[] = [
  // ledger/application/admin-recon-diff-close.ts:231 → ledger/http/admin/recon-diff-close.controller.ts:85 (:37)
  { action: 'recon_diff_close', prefix: null, targetType: 'recon_diff', permission: 'fund.recon' },
  // ledger/application/admin-recon-diff-balance-recalc-use-case.ts:242 (target admin-recon-diff-balance-recalc.ts:192)
  // → ledger/http/admin/recon-diff-balance-recalc.controller.ts:60 (:29)
  {
    action: 'recon_diff_balance_recalc',
    prefix: null,
    targetType: 'recon_diff',
    permission: 'fund.recon',
  },
  // ledger/application/admin-recon-diff-write-off.ts:284 → ledger/http/admin/recon-diff-write-off.controller.ts:65 (:28)
  {
    action: 'recon_diff_write_off',
    prefix: null,
    targetType: 'recon_diff',
    permission: 'payout.execute',
  },
  // ledger/application/bad-debt-writeoff.ts:599 → ledger/http/admin/bad-debt-writeoffs.controller.ts:134 (:48)
  {
    action: 'bad_debt_writeoff_approve',
    prefix: null,
    targetType: 'bad_debt_writeoff',
    permission: 'fund.writeoff',
  },
  // settlement/application/admin-recon-restore.ts:445 and platform-restore.ts:306 (auditAction from
  // admin-recon-restore.ts:344) → settlement/http/admin/recon-restore.controller.ts:67 (:29)
  {
    action: 'recon_diff_restore',
    prefix: null,
    targetType: 'recon_diff',
    permission: 'order.restore',
  },
  // settlement/application/blacklist-clawback.ts:333 → settlement/http/admin/blacklist-clawback.controller.ts:71 (:31)
  {
    action: 'recon_diff_blacklist_clawback',
    prefix: null,
    targetType: 'recon_diff',
    permission: 'order.blacklist_clawback',
  },
  // settlement/application/admin-settle-commands.ts:353 / :537 → settlement/http/admin/settle-commands.controller.ts:136 (:37)
  {
    action: 'settle_bill_confirm',
    prefix: null,
    targetType: 'settle_bill',
    permission: 'settle.bill',
  },
  {
    action: 'settle_supplement_create',
    prefix: null,
    targetType: 'settle_bill',
    permission: 'settle.bill',
  },
  // settlement/application/admin-settle-commands.ts:404 / :434 / :461 → settle-commands.controller.ts:136 (:37)
  {
    action: 'settle_batch_cancel_schedule',
    prefix: null,
    targetType: 'settle_batch',
    permission: 'settle.bill',
  },
  {
    action: 'settle_batch_reject',
    prefix: null,
    targetType: 'settle_batch',
    permission: 'settle.bill',
  },
  {
    action: 'settle_batch_resume',
    prefix: null,
    targetType: 'settle_batch',
    permission: 'settle.bill',
  },
  // settlement/application/admin-union-receipts.ts:315 / :397 → settlement/http/admin/union-receipts.controller.ts:152 (:49)
  {
    action: 'union_receipt_create',
    prefix: null,
    targetType: 'union_receipt',
    permission: 'fund.cash_entry',
  },
  {
    action: 'union_receipt_reverse',
    prefix: null,
    targetType: 'union_receipt',
    permission: 'fund.cash_entry',
  },
  // settlement/rights/rights-command.ts:853 → system:settlement (:130), no guard
  {
    action: 'order_rights_success_after_closed',
    prefix: 'order_rights:',
    targetType: 'order_right',
    permission: null,
  },
  // settlement/rebate/application/rebate.ts:1128 → apps/api/scripts/jd-remaining-zero-reevaluate.ts (operations command)
  {
    action: 'order_remaining_zero_void',
    prefix: 'orders:',
    targetType: 'order',
    permission: null,
  },
  // payout/application/withdraw-holds.ts:61 → workers ledger/application/daily-check-execute.ts:429,
  // ledger/application/credit-postcheck.ts:280, payout/jobs/recon-job.ts:485 (no guard)
  { action: 'withdraw_hold.add', prefix: null, targetType: 'withdraw_hold', permission: null },
  // payout/application/withdraw-holds.ts:113 → releaseWithdrawHoldsBySource (app.module.ts:5423) from
  // ledger/application/admin-recon-diff-close.ts:223 (fund.recon) and admin-recon-diff-write-off.ts:276
  // (payout.execute): two points
  { action: 'withdraw_hold.release', prefix: null, targetType: 'withdraw_hold', permission: null },
  // payment/application/pay-resolve.ts:180 → payment/http/admin/pay-orders.controller.ts:130 (:51)
  {
    action: 'pay_order_resolve',
    prefix: 'pay_order:',
    targetType: 'pay_order',
    permission: 'pay.resolve',
  },
  // payment/application/pay-refunds.ts:296 → payment/http/admin/pay-refunds.controller.ts:146 (:60)
  {
    action: 'pay_refund_create',
    prefix: 'pay_refund:',
    targetType: 'pay_refund',
    permission: 'pay.refund',
  },
  // orders/application/admin-hold.ts:176 (:78–79) → orders/http/admin/order-actions.controller.ts:145
  { action: 'order_hold', prefix: 'orders:', targetType: 'order', permission: 'order.hold' },
  { action: 'order_unhold', prefix: 'orders:', targetType: 'order', permission: 'order.hold' },
  // orders/application/admin-assign.ts:216 / :242 → orders/http/admin/order-assign.http.ts:68
  { action: 'order_assign', prefix: 'orders:', targetType: 'order', permission: 'order.assign' },
  // orders/application/rights-imports.ts:191 → orders/http/admin/rights-imports.http.ts:90 (order.claim);
  // a channel import must also pass :95 (risk.blocklist): both guards, so like export_unmasked the
  // later point (D10-4329)
  {
    action: 'rights_import_create',
    prefix: 'rights_imports:',
    targetType: 'rights_import',
    permission: 'order.claim',
    after: { kind: 'rights' },
  },
  {
    action: 'rights_import_create',
    prefix: 'rights_imports:',
    targetType: 'rights_import',
    permission: 'order.claim',
    after: { kind: 'punish' },
  },
  {
    action: 'rights_import_create',
    prefix: 'rights_imports:',
    targetType: 'rights_import',
    permission: 'risk.blocklist',
    after: { kind: 'channel' },
  },
];
const AUTH: readonly Registered[] = [
  // admin/infra/admin-account-writes.ts:261 / :288 / :323 / :353 / :400 / :453 (target :110)
  // → admin/http/admin/admins.controller.ts:196 / :211 / :225 / :241 / :267 / :280, super only
  // (admin/application/admin-check.ts:151)
  ...[
    'admin_account_create',
    'admin_initial_password_regenerate',
    'admin_account_disable',
    'admin_account_enable',
    'admin_display_name_update',
    'admin_permissions_save',
  ].map((action) => ({
    action,
    prefix: 'admin_users:',
    targetType: 'admin_user',
    permission: null,
  })),
  // admin/infra/admin-account-writes.ts:380 → admins.controller.ts:251 (super only);
  // admin/application/operator-totp-reset.ts:200 → system:ops_command (:102)
  {
    action: 'admin_totp_reset',
    prefix: 'admin_users:',
    targetType: 'admin_user',
    permission: null,
  },
  { action: 'admin_totp_reset', prefix: 'admins:', targetType: 'admin_user', permission: null },
  // admin/infra/admin-verify-phone-writes.ts:172 (code send) → only the super admin's send to
  // another account writes it (admin/application/admin-verify-phone.ts:220 bySuper;
  // verify-phone.controller.ts:199, super only); an account's own send (:166) writes no row.
  // admin-verify-phone-writes.ts:140 (change) → verify-phone.controller.ts :178 (own account, no
  // point) and :213 (super only)
  {
    action: 'admin_verify_phone_code_send',
    prefix: 'admin_users:',
    targetType: 'admin_user',
    permission: null,
  },
  {
    action: 'admin_verify_phone_change',
    prefix: 'admin_users:',
    targetType: 'admin_user',
    permission: null,
  },
  // identity/application/bind-phone.ts:355 → system:self_service (app.module.ts:1490), no guard
  { action: 'user_phone_change', prefix: 'users:', targetType: 'user', permission: null },
  // identity/application/admin-profile-edit.ts:412 → identity/http/admin/user-profile.controller.ts:91 (:53)
  {
    action: 'user_profile_edit',
    prefix: null,
    targetType: 'user',
    permission: 'user.phone_change',
  },
  // identity/application/admin-reverified-device.ts:198 → identity/http/admin/user-reverified-devices.controller.ts:89 (:51)
  {
    action: 'user_reverified_device_add',
    prefix: null,
    targetType: 'user',
    permission: 'user.phone_change',
  },
  // identity/application/admin-realname-correction.ts:524 / :575 → identity/http/admin/user-realname.controller.ts:75 (:45)
  {
    action: 'user_realname_correct',
    prefix: null,
    targetType: 'user',
    permission: 'user.realname_fix',
  },
  // identity/application/admin-data-copies.ts:192 (targets :264 / :374; a refusal :234 users:)
  // → identity/http/admin/user-data-exports.controller.ts:217 (:63)
  {
    action: 'user_data_copy_request',
    prefix: 'personal_data_copies:',
    targetType: 'personal_data_copy',
    permission: 'user.data_export',
  },
  {
    action: 'user_data_copy_request',
    prefix: 'users:',
    targetType: 'user',
    permission: 'user.data_export',
  },
  // identity/application/admin-data-copy-download.ts:220 → user-data-exports.controller.ts:184 (:63,
  // user.data_export), then registrants.canDownload at admin-data-copy-download.ts:267
  // (pii.reveal_phone, 10403): both, so like export_unmasked the later point (D10-4329)
  {
    action: 'user_data_copy_download',
    prefix: 'personal_data_copies:',
    targetType: 'personal_data_copy',
    permission: 'pii.reveal_phone',
  },
  // identity/application/data-copy-worker.ts:461 / :467 / :557 (via :255) → the copy worker, no guard
  {
    action: 'user_data_copy_generate',
    prefix: 'personal_data_copies:',
    targetType: 'personal_data_copy',
    permission: null,
  },
  // identity/application/admin-data-copy-download.ts:202 (the download's first delivery:
  // user-data-exports.controller.ts:184 user.data_export, then registrants.canDownload :267
  // pii.reveal_phone) and data-copy-worker.ts:471 / :565 (the worker): not one point
  {
    action: 'user_data_copy_deliver',
    prefix: 'personal_data_copies:',
    targetType: 'personal_data_copy',
    permission: null,
  },
  // identity/application/admin-data-copies.ts:290 (user.data_export) and identity/infra/personal-data-copies.ts:140
  // (from admin/infra/admin-account-writes.ts:315, super only): not one point
  {
    action: 'user_data_copy_fail',
    prefix: 'personal_data_copies:',
    targetType: 'personal_data_copy',
    permission: null,
  },
];

it('[AC-B1-34v] each newly registered action derives its object and point, and filters agree', () => {
  for (const row of [...FUNDS, ...AUTH]) {
    const record = { action: row.action, target: `${row.prefix ?? ''}${USER}`, after: row.after };
    const label = `${row.action} ${record.target}`;
    expect(deriveAudit(record, CONFIG), label).toEqual({
      targetType: row.targetType,
      targetId: USER,
      permission: row.permission,
    });
    expect(matches(targetTypeMatch(row.targetType), record), label).toBe(true);
    expect(matches(targetTypeMatch('appeal'), record), label).toBe(false);
    expect(matches(targetIdMatch(USER), record), label).toBe(true);
    if (row.permission !== null) {
      expect(matches(permissionMatch(row.permission, CONFIG), record), label).toBe(true);
    }
    // Another object's prefix derives no object; a bare-id action takes the whole string as its id.
    const foreign = { ...record, target: `appeals:${USER}` };
    expect(deriveAudit(foreign, CONFIG), label).toMatchObject(
      row.prefix === null
        ? { targetType: row.targetType, targetId: foreign.target }
        : { targetType: null, targetId: null },
    );
  }
  const actions = new Set([...FUNDS, ...AUTH].map((row) => row.action));
  expect(actions.size).toBe(41);
  for (const action of actions) expect(REGISTERED_AUDIT_ACTIONS.has(action), action).toBe(true);
});

it('[AC-B1-34v] a filter on one object or point misses the other forms of the same action', () => {
  const copy = {
    action: 'user_data_copy_request',
    target: `personal_data_copies:${USER}`,
    after: null,
  };
  const refused = { action: 'user_data_copy_request', target: `users:${USER}`, after: null };
  expect(matches(targetTypeMatch('personal_data_copy'), refused)).toBe(false);
  expect(matches(targetTypeMatch('user'), copy)).toBe(false);
  const rightsImport = (after: unknown) => ({
    action: 'rights_import_create',
    target: `rights_imports:${USER}`,
    after,
  });
  expect(matches(permissionMatch('risk.blocklist', CONFIG), rightsImport({ kind: 'rights' }))).toBe(
    false,
  );
  expect(matches(permissionMatch('order.claim', CONFIG), rightsImport({ kind: 'channel' }))).toBe(
    false,
  );
  for (const after of [null, {}, { kind: 'other' }, { kind: ['channel'] }]) {
    const record = rightsImport(after);
    const label = JSON.stringify(after);
    expect(deriveAudit(record, CONFIG).permission, label).toBeNull();
    expect(matches(permissionMatch('order.claim', CONFIG), record), label).toBe(false);
    expect(matches(permissionMatch('risk.blocklist', CONFIG), record), label).toBe(false);
  }
});

it('[AC-B1-34v] the exception lists name each action once, outside RULES, with a reason', () => {
  const listed = [...AUDIT_NOT_REGISTERED, ...AUDIT_PENDING_REGISTRATION];
  const names = listed.map((entry) => entry.action);
  expect(new Set(names).size).toBe(names.length);
  for (const entry of listed) {
    expect(REGISTERED_AUDIT_ACTIONS.has(entry.action), entry.action).toBe(false);
    expect(entry.reason.trim(), entry.action).not.toBe('');
    expect(deriveAudit({ action: entry.action, target: USER, after: null }, CONFIG)).toEqual({
      targetType: null,
      targetId: null,
      permission: null,
    });
  }
  // B1-34w registered every pending action and both risk rule actions: both lists are empty.
  expect(AUDIT_PENDING_REGISTRATION).toEqual([]);
  expect(AUDIT_NOT_REGISTERED).toEqual([]);
});

/**
 * B1-34w: the rest of the written actions. Row shape as FUNDS / AUTH; `id` overrides the id where
 * the writer stores a shaped one. Comment: write site (action / target) → route → guard, paths
 * under modules/. Every row is written by an account (no system identity, worker or command).
 */
type Rest = Registered & { readonly id?: string };
const SHA256 = 'a7'.repeat(32);
const REST: readonly Rest[] = [
  // union/application/admin-accounts.ts:477 (:146 / :481) → union/http/admin/union-accounts.controller.ts:94
  // → :105 (:46)
  {
    action: 'union_account_credential',
    prefix: null,
    targetType: 'union_account',
    permission: 'union.account_auth',
  },
  // union/auth-expiry/reauth.ts:439 (:442 / :443), renamed by union/application/admin-accounts.ts:134
  // (:122) → union-accounts.controller.ts:68 → :105
  {
    action: 'union_account_reauthorize_start',
    prefix: null,
    targetType: 'union_account',
    permission: 'union.account_auth',
  },
  // union/auth-expiry/reauth.ts:332 (:335 / :336; finish, called only by callback :527), renamed
  // (admin-accounts.ts:123) → union-accounts.controller.ts:86 (readOnly, still the point) → :105
  {
    action: 'union_account_reauthorize',
    prefix: null,
    targetType: 'union_account',
    permission: 'union.account_auth',
  },
  // union/application/admin-alert-phones.ts:169 / :206 (target :173 / :210, the phone id)
  // → union/http/admin/union-alert-phones.controller.ts:67 / :74 → :88 (:44)
  {
    action: 'union_alert_phone_add',
    prefix: null,
    targetType: 'union_alert_phone',
    permission: 'union.account_auth',
  },
  {
    action: 'union_alert_phone_remove',
    prefix: null,
    targetType: 'union_alert_phone',
    permission: 'union.account_auth',
  },
  // union/application/admin-pids.ts:311 / :384 / :551 / :596 (target auditTarget :215)
  // → union/http/admin/union-pids.controller.ts:75 / :79 / :83 / :89 → :97 (:52)
  ...['union_pid_create', 'union_pid_update', 'union_pid_activate', 'union_pid_retire'].map(
    (action) => ({
      action,
      prefix: 'union_pids:',
      targetType: 'union_pid',
      permission: 'union.pid',
    }),
  ),
  // commission/application/rule-publication.ts:674 (:677 / :678) / :928 (:931 / :932)
  // → commission/http/admin/commission-rules.controller.ts:305 / :373 → :391 (WRITE :48)
  {
    action: 'commission.rule.validate',
    prefix: null,
    targetType: 'commission_rule_version',
    permission: 'config.business',
  },
  {
    action: 'commission.rule.draft_delete',
    prefix: null,
    targetType: 'commission_rule_version',
    permission: 'config.business',
  },
  // content/application/agreement-admin.ts:407 (:410 / :411 `<type>:<version>`)
  // → content/http/admin/agreements.controller.ts:86 → :98 (:51)
  {
    action: 'agreement_publish',
    prefix: null,
    targetType: 'agreement',
    permission: 'content.agreement',
    id: 'privacy:3',
  },
  // content/application/app-version-admin.ts:382 (:385 / :386 `<platform>/<channel>`)
  // → content/http/admin/app-versions.controller.ts:96 → :117 (:49)
  {
    action: 'app_version_save',
    prefix: null,
    targetType: 'app_version',
    permission: 'content.app_version',
    id: 'ios/appstore',
  },
  // content/application/article-admin.ts:494 / :535 / :573 / :636
  // → content/http/admin/articles.controller.ts:84 / :95 / :106 / :117 → :127 (:51)
  ...['article_create', 'article_draft_save', 'article_publish', 'article_offline'].map(
    (action) => ({ action, prefix: null, targetType: 'article', permission: 'content.article' }),
  ),
  // content/application/dict-item-admin.ts:360 (action :261 / :293, target :364 `dict_items`,
  // after.fund_terms :262 / :295) → content/http/admin/dict-items.controller.ts:98 / :106 → :125
  // (dictPermissionOf, content/domain/dict/index.ts:142: one of three points) → :149
  {
    action: 'dict_items_save',
    prefix: null,
    targetType: 'dict_item',
    permission: 'content.fund_terms',
    id: 'dict_items',
    after: { fund_terms: true },
  },
  {
    action: 'dict_items_rollback',
    prefix: null,
    targetType: 'dict_item',
    permission: 'content.fund_terms',
    id: 'dict_items',
    after: { fund_terms: true },
  },
  {
    action: 'dict_items_save',
    prefix: null,
    targetType: 'dict_item',
    permission: null,
    id: 'dict_items',
    after: { fund_terms: false },
  },
  // content/application/dict-item-admin.ts:310 (:313 / :314) → dict-items.controller.ts:131, only
  // after the guard (:125) refused content.fund_terms with 10403 / 10003 (:45, :129)
  {
    action: 'dict_items_denied',
    prefix: null,
    targetType: 'dict_item',
    permission: 'content.fund_terms',
    id: 'dict_items',
  },
  // content/application/page-config-admin.ts:539 (target :543; actions :357 / :417 / :395 / :439 /
  // :473 / :489) → content/http/admin/pages.controller.ts:104 / :115 (publish and schedule) / :126 /
  // :137 / :148 → :158 (:53)
  ...[
    'page_version_create',
    'page_publish',
    'page_publish_schedule',
    'page_gray_update',
    'page_rollback',
    'page_schedule_cancel',
  ].map((action) => ({
    action,
    prefix: null,
    targetType: 'page',
    permission: 'content.page',
    id: 'home',
  })),
  // content/application/popup-asset-uploader.ts:109 (:112 const :31; :113 sha256)
  // → content/http/admin/popup-assets.controller.ts:52 (:36)
  {
    action: 'page_popup_asset_upload',
    prefix: null,
    targetType: 'popup_asset',
    permission: 'content.page',
    id: SHA256,
  },
  // content/application/image-asset-uploader.ts (upload; target sha256)
  // → content/http/admin/image-assets.controller.ts (content.page for both purposes)
  {
    action: 'image_asset_upload',
    prefix: null,
    targetType: 'image_asset',
    permission: 'content.page',
    id: SHA256,
  },
  // content/application/poster-background-admin.ts (upload / review / disable; target
  // `poster_background:<id>`) → content/http/admin/poster-backgrounds.controller.ts (content.poster)
  ...['poster_background_upload', 'poster_background_review', 'poster_background_disable'].map(
    (action) => ({
      action,
      prefix: 'poster_background:',
      targetType: 'poster_background',
      permission: 'content.poster',
    }),
  ),
  // content/application/platform-icon-writer.ts:406 (create) / :276 (register) / :440
  // (transitionAction :461–:463, from publish :325 and restore :347; target :230)
  // → content/http/admin/platform-icons.controller.ts:112 / :162 / :181 (publish, rollback) / :200
  // (restore_builtin) (:65)
  ...['version_create', 'version_source', 'publish', 'rollback', 'restore_builtin'].map(
    (action) => ({
      action,
      prefix: 'platform_icons:',
      targetType: 'platform_icon',
      permission: 'content.platform_icon',
      id: 'jd',
    }),
  ),
  // catalog/application/pool-admin.ts:354 / :387 → catalog/http/admin/product-pools.controller.ts:94 /
  // :118 → :173 (:57)
  ...['product_pool_create', 'product_pool_update'].map((action) => ({
    action,
    prefix: 'product_pool:',
    targetType: 'product_pool',
    permission: 'content.pool',
    id: 'audit',
  })),
  // catalog/application/pool-admin.ts:593 / :486 / :513 → product-pools.controller.ts:140 / :152 /
  // :163 → :173
  ...['pool_item_add', 'pool_item_update', 'pool_item_remove'].map((action) => ({
    action,
    prefix: 'pool_item:',
    targetType: 'pool_item',
    permission: 'content.pool',
    id: 'audit:tb:A',
  })),
  // notification/admin-channels/service.ts:270 (:273 / :274 `<code>`) / :449 (:462 / :463) / :545
  // (:559 / :560), appended by admin-channels/store.ts:117 → notification/http/admin/
  // notify-channels.controller.ts:107 / :131 (WRITE :65) / :154 (DISCARD :67) → :175 (:57)
  {
    action: 'notify_channel_switch',
    prefix: null,
    targetType: 'notify_template',
    permission: 'notify.channels',
    id: 'WD_FAILED',
  },
  {
    action: 'notify_sms_test',
    prefix: null,
    targetType: 'notify_template',
    permission: 'notify.channels',
    id: 'WD_FAILED:default',
  },
  {
    action: 'notify_sms_discard',
    prefix: null,
    targetType: 'notify_template',
    permission: 'notify.channels',
    id: 'WD_FAILED:default',
  },
  // notification/admin-channels/service.ts:343 / :385 (register) and :503 (enable), after.fund_terms
  // :359 / :410 / :530 → notify-channels.controller.ts:119 / :143 → :175 (notify.channels); a fund
  // code also passes service.ts:296 / :493 → controller :162 (content.fund_terms, 10403)
  ...['notify_sms_register', 'notify_sms_enable'].flatMap((action) => [
    {
      action,
      prefix: null,
      targetType: 'notify_template',
      permission: 'content.fund_terms',
      id: 'WD_FAILED:default',
      after: { fund_terms: true },
    },
    {
      action,
      prefix: null,
      targetType: 'notify_template',
      permission: 'notify.channels',
      id: 'WD_FAILED:default',
      after: { fund_terms: false },
    },
  ]),
  // risk/application/admin-risk-rules.ts:191 (:194 `risk_rule_${change}` / :195) → risk/http/admin/
  // risk-rules.controller.ts:68 / :76 → :86 → :103 (:43)
  ...['risk_rule_enable', 'risk_rule_disable'].map((action) => ({
    action,
    prefix: null,
    targetType: 'risk_rule',
    permission: 'config.risk',
    id: 'R003',
  })),
];

it('[AC-B1-34w] each action registered by B1-34w derives its object and point, and filters agree', () => {
  for (const row of REST) {
    const id = row.id ?? USER;
    const record = { action: row.action, target: `${row.prefix ?? ''}${id}`, after: row.after };
    const label = `${row.action} ${record.target} ${JSON.stringify(row.after)}`;
    expect(deriveAudit(record, CONFIG), label).toEqual({
      targetType: row.targetType,
      targetId: id,
      permission: row.permission,
    });
    expect(matches(targetTypeMatch(row.targetType), record), label).toBe(true);
    expect(matches(targetTypeMatch('appeal'), record), label).toBe(false);
    expect(matches(targetIdMatch(id), record), label).toBe(true);
    if (row.permission !== null) {
      expect(matches(permissionMatch(row.permission, CONFIG), record), label).toBe(true);
    }
    // No other point of the table matches it.
    for (const other of new Set(REST.map((each) => each.permission))) {
      if (other === null || other === row.permission) continue;
      expect(matches(permissionMatch(other, CONFIG), record), `${label} ${other}`).toBe(false);
    }
    if (row.prefix !== null) {
      const foreign = { ...record, target: `appeals:${id}` };
      expect(deriveAudit(foreign, CONFIG), label).toMatchObject({
        targetType: null,
        targetId: null,
      });
    }
  }
  const actions = new Set(REST.map((row) => row.action));
  expect(actions.size).toBe(48);
  for (const action of actions) expect(REGISTERED_AUDIT_ACTIONS.has(action), action).toBe(true);
});

it('[AC-B1-34w] a bare target that is too long or empty derives no object', () => {
  // pool_item: `pool_item:<pool_id>:<product_key>`; past 128 characters after the prefix, none.
  const long = { action: 'pool_item_add', target: `pool_item:${'k'.repeat(129)}`, after: null };
  expect(deriveAudit(long, CONFIG)).toEqual({
    targetType: null,
    targetId: null,
    permission: 'content.pool',
  });
  expect(matches(targetTypeMatch('pool_item'), long)).toBe(false);
  const empty = { action: 'product_pool_create', target: 'product_pool:', after: null };
  expect(deriveAudit(empty, CONFIG)).toMatchObject({ targetType: null, targetId: null });
  expect(matches(targetTypeMatch('product_pool'), empty)).toBe(false);
});

const BOOLEAN_RULES = [
  { action: 'notify_sms_register', whenTrue: 'content.fund_terms', whenFalse: 'notify.channels' },
  { action: 'notify_sms_enable', whenTrue: 'content.fund_terms', whenFalse: 'notify.channels' },
  { action: 'dict_items_save', whenTrue: 'content.fund_terms', whenFalse: null },
  { action: 'dict_items_rollback', whenTrue: 'content.fund_terms', whenFalse: null },
] as const;

it('[AC-B1-34w] after.fund_terms counts only as a JSON boolean, in derivation and filter alike', () => {
  const points = ['content.fund_terms', 'notify.channels', 'config.general', 'content.agreement'];
  for (const rule of BOOLEAN_RULES) {
    const cases: readonly [unknown, string | null][] = [
      [{ fund_terms: true }, rule.whenTrue],
      [{ fund_terms: false }, rule.whenFalse],
      [{ fund_terms: 'true' }, null],
      [{ fund_terms: 'false' }, null],
      [{ fund_terms: 1 }, null],
      [{ fund_terms: 0 }, null],
      [{ fund_terms: null }, null],
      [{ fund_terms: [true] }, null],
      [{ fund_terms: { value: true } }, null],
      [{}, null],
      [{ other: true }, null],
      [null, null],
      [true, null],
      [[{ fund_terms: true }], null],
    ];
    for (const [after, permission] of cases) {
      const record = { action: rule.action, target: 'dict_items', after };
      const label = `${rule.action} ${JSON.stringify(after)}`;
      expect(deriveAudit(record, CONFIG).permission, label).toBe(permission);
      for (const point of points) {
        expect(matches(permissionMatch(point, CONFIG), record), `${label} ${point}`).toBe(
          point === permission,
        );
      }
    }
  }
});

it('[AC-B1-34w] the boolean rules list JSON booleans; the string rules still list only strings', () => {
  const fund = permissionMatch('content.fund_terms', CONFIG);
  const afterPlans = fund.filter((plan) => plan.kind === 'afterField');
  expect(afterPlans.map((plan) => [plan.actions, plan.field, plan.values])).toEqual(
    expect.arrayContaining(BOOLEAN_RULES.map((rule) => [[rule.action], 'fund_terms', [true]])),
  );
  expect(afterPlans).toHaveLength(BOOLEAN_RULES.length);
  const channels = permissionMatch('notify.channels', CONFIG).filter(
    (plan) => plan.kind === 'afterField',
  );
  expect(channels.map((plan) => [plan.actions, plan.values])).toEqual([
    [['notify_sms_register'], [false]],
    [['notify_sms_enable'], [false]],
  ]);
  // Unchanged string rules: a boolean in the field matches none of them.
  const ban = permissionMatch('risk.ban', CONFIG).filter((plan) => plan.kind === 'afterField');
  expect(ban.map((plan) => plan.values)).toEqual([['ban', 'unban']]);
  for (const after of [{ action: true }, { action: 'ban ' }, { action: 'BAN' }]) {
    const record = { action: 'user_risk_state_change', target: USER, after };
    expect(deriveAudit(record, CONFIG).permission, JSON.stringify(after)).toBeNull();
    expect(matches(ban, record), JSON.stringify(after)).toBe(false);
  }
});

it('[AC-B1-34w] a system row derives its object but no point, and no permission filter matches it', () => {
  const rows = [
    { action: 'order_reason_sub_set', target: `orders:${USER}`, after: null, type: 'order' },
    {
      action: 'rights_import_create',
      target: `rights_imports:${USER}`,
      after: { kind: 'rights' },
      type: 'rights_import',
    },
    {
      action: 'notify_sms_register',
      target: `WD_FAILED:${USER}`,
      after: { fund_terms: true },
      type: 'notify_template',
    },
    {
      action: 'config_item_change',
      target: 'external_page.union_host_block',
      after: null,
      type: 'config_item',
    },
  ];
  for (const { type, ...row } of rows) {
    const account = deriveAudit({ ...row, systemActor: null }, CONFIG);
    expect(account.permission, row.action).not.toBeNull();
    expect(deriveAudit(row, CONFIG), row.action).toEqual(account);
    for (const systemActor of ['system:settlement', 'system:new_engine']) {
      const system = { ...row, systemActor };
      const label = `${row.action} ${systemActor}`;
      expect(deriveAudit(system, CONFIG), label).toEqual({ ...account, permission: null });
      expect(matches(permissionMatch(account.permission!, CONFIG), system), label).toBe(false);
      expect(matches(permissionMatch(account.permission!, CONFIG), row), label).toBe(true);
      // Object filters still find the system row.
      expect(matches(targetTypeMatch(type), system), label).toBe(true);
      expect(matches(targetIdMatch(account.targetId!), system), label).toBe(true);
    }
  }
  // Every permission plan is limited to account rows; object plans are not.
  for (const point of ['order.claim', 'content.fund_terms', 'config.risk', 'notify.channels']) {
    const plans = permissionMatch(point, CONFIG);
    expect(plans.length, point).toBeGreaterThan(0);
    expect(
      plans.every((plan) => plan.accountRowsOnly === true),
      point,
    ).toBe(true);
  }
  for (const plan of [...targetTypeMatch('order'), ...targetIdMatch(USER)]) {
    expect(plan.accountRowsOnly).toBeUndefined();
  }
});

it('[AC-B1-34x-UNIT#30] the two-factor switch derives the account as its object and no point', () => {
  for (const action of ['admin_two_factor_disable', 'admin_two_factor_enable']) {
    expect(REGISTERED_AUDIT_ACTIONS.has(action)).toBe(true);
    const row = { action, target: `admin_users:${USER}`, after: { changed_by: 'self' } };
    expect(deriveAudit(row, CONFIG)).toEqual({
      targetType: 'admin_user',
      targetId: USER,
      permission: null,
    });
  }
});

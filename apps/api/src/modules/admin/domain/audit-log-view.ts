// Read-side view of an audit record (B1-34a; contract adminListAuditLogs / adminGetAuditLog,
// CT-24c; 04 §3.2 audit_logs, §11.1 audit.view_all). audit_logs stores only `action` and a free
// `target` string; `target_type`, `target_id` and `permission` are derived here, on read, from one
// table keyed by the action (the target's prefix confirms the object type). What cannot be derived
// is null and never matches a filter on that field (contract).
//
// Pure functions and data: no Nest, no data access. The SQL side (../infra/audit-log-store.ts)
// turns the `*Match` plans below into conditions, so a filter matches exactly the rows whose
// derived value equals it; both are built from the same RULES table.
//
// Permission rules:
//   - fixed: the point the writing module guards the action with (null where the action is not
//     guarded by exactly one point: union.* registration, kill switches whose change several
//     points allow, sign-in events, super-admin-only account management, actions of a system
//     identity or an operations command, actions written from several entries under different
//     points). commission.rule.draft / trial / publish / revoke stay null as registered by B1-34a
//     (pinned by test/spec/admin/audit-query, FU-AUDIT-COMMISSION-RULE-PERMISSION), although their
//     controller now guards them with config.business as it does validate / draft_delete;
//   - after: one field of the stored `after` object picks the point, by JSON type as well as value
//     (a string rule never matches a boolean and the other way round): strings for
//     user_risk_state_change after.action, user_pii_reveal after.field, export_unmasked
//     after.resource, rights_import_create after.kind, withdrawal_reject after.reason_code;
//     booleans for notify_sms_register / _enable and dict_items_save / _rollback after.fund_terms
//     (B1-34w, D10-4348). A missing field or one of another type derives null;
//   - config key: config_item_change / _rollback read the content module's configuration registry
//     (key → its one point) handed in by the caller; an unregistered key is null (no prefix
//     guessing).
// Unknown actions derive nothing (all three null). Every action an audit writer writes is either
// in RULES (REGISTERED_AUDIT_ACTIONS) or named, with its reason, in AUDIT_NOT_REGISTERED or
// AUDIT_PENDING_REGISTRATION (B1-34v; test/spec/admin/audit-view-funds-auth/coverage.test.ts);
// B1-34w registered the last pending ones, so both lists are empty now.
//
// System rows (D10-552): a row a system identity wrote (system_actor set) acted under no permission
// point, whatever its action: its permission derives null and no permission filter matches it
// (every permissionMatch condition carries accountRowsOnly; FU-AUDIT-SYSTEM-ROW-PERMISSION). Its
// object derives as for any row. The Chinese name of a system identity comes from
// SYSTEM_ACTOR_NAMES, which mirrors enum audit_system_actor (the generated enum carries the values
// only).
import { admin_permission, type AdminPermission, type AuditSystemActor } from '@couli/contracts-ts';

/** Contract bounds of the derived fields (AdminAuditLogListItem). */
export const AUDIT_TARGET_TYPE_MAX = 64;
export const AUDIT_TARGET_ID_MAX = 128;
/** The admin point that widens the search to every account's records (04 §11.1). */
export const AUDIT_VIEW_ALL = 'audit.view_all';
/** The audit action of the risk engine's automatic hold (BR-FUND-06), target `orders:<order_id>`. */
export const ORDER_AUTO_HOLD_ACTION = 'order_auto_hold';

/** Chinese names of contracts/enums/admin.yaml audit_system_actor; a new value must be added here. */
const SYSTEM_ACTOR_NAMES: Readonly<Record<AuditSystemActor, string>> = Object.freeze({
  'system:risk': '系统（风控）',
  'system:payout': '系统（打款）',
  'system:ledger': '系统（账务）',
  'system:settlement': '系统（结算）',
  'system:self_service': '用户本人（自助）',
  'system:ops_command': '运维命令',
});

/** The enum's Chinese name of a stored system_actor; null for a value the enum does not have. */
export function systemActorName(systemActor: string): string | null {
  return Object.hasOwn(SYSTEM_ACTOR_NAMES, systemActor)
    ? SYSTEM_ACTOR_NAMES[systemActor as AuditSystemActor]
    : null;
}

/** Configuration key → the one admin point that guards changing it (content's registry). */
export type ConfigPermissions = ReadonlyMap<string, string>;

/** A value of a stored `after` field a rule reads: compared by JSON type as well as value. */
export type AuditAfterValue = string | boolean;

type PermissionRule =
  | { readonly kind: 'fixed'; readonly permission: AdminPermission | null }
  | {
      readonly kind: 'after';
      readonly field: string;
      /** Value → point; a value not listed (or of another JSON type) derives null. */
      readonly values: readonly (readonly [AuditAfterValue, AdminPermission])[];
    }
  | { readonly kind: 'configKey' };

/** One shape of an action's stored target: its prefix names the object type. */
interface TargetForm {
  readonly targetType: string;
  /** Stored target is `<prefix><id>`; null: the stored target is the id itself. */
  readonly prefix: string | null;
}

interface ActionRule {
  readonly action: string;
  /**
   * Usually one form. Several only where the writers store different prefixes for one action
   * (admin_totp_reset, user_data_copy_request); then every form has a prefix and no prefix starts
   * another, so a stored target matches at most one form (checked below).
   */
  readonly targets: readonly TargetForm[];
  readonly permission: PermissionRule;
}

const fixed = (permission: AdminPermission | null): PermissionRule => ({
  kind: 'fixed',
  permission,
});
const NONE = fixed(null);

/** after.<field> is one of these strings (any other value or type: null). */
function afterString(
  field: string,
  values: Readonly<Record<string, AdminPermission>>,
): PermissionRule {
  return { kind: 'after', field, values: Object.entries(values) };
}

/** after.<field> is the JSON boolean true / false (null: that value derives no point). */
function afterBoolean(
  field: string,
  whenTrue: AdminPermission | null,
  whenFalse: AdminPermission | null,
): PermissionRule {
  const values: (readonly [boolean, AdminPermission])[] = [];
  if (whenTrue !== null) values.push([true, whenTrue]);
  if (whenFalse !== null) values.push([false, whenFalse]);
  return { kind: 'after', field, values };
}

function rules(
  actions: readonly string[],
  targetType: string,
  prefix: string | null,
  permission: PermissionRule,
): ActionRule[] {
  return actions.map((action) => ({ action, targets: [{ targetType, prefix }], permission }));
}

function multi(
  action: string,
  targets: readonly TargetForm[],
  permission: PermissionRule,
): ActionRule[] {
  return [{ action, targets, permission }];
}

const RULES: readonly ActionRule[] = Object.freeze([
  // admin (admin-login.ts ADMIN_AUTH_AUDIT, bootstrap.ts): the account itself, no point.
  ...rules(
    [
      'admin.login',
      'admin.login_locked',
      'admin.initial_password_changed',
      'admin.totp_bound',
      'admin.logout',
      'admin.bootstrap_super',
    ],
    'admin_user',
    'admin_users:',
    NONE,
  ),
  // risk (admin-risk-state.ts): target user_id; after.action is ban / unban / freeze / unfreeze.
  ...rules(
    ['user_risk_state_change'],
    'user',
    null,
    afterString('action', {
      ban: 'risk.ban',
      unban: 'risk.ban',
      freeze: 'risk.freeze',
      unfreeze: 'risk.freeze',
    }),
  ),
  // identity (admin-user-reveal.ts): target user_id; after.field names the revealed field.
  ...rules(['user_pii_reveal'], 'user', null, afterString('field', { phone: 'pii.reveal_phone' })),
  // linking (admin-union-bindings.ts): target user_id; reset / disable / enable.
  ...rules(['union_binding_reset'], 'user', null, fixed('union.binding_reset')),
  ...rules(
    ['union_binding_disable', 'union_binding_enable'],
    'user',
    null,
    fixed('union.binding_disable'),
  ),
  // content (config-item-admin.ts, kill-switch-admin.ts): target is the key.
  ...rules(['config_item_change', 'config_item_rollback'], 'config_item', null, {
    kind: 'configKey',
  }),
  ...rules(['kill_switch_change'], 'switch', null, NONE),
  ...rules(['page_preview_token_issue'], 'page', 'pages:', fixed('content.page')),
  // commission (rule-publication.ts): target rule_version_id / trial_id.
  ...rules(
    ['commission.rule.draft', 'commission.rule.publish', 'commission.rule.revoke'],
    'commission_rule_version',
    null,
    NONE,
  ),
  ...rules(['commission.rule.trial'], 'commission_rule_trial', null, NONE),
  // union (pids/service.ts).
  ...rules(
    ['union.account.register', 'union.account.sync_start'],
    'union_account',
    'union_accounts:',
    NONE,
  ),
  ...rules(
    [
      'union.pid.register',
      'union.pid.confirm_hjy_ignore',
      'union.pid.activate',
      'union.pid.retire',
    ],
    'union_pid',
    'union_pids:',
    NONE,
  ),
  // settlement's rebate port through infra/system-audit.ts (B1-34p): a system row, no point.
  ...rules([ORDER_AUTO_HOLD_ACTION], 'order', 'orders:', NONE),
  // orders (admin-reason-sub.ts, B1-09v 改子原因; contract adminSetOrderReasonSub): order.claim.
  // settlement's rights import also writes it as system:settlement (rights-command.ts): that row,
  // like every system row, derives no point (deriveAudit).
  ...rules(['order_reason_sub_set'], 'order', 'orders:', fixed('order.claim')),
  // Registered ahead of their writers (B1-10k claim review; B1-34e / B1-34f exports).
  ...rules(
    ['claim_item_approve', 'claim_item_reject'],
    'claim_item',
    'claim_items:',
    fixed('order.claim'),
  ),
  ...rules(
    ['export_create', 'export_download', 'export_retry', 'export_cancel', 'export_generated'],
    'export_task',
    'export_tasks:',
    fixed('export'),
  ),
  ...rules(
    ['export_unmasked'],
    'export_task',
    'export_tasks:',
    afterString('resource', { users: 'pii.reveal_phone', tax_withdrawals: 'tax.export_full' }),
  ),
  // payout (B2-09k, B2-09m, B2-09p): target the withdrawal id. A rejection by a person is under
  // withdraw.review; the system's NEGATIVE_BALANCE (system:payout) used no point, so it derives null.
  ...rules(['withdrawal_approve'], 'withdrawal', null, fixed('withdraw.review')),
  ...rules(
    ['withdrawal_reject'],
    'withdrawal',
    null,
    afterString('reason_code', {
      RISK_SUSPECT: 'withdraw.review',
      ORDER_ABNORMAL: 'withdraw.review',
      PAYEE_INFO_INVALID: 'withdraw.review',
      USER_REQUEST: 'withdraw.review',
      OTHER: 'withdraw.review',
    }),
  ),
  ...rules(['withdrawal_manual_paid'], 'withdrawal', null, fixed('payout.manual_entry')),
  // payout (B2-09s): the disposal of an unknown result and its query; target the withdrawal id.
  ...rules(
    ['withdrawal_resolve', 'withdrawal_resolve_refused', 'payout_query_request'],
    'withdrawal',
    null,
    fixed('payout.execute'),
  ),
  // payout (B2-09l): target the batch id, null on a whole-batch rejection. The withdrawal ids are in
  // after, so this one is found by batch and not by withdrawal (编排 2026-11-04 22:12).
  ...rules(['payout_batch_execute'], 'payout_batch', null, fixed('payout.execute')),
  // payout (B2-09i): target the reading's id.
  ...rules(['payout_watermark_create'], 'payout_watermark', null, fixed('fund.cash_entry')),
  // ledger (B2-12c, B2-12d): target the adjust_id. Filing, reversal, approval and rejection are all
  // under fund.adjust; adjustment_denied (a 10403 of that point) has no target; the system's
  // prefill of the ACCOUNT_CLOSED decrease (system:ledger) uses no point.
  ...rules(
    ['adjustment_create', 'adjustment_reverse', 'adjustment_approve', 'adjustment_reject'],
    'admin_adjustment',
    null,
    fixed('fund.adjust'),
  ),
  ...rules(['adjustment_denied'], 'admin_adjustment', null, fixed('fund.adjust')),
  ...rules(['adjustment_prefill'], 'admin_adjustment', null, NONE),
  // settlement (B2-09zb): finance's manual trigger of the positive-difference run, target
  // `<platform>:<bill_date>`; the system's supersession of an older commission_version's pending
  // candidates (system:settlement, no point), target `orders:<order_id>` (D10-780).
  ...rules(['settle_adjust_run_request'], 'settle_adjust_run', null, fixed('fund.settle_adjust')),
  ...rules(['settle_adjust_candidate_superseded'], 'order', 'orders:', NONE),
  // settlement (B2-09zc): the 补差 batch approval / rejection, target the batch id.
  ...rules(
    ['settle_adjust_batch_approve', 'settle_adjust_batch_reject'],
    'settle_adjust_batch',
    null,
    fixed('fund.settle_adjust'),
  ),
  // B2-09zc (money r4): a share the approval gave the platform whose reason no voucher carries,
  // recorded in the order's transaction; target `orders:<order_id>`.
  ...rules(['settle_adjust_share_forfeited'], 'order', 'orders:', fixed('fund.settle_adjust')),
  // agent (application/admin-traces.ts, B1-10q): every successful read of a session's detail.
  ...rules(['agent_trace_view'], 'agent_session', 'agent_sessions:', fixed('agent.trace')),
  // agent (D1 second part, not yet written): marking an AI report handled, target the message.
  ...rules(['agent_report_handle'], 'agent_message', 'agent_messages:', fixed('agent.report')),
  // risk (admin-appeals-write.ts, admin-appeals-read.ts; D10-1759): all five under risk.appeal,
  // the blocklist removal of a revocation included. Target the bare appeal / app.blocklist id;
  // blocked_request_lookup stores no target, so its object derives null and no target_type /
  // target_id filter matches it (both need a non-null stored target); only its point is derived.
  ...rules(
    ['appeal_register', 'appeal_claim', 'appeal_resolve'],
    'appeal',
    null,
    fixed('risk.appeal'),
  ),
  ...rules(['blocklist_remove'], 'blocklist', null, fixed('risk.appeal')),
  ...rules(['blocked_request_lookup'], 'blocked_request', null, fixed('risk.appeal')),

  // ---- B1-34v: funds (ledger, settlement, payout, payment, orders). The write site and its guard
  // of every row are listed in couli-runs/B1-34v/action-table.md and pinned by the unit test. ----
  // ledger: the console's recon-diff writes, target the bare recon_diffs.id. Close and balance
  // recalculation under fund.recon, the write-off under payout.execute.
  ...rules(
    ['recon_diff_close', 'recon_diff_balance_recalc'],
    'recon_diff',
    null,
    fixed('fund.recon'),
  ),
  ...rules(['recon_diff_write_off'], 'recon_diff', null, fixed('payout.execute')),
  // ledger: the approval of a bad-debt write-off candidate, target bad_debt_writeoffs.id.
  ...rules(['bad_debt_writeoff_approve'], 'bad_debt_writeoff', null, fixed('fund.writeoff')),
  // settlement: restore (order.restore) and blacklist clawback (order.blacklist_clawback) of a recon
  // diff, target the bare recon_diffs.id.
  ...rules(['recon_diff_restore'], 'recon_diff', null, fixed('order.restore')),
  ...rules(
    ['recon_diff_blacklist_clawback'],
    'recon_diff',
    null,
    fixed('order.blacklist_clawback'),
  ),
  // settlement: the monthly bill commands, all under settle.bill. Confirm and supplement target the
  // bare settle_bills.bill_id; cancel-schedule, reject and resume the bare settle_batches id.
  ...rules(
    ['settle_bill_confirm', 'settle_supplement_create'],
    'settle_bill',
    null,
    fixed('settle.bill'),
  ),
  ...rules(
    ['settle_batch_cancel_schedule', 'settle_batch_reject', 'settle_batch_resume'],
    'settle_batch',
    null,
    fixed('settle.bill'),
  ),
  // settlement: union receipts, entry and reversal under fund.cash_entry; target union_receipts id.
  ...rules(
    ['union_receipt_create', 'union_receipt_reverse'],
    'union_receipt',
    null,
    fixed('fund.cash_entry'),
  ),
  // settlement (system:settlement): a closed rights record the union later reports successful,
  // target `order_rights:<id>`; no account, no point.
  ...rules(['order_rights_success_after_closed'], 'order_right', 'order_rights:', NONE),
  // settlement (scripts/jd-remaining-zero-reevaluate.ts, an operations command): the voiding of a
  // JD order whose remaining amount is zero, target `orders:<order_id>`; no point.
  ...rules(['order_remaining_zero_void'], 'order', 'orders:', NONE),
  // payout: withdraw holds, target the bare withdraw_holds.id. Added by the workers (daily check,
  // credit post-check, recon job); released by the recon-diff close (fund.recon) and write-off
  // (payout.execute): not one point, so none.
  ...rules(['withdraw_hold.add', 'withdraw_hold.release'], 'withdraw_hold', null, NONE),
  // payment: disposal of a pay order (pay.resolve), target `pay_order:<id>`; a refund of a pay
  // order or anomaly (pay.refund), target `pay_refund:<id>`.
  ...rules(['pay_order_resolve'], 'pay_order', 'pay_order:', fixed('pay.resolve')),
  ...rules(['pay_refund_create'], 'pay_refund', 'pay_refund:', fixed('pay.refund')),
  // orders: hold / unhold (order.hold) and reassignment (order.assign), target `orders:<id>`.
  ...rules(['order_hold', 'order_unhold'], 'order', 'orders:', fixed('order.hold')),
  ...rules(['order_assign'], 'order', 'orders:', fixed('order.assign')),
  // orders: an Excel rights import, target `rights_imports:<id>`. rights / punish imports are
  // guarded by order.claim alone; a channel import must pass order.claim and then risk.blocklist
  // (both, not either), so like export_unmasked it takes the later point (D10-4329).
  ...rules(
    ['rights_import_create'],
    'rights_import',
    'rights_imports:',
    afterString('kind', {
      rights: 'order.claim',
      punish: 'order.claim',
      channel: 'risk.blocklist',
    }),
  ),

  // ---- B1-34v: authorization (admin accounts and verify phones; identity's user writes). ----
  // admin (infra/admin-account-writes.ts): /admin/v1/admins is super admin only, target
  // `admin_users:<id>`; no point. admin_totp_reset is also written by the operations command
  // (system:ops_command, application/operator-totp-reset.ts) with target `admins:<id>`.
  ...rules(
    [
      'admin_account_create',
      'admin_initial_password_regenerate',
      'admin_account_disable',
      'admin_account_enable',
      'admin_display_name_update',
      'admin_permissions_save',
      // Also the holder's own switch (/admin/v1/me/two-factor, any signed-in account): no point.
      'admin_two_factor_disable',
      'admin_two_factor_enable',
    ],
    'admin_user',
    'admin_users:',
    NONE,
  ),
  ...multi(
    'admin_totp_reset',
    [
      { targetType: 'admin_user', prefix: 'admin_users:' },
      { targetType: 'admin_user', prefix: 'admins:' },
    ],
    NONE,
  ),
  // admin (infra/admin-verify-phone-writes.ts), target `admin_users:<id>`; no point. A code send is
  // audited only when the super admin sends one to another account's phone (bySuper,
  // application/admin-verify-phone.ts:220; an account's own send writes no row), so it is super
  // admin only; a change has two entries, the account's own (signed in, no point) and the super
  // admin's.
  ...rules(
    ['admin_verify_phone_code_send', 'admin_verify_phone_change'],
    'admin_user',
    'admin_users:',
    NONE,
  ),
  // identity: the self-service phone change (system:self_service), target `users:<user_id>`.
  ...rules(['user_phone_change'], 'user', 'users:', NONE),
  // identity: the console's user edits, target the bare user_id. Profile edit and re-verified
  // device under user.phone_change, the real-name correction under user.realname_fix.
  ...rules(
    ['user_profile_edit', 'user_reverified_device_add'],
    'user',
    null,
    fixed('user.phone_change'),
  ),
  ...rules(['user_realname_correct'], 'user', null, fixed('user.realname_fix')),
  // identity: personal-data copies (BR-ID-40), target `personal_data_copies:<id>`; a refused
  // registration targets `users:<user_id>`. Registration is guarded by user.data_export, and only a
  // wecom_session delivery needs pii.reveal_phone as well (registrants.canDownload, 10403); reused
  // and refused rows carry no after.delivery, so the rows cannot all be told apart and it takes
  // the point every registration must pass, user.data_export (D10-4329). Every download must pass
  // user.data_export (the guard) and then pii.reveal_phone (registrants.canDownload, 10403), both,
  // so like export_unmasked it takes the later point (D10-4329). Generation is the worker's.
  // Delivery is written by the download's first delivery (user.data_export, then pii.reveal_phone)
  // and by the copy worker; failure under user.data_export and by the super admin's account
  // disable: neither is one point, so none.
  ...multi(
    'user_data_copy_request',
    [
      { targetType: 'personal_data_copy', prefix: 'personal_data_copies:' },
      { targetType: 'user', prefix: 'users:' },
    ],
    fixed('user.data_export'),
  ),
  ...rules(
    ['user_data_copy_download'],
    'personal_data_copy',
    'personal_data_copies:',
    fixed('pii.reveal_phone'),
  ),
  ...rules(
    ['user_data_copy_generate', 'user_data_copy_deliver', 'user_data_copy_fail'],
    'personal_data_copy',
    'personal_data_copies:',
    NONE,
  ),

  // ---- B1-34w: union, commission, content, catalog, notification, risk. Every action is written
  // by an account through one console route; the write site and the guard of every row are listed
  // in couli-runs/B1-34w/action-table.md and pinned by the unit test. ----
  // union (application/admin-accounts.ts; auth-expiry/reauth.ts through reauthAuditWriter, which
  // renames union.reauth_start / _succeeded): credential entry and re-authorization, target the bare
  // union_accounts id; union.account_auth.
  ...rules(
    ['union_account_credential', 'union_account_reauthorize_start', 'union_account_reauthorize'],
    'union_account',
    null,
    fixed('union.account_auth'),
  ),
  // union (application/admin-alert-phones.ts): the auth alert phones, kept in one configuration
  // item and not in a table of their own; target the bare phone id (the number's blind index).
  ...rules(
    ['union_alert_phone_add', 'union_alert_phone_remove'],
    'union_alert_phone',
    null,
    fixed('union.account_auth'),
  ),
  // union (application/admin-pids.ts): the console's pid writes, target `union_pids:<id>`; union.pid.
  ...rules(
    ['union_pid_create', 'union_pid_update', 'union_pid_activate', 'union_pid_retire'],
    'union_pid',
    'union_pids:',
    fixed('union.pid'),
  ),
  // commission (application/rule-publication.ts): draft validation and soft deletion, target the
  // bare rule_version_id, under the controller's write point config.business.
  ...rules(
    ['commission.rule.validate', 'commission.rule.draft_delete'],
    'commission_rule_version',
    null,
    fixed('config.business'),
  ),
  // content: agreements, target `<type>:<version>` (the whole string is the id; the type is part of
  // it, not a fixed prefix).
  ...rules(['agreement_publish'], 'agreement', null, fixed('content.agreement')),
  // content: app versions, target `<platform>/<channel>`.
  ...rules(['app_version_save'], 'app_version', null, fixed('content.app_version')),
  // content: articles, target the bare article id.
  ...rules(
    ['article_create', 'article_draft_save', 'article_publish', 'article_offline'],
    'article',
    null,
    fixed('content.article'),
  ),
  // content (application/dict-item-admin.ts): dictionary writes, target the fixed string
  // `dict_items` (registered bare, so the id is `dict_items`). The controller picks one point by the
  // class of the keys: general → config.general, fund_terms → content.fund_terms, agreement →
  // content.agreement. Only after.fund_terms (a boolean) is stored, so true derives
  // content.fund_terms and false (general or agreement) derives none. A refused fund-term write
  // (dict_items_denied) is a 10403 / 10003 of content.fund_terms, as adjustment_denied is of
  // fund.adjust.
  ...rules(
    ['dict_items_save', 'dict_items_rollback'],
    'dict_item',
    null,
    afterBoolean('fund_terms', 'content.fund_terms', null),
  ),
  ...rules(['dict_items_denied'], 'dict_item', null, fixed('content.fund_terms')),
  // content (application/page-config-admin.ts): page writes, target the bare page key (the preview
  // token above stores `pages:<key>`, same object type); content.page. A scheduled publish taking
  // effect writes no row.
  ...rules(
    [
      'page_version_create',
      'page_publish',
      'page_publish_schedule',
      'page_gray_update',
      'page_rollback',
      'page_schedule_cancel',
    ],
    'page',
    null,
    fixed('content.page'),
  ),
  // content (application/popup-asset-uploader.ts): a popup asset stored under its digest, no table
  // of its own; target the bare sha256; content.page.
  ...rules(['page_popup_asset_upload'], 'popup_asset', null, fixed('content.page')),
  // content (application/image-asset-uploader.ts): an operations picture stored under its digest, no
  // table of its own; target the bare sha256; both purposes are guarded by content.page.
  ...rules(['image_asset_upload'], 'image_asset', null, fixed('content.page')),
  // content (application/poster-background-admin.ts): background pictures of the invite poster, target
  // `poster_background:<id>`; content.poster.
  ...rules(
    ['poster_background_upload', 'poster_background_review', 'poster_background_disable'],
    'poster_background',
    'poster_background:',
    fixed('content.poster'),
  ),
  // catalog (campaigns/admin.ts): the console's marketing campaigns, target `campaign:<id>`.
  ...rules(['campaign_create', 'campaign_update'], 'campaign', 'campaign:', fixed('content.page')),
  // content (application/platform-icon-writer.ts): platform icon versions and transitions, target
  // `platform_icons:<key>`; content.platform_icon. publish / rollback / restore_builtin come from
  // transitionAction; no other writer writes these names.
  ...rules(
    ['version_create', 'version_source', 'publish', 'rollback', 'restore_builtin'],
    'platform_icon',
    'platform_icons:',
    fixed('content.platform_icon'),
  ),
  // catalog (application/pool-admin.ts): product pools, target `product_pool:<pool_id>`, and their
  // items, target `pool_item:<pool_id>:<product_key>`; content.pool.
  ...rules(
    ['product_pool_create', 'product_pool_update'],
    'product_pool',
    'product_pool:',
    fixed('content.pool'),
  ),
  ...rules(
    ['pool_item_add', 'pool_item_update', 'pool_item_remove'],
    'pool_item',
    'pool_item:',
    fixed('content.pool'),
  ),
  // notification (admin-channels/service.ts): target `<code>` (channel switch) or
  // `<code>:<variant>` (SMS registration), both bare. Every route is guarded by notify.channels; a
  // fund code's register / enable must pass content.fund_terms as well (service.ts requireFundTerms,
  // 10403), both, so like export_unmasked those take the later point: after.fund_terms true →
  // content.fund_terms, false → notify.channels.
  ...rules(
    ['notify_channel_switch', 'notify_sms_test', 'notify_sms_discard'],
    'notify_template',
    null,
    fixed('notify.channels'),
  ),
  ...rules(
    ['notify_sms_register', 'notify_sms_enable'],
    'notify_template',
    null,
    afterBoolean('fund_terms', 'content.fund_terms', 'notify.channels'),
  ),
  // risk (application/admin-risk-rules.ts): rule enable / disable, target the bare rule_id;
  // config.risk (B1-34v had left them out, D10-4329).
  ...rules(['risk_rule_enable', 'risk_rule_disable'], 'risk_rule', null, fixed('config.risk')),
]);

/**
 * One rule per action; several forms of one action are all prefixed and never overlap; an after
 * rule names each value once.
 */
function checkRules(entries: readonly ActionRule[]): void {
  const seen = new Set<string>();
  for (const rule of entries) {
    if (seen.has(rule.action)) throw new Error(`audit-log-view: ${rule.action} is listed twice`);
    seen.add(rule.action);
    const spec = rule.permission;
    if (
      spec.kind === 'after' &&
      new Set(spec.values.map(([value]) => value)).size !== spec.values.length
    ) {
      throw new Error(`audit-log-view: ${rule.action} lists an after value twice`);
    }
    if (rule.targets.length === 0) throw new Error(`audit-log-view: ${rule.action} has no target`);
    if (rule.targets.length === 1) continue;
    for (const form of rule.targets) {
      const overlaps = rule.targets.some(
        (other) =>
          other !== form &&
          (form.prefix === null || other.prefix === null || other.prefix.startsWith(form.prefix)),
      );
      if (overlaps) throw new Error(`audit-log-view: ${rule.action} has overlapping targets`);
    }
  }
}
checkRules(RULES);

const BY_ACTION: ReadonlyMap<string, ActionRule> = new Map(
  RULES.map((rule) => [rule.action, rule]),
);

/** Every action the view derives (COVER: generated from RULES, never copied). */
export const REGISTERED_AUDIT_ACTIONS: ReadonlySet<string> = new Set(BY_ACTION.keys());

/** A written audit action deliberately left out of RULES, with why. */
export interface AuditActionException {
  readonly action: string;
  readonly reason: string;
}

/** Written but not to be registered here (none since B1-34w registered the risk rule actions). */
export const AUDIT_NOT_REGISTERED: ReadonlyArray<AuditActionException> = Object.freeze([]);

/**
 * Written but not yet registered (B1-34v's hand-over list). B1-34w registered every entry; kept,
 * empty, so a later writer that cannot be registered at once has a place to be named.
 */
export const AUDIT_PENDING_REGISTRATION: ReadonlyArray<AuditActionException> = Object.freeze([]);
const KNOWN_PERMISSIONS: ReadonlySet<string> = new Set(admin_permission);

/** The derived columns of one stored record. */
export interface AuditDerived {
  readonly targetType: string | null;
  readonly targetId: string | null;
  readonly permission: AdminPermission | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Length in Unicode code points, as PG char_length and the contract's maxLength count. */
function codePoints(text: string): number {
  return Array.from(text).length;
}

/** The object of a stored target: the form whose prefix it carries, and the id after it. */
function objectOf(
  rule: ActionRule,
  target: string | null,
): { readonly targetType: string; readonly targetId: string } | null {
  if (target === null) return null;
  const form = rule.targets.find((each) => each.prefix === null || target.startsWith(each.prefix));
  if (form === undefined) return null;
  const id = form.prefix === null ? target : target.slice(form.prefix.length);
  const length = codePoints(id);
  return length >= 1 && length <= AUDIT_TARGET_ID_MAX
    ? { targetType: form.targetType, targetId: id }
    : null;
}

function permissionOf(
  rule: ActionRule,
  target: string | null,
  after: unknown,
  config: ConfigPermissions,
): AdminPermission | null {
  const spec = rule.permission;
  switch (spec.kind) {
    case 'fixed':
      return spec.permission;
    case 'after': {
      if (!isPlainObject(after)) return null;
      const value = after[spec.field];
      if (typeof value !== 'string' && typeof value !== 'boolean') return null;
      // Strict equality: the string "true" never matches the boolean true.
      const entry = spec.values.find(([listed]) => listed === value);
      return entry === undefined ? null : entry[1];
    }
    case 'configKey': {
      const permission = target === null ? undefined : config.get(target);
      return permission !== undefined && KNOWN_PERMISSIONS.has(permission)
        ? (permission as AdminPermission)
        : null;
    }
  }
}

/**
 * Derives target_type / target_id / permission of a stored record; null where it cannot. A row of
 * a system identity (`systemActor` set) has no permission point; its object derives as usual.
 */
export function deriveAudit(
  record: {
    readonly action: string;
    readonly target: string | null;
    readonly after: unknown;
    /** The stored system_actor; null or absent on an account's row. */
    readonly systemActor?: string | null;
  },
  config: ConfigPermissions,
): AuditDerived {
  const rule = BY_ACTION.get(record.action);
  if (rule === undefined) return { targetType: null, targetId: null, permission: null };
  const object = objectOf(rule, record.target);
  const system = record.systemActor !== undefined && record.systemActor !== null;
  return {
    targetType: object?.targetType ?? null,
    targetId: object?.targetId ?? null,
    permission: system ? null : permissionOf(rule, record.target, record.after, config),
  };
}

// ---- Filter plans: each is an OR of conditions; an empty list matches no row. ----

/**
 * One SQL condition over (action, target, after, system_actor):
 *   - target: action in `actions` and the stored target is the id under `prefix` (null: bare),
 *     with the id 1–AUDIT_TARGET_ID_MAX characters long (the same bounds as objectOf);
 *   - targetEquals: action in `actions` and target = `target`;
 *   - actions: action in `actions`;
 *   - afterField: action in `actions`, after is an object whose `field` equals one of `values` in
 *     JSON type and value (a JSON string for a string, a JSON boolean for a boolean);
 *   - targetIn: action in `actions` and target in `targets`.
 * With `accountRowsOnly` (every permission condition) the row must also be an account's
 * (system_actor null): a system row derives no permission.
 */
export type AuditCondition =
  | {
      readonly kind: 'target';
      readonly actions: readonly string[];
      readonly prefix: string | null;
      readonly accountRowsOnly?: true;
    }
  | {
      readonly kind: 'targetEquals';
      readonly actions: readonly string[];
      readonly target: string;
      readonly accountRowsOnly?: true;
    }
  | {
      readonly kind: 'actions';
      readonly actions: readonly string[];
      readonly accountRowsOnly?: true;
    }
  | {
      readonly kind: 'afterField';
      readonly actions: readonly string[];
      readonly field: string;
      readonly values: readonly AuditAfterValue[];
      readonly accountRowsOnly?: true;
    }
  | {
      readonly kind: 'targetIn';
      readonly actions: readonly string[];
      readonly targets: readonly string[];
      readonly accountRowsOnly?: true;
    };

/** Every (action, target form) pair of RULES. */
const FORMS: readonly (TargetForm & { readonly action: string })[] = RULES.flatMap((rule) =>
  rule.targets.map((form) => ({ action: rule.action, ...form })),
);

/** Actions of `forms` grouped by their stored prefix (null: bare). */
function byPrefix(forms: readonly (TargetForm & { readonly action: string })[]) {
  const groups = new Map<string | null, string[]>();
  for (const form of forms) {
    const list = groups.get(form.prefix);
    if (list === undefined) groups.set(form.prefix, [form.action]);
    else list.push(form.action);
  }
  return groups;
}

/** Rows whose derived target_type equals `targetType` (exact). */
export function targetTypeMatch(targetType: string): AuditCondition[] {
  const matching = FORMS.filter((form) => form.targetType === targetType);
  return [...byPrefix(matching)].map(([prefix, actions]) => ({
    kind: 'target' as const,
    actions,
    prefix,
  }));
}

/** Rows whose derived target_id equals `targetId` (exact; 1–128 characters by the contract). */
export function targetIdMatch(targetId: string): AuditCondition[] {
  const length = codePoints(targetId);
  if (length < 1 || length > AUDIT_TARGET_ID_MAX) return [];
  return [...byPrefix(FORMS)].map(([prefix, actions]) => ({
    kind: 'targetEquals' as const,
    actions,
    target: `${prefix ?? ''}${targetId}`,
  }));
}

/**
 * Rows whose derived permission equals `permission`; an unknown point matches nothing. Every
 * condition is limited to account rows (accountRowsOnly), as a system row derives none.
 */
export function permissionMatch(permission: string, config: ConfigPermissions): AuditCondition[] {
  if (!KNOWN_PERMISSIONS.has(permission)) return [];
  const conditions: AuditCondition[] = [];
  const fixedActions = RULES.filter(
    (rule) => rule.permission.kind === 'fixed' && rule.permission.permission === permission,
  ).map((rule) => rule.action);
  if (fixedActions.length > 0) {
    conditions.push({ kind: 'actions', actions: fixedActions, accountRowsOnly: true });
  }
  for (const rule of RULES) {
    const spec = rule.permission;
    if (spec.kind !== 'after') continue;
    const values = spec.values.filter(([, point]) => point === permission).map(([value]) => value);
    if (values.length > 0) {
      conditions.push({
        kind: 'afterField',
        actions: [rule.action],
        field: spec.field,
        values,
        accountRowsOnly: true,
      });
    }
  }
  const configActions = RULES.filter((rule) => rule.permission.kind === 'configKey').map(
    (rule) => rule.action,
  );
  const keys = [...config].filter(([, value]) => value === permission).map(([key]) => key);
  if (configActions.length > 0 && keys.length > 0) {
    conditions.push({
      kind: 'targetIn',
      actions: configActions,
      targets: keys,
      accountRowsOnly: true,
    });
  }
  return conditions;
}

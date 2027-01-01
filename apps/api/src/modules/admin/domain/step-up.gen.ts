// Generated from specs/step-up.yaml and contracts/openapi.yaml by
// admin/scripts/generate-step-up.ts. Do not edit by hand; regenerate after changing either.
export const ADMIN_STEP_UP = {
  "version": "3",
  "operations": [
    {
      "operation_id": "adminSaveAdminPermissions",
      "tier": "strict",
      "category": "分配或变更权限",
      "permissions": []
    },
    {
      "operation_id": "adminCreateAdjustment",
      "tier": "strict",
      "category": "人工调账",
      "permissions": [
        "fund.adjust"
      ]
    },
    {
      "operation_id": "adminApproveAdjustment",
      "tier": "strict",
      "category": "人工调账",
      "permissions": [
        "fund.adjust"
      ]
    },
    {
      "operation_id": "adminApproveBadDebtWriteoff",
      "tier": "strict",
      "category": "坏账核销",
      "permissions": [
        "fund.writeoff"
      ]
    },
    {
      "operation_id": "adminCreatePayoutBatch",
      "tier": "strict",
      "category": "执行打款",
      "permissions": [
        "payout.execute"
      ]
    },
    {
      "operation_id": "adminUpdateKillSwitch",
      "tier": "strict",
      "category": "改自动到账开关与上限",
      "permissions": [
        "switch.all"
      ],
      "when": [
        "withdraw.auto_payout.enabled"
      ]
    },
    {
      "operation_id": "adminUpdateConfigItem",
      "tier": "strict",
      "category": "改自动到账开关与上限",
      "permissions": [
        "config.business"
      ],
      "when": [
        "withdraw.auto_payout.max_amount_fen",
        "withdraw.auto_payout.platform_daily_max_fen",
        "withdraw.auto_payout.payee_daily_max_count",
        "withdraw.auto_payout.payee_monthly_max_count",
        "withdraw.auto_payout.user_daily_max_count",
        "withdraw.auto_payout.user_monthly_max_count",
        "payout.single_cap_fen",
        "payout.daily_cap_fen",
        "payout.wechat.single_cap_fen",
        "payout.wechat.daily_cap_fen"
      ]
    },
    {
      "operation_id": "adminBatchUpdateConfigItems",
      "tier": "strict",
      "category": "改自动到账开关与上限",
      "permissions": [
        "config.business"
      ],
      "when": [
        "withdraw.auto_payout.max_amount_fen",
        "withdraw.auto_payout.platform_daily_max_fen",
        "withdraw.auto_payout.payee_daily_max_count",
        "withdraw.auto_payout.payee_monthly_max_count",
        "withdraw.auto_payout.user_daily_max_count",
        "withdraw.auto_payout.user_monthly_max_count",
        "payout.single_cap_fen",
        "payout.daily_cap_fen",
        "payout.wechat.single_cap_fen",
        "payout.wechat.daily_cap_fen"
      ]
    },
    {
      "operation_id": "adminRollbackConfigItem",
      "tier": "strict",
      "category": "改自动到账开关与上限",
      "permissions": [
        "config.business"
      ],
      "when": [
        "withdraw.auto_payout.max_amount_fen",
        "withdraw.auto_payout.platform_daily_max_fen",
        "withdraw.auto_payout.payee_daily_max_count",
        "withdraw.auto_payout.payee_monthly_max_count",
        "withdraw.auto_payout.user_daily_max_count",
        "withdraw.auto_payout.user_monthly_max_count",
        "payout.single_cap_fen",
        "payout.daily_cap_fen",
        "payout.wechat.single_cap_fen",
        "payout.wechat.daily_cap_fen"
      ]
    },
    {
      "operation_id": "adminChangeMyVerifyPhone",
      "tier": "strict",
      "category": "变更后台账号的验证方式",
      "permissions": []
    },
    {
      "operation_id": "adminResetAdminTotp",
      "tier": "strict",
      "category": "变更后台账号的验证方式",
      "permissions": []
    },
    {
      "operation_id": "adminRegenerateAdminInitialPassword",
      "tier": "strict",
      "category": "变更后台账号的验证方式",
      "permissions": []
    },
    {
      "operation_id": "adminDisableMyTwoFactor",
      "tier": "strict",
      "category": "变更后台账号的验证方式",
      "permissions": []
    },
    {
      "operation_id": "adminDisableAdminTwoFactor",
      "tier": "strict",
      "category": "变更后台账号的验证方式",
      "permissions": []
    },
    {
      "operation_id": "adminBatchApproveWithdrawals",
      "tier": "sudo",
      "category": "提现审核",
      "permissions": [
        "withdraw.review"
      ]
    },
    {
      "operation_id": "adminRejectWithdrawal",
      "tier": "sudo",
      "category": "提现审核",
      "permissions": [
        "withdraw.review"
      ]
    },
    {
      "operation_id": "adminUpdateUserRiskState",
      "tier": "sudo",
      "category": "解除提现冻结",
      "permissions": [
        "risk.freeze"
      ],
      "when": [
        "risk.freeze.unfreeze"
      ]
    },
    {
      "operation_id": "adminResolveAppeal",
      "tier": "sudo",
      "category": "解除提现冻结",
      "permissions": [
        "risk.freeze"
      ],
      "when": [
        "risk.freeze.unfreeze"
      ]
    },
    {
      "operation_id": "closeAdminReconDiff",
      "tier": "sudo",
      "category": "解除提现冻结",
      "permissions": [
        "fund.recon"
      ],
      "when": [
        "fund.recon.close_releasing_hold"
      ]
    },
    {
      "operation_id": "adminRevealUserField",
      "tier": "sudo",
      "category": "查看完整手机号与证件号",
      "permissions": [
        "pii.reveal_phone"
      ]
    },
    {
      "operation_id": "adminCreateExport",
      "tier": "sudo",
      "category": "查看完整手机号与证件号",
      "permissions": [
        "pii.reveal_phone",
        "tax.export_full"
      ],
      "when": [
        "export.unmasked"
      ]
    },
    {
      "operation_id": "adminRetryExport",
      "tier": "sudo",
      "category": "查看完整手机号与证件号",
      "permissions": [
        "pii.reveal_phone",
        "tax.export_full"
      ],
      "when": [
        "export.unmasked"
      ]
    },
    {
      "operation_id": "adminCreateUnionPid",
      "tier": "sudo",
      "category": "改推广位 PID",
      "permissions": [
        "union.pid"
      ]
    },
    {
      "operation_id": "adminUpdateUnionPid",
      "tier": "sudo",
      "category": "改推广位 PID",
      "permissions": [
        "union.pid"
      ]
    },
    {
      "operation_id": "adminActivateUnionPid",
      "tier": "sudo",
      "category": "改推广位 PID",
      "permissions": [
        "union.pid"
      ]
    },
    {
      "operation_id": "adminRetireUnionPid",
      "tier": "sudo",
      "category": "改推广位 PID",
      "permissions": [
        "union.pid"
      ]
    },
    {
      "operation_id": "adminStartUnionReauthorization",
      "tier": "sudo",
      "category": "换绑或重置联盟账号",
      "permissions": [
        "union.account_auth"
      ]
    },
    {
      "operation_id": "adminPutUnionCredential",
      "tier": "sudo",
      "category": "换绑或重置联盟账号",
      "permissions": [
        "union.account_auth"
      ]
    },
    {
      "operation_id": "adminResetUserUnionBinding",
      "tier": "sudo",
      "category": "换绑或重置联盟账号",
      "permissions": [
        "union.binding_reset"
      ]
    }
  ],
  "routes": [
    {
      "method": "POST",
      "path": "/admin/v1/auth/login",
      "operation_id": "adminLogin"
    },
    {
      "method": "POST",
      "path": "/admin/v1/auth/password",
      "operation_id": "adminChangeInitialPassword"
    },
    {
      "method": "POST",
      "path": "/admin/v1/auth/totp/secret",
      "operation_id": "adminGetTotpBindingSecret"
    },
    {
      "method": "POST",
      "path": "/admin/v1/auth/totp/bind",
      "operation_id": "adminBindTotp"
    },
    {
      "method": "POST",
      "path": "/admin/v1/auth/totp",
      "operation_id": "adminVerifyTotp"
    },
    {
      "method": "POST",
      "path": "/admin/v1/auth/session",
      "operation_id": "adminOpenSession"
    },
    {
      "method": "POST",
      "path": "/admin/v1/auth/logout",
      "operation_id": "adminLogout"
    },
    {
      "method": "POST",
      "path": "/admin/v1/auth/step-up/sms-codes",
      "operation_id": "adminSendStepUpSms"
    },
    {
      "method": "POST",
      "path": "/admin/v1/auth/step-up",
      "operation_id": "adminStepUp"
    },
    {
      "method": "GET",
      "path": "/admin/v1/me/permissions",
      "operation_id": "adminGetMyPermissions"
    },
    {
      "method": "POST",
      "path": "/admin/v1/me/two-factor/disable",
      "operation_id": "adminDisableMyTwoFactor"
    },
    {
      "method": "POST",
      "path": "/admin/v1/me/two-factor/enable",
      "operation_id": "adminEnableMyTwoFactor"
    },
    {
      "method": "POST",
      "path": "/admin/v1/me/verify-phone/sms-codes",
      "operation_id": "adminSendMyVerifyPhoneCode"
    },
    {
      "method": "PUT",
      "path": "/admin/v1/me/verify-phone",
      "operation_id": "adminChangeMyVerifyPhone"
    },
    {
      "method": "GET",
      "path": "/admin/v1/dashboard",
      "operation_id": "adminGetDashboard"
    },
    {
      "method": "GET",
      "path": "/admin/v1/admins",
      "operation_id": "adminListAdmins"
    },
    {
      "method": "POST",
      "path": "/admin/v1/admins",
      "operation_id": "adminCreateAdmin"
    },
    {
      "method": "GET",
      "path": "/admin/v1/admins/:admin_id",
      "operation_id": "adminGetAdmin"
    },
    {
      "method": "POST",
      "path": "/admin/v1/admins/:admin_id/initial-password",
      "operation_id": "adminRegenerateAdminInitialPassword"
    },
    {
      "method": "POST",
      "path": "/admin/v1/admins/:admin_id/disable",
      "operation_id": "adminDisableAdmin"
    },
    {
      "method": "POST",
      "path": "/admin/v1/admins/:admin_id/enable",
      "operation_id": "adminEnableAdmin"
    },
    {
      "method": "PUT",
      "path": "/admin/v1/admins/:admin_id/permissions",
      "operation_id": "adminSaveAdminPermissions"
    },
    {
      "method": "POST",
      "path": "/admin/v1/admins/:admin_id/totp/reset",
      "operation_id": "adminResetAdminTotp"
    },
    {
      "method": "POST",
      "path": "/admin/v1/admins/:admin_id/two-factor/disable",
      "operation_id": "adminDisableAdminTwoFactor"
    },
    {
      "method": "POST",
      "path": "/admin/v1/admins/:admin_id/two-factor/enable",
      "operation_id": "adminEnableAdminTwoFactor"
    },
    {
      "method": "PUT",
      "path": "/admin/v1/admins/:admin_id/display-name",
      "operation_id": "adminUpdateAdminDisplayName"
    },
    {
      "method": "POST",
      "path": "/admin/v1/admins/:admin_id/verify-phone/sms-codes",
      "operation_id": "adminSendAdminVerifyPhoneCode"
    },
    {
      "method": "PUT",
      "path": "/admin/v1/admins/:admin_id/verify-phone",
      "operation_id": "adminChangeAdminVerifyPhone"
    },
    {
      "method": "GET",
      "path": "/admin/v1/audit-logs",
      "operation_id": "adminListAuditLogs"
    },
    {
      "method": "GET",
      "path": "/admin/v1/audit-logs/:id",
      "operation_id": "adminGetAuditLog"
    },
    {
      "method": "GET",
      "path": "/admin/v1/exports",
      "operation_id": "adminListExports"
    },
    {
      "method": "POST",
      "path": "/admin/v1/exports",
      "operation_id": "adminCreateExport"
    },
    {
      "method": "GET",
      "path": "/admin/v1/exports/:id/download",
      "operation_id": "adminDownloadExport"
    },
    {
      "method": "POST",
      "path": "/admin/v1/exports/:id/retry",
      "operation_id": "adminRetryExport"
    },
    {
      "method": "GET",
      "path": "/admin/v1/users",
      "operation_id": "adminListUsers"
    },
    {
      "method": "GET",
      "path": "/admin/v1/invite-rewards",
      "operation_id": "adminListInviteRewards"
    },
    {
      "method": "GET",
      "path": "/admin/v1/invite-rewards/:invitee_id",
      "operation_id": "adminGetInviteReward"
    },
    {
      "method": "GET",
      "path": "/admin/v1/search",
      "operation_id": "adminSearch"
    },
    {
      "method": "GET",
      "path": "/admin/v1/users/lookup",
      "operation_id": "adminLookupUser"
    },
    {
      "method": "GET",
      "path": "/admin/v1/users/:user_id",
      "operation_id": "adminGetUser"
    },
    {
      "method": "POST",
      "path": "/admin/v1/users/:user_id/reveal",
      "operation_id": "adminRevealUserField"
    },
    {
      "method": "PUT",
      "path": "/admin/v1/users/:user_id/risk-state",
      "operation_id": "adminUpdateUserRiskState"
    },
    {
      "method": "POST",
      "path": "/admin/v1/users/:user_id/union-bindings/:platform/reset",
      "operation_id": "adminResetUserUnionBinding"
    },
    {
      "method": "POST",
      "path": "/admin/v1/users/:user_id/union-bindings/:platform/disable",
      "operation_id": "adminDisableUserUnionBinding"
    },
    {
      "method": "POST",
      "path": "/admin/v1/users/:user_id/union-bindings/:platform/enable",
      "operation_id": "adminEnableUserUnionBinding"
    },
    {
      "method": "GET",
      "path": "/admin/v1/users/:user_id/invitees",
      "operation_id": "adminListInvitees"
    },
    {
      "method": "POST",
      "path": "/admin/v1/users/:user_id/level",
      "operation_id": "adminChangeUserLevel"
    },
    {
      "method": "POST",
      "path": "/admin/v1/users/:user_id/inviter",
      "operation_id": "adminChangeInviter"
    },
    {
      "method": "PATCH",
      "path": "/admin/v1/users/:user_id/profile",
      "operation_id": "adminEditUserProfile"
    },
    {
      "method": "GET",
      "path": "/admin/v1/users/:user_id/devices",
      "operation_id": "adminListUserDevices"
    },
    {
      "method": "GET",
      "path": "/admin/v1/users/:user_id/fund-summary",
      "operation_id": "adminGetUserFundSummary"
    },
    {
      "method": "GET",
      "path": "/admin/v1/ledger",
      "operation_id": "adminListLedgerEntries"
    },
    {
      "method": "POST",
      "path": "/admin/v1/users/:user_id/reverified-devices",
      "operation_id": "adminAddUserReverifiedDevice"
    },
    {
      "method": "POST",
      "path": "/admin/v1/users/:user_id/realname-correction",
      "operation_id": "adminCorrectUserRealname"
    },
    {
      "method": "GET",
      "path": "/admin/v1/users/:user_id/data-exports",
      "operation_id": "adminListUserDataExports"
    },
    {
      "method": "POST",
      "path": "/admin/v1/users/:user_id/data-exports",
      "operation_id": "adminCreateUserDataExport"
    },
    {
      "method": "POST",
      "path": "/admin/v1/users/:user_id/data-exports/:export_id/download",
      "operation_id": "adminDownloadUserDataExport"
    },
    {
      "method": "GET",
      "path": "/admin/v1/orders",
      "operation_id": "adminListOrders"
    },
    {
      "method": "GET",
      "path": "/admin/v1/orders/status-counts",
      "operation_id": "adminCountOrdersByStatus"
    },
    {
      "method": "GET",
      "path": "/admin/v1/orders/summary",
      "operation_id": "adminSummarizeOrders"
    },
    {
      "method": "GET",
      "path": "/admin/v1/orders/:order_id",
      "operation_id": "adminGetOrder"
    },
    {
      "method": "POST",
      "path": "/admin/v1/orders/:order_id/hold",
      "operation_id": "adminHoldOrder"
    },
    {
      "method": "POST",
      "path": "/admin/v1/orders/:order_id/unhold",
      "operation_id": "adminUnholdOrder"
    },
    {
      "method": "POST",
      "path": "/admin/v1/orders/:order_id/reason-sub",
      "operation_id": "adminSetOrderReasonSub"
    },
    {
      "method": "POST",
      "path": "/admin/v1/orders/:order_id/reassign",
      "operation_id": "adminReassignOrder"
    },
    {
      "method": "GET",
      "path": "/admin/v1/order-syncs",
      "operation_id": "adminListOrderSyncs"
    },
    {
      "method": "POST",
      "path": "/admin/v1/order-syncs",
      "operation_id": "adminCreateOrderSync"
    },
    {
      "method": "GET",
      "path": "/admin/v1/order-syncs/limits",
      "operation_id": "adminGetOrderSyncLimits"
    },
    {
      "method": "GET",
      "path": "/admin/v1/rights-imports",
      "operation_id": "adminListRightsImports"
    },
    {
      "method": "POST",
      "path": "/admin/v1/rights-imports",
      "operation_id": "adminCreateRightsImport"
    },
    {
      "method": "GET",
      "path": "/admin/v1/rights-imports/:import_id",
      "operation_id": "adminGetRightsImport"
    },
    {
      "method": "GET",
      "path": "/admin/v1/claims",
      "operation_id": "adminListClaims"
    },
    {
      "method": "GET",
      "path": "/admin/v1/claims/:claim_id",
      "operation_id": "adminGetClaim"
    },
    {
      "method": "POST",
      "path": "/admin/v1/claims/:claim_id/items/:item_id/approve",
      "operation_id": "adminApproveClaimItem"
    },
    {
      "method": "POST",
      "path": "/admin/v1/claims/:claim_id/items/:item_id/reject",
      "operation_id": "adminRejectClaimItem"
    },
    {
      "method": "GET",
      "path": "/admin/v1/union-accounts",
      "operation_id": "adminListUnionAccounts"
    },
    {
      "method": "POST",
      "path": "/admin/v1/union-accounts/:union_account_id/reauthorize",
      "operation_id": "adminStartUnionReauthorization"
    },
    {
      "method": "GET",
      "path": "/admin/v1/union-accounts/:union_account_id/reauthorize/:session_id",
      "operation_id": "adminGetUnionReauthorization"
    },
    {
      "method": "POST",
      "path": "/admin/v1/union-accounts/oauth/callback",
      "operation_id": "adminCompleteUnionReauthorization"
    },
    {
      "method": "PUT",
      "path": "/admin/v1/union-accounts/:union_account_id/credential",
      "operation_id": "adminPutUnionCredential"
    },
    {
      "method": "GET",
      "path": "/admin/v1/union-accounts/alert-phones",
      "operation_id": "adminListUnionAlertPhones"
    },
    {
      "method": "POST",
      "path": "/admin/v1/union-accounts/alert-phones",
      "operation_id": "adminAddUnionAlertPhone"
    },
    {
      "method": "DELETE",
      "path": "/admin/v1/union-accounts/alert-phones",
      "operation_id": "adminRemoveUnionAlertPhone"
    },
    {
      "method": "GET",
      "path": "/admin/v1/union/account-options",
      "operation_id": "adminListUnionAccountOptions"
    },
    {
      "method": "GET",
      "path": "/admin/v1/union-pids",
      "operation_id": "adminListUnionPids"
    },
    {
      "method": "POST",
      "path": "/admin/v1/union-pids",
      "operation_id": "adminCreateUnionPid"
    },
    {
      "method": "PATCH",
      "path": "/admin/v1/union-pids/:pid_id",
      "operation_id": "adminUpdateUnionPid"
    },
    {
      "method": "POST",
      "path": "/admin/v1/union-pids/:pid_id/activate",
      "operation_id": "adminActivateUnionPid"
    },
    {
      "method": "POST",
      "path": "/admin/v1/union-pids/:pid_id/retire",
      "operation_id": "adminRetireUnionPid"
    },
    {
      "method": "GET",
      "path": "/admin/v1/platform-icons",
      "operation_id": "adminListPlatformIcons"
    },
    {
      "method": "GET",
      "path": "/admin/v1/platform-icons/:key/versions",
      "operation_id": "adminListPlatformIconVersions"
    },
    {
      "method": "POST",
      "path": "/admin/v1/platform-icons/:key/versions",
      "operation_id": "adminCreatePlatformIconVersion"
    },
    {
      "method": "POST",
      "path": "/admin/v1/platform-icons/:key/uploads",
      "operation_id": "adminUploadPlatformIcon"
    },
    {
      "method": "PATCH",
      "path": "/admin/v1/platform-icons/:key/versions/:version",
      "operation_id": "adminUpdatePlatformIconVersion"
    },
    {
      "method": "POST",
      "path": "/admin/v1/platform-icons/:key/publish",
      "operation_id": "adminPublishPlatformIcon"
    },
    {
      "method": "POST",
      "path": "/admin/v1/platform-icons/:key/restore-builtin",
      "operation_id": "adminRestoreBuiltinPlatformIcon"
    },
    {
      "method": "GET",
      "path": "/admin/v1/pages",
      "operation_id": "adminListPageConfigs"
    },
    {
      "method": "POST",
      "path": "/admin/v1/pages/popup-assets",
      "operation_id": "adminUploadPopupAsset"
    },
    {
      "method": "POST",
      "path": "/admin/v1/image-assets/:purpose",
      "operation_id": "adminUploadImageAsset"
    },
    {
      "method": "GET",
      "path": "/admin/v1/poster-backgrounds",
      "operation_id": "adminListPosterBackgrounds"
    },
    {
      "method": "POST",
      "path": "/admin/v1/poster-backgrounds",
      "operation_id": "adminUploadPosterBackground"
    },
    {
      "method": "POST",
      "path": "/admin/v1/poster-backgrounds/:id/review",
      "operation_id": "adminReviewPosterBackground"
    },
    {
      "method": "POST",
      "path": "/admin/v1/poster-backgrounds/:id/disable",
      "operation_id": "adminDisablePosterBackground"
    },
    {
      "method": "GET",
      "path": "/admin/v1/pages/:page_key",
      "operation_id": "adminGetPageConfig"
    },
    {
      "method": "GET",
      "path": "/admin/v1/pages/:page_key/versions",
      "operation_id": "adminListPageConfigVersions"
    },
    {
      "method": "POST",
      "path": "/admin/v1/pages/:page_key/versions",
      "operation_id": "adminCreatePageConfigVersion"
    },
    {
      "method": "GET",
      "path": "/admin/v1/pages/:page_key/versions/:version",
      "operation_id": "adminGetPageConfigVersion"
    },
    {
      "method": "POST",
      "path": "/admin/v1/pages/:page_key/publish",
      "operation_id": "adminPublishPageConfig"
    },
    {
      "method": "DELETE",
      "path": "/admin/v1/pages/:page_key/schedule",
      "operation_id": "adminCancelPageConfigSchedule"
    },
    {
      "method": "POST",
      "path": "/admin/v1/pages/:page_key/gray",
      "operation_id": "adminUpdatePageConfigGray"
    },
    {
      "method": "POST",
      "path": "/admin/v1/pages/:page_key/rollback",
      "operation_id": "adminRollbackPageConfig"
    },
    {
      "method": "POST",
      "path": "/admin/v1/pages/:page_key/preview-tokens",
      "operation_id": "adminCreatePagePreviewToken"
    },
    {
      "method": "GET",
      "path": "/admin/v1/search/settings",
      "operation_id": "adminGetSearchSettings"
    },
    {
      "method": "PUT",
      "path": "/admin/v1/search/hot-words",
      "operation_id": "adminUpdateSearchHotWords"
    },
    {
      "method": "PUT",
      "path": "/admin/v1/search/keyword-routes",
      "operation_id": "adminUpdateSearchKeywordRoutes"
    },
    {
      "method": "PUT",
      "path": "/admin/v1/search/default-word",
      "operation_id": "adminUpdateSearchDefaultWord"
    },
    {
      "method": "GET",
      "path": "/admin/v1/agreements",
      "operation_id": "adminListAgreements"
    },
    {
      "method": "POST",
      "path": "/admin/v1/agreements/:type/versions",
      "operation_id": "adminPublishAgreementVersion"
    },
    {
      "method": "GET",
      "path": "/admin/v1/agreements/:type/versions/:version",
      "operation_id": "adminGetAgreementVersion"
    },
    {
      "method": "GET",
      "path": "/admin/v1/product-pools",
      "operation_id": "adminListProductPools"
    },
    {
      "method": "POST",
      "path": "/admin/v1/product-pools",
      "operation_id": "adminCreateProductPool"
    },
    {
      "method": "GET",
      "path": "/admin/v1/product-pools/candidates",
      "operation_id": "adminSearchPoolCandidates"
    },
    {
      "method": "GET",
      "path": "/admin/v1/product-pools/:pool_id",
      "operation_id": "adminGetProductPool"
    },
    {
      "method": "PATCH",
      "path": "/admin/v1/product-pools/:pool_id",
      "operation_id": "adminUpdateProductPool"
    },
    {
      "method": "GET",
      "path": "/admin/v1/product-pools/:pool_id/items",
      "operation_id": "adminListPoolItems"
    },
    {
      "method": "POST",
      "path": "/admin/v1/product-pools/:pool_id/items",
      "operation_id": "adminAddPoolItem"
    },
    {
      "method": "DELETE",
      "path": "/admin/v1/product-pools/:pool_id/items/:product_key",
      "operation_id": "adminRemovePoolItem"
    },
    {
      "method": "PATCH",
      "path": "/admin/v1/product-pools/:pool_id/items/:product_key",
      "operation_id": "adminUpdatePoolItem"
    },
    {
      "method": "GET",
      "path": "/admin/v1/campaigns",
      "operation_id": "adminListCampaigns"
    },
    {
      "method": "POST",
      "path": "/admin/v1/campaigns",
      "operation_id": "adminCreateCampaign"
    },
    {
      "method": "PATCH",
      "path": "/admin/v1/campaigns/:campaign_id",
      "operation_id": "adminUpdateCampaign"
    },
    {
      "method": "GET",
      "path": "/admin/v1/articles",
      "operation_id": "adminListArticles"
    },
    {
      "method": "POST",
      "path": "/admin/v1/articles",
      "operation_id": "adminCreateArticle"
    },
    {
      "method": "GET",
      "path": "/admin/v1/articles/:article_id",
      "operation_id": "adminGetArticle"
    },
    {
      "method": "PUT",
      "path": "/admin/v1/articles/:article_id/draft",
      "operation_id": "adminSaveArticleDraft"
    },
    {
      "method": "POST",
      "path": "/admin/v1/articles/:article_id/publish",
      "operation_id": "adminPublishArticle"
    },
    {
      "method": "POST",
      "path": "/admin/v1/articles/:article_id/offline",
      "operation_id": "adminOfflineArticle"
    },
    {
      "method": "GET",
      "path": "/admin/v1/dict-items",
      "operation_id": "adminListDictItems"
    },
    {
      "method": "PUT",
      "path": "/admin/v1/dict-items",
      "operation_id": "adminSaveDictItems"
    },
    {
      "method": "GET",
      "path": "/admin/v1/dict-items/versions",
      "operation_id": "adminListDictItemVersions"
    },
    {
      "method": "POST",
      "path": "/admin/v1/dict-items/rollback",
      "operation_id": "adminRollbackDictItems"
    },
    {
      "method": "GET",
      "path": "/admin/v1/dict",
      "operation_id": "adminGetDict"
    },
    {
      "method": "GET",
      "path": "/admin/v1/notify-channels",
      "operation_id": "adminListNotifyChannels"
    },
    {
      "method": "PATCH",
      "path": "/admin/v1/notify-channels/:code",
      "operation_id": "adminSwitchNotifyChannels"
    },
    {
      "method": "PUT",
      "path": "/admin/v1/notify-channels/:code/sms",
      "operation_id": "adminRegisterNotifySms"
    },
    {
      "method": "DELETE",
      "path": "/admin/v1/notify-channels/:code/sms/pending",
      "operation_id": "adminDiscardNotifySms"
    },
    {
      "method": "POST",
      "path": "/admin/v1/notify-channels/:code/sms/pending/test",
      "operation_id": "adminRetestNotifySms"
    },
    {
      "method": "POST",
      "path": "/admin/v1/notify-channels/:code/sms/pending/enable",
      "operation_id": "adminEnableNotifySms"
    },
    {
      "method": "GET",
      "path": "/admin/v1/notify-logs",
      "operation_id": "adminListNotifyLogs"
    },
    {
      "method": "GET",
      "path": "/admin/v1/app-versions",
      "operation_id": "adminListAppVersions"
    },
    {
      "method": "GET",
      "path": "/admin/v1/app-versions/:platform/:channel",
      "operation_id": "adminGetAppVersion"
    },
    {
      "method": "PUT",
      "path": "/admin/v1/app-versions/:platform/:channel",
      "operation_id": "adminSaveAppVersion"
    },
    {
      "method": "GET",
      "path": "/admin/v1/risk-rules",
      "operation_id": "adminListRiskRules"
    },
    {
      "method": "POST",
      "path": "/admin/v1/risk-rules/:rule_id/enable",
      "operation_id": "adminEnableRiskRule"
    },
    {
      "method": "POST",
      "path": "/admin/v1/risk-rules/:rule_id/disable",
      "operation_id": "adminDisableRiskRule"
    },
    {
      "method": "GET",
      "path": "/admin/v1/commission-rules",
      "operation_id": "adminListCommissionRuleVersions"
    },
    {
      "method": "POST",
      "path": "/admin/v1/commission-rules",
      "operation_id": "adminCreateCommissionRuleDraft"
    },
    {
      "method": "GET",
      "path": "/admin/v1/commission-rules/:rule_version_id",
      "operation_id": "adminGetCommissionRuleVersion"
    },
    {
      "method": "DELETE",
      "path": "/admin/v1/commission-rules/:rule_version_id",
      "operation_id": "adminDeleteCommissionRuleDraft"
    },
    {
      "method": "GET",
      "path": "/admin/v1/commission-rules/:rule_version_id/validation",
      "operation_id": "adminValidateCommissionRuleDraft"
    },
    {
      "method": "POST",
      "path": "/admin/v1/commission-rules/:rule_version_id/trials",
      "operation_id": "adminRunCommissionRuleTrial"
    },
    {
      "method": "POST",
      "path": "/admin/v1/commission-rules/:rule_version_id/publish",
      "operation_id": "adminPublishCommissionRuleVersion"
    },
    {
      "method": "POST",
      "path": "/admin/v1/commission-rules/:rule_version_id/revoke",
      "operation_id": "adminRevokeCommissionRuleVersion"
    },
    {
      "method": "GET",
      "path": "/admin/v1/appeals",
      "operation_id": "adminListAppeals"
    },
    {
      "method": "POST",
      "path": "/admin/v1/appeals",
      "operation_id": "adminRegisterAppeal"
    },
    {
      "method": "GET",
      "path": "/admin/v1/appeals/:appeal_id",
      "operation_id": "adminGetAppeal"
    },
    {
      "method": "POST",
      "path": "/admin/v1/appeals/:appeal_id/claim",
      "operation_id": "adminClaimAppeal"
    },
    {
      "method": "POST",
      "path": "/admin/v1/appeals/:appeal_id/resolve",
      "operation_id": "adminResolveAppeal"
    },
    {
      "method": "GET",
      "path": "/admin/v1/blocked-requests",
      "operation_id": "adminListBlockedRequests"
    },
    {
      "method": "GET",
      "path": "/admin/v1/pay-orders",
      "operation_id": "listAdminPayOrders"
    },
    {
      "method": "GET",
      "path": "/admin/v1/pay-orders/:pay_order_id",
      "operation_id": "getAdminPayOrder"
    },
    {
      "method": "POST",
      "path": "/admin/v1/pay-orders/:pay_order_id/resolve",
      "operation_id": "resolveAdminPayOrder"
    },
    {
      "method": "POST",
      "path": "/admin/v1/pay-orders/:pay_order_id/refunds",
      "operation_id": "createAdminPayRefund"
    },
    {
      "method": "GET",
      "path": "/admin/v1/pay-refunds",
      "operation_id": "listAdminPayRefunds"
    },
    {
      "method": "GET",
      "path": "/admin/v1/pay-refunds/:pay_refund_id",
      "operation_id": "getAdminPayRefund"
    },
    {
      "method": "GET",
      "path": "/admin/v1/pay-anomalies",
      "operation_id": "listAdminPayAnomalies"
    },
    {
      "method": "POST",
      "path": "/admin/v1/pay-anomalies/:pay_anomaly_id/refunds",
      "operation_id": "createAdminPayAnomalyRefund"
    },
    {
      "method": "GET",
      "path": "/admin/v1/pay-recon-diffs",
      "operation_id": "listAdminPayReconDiffs"
    },
    {
      "method": "GET",
      "path": "/admin/v1/recon-diffs",
      "operation_id": "listAdminReconDiffs"
    },
    {
      "method": "GET",
      "path": "/admin/v1/recon-diffs/:recon_diff_id",
      "operation_id": "getAdminReconDiff"
    },
    {
      "method": "POST",
      "path": "/admin/v1/recon-diffs/:recon_diff_id/close",
      "operation_id": "closeAdminReconDiff"
    },
    {
      "method": "POST",
      "path": "/admin/v1/recon-diffs/:recon_diff_id/write-off",
      "operation_id": "writeOffAdminReconDiff"
    },
    {
      "method": "POST",
      "path": "/admin/v1/recon-diffs/:recon_diff_id/restore",
      "operation_id": "restoreAdminReconDiff"
    },
    {
      "method": "POST",
      "path": "/admin/v1/recon-diffs/:recon_diff_id/blacklist-clawback",
      "operation_id": "blacklistClawbackAdminReconDiff"
    },
    {
      "method": "POST",
      "path": "/admin/v1/recon-diffs/:recon_diff_id/balance-recalc",
      "operation_id": "recalcBalanceAdminReconDiff"
    },
    {
      "method": "GET",
      "path": "/admin/v1/adjustments",
      "operation_id": "adminListAdjustments"
    },
    {
      "method": "POST",
      "path": "/admin/v1/adjustments",
      "operation_id": "adminCreateAdjustment"
    },
    {
      "method": "GET",
      "path": "/admin/v1/adjustments/:adjust_id",
      "operation_id": "adminGetAdjustment"
    },
    {
      "method": "POST",
      "path": "/admin/v1/adjustments/:adjust_id/approve",
      "operation_id": "adminApproveAdjustment"
    },
    {
      "method": "POST",
      "path": "/admin/v1/adjustments/:adjust_id/reject",
      "operation_id": "adminRejectAdjustment"
    },
    {
      "method": "GET",
      "path": "/admin/v1/bad-debt-writeoffs",
      "operation_id": "adminListBadDebtWriteoffs"
    },
    {
      "method": "POST",
      "path": "/admin/v1/bad-debt-writeoffs/:id/approve",
      "operation_id": "adminApproveBadDebtWriteoff"
    },
    {
      "method": "GET",
      "path": "/admin/v1/settle-adjustments",
      "operation_id": "adminListSettleAdjustments"
    },
    {
      "method": "POST",
      "path": "/admin/v1/settle-adjust-batches/:batch_id/approve",
      "operation_id": "adminApproveSettleAdjustBatch"
    },
    {
      "method": "POST",
      "path": "/admin/v1/settle-adjust-batches/:batch_id/reject",
      "operation_id": "adminRejectSettleAdjustBatch"
    },
    {
      "method": "POST",
      "path": "/admin/v1/settle-adjust-runs",
      "operation_id": "adminRunSettleAdjust"
    },
    {
      "method": "GET",
      "path": "/admin/v1/withdrawals",
      "operation_id": "listAdminWithdrawals"
    },
    {
      "method": "GET",
      "path": "/admin/v1/withdrawals/:withdrawal_id",
      "operation_id": "getAdminWithdrawal"
    },
    {
      "method": "POST",
      "path": "/admin/v1/withdrawals/batch-approve",
      "operation_id": "adminBatchApproveWithdrawals"
    },
    {
      "method": "POST",
      "path": "/admin/v1/withdrawals/batch-manual-paid",
      "operation_id": "adminBatchManualPaid"
    },
    {
      "method": "GET",
      "path": "/admin/v1/unknown-payouts",
      "operation_id": "adminListUnknownPayouts"
    },
    {
      "method": "POST",
      "path": "/admin/v1/withdrawals/:withdrawal_id/query",
      "operation_id": "adminQueryPayoutResult"
    },
    {
      "method": "POST",
      "path": "/admin/v1/withdrawals/:withdrawal_id/resolve",
      "operation_id": "adminResolveUnknownPayout"
    },
    {
      "method": "POST",
      "path": "/admin/v1/withdrawals/:withdrawal_id/reject",
      "operation_id": "adminRejectWithdrawal"
    },
    {
      "method": "GET",
      "path": "/admin/v1/settle-bills",
      "operation_id": "listAdminSettleBills"
    },
    {
      "method": "GET",
      "path": "/admin/v1/settle-bills/:bill_id",
      "operation_id": "getAdminSettleBill"
    },
    {
      "method": "POST",
      "path": "/admin/v1/settle-bills/:bill_id/confirm",
      "operation_id": "confirmAdminSettleBill"
    },
    {
      "method": "POST",
      "path": "/admin/v1/settle-bills/:bill_id/supplement-batches",
      "operation_id": "createAdminSettleSupplementBatches"
    },
    {
      "method": "GET",
      "path": "/admin/v1/settle-batches/:batch_id/items",
      "operation_id": "listAdminSettleBatchItems"
    },
    {
      "method": "POST",
      "path": "/admin/v1/settle-batches/:batch_id/cancel-schedule",
      "operation_id": "cancelAdminSettleBatchSchedule"
    },
    {
      "method": "POST",
      "path": "/admin/v1/settle-batches/:batch_id/reject",
      "operation_id": "rejectAdminSettleBatch"
    },
    {
      "method": "POST",
      "path": "/admin/v1/settle-batches/:batch_id/resume",
      "operation_id": "resumeAdminSettleBatch"
    },
    {
      "method": "GET",
      "path": "/admin/v1/asset-snapshots",
      "operation_id": "listAdminAssetSnapshots"
    },
    {
      "method": "GET",
      "path": "/admin/v1/union-receipts",
      "operation_id": "adminListUnionReceipts"
    },
    {
      "method": "POST",
      "path": "/admin/v1/union-receipts",
      "operation_id": "adminCreateUnionReceipt"
    },
    {
      "method": "POST",
      "path": "/admin/v1/union-receipts/:receipt_id/reverse",
      "operation_id": "adminReverseUnionReceipt"
    },
    {
      "method": "POST",
      "path": "/admin/v1/payout-watermarks",
      "operation_id": "adminCreatePayoutWatermark"
    },
    {
      "method": "GET",
      "path": "/admin/v1/payout-batches",
      "operation_id": "listAdminPayoutBatches"
    },
    {
      "method": "POST",
      "path": "/admin/v1/payout-batches",
      "operation_id": "adminCreatePayoutBatch"
    },
    {
      "method": "GET",
      "path": "/admin/v1/payout-batches/:batch_id",
      "operation_id": "getAdminPayoutBatch"
    },
    {
      "method": "GET",
      "path": "/admin/v1/payout-overview",
      "operation_id": "adminGetPayoutOverview"
    },
    {
      "method": "GET",
      "path": "/admin/v1/fund-ledger",
      "operation_id": "adminGetFundLedger"
    },
    {
      "method": "GET",
      "path": "/admin/v1/kill-switches",
      "operation_id": "adminListKillSwitches"
    },
    {
      "method": "PUT",
      "path": "/admin/v1/kill-switches/:key",
      "operation_id": "adminUpdateKillSwitch"
    },
    {
      "method": "GET",
      "path": "/admin/v1/config-items",
      "operation_id": "adminListConfigItems"
    },
    {
      "method": "POST",
      "path": "/admin/v1/config-items/batch",
      "operation_id": "adminBatchUpdateConfigItems"
    },
    {
      "method": "GET",
      "path": "/admin/v1/config-items/:key",
      "operation_id": "adminGetConfigItem"
    },
    {
      "method": "PUT",
      "path": "/admin/v1/config-items/:key",
      "operation_id": "adminUpdateConfigItem"
    },
    {
      "method": "GET",
      "path": "/admin/v1/config-items/:key/versions",
      "operation_id": "adminListConfigItemVersions"
    },
    {
      "method": "POST",
      "path": "/admin/v1/config-items/:key/rollback",
      "operation_id": "adminRollbackConfigItem"
    },
    {
      "method": "GET",
      "path": "/admin/v1/product-feedbacks",
      "operation_id": "adminListProductFeedbacks"
    },
    {
      "method": "GET",
      "path": "/admin/v1/agent-traces/sessions",
      "operation_id": "adminListAgentSessions"
    },
    {
      "method": "GET",
      "path": "/admin/v1/agent-traces/sessions/:session_id",
      "operation_id": "adminGetAgentSession"
    },
    {
      "method": "GET",
      "path": "/admin/v1/agent-traces/reports",
      "operation_id": "adminListAgentReports"
    },
    {
      "method": "POST",
      "path": "/admin/v1/agent-traces/reports/:message_id/handle",
      "operation_id": "adminHandleAgentReport"
    }
  ]
} as const;

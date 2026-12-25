// Invite reward records page copy (01 F-ADM-27, 04 §6.6 invite-rewards; BR-INV-24). Enum names
// follow BR-INV-24 wording; the page never shows a raw enum code. Read only: no write wording.
export const inviteRewardsTexts = {
  title: '邀请奖励发放记录',
  /** Third breadcrumb under 规则与配置 / 配置中心. */
  crumb: '发放记录',
  back: '返回配置中心',
  dash: '—',
  object: '发放记录',
  invalidQuery: '查询条件有误，请检查被邀请人、邀请人与日期后重新查询。',
  filters: {
    invitee: '被邀请人 ID',
    inviteePlaceholder: '被邀请人的用户 ID',
    inviter: '邀请人 ID',
    inviterPlaceholder: '邀请人的用户 ID',
    status: '状态',
    all: '全部',
    qualified: '取得资格日期',
    qualifiedFrom: '取得资格起始日期',
    qualifiedTo: '取得资格结束日期',
  },
  columns: {
    parties: '被邀请人 / 邀请人',
    status: '状态',
    result: '发放结果 / 原因',
    amount: '每方金额',
    source: '来源 / 取得资格',
    trigger: '触发订单 / 时间',
    grantedAt: '到账时间',
    actions: '操作',
  },
  detailAction: '查看',
  detailActionLabel: (phone: string): string => `查看 ${phone} 的发放记录`,
  detail: {
    title: '发放记录详情',
    notFound: '没有这位被邀请人的发放记录',
    groups: { result: '发放结果', parties: '双方', trigger: '触发' },
    invitee: '被邀请人',
    inviter: '邀请人',
    amount: '每方金额',
    eligibilityDays: '资格有效期',
    days: (days: number): string => `${days} 天`,
    source: '绑定来源',
    qualifiedAt: '取得资格时间',
    triggerOrder: '触发订单',
    triggeredAt: '触发时间',
    status: '状态',
    voidReason: '作废原因',
    inviterResult: '邀请人结果',
    inviteeResult: '被邀请人结果',
    grantedAt: '到账时间',
  },
  /** invite_reward_status (BR-INV-24 资格记录与状态). */
  status: {
    qualified: '待触发',
    deferred: '已顺延',
    processed: '已处理',
    voided: '已作废',
    expired: '已过期',
  },
  /** invite_reward_party_result: one party's result. */
  result: {
    granted: '已发',
    skipped: '不发',
  },
  /** Shown for a party without a result yet (before processing, voided or expired). */
  noResult: '—',
  /** invite_reward_skip_reason (BR-INV-24 ③). */
  skipReason: {
    same_device: '同设备',
    same_ip: '同 IP',
    deleted_phone_retained: '手机号命中注销留存',
    multi_account: '同设备多账号',
    risk_restricted: '封禁、申诉或冻结中',
    deleting: '处于注销流程',
    minor: '未满 18 周岁',
  },
  /** invite_reward_void_reason (BR-INV-24 ③ ⑥). */
  voidReason: {
    relation_changed: '邀请关系已变',
    order_clawed_back: '触发订单被扣回',
    order_rights: '触发订单进入维权',
  },
  /** invite_reward_bind_source (BR-INV-24 ①). */
  bindSource: {
    landing: '落地页',
    register: '注册填码',
    backfill: '补填邀请码',
  },
  separator: ' · ',
} as const;

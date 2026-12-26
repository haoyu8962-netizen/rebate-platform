// Claim review copy (design-hifi AdmClaims, AdmClaimsStates, AdmClaimReview;
// design/specs/admin-claims.md; 01 F-ADM-06, F1-07f). Admin copy stays here, not in
// contracts/texts.default.json (规划/03 §9). Status, reject-reason, link-source and platform names
// come only from the console dictionary (BR-TEXT-25 admin_dict.claim_status.* /
// claim_reject_reason.* / scene.* / platform.*, through providers/dict; a missing key shows the
// code), so none of them is written here. Tab names, evidence labels and the pre-review note follow
// the boards (admin.claims.*). Which claims, items and decisions exist always comes from the server.
export const claimsTexts = {
  title: '找回审核',
  dash: '—',
  loading: '加载中…',
  total: (total: number): string => `共 ${total} 条`,

  filters: {
    platform: '平台',
    platformAll: '全部平台',
    evidence: '证据等级',
    evidenceAll: '全部',
    query: '订单号 / 找回单号',
    queryPlaceholder: '订单号、子订单号或找回单号',
    user: '用户',
    userPlaceholder: '用户 UID',
    submit: '查询',
    reset: '重置',
  },
  tabAll: '全部',

  listTitle: '找回申请',
  autoMatchedNote:
    '自动匹配待确认（全部子订单证据为强）置顶显示；每张找回单都要由客服逐个子订单确认。',
  /** 后台体验 A-5: on another tab while auto-matched claims wait (they are the ones to do first). */
  autoMatchedWaiting: (count: number): string =>
    `还有 ${count} 张「自动匹配待确认」的找回单（全部子订单证据为强），建议先处理。`,
  autoMatchedGo: (count: number): string => `先处理自动匹配（${count}）`,
  columns: {
    claimId: '找回单号',
    orderNo: '订单号',
    platform: '平台',
    user: '用户',
    paidDate: '付款日期（用户填）',
    submittedAt: '提交时间',
    evidence: '证据等级',
    status: '状态',
    actions: '操作',
  },
  reviewAction: '审核',
  viewAction: '查看',
  /** Screen-reader name of a row's action (规格 §6: 「审核 CL…」). */
  reviewActionName: (claimId: string): string => `审核 ${claimId}`,
  viewActionName: (claimId: string): string => `查看 ${claimId}`,

  empty: '没有符合条件的找回申请',
  emptyConditions: (conditions: string, tab: string): string =>
    `当前条件：${conditions}（页签「${tab}」）。换个条件，或清空后查看全部。`,
  conditionSeparator: ' · ',
  condition: (label: string, value: string): string => `${label} ${value}`,
  resetConditions: '重置条件',
  loadFailedTitle: '列表加载失败',
  loadFailedDescription: '网络错误或服务异常；已填条件保留，点【重试】按同样条件重新请求。',
  invalidQueryDescription: '查询条件不正确（参数错误），请核对订单号、找回单号或用户 UID 后再查。',
  retry: '重试',
  forbiddenTitle: '无权限查看找回审核',
  forbiddenDescription: '当前账号没有找回审核的权限点（order.claim），请联系超管勾选。',

  evidence: {
    strong: '强',
    weak: '弱',
    none: '无',
  } as Readonly<Record<string, string>>,
  matchFields: {
    order_no: '订单号',
    paid_date: '付款日期',
  } as Readonly<Record<string, string>>,

  review: {
    title: '审核找回单',
    crumb: '审核',
    back: '返回列表',
    loading: '正在加载找回单…',
    loadFailedTitle: '找回单加载失败',
    loadFailedDescription: '网络错误或服务异常，点【重试】重新读取这张找回单。',
    invalidTitle: '找回单不存在或参数错误',
    invalidDescription: '没有找到这张找回单（参数错误），请返回列表重新选择。',
    forbiddenTitle: '无权限审核找回',
    forbiddenDescription: '当前账号没有找回审核的权限点（order.claim），页面不再显示找回单内容。',
    infoTitle: '用户提交的信息',
    fields: {
      claimId: '找回单号',
      status: '状态',
      applicant: '申请人',
      submittedAt: '提交时间',
      platform: '平台',
      orderNo: '订单号',
      paidDate: '付款日期（用户填）',
      evidence: '证据等级',
      reason: '最近审核说明',
    },
    evidenceTitle: '证据视图',
    evidenceNote:
      '逐项比对用户填写与联盟回传；是否一致以服务端比对结论为准。证据记录只列该子订单计入证据的转链 / 打开记录（时间为北京时间）。',
    childHeading: (index: number): string => `子订单 ${index} · `,
    compareColumns: {
      field: '比对项',
      user: '用户填写',
      union: '联盟回传',
      verdict: '比对结论',
    },
    matched: '一致',
    mismatched: '不一致',
    linksHeading: '证据记录',
    linkColumns: {
      at: '时间',
      scene: '场景',
    },
    noLinks: '无证据记录',
    ordersTitle: '匹配到的订单',
    ordersSummary: (count: number, pending: number): string =>
      `${count} 个子订单 · 待审 ${pending}`,
    notice:
      '按子订单逐个审核。审核前核对证据：证据不足就驳回，用户可重新提交；通过后订单写入申请人并锁定归属，不提供改给其他用户，也不能撤销。',
    noteLabel: '审核说明（必填，至少 5 个字）',
    notePlaceholder: '写明核对依据，例如付款记录与点击记录一致',
    rejectNotePlaceholder: '说明驳回依据，申请人会收到驳回原因',
    noteTooShort: '说明至少 5 个字（去掉首尾空白后）',
    noteTooLong: '说明最多 200 个字（去掉首尾空白后），请删减后再提交',
    prefill: '证据核实一致',
    prefillName: '一键填入：证据核实一致',
    approve: '通过',
    reject: '驳回',
    rejectReason: '驳回原因',
    rejectReasonPlaceholder: '选择驳回原因',
    rejectReasonMissing: '请选择驳回原因',
    cancel: '取消',
    confirmReject: '确认驳回',
    decision: '审核结果',
    decidedBy: '处理人',
    decidedAt: '处理时间',
    system: '系统',
    autoAttributed: '订单已被自动归属',
    autoAttributedDescription: '审核前该订单已被同步归属，子订单由系统自动结案。',
    orderInvalid: '订单已失效，已按系统原因驳回',
    conflict: '该子订单已被他人处理（状态已变化），已刷新为最新结果，请查看后再操作。',
    invalid: '参数错误：请检查说明与驳回原因后重试。',
    /** 断网、超时或 5xx：这次审核可能已经生效。 */
    unknown: '网络中断或服务异常，结果未知，请刷新核对后再操作。',
    failed: '提交失败，请稍后重试。',
  },
} as const;

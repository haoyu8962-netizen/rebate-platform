// 对账与差错页文案（规格 admin-recon.md，画板 AdmReconDiffsList / AdmReconDiffs；F1-08e，核销 F1-08eb，
// 黑名单复核确认扣回 F1-08ec，申诉恢复 / 平台恢复与联盟对账不一致的订单入口 F1-08ef）。差错单类型、来源、状态的中文名只从后台字典读（BR-TEXT-25
// admin_dict.recon_diff_type.*、admin_dict.recon_diffs.source.*、admin_dict.recon_diff_status.*，
// 经 providers/dict），字典缺键时显示编码，所以这里不写这些名字。错误措辞按 contracts/error-codes.yaml（BR-TEXT-14）；20001 的
// blacklist_clawback_* 两个原因只出现在后台接口，显示这里的后台文案，不进用户侧字典。
export const reconTexts = {
  title: '对账与差错',
  listTitle: '差错单',
  dash: '—',
  /** Order-side blacklist dimensions (contracts/enums/identity.yaml blocklist_dimension). */
  dimensions: {
    channel: '渠道',
    order_no_suffix: '淘宝订单号后 6 位',
  } as Readonly<Record<string, string>>,
  /** What a difference refers to (`ref_type`, a free string of the contract, no dictionary group). */
  refTypes: {
    order: '订单',
    withdrawal: '提现单',
    account: '账户',
    ledger_account: '账户',
    settlement: '月结账单',
    settle_bill: '月结账单',
    month_end: '月末核对',
    voucher: '记账凭证',
    recon_diff: '差错单',
    pay_order: '支付单',
    pay_anomaly: '异常收款',
    pay_refund: '退款单',
    out_refund_no: '退款单',
  } as Readonly<Record<string, string>>,
  otherRef: '其他单据',
  notHere: '收款对账的差错在「支付单」页处理；对账任务与导出尚未接入。',
  filter: {
    type: '类型',
    source: '来源',
    status: '状态',
    period: '周期',
    periodFrom: '周期起',
    periodTo: '周期止',
    periodPlaceholder: '2026-09 或 2026-09-30',
    ref: '关联单据号',
    refPlaceholder: '完整单据号',
    all: '全部',
    periodInvalid: '周期写成 2026-09 或 2026-09-30',
    periodRange: '周期起不能晚于周期止',
  },
  columns: {
    id: '差错单号',
    type: '类型',
    source: '来源',
    period: '周期',
    ref: '关联单据',
    expected: '我方已记',
    actual: '对方',
    diff: '差额',
    status: '状态',
    actions: '操作',
  },
  detailEntry: '详情',
  diffHelp:
    '差额 = 我方已记 − 对方，正负只表示哪边大。我方已记是平台账上的金额，对方是联盟、通道或账户核对得到的金额。',
  /** 后台体验 D-5: under the status of a difference still open / processing (calendar days). */
  waiting: (days: number): string => (days === 0 ? '今天挂起' : `已挂 ${days} 天`),
  waitingTitle: (time: string): string => `发现时间：${time}`,
  /**
   * 后台体验 D-7: what the close / write-off dialog is about, with the drawer's own labels
   * (类型 · 我方已记 · 对方 · 差额).
   */
  dialogSummary: (type: string, expected: string, actual: string, diff: string): string =>
    `${type} · 我方已记 ${expected} · 对方 ${actual} · 差额 ${diff}`,
  /**
   * F1-08cy: lines of the dynamic-code dialog after 差错单号 (close, write-off and clawback alike):
   * the type, then the amounts as the list / dialog shows them (sign kept). Close and write-off
   * list the three amounts with the drawer's labels side by side (no formula); clawback shows
   * the difference's 差错单金额, as its confirm dialog does, since the server computes the take.
   */
  stepUpFacts: {
    type: (name: string): string => `类型：${name}`,
    amounts: (expected: string, actual: string, diff: string): string =>
      `我方已记 ${expected} · 对方 ${actual} · 差额 ${diff}`,
    clawbackAmount: (amount: string): string => `差错单金额：${amount}（实扣以系统计算为准）`,
  },
  drawer: {
    title: '差错单详情',
    failed: '差错单读取失败',
    missing: '差错单不存在或已不可见',
    retry: '重新读取',
    id: '差错单号',
    source: '来源',
    status: '状态',
    period: '周期',
    ref: '关联单据',
    order: '订单',
    dimensions: '命中维度',
    fullRef: '完整单据号',
    expected: '我方已记',
    actual: '对方',
    diff: '差额',
    createdAt: '发现时间',
    closedAt: '关闭时间',
    updatedAt: '更新时间',
    handler: '处理人',
    unhandled: '未处理',
    resolution: '原因',
    closeEntry: '已关闭（不处理）',
    writeOffEntry: '核销',
    clawbackEntry: '确认扣回',
    restoreEntry: '确认恢复',
    ordersEntry: '去订单详情',
    syncEntry: '按单号手动同步',
  },
  /**
   * F1-08co: a close / write-off / clawback got no definite answer. The dialog shows a title, the
   * action's own `unknown` text and a line with what the page read of the difference since then.
   */
  outcomeUnknown: {
    title: '本次提交结果未知',
    reading: '正在重新读取这张差错单…',
    read: (status: string, at: string): string => `刚读到的最新状态：${status}（读取于 ${at}）。`,
    handled:
      '这张差错单已经处理完（可能是这次提交已经生效，也可能是别人处理的），不需要再提交，点【取消】离开即可。',
    unread: '没能读到最新状态，可以点【重新读取】再读一次。',
    readAgain: '重新读取',
    /**
     * F1-08cp: after an unknown outcome, a later submit was refused with no reply of its own (the
     * 4xx without a branch). Said in the red line above the unknown-outcome notice; it does not
     * call it a failure nor ask to submit again.
     */
    refusedAgain:
      '刚才的再次提交没有被受理；本窗口此前的提交结果仍然未知，请先看下面读到的最新状态。',
  },
  close: {
    title: '关闭差错单（不处理）',
    label: '关闭原因',
    placeholder: '写明为什么不处理',
    note: '关闭后状态变为「已关闭（不处理）」，并同时解除以本差错单为来源的提现冻结。',
    target: (id: string): string => `差错单号：${id}`,
    submit: '确认关闭',
    cancel: '取消',
    invalid: '请填写关闭原因（去掉首尾空白后 1–200 字）',
    rejected: '关闭原因不符合要求，请修改后再提交',
    /** F1-08cp: the same field refusal after an unknown outcome (that earlier body was never applied). */
    rejectedAfterUnknown: '关闭原因不符合要求，此前的提交没有生效，请修改后再提交',
    done: (released: number): string => `差错单已关闭（不处理），已解除 ${released} 笔提现冻结。`,
    conflict: '该差错单的状态已变化（可能已被他人处理），已重新读取最新状态。',
    changed: '请求内容有变化，请关闭对话框后重新提交。',
    running: '上一次提交仍在处理中，请稍后刷新查看结果。',
    // F1-08co: no definite answer (network, timeout, unreadable reply, 5xx); shown under
    // `outcomeUnknown.title` with the state the page reads again.
    unknown:
      '这次关闭可能已经生效。请先看下面读到的最新状态再决定。只有确认还没生效、仍需关闭时，才在本窗口提交：本窗口内提交只会生效一次；关掉本窗口再打开，算新的一次提交。',
    /** F1-08cp: the unknown-outcome text once this dialog can no longer submit (10403, 20901). */
    unknownNoSubmit:
      '这次关闭可能已经生效。本窗口现在不能再提交，请以下面读到的最新状态为准，核对后点【取消】离开。',
    forbidden: '当前账号无权限关闭差错单，请联系超级管理员开通。',
    missing: '差错单不存在或已不可见，已重新读取列表。',
    failed: '关闭失败，请稍后重试。',
    stepUpOperation: '关闭差错单（不处理，并解除提现冻结）',
    stepUpAgain: '上次验证没有被接受，请重新输入动态码后继续（沿用同一次提交）。',
  },
  writeOff: {
    title: '核销差错单（迟到成功）',
    note: '确认后会凭支付宝账单行把原提现单记为接口打款成功，不会重复打款；同时解除以本差错单为来源的提现冻结。',
    target: (id: string): string => `差错单号：${id}`,
    withdrawal: (ref: string): string => `原提现单：${ref}`,
    label: '备注（选填）',
    placeholder: '最多 200 字',
    submit: '确认核销',
    cancel: '取消',
    invalid: '备注去掉首尾空白后最多 200 字',
    rejected: '备注不符合要求（去掉首尾空白后 1–200 字），请修改后再提交',
    /** F1-08cp: the same field refusal after an unknown outcome (that earlier body was never applied). */
    rejectedAfterUnknown:
      '备注不符合要求（去掉首尾空白后 1–200 字），此前的提交没有生效，请修改后再提交',
    stepUpOperation: '核销差错单（原提现单记为接口打款成功）',
    stepUpAgain: '动态码已失效，请重新验证后继续（沿用同一次提交）。',
    done: (released: number): string =>
      `差错单已核销，原提现单已记为接口打款成功，已解除 ${released} 笔提现冻结。`,
    conflictDiff: '该差错单的状态已变化（可能已被他人处理），本次未核销；已重新读取最新状态。',
    conflictWithdrawal:
      '原提现单的状态已变化（已不是待打款），本次未核销；已重新读取差错单，请核对后再处理。',
    changed: '请求内容有变化，请关闭对话框后重新提交。',
    running: '上一次提交仍在处理中，请稍后刷新查看结果。',
    unknown:
      '这次核销可能已经生效。请先看下面读到的最新状态再决定。只有确认还没生效、仍需核销时，才在本窗口提交：本窗口内提交只会生效一次；关掉本窗口再打开，算新的一次提交。',
    /** F1-08cp: the unknown-outcome text once this dialog can no longer submit (10403, 20901). */
    unknownNoSubmit:
      '这次核销可能已经生效。本窗口现在不能再提交，请以下面读到的最新状态为准，核对后点【取消】离开。',
    forbidden: '当前账号无权限核销差错单，请联系超级管理员开通。',
    missing: '差错单不存在或已不可见，已重新读取列表。',
    failed: '核销失败，请稍后重试。',
    guard: {
      not_payer_side_case: '不能核销：该差错单不是「付款方侧失败退回、账单显示成功」的情形。',
      writeoff_disabled: '不能核销：核销功能当前未开启，请联系超级管理员。',
      withdrawal_not_returned: '不能核销：原提现单没有经付款方侧失败退回（不是待打款的退回单）。',
      transfer_attempts_mismatch: '不能核销：原提现单的转账次数与账单不一致，请走调账处理。',
      amount_mismatch: '不能核销：账单金额与原提现单实付金额不一致，请走调账处理。',
    },
  },
  clawback: {
    title: '确认扣回（黑名单复核）',
    note: '确认后按订单整单扣回规则，扣回各受益人在该订单上已入账的返利；实扣金额以系统计算为准，可能与差错单金额不同。不扣回请用【已关闭（不处理）】结案。',
    target: (id: string): string => `差错单号：${id}`,
    order: (orderKey: string): string => `订单：${orderKey}`,
    dimensions: (names: string): string => `命中维度：${names}`,
    separator: '、',
    expected: (amount: string): string => `差错单金额（登记时的已入账返利）：${amount}`,
    label: '备注（选填）',
    placeholder: '最多 200 字',
    submit: '确认扣回',
    cancel: '取消',
    invalid: '备注去掉首尾空白后最多 200 字',
    rejected: '备注不符合要求（去掉首尾空白后 1–200 字），请修改后再提交',
    /** F1-08cp: the same field refusal after an unknown outcome (that earlier body was never applied). */
    rejectedAfterUnknown:
      '备注不符合要求（去掉首尾空白后 1–200 字），此前的提交没有生效，请修改后再提交',
    stepUpOperation: '黑名单复核确认扣回（扣回该订单已入账的返利）',
    stepUpAgain: '动态码已失效，请重新验证后继续（沿用同一次提交）。',
    done: (amount: string): string =>
      `扣回完成：实扣 ${amount}（系统计算），差错单状态为「已调账」。`,
    disabled: '不能扣回：黑名单复核扣回功能当前未开启，请联系超级管理员；差错单保持不变。',
    notSupported:
      '不能扣回：该差错单不是「已入账订单命中黑名单」类型，或关联单据指不到本应用的订单；差错单保持不变。',
    orderGone:
      '本次未扣回：该订单已不是「已入账」状态（可能已被另一张差错单扣回或已作废）；请用【已关闭（不处理）】结案该差错单。',
    conflictDiff: '该差错单的状态已变化（可能已被他人处理），本次未扣回；已重新读取最新状态。',
    changed: '请求内容有变化，请关闭对话框后重新提交。',
    running: '上一次提交仍在处理中，请稍后刷新查看结果。',
    unknown:
      '这次扣回可能已经生效。请先看下面读到的最新状态再决定。只有确认还没生效、仍需扣回时，才在本窗口提交：本窗口内提交只会生效一次；关掉本窗口再打开，算新的一次提交。',
    /** F1-08cp: the unknown-outcome text once this dialog can no longer submit (10403, 20901). */
    unknownNoSubmit:
      '这次扣回可能已经生效。本窗口现在不能再提交，请以下面读到的最新状态为准，核对后点【取消】离开。',
    forbidden: '当前账号无权限确认扣回，请联系超级管理员开通。',
    missing: '差错单不存在或已不可见，已重新读取列表。',
    failed: '扣回失败，请稍后重试。',
  },
  restore: {
    title: '确认恢复',
    note: '确认后由系统按规则重新计算并补发返利（或把订单恢复到对应状态）；实补金额以系统计算为准，可能与差错单金额不同，也可能为 ¥0.00。不恢复请用【已关闭（不处理）】结案。',
    target: (id: string): string => `差错单号：${id}`,
    type: (name: string): string => `类型：${name}`,
    ref: (ref: string): string => `关联单据：${ref}`,
    expected: (amount: string): string => `差错单金额（登记时的金额，仅作展示）：${amount}`,
    label: '备注（选填）',
    placeholder: '最多 200 字',
    submit: '确认恢复',
    cancel: '取消',
    retry: '原样重试',
    check: '去核对最新状态',
    invalid: '备注去掉首尾空白后最多 200 字',
    rejected: '备注不符合要求（去掉首尾空白后 1–200 字），请修改后再提交',
    done: (amount: string): string =>
      `恢复完成：实补 ${amount}（系统计算），差错单状态为「已调账」。`,
    unknown:
      '上次提交结果未知：未确认是否已恢复。备注已锁定，只能点【原样重试】（沿用同一次提交，不会重复补发），或去核对差错单最新状态。',
    unknownHint: {
      running: '系统仍在处理上一次提交。',
      expired: '登录已失效，重新登录后再点【原样重试】。',
      forbidden: '当前账号暂无恢复权限，权限恢复后再点【原样重试】。',
      rateLimited: '操作过于频繁，请稍候再点【原样重试】。',
      other: '网络或服务异常，没有拿到确定答复。',
    },
    reasons: {
      restore_not_supported:
        '不能恢复：该差错单的类型或关联订单不支持恢复；差错单保持不变，可用【已关闭（不处理）】结案。',
      restore_user_deleted:
        '不能恢复：该会员已注销，无法补发；差错单保持不变，请用【已关闭（不处理）】结案。',
      restore_platform_invalid:
        '不能恢复：平台已再次判定该订单无效（或已有结算后失效记录）；差错单与资金都未变动，可用【已关闭（不处理）】结案。',
      restore_commission_zero:
        '不能恢复：该订单当前的联盟佣金为 0，不满足恢复条件；差错单保持不变，可用【已关闭（不处理）】结案。',
      restore_snapshot_unavailable:
        '不能恢复：该订单的佣金快照暂时无法生成（规则版本、付款时间或推广位场景不可用）；差错单保持不变，可稍后再处理或用【已关闭（不处理）】结案。',
    },
    conflictDiff: '该差错单的状态已变化（可能已被他人处理），本次未恢复；已重新读取最新状态。',
    conflictOrder:
      '本次未恢复：关联订单的状态已变化（已不是登记时的作废 / 扣回状态），差错单已过时；已重新读取，请用【已关闭（不处理）】结案。',
    missing: '差错单不存在或已不可见，本次未恢复；已重新读取。',
    forbidden: '当前账号无权限确认恢复，请联系超级管理员开通。',
    expired: '登录已失效，本次未恢复；请重新登录后再提交。',
    rateLimited: '操作过于频繁，本次未恢复；请稍后再提交。',
    // 10003 (D10-3467): the server still asks this action for a verification the console does
    // not run (D10-3425 ①); nothing was written.
    stepUpRequired: '系统暂时还要求本操作先完成身份验证，本次未执行恢复；可稍后再提交。',
  },
  union: {
    syncRejected: '同步请求未被接受（平台或子订单号不符合要求）；差错单保持不变。',
    // 20001 [order_nos]: the platform has no sync by order number (its max_order_nos is 0).
    syncUnsupported:
      '该平台暂不支持按单号同步，本次未提交；请点【去订单详情】到订单页改用按时间窗同步。差错单保持不变。',
  },
} as const;

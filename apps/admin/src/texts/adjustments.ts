// 调账与核销页文案（资源 adjustments，菜单 资金 / 调账与核销；F1-08ca 只读：调账单列表与详情、坏账核销
// 候选单；F1-08cb 新建调账与红冲，一步提交并生效；F1-08cc 批准 / 驳回系统预填单；F1-08cd 批准坏账核销）。调账单状态、原因码、候选单状态的中文名只从后台字典读（BR-TEXT-25
// admin_dict.admin_adjustments.*、admin_dict.bad_debt_writeoff.*，contracts/texts.admin.default.json），
// 缺键显示编码，所以这里不写这些名字。方向、关联单据类型、对方科目按 contracts/enums/fund.yaml 的值名。
export const adjustmentsTexts = {
  title: '调账与核销',
  dash: '—',
  /** created_by null: a form the system prefilled. */
  system: '系统',
  forbidden: '无权限查看调账与核销',
  retry: '重试',
  all: '全部',
  tabs: {
    adjustments: '调账单',
    writeoffs: '坏账核销',
  },
  adjustments: {
    name: '调账单',
    empty: '暂无调账单',
    reversed: '已红冲',
    detailEntry: '详情',
    reverseEntry: '红冲',
    approveEntry: '批准',
    filter: {
      status: '状态',
      reason: '原因',
      user: '用户 ID',
      userPlaceholder: '完整用户 ID',
    },
    /** 行操作的无障碍名称：动作加单号末 8 位。 */
    rowAction: (action: string, id: string): string => `${action} 调账单 ${id.slice(-8)}`,
    columns: {
      id: '调账单号',
      user: '用户',
      direction: '方向',
      amount: '金额',
      reason: '原因',
      status: '状态',
      reversal: '红冲',
      creator: '创建人',
      created: '创建时间',
      actions: '操作',
    },
  },
  writeoffs: {
    name: '核销候选单',
    columns: {
      id: '候选单号',
      user: '用户',
      since: '负余额起始日',
      days: '负余额天数',
      candidate: '生成时金额',
      available: '当前可用余额',
      frozen: '冻结',
      status: '状态',
      created: '生成时间',
      actions: '操作',
    },
    approveEntry: '批准核销',
    /** 行操作的无障碍名称：动作加单号末 8 位。 */
    rowAction: (action: string, id: string): string => `${action} 候选单 ${id.slice(-8)}`,
    /** 后台体验 N-1: next to 【批准核销】 on a candidate the server would refuse now (approve_blocked). */
    blocked: '有冻结提现',
    blockedHint:
      '暂不能核销：该用户有冻结中的提现金额，先把提现单处理到终态再批准；现在批准会被拒绝。',
  },
  detail: {
    title: '调账单详情',
    missing: '调账单不存在或已不可见',
    failed: '调账单读取失败',
    forbidden: '无权限查看该调账单',
    groups: { document: '单据', process: '处理' },
    refsTitle: '关联单据',
    noRefs: '无关联单据',
    fields: {
      id: '调账单号',
      user: '用户',
      direction: '方向',
      amount: '金额',
      reason: '原因',
      status: '状态',
      subject: '对方科目',
      note: '说明',
      voucher: '凭证',
      reverses: '原调账单',
      reversedBy: '红冲单',
      creator: '创建人',
      created: '创建时间',
      reviewer: '审核人',
      reviewed: '审核时间',
      rejectNote: '驳回原因',
    },
    refColumns: {
      type: '单据类型',
      id: '单据号',
    },
  },
  /** contracts/enums/fund.yaml admin_adjustment_direction. */
  direction: {
    increase: '调增',
    decrease: '调减',
  },
  /** contracts/enums/fund.yaml admin_adjustment_ref_type. */
  refType: {
    recon_diff: '差错单',
    withdrawal: '提现单',
    order: '子订单',
    account_deletion: '注销单',
  },
  /** contracts/enums/fund.yaml admin_adjustment_contra_subject. */
  subject: {
    COMMISSION_REVENUE: '佣金收入',
    UNION_RECEIVABLE: '联盟应收',
    BAD_DEBT: '坏账',
    MKT_EXPENSE: '营销费用',
    CASH_ALIPAY: '支付宝现金',
    CASH_WECHAT: '微信现金',
    CASH_BANK: '银行现金',
  },
  /** 新建调账抽屉与红冲对话框（adminCreateAdjustment，fund.adjust，短信档二次验证）。 */
  write: {
    createEntry: '新建调账',
    /** F1-08fe: in a success prompt that wrote a voucher; opens 余额流水 for its user and biz_id. */
    viewVoucher: '查看凭证',
    /**
     * F1-08cr: 新建调账结果未知并【去列表核对】后，调账单列表某次没读出来（不给空白表单）。
     * 列表读出来后提示自行消失。
     */
    unread: {
      title: '上次新建调账的提交结果未知，调账单列表还没读出来',
      /** F1-08cy: 只说当前页签上点得到的按钮：「调账单」页签下列表自带【重试】。 */
      description:
        '列表读出前不会打开新建表单。请点【重新读取】或列表里的【重试】，核对上次那笔是否已入账，再点【新建调账】。',
      /** F1-08cy: 「坏账核销」页签下没有调账单列表，只说【重新读取】。 */
      descriptionWriteoffs:
        '列表读出前不会打开新建表单。请点【重新读取】（会切回「调账单」），核对上次那笔是否已入账，再点【新建调账】。',
    },
    reread: '重新读取',
    /**
     * F1-08cr: 核对后还没看到过调账单列表就按了【新建调账】，那次列表读出来了：先不给表单，请管理员先核对。
     * 再按【新建调账】、新建成功或又一次【去列表核对】时收起。
     */
    checkFirst: {
      title: '调账单列表已读出来，请先核对再新建',
      description: '请先在下面的列表里核对上次那笔调账是否已入账；确认没有入账，再点【新建调账】。',
    },
    /** 后台体验 D-4: Esc or × on a form with something typed (【取消】 still closes at once). */
    discard: {
      title: '放弃已填的调账内容？',
      content: '关闭后已填的内容不会保留，下次新建是空白表单。',
      keep: '继续填写',
      discard: '放弃',
    },
    createTitle: '新建调账',
    oneStep:
      '一步提交并生效：短信验证通过后立即记账，不保存待批、不可撤回；已生效的调账只能整笔红冲后另开新单。',
    /** …Waived: for an account whose step-up is waived (useStepUpWaived), here and below. */
    oneStepWaived:
      '一步提交并生效：确认后立即记账，不保存待批、不可撤回；已生效的调账只能整笔红冲后另开新单。',
    submit: '提交并短信验证',
    submitWaived: '提交调账',
    /** What the waived account confirms: the booking and that it cannot be undone. */
    confirmDetails: (user: string, direction: string, amount: string, reason: string): string[] => [
      `${direction}：${amount}`,
      `用户：${user}`,
      `原因：${reason}`,
    ],
    confirmWarning: '确认后立即记账，不可撤回。',
    cancel: '取消',
    addRef: '添加单据',
    removeRef: '移除',
    otherRefsHint: '原因码为「其他」且没有可关联单据时，在原因说明里写明客服处理说明代替。',
    payoutSubjectHint: '打款追回的对方科目由系统按提现通道取现金科目，不需选择。',
    preview: (user: string, direction: string, amount: string, reason: string): string =>
      `预览：用户 ${user} ${direction} ${amount}，原因：${reason}`,
    created: (adjustId: string): string => `调账已生效，调账单号 ${adjustId}`,
    reversed: (adjustId: string): string => `红冲已生效，红冲单号 ${adjustId}`,
    /** 成功提示的余额两行（AdminAdjustmentExecuted 的 available_before_fen / available_after_fen）。 */
    createdBefore: (amount: string): string => `调账前可用余额：${amount}`,
    createdAfter: (amount: string): string => `调账后可用余额：${amount}`,
    reversedBefore: (amount: string): string => `红冲前可用余额：${amount}`,
    reversedAfter: (amount: string): string => `红冲后可用余额：${amount}`,
    /** 提交没拿到带统一外壳的回答（网络错误、无法解析）：结果未知，只能原样重试或去列表核对。 */
    unknown:
      '上次提交结果未知：可能已经生效。请按【重试】用原内容原样重新提交（不会重复记账），或按【去列表核对】查看是否已生效。',
    /** 带外壳的 5xx、40901：表单不锁定。 */
    unsettled: '上次提交没有收到确定的结果，可能已经生效，请先到列表核对。',
    retry: '重试',
    check: '去列表核对',
    /** StepUpModal 的「本次操作」。 */
    createOperation: '新建调账（一步提交并生效）',
    reverseOperation: '红冲调账单（整笔冲回）',
    /** 短信发往的号码（权限快照没有掩码号码时的说法）。 */
    verifyPhone: '本账号登记的验证手机号',
    /**
     * 发码回 10003 verify_phone_missing 后本次表单改用动态码（BR-ID-34「只开一种的用那一种」）：
     * 动态码验证弹窗的说明行。
     */
    totpFallback: '本账号没有登记验证手机号，本次改用身份验证器动态码验证。',
    labels: {
      user: '用户 ID',
      direction: '方向',
      amount: '金额（元）',
      reason: '原因码',
      refType: '单据类型',
      refId: '单据号',
      note: '原因说明',
      subject: '对方科目',
      platform: '平台',
    },
    refColumns: {
      type: '单据类型',
      id: '单据号',
      actions: '操作',
    },
    reverse: {
      title: '红冲调账单',
      notice:
        '红冲按原调账单整笔冲回：方向相反、金额等于原单，不能部分红冲；要改金额请红冲后另开新单。',
      submitWaived: '确认红冲',
      noteLabel: '红冲原因',
      balanceLoading: '正在读取余额…',
      balanceFailed: '余额读取失败',
      /** 后台体验 D-6: shown when the balance after the reversal reads below 0 (not a block). */
      negativeAfter:
        '红冲后该用户可用余额将为负数，之后按负余额规则处理；提交后立即记账，不可撤回。',
      summary: {
        id: '原调账单',
        user: '用户',
        direction: '方向',
        amount: '金额',
        reason: '原因',
        newDirection: '红冲方向',
        newAmount: '红冲金额',
        before: '红冲前可用余额',
        after: '红冲后可用余额',
      },
    },
    errors: {
      userRequired: '请输入用户 ID',
      directionRequired: '请选择方向',
      amountInvalid: '请输入大于 0、最多两位小数的金额',
      reasonRequired: '请选择原因码',
      subjectRequired: '请选择对方科目',
      platformRequired: '请选择平台',
      noteRequired: '请填写原因说明',
      noteTooLong: '原因说明最多 500 字',
      reconFixRefs: '对账修正须关联至少 1 张差错单',
      payoutRefs: '打款追回须关联恰好 1 张提现单和至少 1 张差错单',
      refTypeRequired: '请选择单据类型',
      refIdRequired: '请输入单据号',
      refIdTooLong: '单据号最多 128 个字符',
      refDuplicate: '该单据已添加',
      refLimit: '关联单据最多 10 张',
      reverseNoteRequired: '请填写红冲原因',
      reverseNoteTooLong: '红冲原因最多 500 字',
      userUnknown: '用户不存在，请核对用户 ID',
      refInvalid: '关联单据不存在、不属于该用户或不能用于调账，请核对',
      userDeleted: '该用户已注销或正在注销，不能调账',
      reverseNotAllowed: '该调账单不能红冲：未生效或本身是红冲单',
      originalMissing: '原调账单不存在或已不可见，请刷新后重试',
      invalid: '提交内容未通过服务端校验，请核对后重试',
      alreadyReversed: '该调账单已被红冲，已刷新',
      forbidden: '无权限执行调账',
      failed: '提交失败，请稍后重试',
    },
  },
  /**
   * 批准对话框（系统预填的 ACCOUNT_CLOSED 待批准单，fund.adjust）：adminApproveAdjustment（短信档二次验证，
   * 请求体 {}，金额由服务端按批准时可用余额取）与 adminRejectAdjustment（不验证，只有驳回原因）。
   */
  approve: {
    title: '批准调账单',
    approve: '批准并短信验证',
    approveWaived: '批准调账',
    reject: '驳回',
    cancel: '取消',
    consequence:
      '批准后按批准时的可用余额整笔调减，转入平台佣金收入并立即记账，不可撤回；驳回不记账，注销仍待处理，系统次日重新预填。',
    actualAmount: '实际调减金额以批准时的可用余额为准，可能与预览不同。',
    reasonLabel: '驳回原因',
    balanceLoading: '正在读取余额…',
    /** 读单（含余额预览）失败：前后余额显示前【批准并短信验证】不可用（BR-FUND-24 ④）。 */
    readFailed: '调账单读取失败',
    reread: '重新读取',
    /** 结果未定后正在重新读取该单（读回前两个决定都不可用）。 */
    rechecking: '正在重新读取该调账单，读取完成前不能再次提交。',
    /** 上面那次重新读取失败：按钮上方，旁边是【重新读取】。 */
    recheckFailed: '重新读取该调账单失败，读到最新状态前不能再次提交。',
    /** 决定没拿到带统一外壳的回答（网络错误、无法解析）：结果未知，只能原样重试或去列表核对。 */
    unknown:
      '上次提交结果未知：可能已经生效。重新读取后仍待批准时，再按同一个决定用原内容原样重新提交（不会重复执行），或按【去列表核对】查看是否已处理。',
    /** StepUpModal 的「本次操作」。 */
    operation: '批准系统预填调账单（注销放弃余额）',
    approved: (adjustId: string, amount: string): string =>
      `已批准，调账单号 ${adjustId}，实际调减 ${amount}`,
    rejected: (adjustId: string): string => `已驳回，调账单号 ${adjustId}`,
    summary: {
      id: '调账单号',
      user: '用户',
      direction: '方向',
      reason: '原因',
      subject: '对方科目',
      creator: '创建人',
      created: '创建时间',
    },
    balance: {
      before: '批准前可用余额',
      amount: '预计调减金额',
      after: '批准后可用余额',
    },
    errors: {
      reasonRequired: '请填写驳回原因',
      reasonTooLong: '驳回原因最多 200 字',
      reasonInvalid: '驳回原因须为 1–200 字，请修改后重试',
      noBalance: '可用余额不大于 0，不能批准，请驳回',
      missing: '调账单不存在或已不可见，请刷新后重试',
      stale: '该调账单已不是待批准状态，已刷新',
    },
  },
  /**
   * 批准坏账核销对话框（adminApproveBadDebtWriteoff，fund.writeoff，短信档二次验证，请求体 {}；BR-FUND-12：
   * 金额 = −批准时可用余额，余额已不小于 0 时候选单改为已取消）。
   */
  writeoffApprove: {
    title: '批准坏账核销',
    approve: '批准核销',
    cancel: '取消',
    amountNotice:
      '核销金额按批准时重新读取的可用余额计算，不用生成时金额；批准时可用余额已不小于 0 的，候选单改为已取消，不记坏账。',
    consequence:
      '批准后立即记坏账（借 坏账 / 贷 用户可用余额），用户可用余额回到 0，不可撤回，之后的入账照常计入余额；关联账户将被打上风控标记，只留痕，不改变提现判定。',
    frozenPending:
      '该用户有冻结中的提现金额（提现单未到终态），暂不能核销：请先把提现单处理到终态，候选单保持待批准。',
    /** F1-08fe: next to the writeoff_frozen_pending refusal; opens 提现审核 filtered to the user. */
    toWithdrawals: '去处理提现单',
    checking: '正在重新读取候选单…',
    checkFailed: '候选单读取失败',
    /** 批准没拿到带统一外壳的回答（网络错误、无法解析）：结果未知，只能原样重试或去列表核对。 */
    unknown:
      '上次提交结果未知：可能已经生效。重新读取后仍待批准时，再按【批准核销】用原内容原样重新提交（不会重复核销），或按【去列表核对】查看是否已处理。',
    /** StepUpModal 的「本次操作」。 */
    operation: '批准坏账核销（按批准时余额记坏账）',
    approved: (id: string, amount: string): string => `已核销，候选单号 ${id}，核销金额 ${amount}`,
    cancelled: (id: string): string => `可用余额已回正，候选单已取消，未记坏账，候选单号 ${id}`,
    summary: {
      id: '候选单号',
      user: '用户',
      since: '负余额起始日',
      days: '负余额天数',
      candidate: '生成时金额',
      available: '当前可用余额',
      frozen: '冻结',
    },
    errors: {
      missing: '核销候选单不存在或已不可见，请刷新后重试',
      stale: '该核销候选单已不是待批准状态，已刷新',
      forbidden: '无权限执行坏账核销',
    },
  },
  /** 对方科目连同平台（contra_platform，只 UNION_RECEIVABLE 有）。 */
  subjectWithPlatform: (subject: string, platform: string): string => `${subject}（${platform}）`,
} as const;

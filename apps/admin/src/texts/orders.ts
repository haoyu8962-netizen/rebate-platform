// Order list and detail copy (design-hifi AdmOrders, AdmOrdersStates, AdmOrderDetail,
// AdmAdaptOrderDetail1280; design/specs/admin-orders.md, admin-order-detail.md; 01 F-ADM-05,
// F1-07e). Admin copy stays here, not in contracts/texts.default.json (规划/03 §9). The names of
// the platforms, platform / rebate statuses, hold reasons and beneficiary roles are read only from
// the console dictionary (BR-TEXT-25 admin_dict.*, through providers/dict); until it has those rows
// the page shows the codes, so none of those names is written here. Which orders, fields and
// records exist always comes from the server (GET /admin/v1/orders…).
const forbiddenDescription = '当前账号没有权限，请联系超级管理员';

export const ordersTexts = {
  title: '订单查询',
  /** The object in the shared list states. */
  /** Closing words of the App's texts that mean nothing in this console. */
  userTextTail: '，详情见卡片。',
  name: '订单',
  dash: '—',
  loading: '加载中…',
  total: (total: number): string => `共 ${total} 条`,

  filters: {
    platform: '平台',
    platformAll: '全部平台',
    platformStatus: '平台状态',
    rebateStatus: '返利状态',
    flag: '订单标记',
    all: '全部',
    query: '订单号',
    queryPlaceholder: '子订单号或父订单号',
    user: '用户',
    userPlaceholder: '用户 UID',
    paidAt: '付款时间（北京时间）',
    paidFrom: '付款时间开始日期',
    paidTo: '付款时间结束日期',
  },
  applied: '已应用',
  conditionSeparator: ' · ',
  condition: (label: string, value: string): string => `${label} ${value}`,
  conditionLabels: {
    platform: '平台',
    platformStatus: '平台状态',
    rebateStatus: '返利状态',
    flag: '标记',
    query: '订单号',
    user: '用户',
    paidAt: '付款时间',
  },
  range: (from: string, to: string): string => `${from} ~ ${to}`,

  /** Platform and rebate tabs above the list (F1-07ed); the first tab of each is 「全部」. */
  tabs: {
    all: '全部',
    platformName: '按平台',
    rebateName: '按返利状态',
  },
  /** Column settings of the list (F1-07ed). */
  columnSettings: '列设置',
  columnDefaults: '恢复默认',
  columns: {
    orderNo: '订单号',
    platform: '平台',
    product: '商品',
    user: '用户',
    paidAt: '付款时间',
    payAmount: '付款金额',
    commission: '联盟佣金',
    platformStatus: '平台状态',
    rebateStatus: '返利状态',
    flags: '标记',
    actions: '操作',
  },
  /** Second line of the commission cell once the union has settled. */
  settledCommission: (amount: string): string => `结算 ${amount}`,
  detailAction: '详情',
  /** Screen-reader name of a row's action (规格 §6: 「详情 TB…」). */
  detailActionName: (orderNo: string): string => `详情 ${orderNo}`,
  /** The row's 【查看】: opens the detail drawer on the list (F1-07edb, BR-ID-46). */
  viewAction: '查看',
  viewActionName: (orderNo: string): string => `查看 ${orderNo}`,
  /** The detail drawer of the list (F1-07edb): the main fields of one order. */
  drawer: {
    title: '订单详情',
    fullPage: '打开整页',
  },

  /** Caption of an order without an attributed user (user null). */
  noUser: '未归因',
  flags: {
    locked: '归属已锁定',
    statusLocked: '已锁定',
    rightsPending: '维权中',
    hold: '暂停',
    holdWithReason: (reason: string): string => `暂停 ${reason}`,
    noHold: '未暂停',
    noRights: '无维权',
    unlocked: '未锁定',
  },

  empty: '没有符合条件的订单',
  emptyConditions: (conditions: string): string => `当前条件：${conditions}`,
  resetConditions: '重置条件',
  loadFailedTitle: '列表加载失败',
  loadFailedDescription: '网络错误或服务异常，请稍后重试。',
  invalidQueryDescription: '查询条件不正确，请核对订单号、用户 UID 或付款日期',
  retry: '重试',
  forbiddenTitle: '无权限查看订单',
  forbiddenDescription,

  /** Manual order sync (AdmOrderSync, AdmOrderSyncRecords; CT-24n, F1-07eb). */
  sync: {
    manualEntry: '手动同步',
    recordsEntry: '同步记录',
    thisOrderEntry: '同步此单',
    dialogTitle: '手动同步',
    mode: '同步方式',
    modeWindow: '按时间窗',
    modeOrderNos: '按订单号',
    platform: '平台',
    platformPlaceholder: '选择平台',
    platformRequired: '请选择平台',
    start: '开始时间（北京时间）',
    end: '结束时间（北京时间）',
    timePlaceholder: 'YYYY-MM-DD HH:mm',
    earliest: (time: string): string => `最早可选 ${time}`,
    timeRequired: '请按 YYYY-MM-DD HH:mm 填写北京时间',
    timeOrder: '开始时间须早于结束时间',
    tooEarly: '开始时间早于最早可选时间',
    tooEarlyServer: '开始时间早于该平台最早可同步的时间，请调整',
    windowRejected: '时间窗不正确：开始时间须早于结束时间，且不早于最早可选时间',
    orderNos: '订单号（每行一个）',
    orderNosPlaceholder: '每行一个子订单号',
    orderNosHelp: (max: number): string => `每行一个子订单号，最多 ${max} 个`,
    orderNosRequired: '请至少填写一个订单号',
    orderNosTooMany: (max: number): string => `订单号最多 ${max} 个，请分批提交`,
    orderNosTooLong: '单个订单号最长 64 个字符',
    orderNosRejected: '订单号不正确（个数超限或格式有误），请核对后再提交',
    platformRejected: '该平台暂不能手动同步，请换一个平台',
    thisOrderUnsupported: '该平台暂不支持按订单号同步，请改用按时间窗同步',
    submit: '提交同步',
    cancel: '取消',
    limitsFailed: '可同步范围读取失败，请重试',
    limitsEmpty: '暂无可手动同步的平台',
    // Outcome notices. The new-request one must not read like the reused one.
    submitted: '同步请求已提交，已加入同步队列；进度可在同步记录里查看。',
    reused: '已有相同条件的同步正在进行，本次没有新建请求。',
    paused: (platform: string): string => `${platform}的站长授权已暂停，暂不能手动同步。`,
    forbiddenTitle: '无权限发起手动同步',
    forbidden: '无权限发起手动同步，请联系超级管理员。',
    rateLimited: '操作过于频繁，请稍后再试。',
    network: '网络异常，同步请求未能送达；请检查网络后重试。',
    failed: '提交失败，服务异常；请稍后重试。',

    recordsTitle: '同步记录',
    recordsName: '同步记录',
    recordsForbidden: '无权限查看同步记录',
    /** After the first order number: how many the request has in all. */
    moreOrderNos: (count: number): string => `等 ${count} 个`,
    allOrderNos: '全部订单号',
    columns: {
      status: '状态',
      platform: '平台',
      mode: '方式',
      target: '时间窗 / 订单号',
      counts: '拉取 / 入库',
      requestedBy: '发起人',
      createdAt: '创建时间',
      finishedAt: '完成时间',
    },
    window: (from: string, to: string): string => `${from} ~ ${to}`,
    counts: (fetched: number, stored: number): string => `${fetched} / ${stored}`,
    close: '关闭',

    /** The status bar above the list (F1-07edb, BR-ID-46): the latest sync record. */
    bar: {
      label: '最近同步',
      loading: '正在读取同步状态…',
      empty: '暂无同步记录',
      failed: '同步状态读取失败',
      createdAt: (time: string): string => `创建于 ${time}`,
      /** HH:mm:ss (24-hour, Beijing) of the moment the bar was read. */
      updatedAt: (time: string): string => `更新于 ${time}`,
      lastFailed: (platform: string): string => `${platform} 最近一次同步失败，订单可能不是最新`,
      viewRecords: '查看记录',
      resync: '重新同步',
      refresh: '刷新',
    },
  },

  detail: {
    title: '订单详情',
    crumb: '订单详情',
    back: '返回订单查询',
    loadFailedTitle: '订单加载失败',
    loadFailedDescription: '网络错误或服务异常，请稍后重试。',
    missingTitle: '订单不存在或无权查看',
    missingDescription: '订单号有误，或当前账号看不到这一订单',
    forbiddenTitle: '无权限查看订单',
    forbiddenDescription,

    status: {
      platformStatus: '平台状态',
      rebateStatus: '返利状态',
      displayStatus: '用户侧显示',
      hold: '暂停结算',
      rights: '维权',
      statusLock: '订单锁定',
      statusLockNote: '锁定后订单状态不再随联盟同步更新',
      attributionLock: '归属锁定',
      /**
       * The text of order_status.UNKNOWN (BR-TEXT-02 last row, BR-TEXT-12): shown for any status
       * code this console does not know (BR-TEXT-05), without the raw code.
       */
      unknownDisplay: '状态更新中',
    },

    basic: {
      title: '基本信息',
      subOrderId: '子订单号',
      parentOrderId: '父订单号',
      productTitle: '商品标题',
      itemId: '商品 ID',
      shop: '店铺',
      productKey: '商品编号',
      quantity: '数量 / 已退数量',
      payAmount: '付款金额',
      paidAt: '付款时间',
      receivedAt: '收货时间',
      settledAt: '联盟结算时间',
      settlePeriod: '结算周期',
      creditedAt: '入账时间',
      estCommission: '联盟佣金',
      settleCommission: '结算佣金',
      commissionRate: '佣金比例',
      serviceFee: '联盟服务费',
      presale: '预售',
      presaleYes: '是',
      presaleNo: '否',
      depositPaidAt: '定金时间',
      reason: '原因',
      reasonSub: '子原因',
    },

    attribution: {
      title: '归属信息',
      user: '用户',
      buyType: '购买类型',
      sceneBasis: '来源依据',
      userBasis: '归属依据',
      pid: '推广位',
      unionUserParam: '联盟用户标识',
    },

    split: {
      title: '分佣快照',
      ruleVersion: '规则版本',
      orderType: '订单类型',
      rawN: '联盟原值',
      subsidy: '补贴佣金',
      reserveBp: '平台预留比例',
      reserve: '预留金额',
      tlj: '淘礼金扣减',
      base: '分佣基数',
      retain: '平台留存',
      createdAt: '生成时间',
      beneficiaries: '受益人份额',
      beneficiary: '受益人',
      role: '角色',
      ratio: '比例',
      forfeit: '没收原因',
      empty: '尚未生成分佣快照',
    },

    /** Per-beneficiary breakdown (F1-07ed): ratios and settlement only, never an amount. */
    splitDetail: {
      title: '分佣明细',
      empty: '暂无分佣明细',
      settled: '已结算',
      unsettled: '未结算',
      creditedAt: (time: string): string => `入账 ${time}`,
      forfeited: '已没收',
    },

    history: {
      title: '状态历史',
      fields: { platform: '平台', rebate: '返利' } as Readonly<Record<string, string>>,
      initial: '（初始）',
      arrow: '→',
      meta: (event: string, source: string): string => `事件 ${event} · 来源 ${source}`,
      empty: '暂无状态历史',
    },

    links: {
      title: '转链记录',
      at: '时间',
      event: '事件',
      scene: '场景',
      note: '最近 50 条，新的在前',
      empty: '暂无转链记录',
    },
  },

  /**
   * Write entries of the full detail page (F1-07ee): 【暂停结算】 / 【恢复结算】 (order.hold),
   * 【原因细分】 (order.claim), 【指定归属】 (order.assign, unattributed orders only).
   */
  writes: {
    entries: {
      hold: '暂停结算',
      unhold: '恢复结算',
      reasonSub: '原因细分',
      assign: '指定归属',
    },
    unholdBlocked: '系统未映射状态的待处理记录关闭前不能恢复结算',
    cancel: '取消',
    retry: '重试',
    /** What a write dialog acts on. */
    target: {
      orderNo: '订单号',
      product: '商品',
      payAmount: '付款金额',
      commission: '联盟佣金',
    },
    submit: {
      hold: '确认暂停',
      unhold: '确认恢复',
      reasonSub: '确认保存',
      assign: '确认指派',
    },
    hold: {
      holdIntro: '暂停后本单不会入账，返利状态不变；之后可以恢复结算。',
      unholdIntro: '恢复后本单按原流程继续结算。',
      holdReason: '暂停原因',
      unholdReason: '恢复原因',
      reasonRequired: '请选择原因',
      note: '说明',
      notePlaceholder: '写明本次处理的依据，1–200 字',
      noteRequired: '请填写说明（1–200 字）',
    },
    reasonSub: {
      intro: '只改说明文字，不改金额与状态；用户在 App 里能看到。',
      current: '当前原因',
      field: '子原因',
      none: '无',
      names: {
        VIOLATION_PROMO: '违规推广',
        SHOP_TK: '店铺淘宝客',
        INSITE_PROMO: '站内推广',
        PROXY_BUY: '违规代购',
        FAKE_TRADE: '虚假交易',
        INSITE_RESALE: '站内二次售卖',
        OVER_LIMIT: '累计超出上限',
        MARKET_DISRUPT: '扰乱市场秩序',
        MULTI_TRADE_ABNORMAL: '多笔交易异常',
        SINGLE_TRADE_ABNORMAL: '单笔交易异常',
        RISK_ORDER: '风险订单',
        PUNISH_ORDER: '处罚订单',
        IN_SALE: '售中退款',
        AFTER_SETTLE: '结算后退款',
        AFTER_SALE: '售后退款',
      } as Readonly<Record<string, string>>,
    },
    assign: {
      intro: '指派后归属锁定',
      user: '目标用户 UID',
      userPlaceholder: '目标用户的 UID',
      userInvalid: '请填写正确的 UID',
      reason: '指派原因',
      reasonPlaceholder: '写明核实依据，5–200 字',
      reasonInvalid: '请填写指派原因（5–200 字）',
      stepUpOperation: '指定归属',
    },
    /**
     * F1-07ee: an order write whose result is unknown (the marker of this account). A marker left
     * before the page opened is never closed here; it can only be given up with 【放弃这次提交】,
     * confirmed, after which the page reads the order again (r7).
     */
    pendingPrompt: {
      notice: '这一订单上次的操作结果未知',
      moment: (time: string): string => `结果未知的时间：${time}（北京时间）。`,
      check: '请先核对本页显示的订单是否已是操作后的结果；要继续操作，点【放弃这次提交】。',
      waiting: '这次提交还没有结果，请稍候。',
      statusUnknown: '暂时认不出这一订单的状态，不能重试；请稍后重新打开本页再处理。',
      abandon: '放弃这次提交',
      abandonTitle: '放弃这次提交？',
      abandonConfirm:
        '放弃只是不再等待，这次提交仍可能在稍后生效；继续操作前请以重新读取的订单详情为准',
      abandonOk: '确认放弃',
      abandonCancel: '继续等待',
    },
    result: {
      held: '已暂停结算，本页已更新。',
      unheld: '已恢复结算，本页已更新。',
      reasonSubSet: '原因细分已保存，本页已更新。',
      assigned: '已指定归属，本页已更新。',
      conflict: '订单已发生变化，已重新读取最新详情；请核对后再操作。',
      unknown:
        '结果未知：网络中断、超时或服务异常，操作可能已经生效。输入已锁定，只能点【重试】按原内容重新提交。',
      forbidden: '当前账号没有权限，请联系超级管理员',
      rateLimited: '操作太频繁，请稍后再试。',
      targetBanned: '该账号已封禁，不能作为归属对象。',
      targetDeleting: '该账号正在注销，不能作为归属对象。',
      targetDeleted: '该账号已注销，不能作为归属对象。',
      unknownUser: '找不到这个 UID 对应的用户，请核对后再试。',
      invalid: '提交的内容不符合要求，请核对后再试。',
      stepUpFailed: '二次验证未完成，未提交。',
      failed: '提交失败，请稍后再试。',
    },
  },
};

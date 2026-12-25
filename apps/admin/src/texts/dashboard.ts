// Workbench copy (design-hifi AdmDashboard*, design/specs/admin-dashboard.md; 01 F-ADM-26). Admin
// copy stays here, not in contracts/texts.default.json (规划/03 §9). Card titles follow the boards
// until BR-TEXT-25 admin_dict.* has rows for the to-do keys; the claim breakdown names come only
// from the console dictionary (admin_dict.claim_status.*, pages/dashboard/model.ts).

export type DashboardTodoText = {
  /** Card title. */
  readonly title: string;
  /** Name of the page the card opens (「进入…」 and the link name). */
  readonly destination: string;
};

export const dashboardTexts = {
  menu: '工作台',
  title: '工作台',
  refresh: '刷新',
  retry: '重试',
  loading: '正在读取工作台数据…',
  failedTitle: '工作台数据加载失败',
  failedDescription: '网络错误或服务异常，请稍后重试。',
  /** What stops payouts now (above the to-do cards). */
  problems: {
    queuePaused: '打款队列已暂停',
    channelPaused: (name: string): string => `${name}通道已暂停`,
    balanceExpired: '企业支付宝余额已过期，打款前须重新录入',
    open: '去打款队列',
  },
  todo: {
    heading: '待办',
    empty: '没有可显示的待办',
    oldest: (time: string): string => `最早 ${time}`,
    separator: ' · ',
    enter: (destination: string): string => `进入${destination}`,
    /** Instead of 「进入…」 on a card whose page is not built yet. */
    unbuilt: '处理页还在开发',
    linkName: (title: string, count: string, destination: string): string =>
      `${title} ${count}，进入${destination}`,
    cards: {
      withdraw_review_pending: {
        title: '待审提现',
        destination: '提现审核',
      },
      claim_review_pending: {
        title: '待审找回',
        destination: '找回审核',
      },
      settle_bill_pending: {
        title: '待确认月结账单',
        destination: '月结账单',
      },
      recon_diff_open: {
        title: '未关闭差错单',
        destination: '对账与差错',
      },
      appeal_pending: {
        title: '待处理申诉',
        destination: '风控 · 申诉',
      },
      agent_report_overdue: {
        title: 'AI 举报超 48 小时',
        destination: 'AI 助手记录',
      },
      beneficiary_held_overdue: {
        title: '受益人份额 held 满 30 天',
        destination: '风控 · held 告警',
      },
      union_auth_expiring: {
        title: '站长授权到期或失效',
        destination: '联盟账号',
      },
    } satisfies Record<string, DashboardTodoText>,
  },
  yesterday: {
    heading: (date: string): string => `昨日概览（${date} 整日）`,
    updatedAt: (time: string): string => `更新于 ${time}`,
    /** No aggregate row at all yet (CT-24zzk, D10-1468). */
    empty: '暂无数据',
    /** The latest row is older than yesterday; same date writing as the heading (D10-1468). */
    asOfDay: (date: string): string => `数据截至 ${date}`,
    /** Follows asOfDay on the same line. */
    stale: '，之后的每日汇总还没有生成',
    links: '转链数',
    linksHint: '按生成购买链接的时间算，昨天一整天',
    orders: '成交订单数',
    ordersHint: '按付款时间算，拆单的每单都计；之后作废的不扣',
    rebate: '预估返利合计',
    rebateHint: '昨日订单里，汇总时仍是预估状态的用户返利之和',
    newUsers: '新增用户',
    newUsersHint: '按注册时间算',
  },
  status: {
    heading: '系统状态',
    /** Between the two states of one card in its link name. */
    stateSeparator: '，',
    linkName: (title: string, state: string, destination: string): string =>
      `${title} ${state}，进入${destination}`,
    queue: {
      title: '打款队列',
      destination: '打款队列',
      running: '正常，未暂停',
      paused: '已暂停',
      /** The queue itself runs while some channel is paused. */
      notPaused: '队列未暂停',
      channelsPaused: (names: string): string => `${names}通道已暂停`,
      noChannelPaused: '通道暂停 无',
      channelSeparator: '、',
    },
    channelNames: {
      alipay: '支付宝',
      bank_card: '银行卡',
      wechat: '微信',
    } as Readonly<Record<string, string>>,
    balance: {
      title: '企业支付宝余额 W',
      destination: '平台资金台账',
      fresh: '未过期',
      expired: '已过期',
      unknown: '未接入',
      hint: '打款前须重新录入',
    },
    settle: {
      title: '月结自动结算',
      destination: '紧急开关',
      enabled: '已开放',
      disabled: '已关闭',
    },
  },
} as const;

export type DashboardTodoKey = keyof typeof dashboardTexts.todo.cards;

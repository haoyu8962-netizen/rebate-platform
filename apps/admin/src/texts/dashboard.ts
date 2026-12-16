// Workbench copy (design-hifi AdmDashboard*, design/specs/admin-dashboard.md; 01 F-ADM-26). Admin
// copy stays here, not in contracts/texts.default.json (规划/03 §9). Card titles follow the boards
// until BR-TEXT-25 admin_dict.* has rows for the to-do keys; the claim breakdown labels repeat
// admin_dict.claim_status.auto_matched / manual_review.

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
  readOnly: '本页只读',
  headerNote: (asOf: string): string =>
    `待办是打开或刷新时的数 · 昨日概览每天汇总一次，更新于 ${asOf} · 本页只读`,
  loading: '正在读取工作台数据…',
  failedTitle: '工作台数据加载失败',
  failedDescription: '网络错误或服务异常，卡片不显示旧数据；左侧菜单仍可用，可直接进入各功能页。',
  todo: {
    heading: '待办',
    hint: '按先做什么排好，有件的在前、0 件的在后；点卡直达对应列表并带上筛选条件',
    empty: '本账号暂无可显示的待办项',
    nothing: '暂无待办',
    oldest: (time: string): string => `最早 ${time}`,
    separator: ' · ',
    enter: (destination: string): string => `进入${destination}`,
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
    /** Known breakdown sub-keys per card; any other sub-key is ignored. */
    breakdown: {
      claim_review_pending: {
        auto_matched: '自动匹配待确认',
        manual_review: '人工审核中',
      },
    } as Readonly<Record<string, Readonly<Record<string, string>>>>,
  },
  yesterday: {
    heading: (date: string): string => `昨日概览（${date} 整日）`,
    hint: '每天汇总一次，不是今天的实时数',
    /** No aggregate row at all yet (CT-24zzk, D10-1468). */
    empty: '暂无数据',
    /** The latest row is older than yesterday; same date writing as the heading (D10-1468). */
    asOfDay: (date: string): string => `数据截至 ${date}`,
    links: (day: string): string => `转链数（昨日 ${day}）`,
    linksHint: '按生成购买链接的时间算，昨天一整天',
    orders: '成交订单数（昨日）',
    ordersHint: '按付款时间算，拆单的每单都计；之后作废的不扣',
    rebate: '预估返利合计（昨日订单）',
    rebateHint: '汇总时仍是预估状态的用户返利之和',
    newUsers: '新增用户（昨日）',
    newUsersHint: '按注册时间',
  },
  status: {
    heading: '系统状态',
    hint: '只有能看资金的账号才会看到这一栏',
    linkName: (title: string, state: string, destination: string): string =>
      `${title} ${state}，进入${destination}`,
    queue: {
      title: '打款队列',
      destination: '打款队列',
      running: '正常，未暂停',
      paused: '已暂停',
      channels: (names: string): string => `通道暂停 ${names}`,
      noChannel: '无',
      channelSeparator: '、',
      hint: '队列暂停或按通道暂停时这里变色，解除在打款队列页',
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
      hint: '金额与录入时间在平台资金台账页看；过期后打款前须重录',
    },
    settle: {
      title: '月结自动结算',
      destination: '紧急开关',
      enabled: '已开放',
      disabled: '已关闭',
      hint: '由紧急开关控制；关闭时月结账单只能人工确认',
    },
  },
  notice: {
    title: '怎么用这一页',
    lines: [
      '本页只看不改：点卡进入对应列表再处理。',
      '待办按先做什么排好：有件的卡排在前面、左边有色条；0 件的排在最后，数字变灰。',
      '看不到某张卡，说明本账号没有这项权限；需要时请超管在「后台账号与权限」里勾选。',
    ],
  },
} as const;

export type DashboardTodoKey = keyof typeof dashboardTexts.todo.cards;

// Configuration center copy (design-hifi AdmConfigCenter, AdmConfigItemDrawer; F-ADM-12, 规划/04
// §10). Names, descriptions, scopes and units are display only: which items exist, their type,
// options, permission point, admin_editable and version always come from the server rows
// (GET /admin/v1/config-items), never from this file. A key without an entry shows the key alone.
import { configGroupedNames, configItemNames } from './config-center-names.ts';

/** F1-08ct: no time is given (D10-4262); why it may take a while is said in drawer.effectText. */
const EFFECT_NOTE = '除另有说明外，保存后不一定立刻生效';

/**
 * F1-02zzzj: a switch without its own row keeps the same-named entry of features.flags (client-config.ts
 * flagRows); the client default applies only when that has no entry either.
 */
const flagUnsetNote = (byDefault: '开启' | '关闭'): string =>
  `未单独设置时沿用基础配置；基础配置里也没有这个键时，默认${byDefault}。`;

/** F1-02zzzj (BR-ID-16 细则「服务端开关」①): one text for the three clipboard.enabled.<platform>. */
const CLIPBOARD_PLATFORM_DESCRIPTION = `关闭后，App 不再识别剪贴板里这个平台的链接和口令，自动识别和手动粘贴都一样，iOS、Android、鸿蒙均适用。只关闭对这个平台的识别，不会停止读取剪贴板。${flagUnsetNote('开启')}`;

export const configCenterTexts = {
  title: '配置中心',
  history: '变更记录',
  dictItems: '文案字典',
  object: '配置项',
  groups: {
    withdraw: '提现设置',
    invite: '邀请码规则',
    risk: '风控阈值',
    agent: 'Agent 额度与预算',
    model: '模型路由',
    examples: '示例问题',
    other: '其他',
  },
  separator: '、',
  groupNote: EFFECT_NOTE,
  placeholderTitle: '经营数值为开发期占位值',
  placeholderBody:
    '提现限额等经营数值上线前由超管填写，之后随时可改、立即生效；对已提交提现单的影响见各项「生效信息」。',
  searchPlaceholder: '搜索配置项名称或键',
  searchLabel: '搜索配置项',
  batch: '批量修改',
  /** 分类 of the 其他 group (model.ts categoryOf). */
  categoryLabel: '分类',
  allCategories: '全部分类',
  categoryOption: (name: string, n: number): string => `${name}（${n}）`,
  categories: {
    orders: '订单同步与月结',
    books: '账务与税',
    union: '联盟与转链',
    goods: '商品与价格',
    share: '分享与展示',
    legal: '协议与主体',
    holidays: '节假日',
    uncategorized: '未分类',
  },
  columns: {
    item: '配置项',
    current: '当前值',
    type: '类型',
    scope: '适用范围',
    version: '版本',
    updated: '最近修改',
    actions: '操作',
  },
  types: {
    number: '数字',
    money: '金额',
    boolean: '开关',
    enum: '选项',
    string: '文本',
    object: 'JSON',
  },
  systemInit: '系统初始化',
  dash: '—',
  builtinDefault: '使用内置默认值',
  /** Current value of an unset key of baseFlagKeys; short enough for the list's 当前值 column. */
  baseFlagUnset: '沿用基础配置',
  emptyList: '空列表',
  booleanOn: '开启',
  booleanOff: '关闭',
  pendingOwner: '取值待确认',
  version: (n: number): string => `v${n}`,
  edit: '编辑',
  editLabel: (name: string): string => `编辑 ${name}`,
  view: '查看',
  viewLabel: (name: string): string => `查看 ${name}`,
  readOnly: '只读',
  unconfirmed: '结果未确认',
  unconfirmedNote: '上次保存结果未确认，请先重新读取',
  reload: '重新读取',
  retry: '重试',
  drawer: {
    editTitle: (name: string): string => `编辑配置：${name}`,
    viewTitle: (name: string): string => `查看配置：${name}`,
    description: '说明',
    key: '键',
    current: '当前值',
    scope: '适用范围',
    effect: '生效信息',
    effectText:
      '保存后不一定立刻生效：服务端有缓存，App 与 H5 要等重新取到配置才更新；已提交的业务单不受影响',
    // F1-08cz: the 提现设置 group. Its `withdraw.*` keys (limits, counts, payee kinds; automatic
    // payout is decided once at submission) are read when a withdrawal is submitted, so a save
    // applies at once and withdrawals already submitted keep their terms. Its `payout.*` keys are
    // read again when the payout runs (e.g. a lower payout.single_cap_fen stops a submitted, not
    // yet paid withdrawal), so those get payoutEffectText instead.
    // F1-08czd: three kinds of `withdraw.*` keys are not read at submission and say what they do
    // affect instead: withdraw.dormant_reverify_days (read at login and account merge, it only
    // decides whether to set the re-verification flag from then on), the four
    // withdraw.payout_account_verify_* (read only by payout-account verification, its lease and
    // recheck included; one shared sentence that names no sibling key, since each drawer edits one
    // key) and withdraw.payout_account_change_per_month (read when the payout account is shown,
    // bound or changed).
    withdrawEffectText: '保存后立即生效；已经提交的提现单不受新配置影响',
    dormantReverifyEffectText:
      '保存后立即生效；只决定之后用户登录（含合并账号）时是否要求提现前重新验证，已经要求重新验证的账号不受影响',
    payoutAccountVerifyEffectText:
      '保存后立即生效；只用于收款账号核验；正在进行的核验，之后的处理也按新值进行',
    payoutAccountChangeEffectText:
      '保存后立即生效；用户之后查看、绑定或更换收款账号时，按新值计算本月还能更换的次数',
    payoutEffectText: '保存后立即生效；已经提交、还没打款完成的提现单，之后的处理也按新配置进行',
    // F1-08czb: withdraw.auto_payout.* is read when the automatic payout decision is made, after
    // submission: the decision reads one snapshot of these keys when it starts and decides by that
    // snapshot, so a decision that began before a save uses the values from before the save, and
    // only one that begins after the save (a submitted withdrawal still waiting included) uses the
    // new values. Each withdrawal is decided once, and one submitted while automatic payout was off
    // is set to manual review at submission, so neither is decided again by a new value.
    // payout.auto_enable_check.* only when automatic payout is turned on.
    autoPayoutEffectText:
      '保存后立即生效；保存之后才开始自动到账判定的提现单（含已提交、还在等判定的）按新值判定；已经判定过的提现单（含提交时直接转人工审核的）不会按新值重新判定',
    autoEnableCheckEffectText:
      '在开启自动到账时检查；已开启后修改不影响正在处理的提现单，下次开启自动到账时按新值检查',
    // F1-08czb: agent.result_check.provider is not wired yet (its description says so), so its
    // drawer does not say the save will apply after a while.
    unwiredEffectText:
      '暂不生效：这个配置尚未接入，保存后不会改变现在的核对方式（服务端目前固定按规则核对）',
    updated: '最近修改',
    change: '修改',
    newValue: '新值',
    newValueJson: '新值（JSON）',
    newValuePlaceholder: '输入新值',
    yuan: '元',
    reason: '修改原因',
    history: '版本记录',
    logs: '操作日志',
    historyColumns: {
      version: '版本',
      value: '值与原因',
      author: '修改人',
      time: '时间',
      actions: '操作',
    },
    historyEmpty: '暂无版本记录',
    historyFailed: '版本记录加载失败',
    currentTag: '当前',
    rollback: '回滚',
    rollbackLabel: (version: number): string => `回滚到 v${version}`,
    cancel: '取消',
    close: '关闭',
    save: '保存',
    saveStepUp: '验证并保存',
    readOnlyNote: '这一项暂不支持在后台修改',
    noPermissionNote: '当前账号没有修改这项配置的权限，请联系超级管理员开通',
  },
  /** Live conversion under the new-value control (display only, never what is sent). */
  converted: (text: string): string => `= ${text}`,
  withRaw: (converted: string, raw: string): string => `${converted}（${raw}）`,
  validation: {
    required: '请输入新值',
    number: '请输入有效的数字',
    positiveInteger: '请输入正整数（至少 1）',
    moneyFormat: '请输入有效金额（元），如 3000 或 12.34',
    moneyDecimals: '金额最多两位小数（精确到分）',
    moneyNegative: '金额不能为负数',
    moneyRange: '金额超出可保存的范围',
    enum: '请选择登记的候选值',
    json: '请输入合法的 JSON 对象或数组',
    same: '新值与当前值相同，无需保存',
    reason: '请输入修改原因',
    reasonMax: '修改原因至多 200 字',
    batchNone: '请至少修改一项',
  },
  confirm: {
    editTitle: (name: string): string => `修改 ${name}`,
    rollbackTitle: (name: string): string => `回滚 ${name}`,
    batchTitle: (group: string): string => `批量修改 ${group}`,
    item: '对象',
    change: '变化',
    effect: '生效信息',
    reason: '修改原因',
    arrow: (from: string, to: string): string => `${from} → ${to}`,
    rollbackLine: (to: number): string => `恢复为 v${to} 的值，保存为新版本`,
    batchNote: (n: number): string => `这 ${n} 项一起保存：有一项不通过，就全部不保存。`,
    batchItem: '配置项',
    cancel: '取消',
    submit: '确认保存',
    submitStepUp: '验证并保存',
    rollback: '确认回滚',
    rollbackStepUp: '验证并回滚',
  },
  batchDrawer: {
    title: (group: string): string => `批量修改：${group}`,
    scope: '修改范围',
    scopes: {
      'config.general': '普通配置',
      'config.business': '经营配置',
      'config.risk': '风控配置',
    },
    scopeOption: (name: string, n: number): string =>
      n === 0 ? name : `${name}（已修改 ${n} 项）`,
    searchLabel: '搜索本组配置项',
    unchanged: '不修改',
    changed: '已修改',
    changedCount: (n: number): string => `已修改 ${n} 项`,
    save: '保存',
    saveStepUp: '验证并保存',
    cancel: '取消',
  },
  stepUp: {
    edit: (name: string): string => `修改配置 ${name}`,
    rollback: (name: string, version: number): string => `回滚配置 ${name} 到 v${version}`,
    batch: (group: string, n: number): string => `批量修改 ${group} ${n} 项`,
    detail: (key: string, from: string, to: string): string => `${key}：${from} → ${to}`,
    again: '上次验证已失效，请重新验证后继续',
  },
  success: {
    edit: (name: string, value: string): string => `已保存「${name}」，当前值 ${value}`,
    rollback: (name: string, version: number): string =>
      `已回滚「${name}」，生成新版本 v${version}`,
    batch: (n: number): string => `已批量保存 ${n} 项`,
  },
  errors: {
    forbidden: '当前账号无权限修改该配置项',
    key: '该配置项未登记或不允许在后台修改',
    value: '新值无效：类型不对、不在可选范围内，或该项的规则不允许',
    toVersion: '这个版本不能回滚：版本不存在，或当时的值现在已不允许',
    items: (keys: string): string => `以下配置项无效或不允许修改：${keys}`,
    invalid: '请求无效，请检查后重试',
    conflict: '配置已被他人修改，已重新读取最新值，请核对后再提交',
    conflictUnread: '配置已被他人修改，重新读取失败，请点「重新读取」',
    rateLimited: '操作过于频繁，请稍后再试',
    failed: '保存失败，请稍后重试',
    unknownChecking: '保存结果未知，正在重新读取核实…',
    unknownChecked: (value: string, version: number): string =>
      `保存结果未知，已重新读取核实：当前值 ${value}（v${version}）。请核对后再决定是否重新提交，系统不会自动重发。`,
    unknownBatchChecked:
      '保存结果未知，已重新读取核实全部配置项。请核对后再决定是否重新提交，系统不会自动重发。',
    unknownUnread:
      '保存结果未知，重新读取也失败了。请点「重新读取」核实后再操作，系统不会自动重发。',
  },
  optionLabel: (name: string, code: string): string => `${name}（${code}）`,
  valueLabels: {
    alipay: '支付宝',
    bank: '银行卡',
    bank_card: '银行卡',
    wechat: '微信零钱',
  } as Readonly<Record<string, string>>,
  units: {
    count: '次',
    item: '个',
    milliseconds: '毫秒',
    seconds: '秒',
    minutes: '分钟',
    hours: '小时',
    days: '天',
    months: '个月',
    bp: 'bp',
    mfen: '千分之一分',
  },
  names: configItemNames,
  groupedNames: configGroupedNames,
  groupedName: (name: string, member: string): string => `${name}（${member}）`,
  descriptions: {
    'withdraw.min_amount_fen': '每笔提现申请的金额下限（含）。低于下限的申请被拒绝。',
    'withdraw.max_amount_fen':
      '每笔提现申请的金额上限（含）。超过上限的申请被拒绝，提示用户分次提现。',
    'withdraw.amount_step_fen': '提现金额须为该步长的整数倍。',
    'withdraw.daily_count_per_user': '每个会员每个自然日可提交的提现申请次数。',
    'withdraw.monthly_count_per_user': '每个会员每个自然月可提交的提现申请次数。',
    'withdraw.payee_daily_count': '同一收款账号每个自然日可被提现申请使用的次数。',
    'withdraw.payout_methods': '提现页可选的收款方式。',
    'withdraw.payout_account_verify_per_day': '每个会员每日可发起的收款账号付费核验次数上限。',
    'agent.page_guide.routes': 'AI 页面引导可以带用户去的页面。',
    // F1-08czb: the server's assembly fixes the check to the code rules (agent/stream/mount/
    // assembly.ts, `provider: async () => 'rules'`); this key is not read there yet.
    'agent.result_check.provider':
      'AI 找货结果用哪种方式核对。尚未接入，修改不起作用：服务端目前固定按规则核对。',
    external_hosts: '允许打开的外部域名清单。',
    kf: '用户联系客服时打开的链接，必须以 https:// 开头，地址里不能带账号密码。格式：{"url":"https://客服链接"}，只能有 url 这一项。',
    help_links:
      '各页面的帮助入口打开哪篇文章；没写的入口按未配置处理。保存时整体替换，要保留的入口也要写上。格式：{"login_help":{"route":"Help","params":{"article_id":"文章 ID"}}}，route 固定写 Help。可用键名：login_help（登录遇到问题）、price_compare（比价说明）、withdraw_rules（提现规则）、share_rules（分享规则）、invite_rules（邀请页完整规则）、invite_reward_rules（邀请页活动规则）。当前值里已有的其他键名（如 faq.invite_code_bind、claim_guide. 开头的）要保留也须原样写上。保存时不检查文章是否存在，请先核对文章 ID。',
    'ui.grayscale': `开启后三端首页和 App 内的 H5 页面显示为灰色；分享到 App 外打开的页面不变。${flagUnsetNote('关闭')}`,
    'clipboard.enabled.taobao': CLIPBOARD_PLATFORM_DESCRIPTION,
    'clipboard.enabled.jd': CLIPBOARD_PLATFORM_DESCRIPTION,
    'clipboard.enabled.pdd': CLIPBOARD_PLATFORM_DESCRIPTION,
    'growth.invite_reward.amount_fen':
      '被邀请人首单确认收货并入账后，邀请人与被邀请人各得的奖励金额；开关打开时须至少 1 分。',
    'growth.invite_reward.daily_budget_fen':
      '每个自然日可发放的邀请奖励总额。0 表示未填，未填时不能打开邀请奖励开关。',
    'growth.invite_reward.total_budget_fen':
      '活动累计可发放的邀请奖励总额。0 表示未填，未填时不能打开邀请奖励开关。',
    'growth.invite_reward.min_paid_fen': '被邀请人首单实付达到该金额（含）才计奖；0 表示不设下限。',
    'growth.invite_reward.ip_window_hours': '该时长内与邀请人同一 IP 的被邀请人不计奖。',
    'growth.invite_reward.eligibility_days':
      '绑定后取得的奖励资格在该天数内有效，按被邀请人子订单的下单时间算。',
  } as Readonly<Record<string, string>>,
  scopes: {
    'withdraw.min_amount_fen': '全部会员 · 全部收款方式',
    'withdraw.max_amount_fen': '全部会员 · 全部收款方式',
    'withdraw.amount_step_fen': '全部会员',
    'withdraw.daily_count_per_user': '全部会员',
    'withdraw.monthly_count_per_user': '全部会员',
    'withdraw.payee_daily_count': '按收款账号',
    'withdraw.payout_methods': '提现页',
    'withdraw.payout_account_verify_per_day': '每个会员',
    'withdraw.auto_payout.max_amount_fen': '提现审核',
    'favorites.max_per_user': '每个会员',
    'growth.invite_reward.amount_fen': '邀请人与被邀请人各一份',
    'growth.invite_reward.daily_budget_fen': '邀请奖励活动 · 每日',
    'growth.invite_reward.total_budget_fen': '邀请奖励活动 · 累计',
    'growth.invite_reward.min_paid_fen': '被邀请人首单',
    'growth.invite_reward.ip_window_hours': '邀请奖励活动',
    'growth.invite_reward.eligibility_days': '新取得的奖励资格',
  } as Readonly<Record<string, string>>,
  scopeDefault: '全局',
  /**
   * Invite reward budget used (BR-INV-24 ④), shown in the invite group to fund.view accounts.
   * Remaining = limit − used, never below zero; a limit not written counts as 0 (未填).
   */
  inviteBudget: {
    title: '邀请奖励预算用量',
    todayOf: (date: string): string => `今日为 ${date}（北京时间）`,
    totalLeftHelp:
      '总预算减去累计已占用和累计已发；已用超过总预算时显示 0。每日预算只计当天实际发放的金额。',
    todayGranted: '今日已发',
    todayLeft: '今日剩余',
    reserved: '累计已占用',
    totalGranted: '累计已发',
    totalLeft: '累计剩余',
    records: '发放记录',
    failed: '预算用量读取失败',
    forbidden: '当前账号没有查看预算用量的权限',
    retry: '重新读取',
    dash: '—',
  },
  /** Values the owner has yet to confirm (08): marked 取值待确认. */
  pendingOwnerKeys: ['withdraw.payee_daily_count'] as readonly string[],
  /** F1-02zzzj: switches that follow features.flags while unset (see flagUnsetNote). */
  baseFlagKeys: [
    'ui.grayscale',
    'clipboard.enabled.taobao',
    'clipboard.enabled.jd',
    'clipboard.enabled.pdd',
  ] as readonly string[],
  countKeys: [
    'withdraw.daily_count_per_user',
    'withdraw.monthly_count_per_user',
    'withdraw.payee_daily_count',
    'withdraw.payout_account_verify_per_day',
  ] as readonly string[],
  itemKeys: ['favorites.max_per_user'] as readonly string[],
  /** Numbers that must be whole and at least 1 (hours and days of the invite reward). */
  positiveIntegerKeys: [
    'growth.invite_reward.ip_window_hours',
    'growth.invite_reward.eligibility_days',
  ] as readonly string[],
} as const;

/** A search covers every group: its title, hit count and the group beside each hit's key. */
export const configSearchTexts = {
  title: '搜索结果',
  count: (n: number): string => `在全部分组中找到 ${n} 项`,
  countIn: (category: string, n: number): string => `在「${category}」中找到 ${n} 项`,
} as const;

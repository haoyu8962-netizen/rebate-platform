// Emergency switches page copy (规划/04 §10.2). Names and
// impact lines are display only: which switches exist, their defaults and who may change them
// always come from the server rows (GET /admin/v1/kill-switches), never from this file.
/** A name that starts with Latin letters keeps a space after the Chinese verb before it. */
function spaced(name: string): string {
  return /^[\w]/.test(name) ? ` ${name}` : name;
}

export const killSwitchesTexts = {
  title: '紧急开关',
  history: '变更记录',
  searchPlaceholder: '搜索功能名或开关键',
  searchLabel: '搜索开关',
  statusFilterLabel: '按状态筛选',
  /** By business state (model.ts `phaseOf`), never by the raw on / off. */
  statusFilter: {
    all: '全部状态',
    paused: '已暂停',
    running: '运行中',
    different: '与默认不同',
    unconnected: '未接入',
  },
  pausedCount: (n: number): string => `当前 ${n} 个开关处于暂停`,
  showPaused: '只看已暂停',
  allGroups: '全部',
  groups: ['转链与搜索', 'AI 助手', '提现与打款', '结算、找回与其他'] as const,
  count: (n: number): string => `${n} 项`,
  columns: {
    name: '功能 / 开关键',
    impact: '暂停或开启后的影响',
    current: '当前状态',
    default: '默认',
    updated: '最近修改',
    actions: '操作',
  },
  different: '与默认不同',
  // F1-10kd: a row the server lists with value null and version 0 (never written).
  unset: {
    byDefault: '没设置过，按默认值',
    never: '没设置过',
  },
  systemInit: '系统初始化',
  dash: '—',
  object: '开关',
  readOnly: '只读，后台不可修改',
  noPermission: '当前账号无权限修改',
  autoPayoutNote: '后台只能关闭，开启须负责人确认',
  state: {
    open: '已开放',
    notOpen: '未开放',
    notEnabled: '未开启',
    paused: '已暂停',
    normal: '正常',
    whitelist: '仅内部测试名单',
    everyone: '全部用户',
  },
  verb: {
    pause: '暂停',
    open: '开放',
    enable: '开启',
    resume: '解除暂停',
    close: '关闭',
    change: '修改',
  },
  enumLabels: {
    maintenance: '维护中',
    not_launched: '未开放',
  } as Readonly<Record<string, string>>,
  routeLabels: {
    primary: '主模型',
    fallback: '备用模型',
  } as Readonly<Record<string, string>>,
  // Platform and pay channel names come only from the console dictionary (BR-TEXT-25
  // admin_dict.platform.* / pay_channel.*, full names inside a switch name; a missing key shows the
  // code). Payout channels have no dictionary group yet, so their names stay here.
  payoutChannels: {
    alipay: '支付宝',
    bank_card: '银行卡',
    wechat: '微信零钱',
  } as Readonly<Record<string, string>>,
  unnamed: '未登记名称的开关',
  names: {
    'detail.jd_plus_note.enabled': '京东商品详情 PLUS 提示',
    'parse.tpwd.enabled': '口令解析',
    'pdd.direct_convert.enabled': '拼多多直链降级转链',
    'agent.enabled': 'AI 助手',
    'agent.whitelist_only': 'AI 助手开放范围',
    'agent.model_route': 'AI 模型路由',
    'agent.page_guide.enabled': 'AI 页面引导',
    'agent.degraded.route_intents': 'AI 无模型降级问法分流',
    'withdraw.enabled': '提现申请',
    'withdraw.auto_payout.enabled': '提现自动到账',
    'payout.enabled': '接口打款',
    'payout.queue_paused': '打款队列',
    'pay.enabled': '收款总开关',
    'settle.auto.enabled': '月结批次自动执行',
    'claims.enabled': '订单找回提交',
    'order_sync.promo_mode': '大促同步模式',
    'jev.enabled': 'TypeSafe Jev 结果核对',
    'tlj.enabled': '淘礼金',
    'growth.invite_bind.enabled': '邀请绑定',
    'campaign.remind.enabled': '营销活动开始提醒',
    'growth.invite_reward.enabled': '邀请奖励',
    'growth.invite_reward.payout_paused': '邀请奖励暂停发放',
  } as Readonly<Record<string, string>>,
  patternNames: {
    convert: (platform: string): string => `${platform}转链`,
    offReason: (platform: string): string => `${platform}转链暂停原因`,
    search: (platform: string): string => `${platform}关键词搜索`,
    credit: (platform: string): string => `${platform}订单入账`,
    watch: (platform: string): string => `${platform}商品关注`,
    shopEntry: (platform: string): string => `${platform}商品详情进店`,
    sales: (platform: string): string => `${platform}商品详情销量`,
    shopScores: (platform: string): string => `${platform}商品详情店铺评分`,
    couponEnd: (platform: string): string => `${platform}商品详情券结束时间`,
    campaignCollect: (platform: string): string => `${platform}营销活动采集`,
    campaignOpen: (platform: string): string => `${platform}活动会场入口`,
    tool: (name: string): string => `AI 工具 ${name}`,
    payoutChannel: (channel: string): string => `${channel}接口打款`,
    payoutPaused: (channel: string): string => `${channel}通道暂停`,
    payChannel: (channel: string): string => `${channel}收款`,
  },
  // What a 「…暂停」 switch pauses, for sentences that already carry the verb.
  subjects: {
    'growth.invite_reward.payout_paused': '邀请奖励发放',
  } as Readonly<Record<string, string>>,
  payoutPausedSubject: (channel: string): string => `${channel}通道`,
  impactUnknown: '影响未登记，操作前先核对',
  impacts: {
    'detail.jd_plus_note.enabled': '暂停后：京东商品详情不显示 PLUS 提示',
    'parse.tpwd.enabled': '暂停后：粘贴的口令不再解析，降级为按标题搜索',
    'pdd.direct_convert.enabled': '功能未接入，打开无效：服务端还没有读取这个开关',
    'agent.enabled': '暂停后：AI 助手对所有用户关闭',
    'agent.whitelist_only': '改为全部用户前，系统先校验登记号与登记文案',
    'agent.model_route': '如需切换到已通过评测的路由或回退到无模型模式，请联系运维。',
    'agent.page_guide.enabled': '暂停后：页面内不再显示 AI 引导入口',
    'agent.degraded.route_intents':
      '暂停后：无模型时不再按问法分流、不抽条件，链接与口令以外一律走关键词搜索',
    'withdraw.enabled': '暂停后：用户提交提现时提示暂停；已提交的单照常处理',
    'withdraw.auto_payout.enabled': '未开启时：全部提现单转人工审核',
    'payout.enabled': '暂停后：已审核的单保持已审核，不发起接口打款',
    'payout.queue_paused': '系统遇到付款方侧失败激增等情况会自动暂停；解除需人工操作',
    'pay.enabled': '关闭后不接受新下单；已有支付单的通知、查询、关单、退款、对账照常',
    'settle.auto.enabled': '暂停后：执行中的批次停在部分完成，恢复后由有权限的账号手动继续',
    'claims.enabled': '暂停后：用户提交找回时提示暂停',
    'order_sync.promo_mode': '开启后：订单同步按大促频率运行',
    'jev.enabled': '尚未接入，修改不起作用：结果核对目前一直按规则进行',
    'campaign.remind.enabled':
      '未开启时：用户不能设置活动提醒，已设的提醒到点不发；不影响查看活动日历',
    'growth.invite_bind.enabled': '暂停后：新的邀请关系不再绑定；后台改上级不受影响',
    'growth.invite_reward.enabled':
      '暂停后：不再新增邀请奖励资格；已取得的资格不撤销，奖励照常发放（停发用「邀请奖励暂停发放」）',
    // BR-INV-24 ④ and 预算.
    'growth.invite_reward.payout_paused': '暂停后：触发的邀请奖励顺延，不作废，解除后补发',
    // D7, BR-AI-17: taolijin is not part of the first version.
    'tlj.enabled': '首版不接入淘礼金，应保持关闭；关闭时 AI 助手只提示「暂无淘礼金活动」',
  } as Readonly<Record<string, string>>,
  patternImpacts: {
    convert: (platform: string): string =>
      `暂停后：用户点${platform}商品看到维护或即将开放提示；已生成的链接与订单不受影响`,
    offReason: (platform: string): string =>
      `${platform}转链暂停时 App 显示的原因：维护中或即将开放`,
    search: (platform: string): string =>
      `暂停后：搜索页不出现${platform}、AI 不检索${platform}；粘贴链接查返利与转链不受影响`,
    credit: (platform: string): string =>
      `未开启时：${platform}订单只展示预估，不生成、不执行结算批次`,
    // F1-08cz: no server code reads watch.enabled.<platform> yet (same wording as jev.enabled).
    watch: (platform: string): string =>
      `尚未接入，修改不起作用：服务端还没有读取${platform}商品关注开关`,
    shopEntry: (platform: string): string => `未开启时：${platform}商品详情不显示【进店】`,
    sales: (platform: string): string => `未开启时：${platform}商品详情不显示销量`,
    shopScores: (platform: string): string => `未开启时：${platform}商品详情不显示店铺评分`,
    couponEnd: (platform: string): string =>
      `未开启时：${platform}商品详情的券标签不显示结束时间，只显示券金额`,
    campaignCollect: (platform: string): string =>
      `未开启时：不再从联盟更新${platform}的营销活动；已采集的活动照常显示`,
    campaignOpen: (platform: string): string =>
      `未开启时：${platform}的营销活动只能查看，用户不能进入会场`,
    tool: '暂停后：AI 助手不再调用这个工具',
    payoutChannel: (channel: string): string =>
      `未开启时：${channel}收款的单只能线下转账后补录；已审核的单保持已审核`,
    payoutPaused: '系统遇到通道异常时自动暂停该通道；解除需人工操作，不动打款队列与其他通道',
    payChannel: (channel: string): string => `按渠道停止新下单：${channel}能力验证前保持关闭`,
  },
  // The confirmation says what the chosen direction does. Stopping: these, else the line above.
  stopImpacts: {
    'withdraw.auto_payout.enabled': '关闭后：全部提现单转人工审核',
    'payout.queue_paused':
      '暂停后：不再发起新的转账；已投递但还没发出转账的单回到待执行，已发出转账的单照常查询',
    'order_sync.promo_mode': '暂停后：订单同步恢复平时的频率',
    'tlj.enabled': '关闭后：不受理淘礼金转链，AI 助手只提示「暂无淘礼金活动」',
  } as Readonly<Record<string, string>>,
  stopPatternImpacts: {
    payoutPaused: (channel: string): string =>
      `暂停后：${channel}通道不再发起转账；打款队列与其他通道不受影响`,
  },
  // Starting again: what comes back, above all where money moves.
  startImpacts: {
    'detail.jd_plus_note.enabled': '开启后：京东商品详情显示 PLUS 提示',
    'parse.tpwd.enabled': '开启后：粘贴的口令会解析成商品',
    'agent.enabled': '开启后：AI 助手按「AI 助手开放范围」对用户开放',
    'agent.page_guide.enabled': '开启后：页面内显示 AI 引导入口',
    'agent.degraded.route_intents': '开启后：无模型时先按问法分流，再抽取条件',
    'withdraw.enabled': '开启后：用户可以提交提现申请',
    'payout.enabled': '开启后：已审核的单可以发起接口打款，会真实转账；执行时仍要通过水位检查',
    'payout.queue_paused':
      '解除后：可以重新执行待执行的单，会真实转账；执行时仍要通过水位检查（所在通道的余额未录入、已过期或不足时仍会被拒绝）。已暂停的通道不随队列解除',
    'pay.enabled': '开启后：开始接受新下单，用户会真实付款',
    'settle.auto.enabled':
      '开启后：月结批次可以执行，返利会入账；停在部分完成的批次由有权限的账号手动继续',
    'claims.enabled': '开启后：用户可以提交订单找回',
    'order_sync.promo_mode': '开启后：订单同步按大促频率运行',
    'campaign.remind.enabled': '开启后：用户可以设置活动提醒，活动快开始时收到一条站内消息',
    'growth.invite_bind.enabled': '开启后：新的邀请关系正常绑定',
    'growth.invite_reward.enabled': '开启后：符合条件的新绑定会取得邀请奖励资格，并占用总预算',
    'growth.invite_reward.payout_paused':
      '解除后：顺延的邀请奖励开始补发，仍受每日预算与总预算限制',
    'tlj.enabled': '淘礼金首版不接入，应保持关闭；开启后会受理淘礼金转链，但没有可发的淘礼金',
  } as Readonly<Record<string, string>>,
  startPatternImpacts: {
    convert: (platform: string): string => `开放后：用户点${platform}商品会正常转链跳转`,
    search: (platform: string): string =>
      `开启后：搜索页出现${platform}，AI 可以检索${platform}；粘贴链接查返利与转链不受影响`,
    credit: (platform: string): string =>
      `开启后：${platform}订单可以生成、执行结算批次，返利会按批次入账`,
    shopEntry: (platform: string): string => `开启后：${platform}商品详情显示【进店】`,
    sales: (platform: string): string => `开启后：${platform}商品详情显示销量`,
    shopScores: (platform: string): string => `开启后：${platform}商品详情显示店铺评分`,
    couponEnd: (platform: string): string => `开启后：${platform}商品详情的券标签显示结束时间`,
    campaignCollect: (platform: string): string =>
      `开启后：系统定时从联盟更新${platform}的营销活动，并显示在活动日历里`,
    campaignOpen: (platform: string): string =>
      `开启后：用户可以从活动日历进入${platform}的活动会场`,
    tool: '开启后：AI 助手可以调用这个工具',
    payoutChannel: (channel: string): string =>
      `开启后：${channel}收款的单可以发起接口打款，会真实转账；执行时仍要通过水位检查`,
    payoutPaused: (channel: string): string =>
      `解除后：${channel}通道恢复发起转账，会真实转账；执行时仍要通过水位检查（通道余额未录入、已过期或不足时仍会被拒绝）。打款队列的暂停不随通道解除`,
    payChannel: (channel: string): string => `开启后：${channel}开始接受新下单，用户会真实付款`,
  },
  offReasonImpact: (platform: string, reason: string): string =>
    `修改后：${platform}转链暂停时，App 显示的原因是「${reason}」`,
  whitelistImpacts: {
    on: '修改后：只有内部测试名单里的用户能用 AI 助手，其他人看不到入口',
    off: '修改后：AI 助手对全部用户开放；系统先校验登记号与登记文案',
  },
  // F1-08ct: registered switches no server code reads yet. A change is saved and has no effect, so
  // their state, confirmation and success message say that instead of the lines further down.
  unconnectedKeys: ['pdd.direct_convert.enabled', 'jev.enabled'] as readonly string[],
  // F1-08cz: every `watch.enabled.<platform>` key, whatever the platform, is not read either.
  unconnectedPrefixes: ['watch.enabled.'] as readonly string[],
  unconnected: {
    // F1-08cz: the title does not start with a business verb (开启 / 暂停 …): nothing changes.
    confirmTitle: (name: string): string => `保存${name}的取值`,
    // F1-08cz: the row's action and the step-up operation say the same (no 开启 / 暂停).
    action: '修改取值',
    on: '开（未接入）',
    off: '关（未接入）',
    effect: '保存后只记下取值，不会有实际效果。',
    submit: '验证并保存',
    submitWaived: '确认保存',
    success: (name: string, to: string): string => `${name}已保存为「${to}」，不会有实际效果。`,
  },
  // Confirmation.
  confirmTitle: (verb: string, name: string): string => `${verb}${spaced(name)}`,
  resumeTitle: (subject: string): string => `解除${subject}暂停`,
  target: '对象',
  change: '变化',
  impact: '影响',
  effectiveAt: '生效时间',
  effective: '验证动态码后 10 秒内，在全部服务实例生效',
  /** …Waived: for an account whose step-up is waived (useStepUpWaived). */
  effectiveWaived: '确认后 10 秒内，在全部服务实例生效',
  newValue: '改为',
  switchTo: '修改',
  reasonLabel: '操作说明（选填）',
  reasonPlaceholder: '写明原因，例如平台接口异常或已恢复',
  reasonTooLong: (max: number): string => `最多 ${max} 字`,
  cancel: '取消',
  submit: (verb: string): string => `验证并${verb}`,
  submitWaived: (verb: string): string => `确认${verb}`,
  // Step-up and write results.
  stepUpDetail: (key: string, from: string, to: string): string => `${key}：${from} → ${to}`,
  stepUpAgain: '上一次验证已失效或不被接受，请重新验证后继续',
  success: (name: string, to: string): string => `${name}已改为「${to}」，10 秒内生效。`,
  errors: {
    forbidden: (name: string): string => `没有修改「${name}」的权限，未生效。`,
    key: (name: string): string => `开关「${name}」不可在后台修改（未登记或只读），未生效。`,
    value: (name: string): string => `「${name}」提交的值无效或不允许，未生效。`,
    invalid: (name: string): string => `「${name}」参数错误，未生效。`,
    conflict: (name: string): string =>
      `「${name}」的状态已变化（可能已被他人修改），已刷新为最新值，请确认后重新操作。`,
    network: (name: string): string => `网络异常，「${name}」切换失败，保持原值；请确认后再试。`,
    failed: (name: string): string => `「${name}」切换失败，保持原值；请稍后再试。`,
    // The PUT may have been applied although no answer arrived (network / unreadable response).
    unknownChecking: (name: string): string =>
      `因网络或响应异常，「${name}」的切换结果未知，正在向服务端读取当前值，请勿重复操作。`,
    unknownChecked: (name: string, state: string): string =>
      `因网络或响应异常，「${name}」的切换结果曾未知；已重新读取，服务端当前为「${state}」，请核对后再决定是否重新操作。`,
    unknownMissing: (name: string): string =>
      `因网络或响应异常，「${name}」的切换结果曾未知；已重新读取，列表中已没有这个开关，请核对后再操作。`,
    unknownUnread: (name: string): string =>
      `因网络或响应异常，「${name}」的切换结果未知，重新读取也失败；该开关状态未确认，请点【重新读取】核实后再操作。`,
  },
  unconfirmed: '未确认',
  unconfirmedNote: '切换结果未确认，重新读取成功前不可操作',
  reload: '重新读取',
} as const;

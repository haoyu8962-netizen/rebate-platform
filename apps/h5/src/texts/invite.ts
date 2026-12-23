// 邀请好友页（F1-05a，路由 InviteShare）的文案。字典已有的键一律经 shared/texts.ts 的 t() 取契约字典
// contracts/texts.default.json：invite.share.*、invite.copy_code.done、invite.copy_link.done、
// invite.reward.tip_inviter、perm.photos.denied_forever、error.30413、error.10005、net.unavailable*、h5.*。
// 这里只登记 08 没有字典键的画板文案（design/specs/app-invite-share.md §3 末行）：规则摘要四条与活动规则五条
// 是设计起草，正文待负责人提供（06 Q-F4），由编排者登记补键；字典补上后改用字典。

/** 08 无键的按钮、标签与读屏名（画板 InviteShare-v2 / InviteShareReward / InviteShareUnavailable-v2）。 */
export const inviteTexts = {
  /** 邀请码卡顶部标签。 */
  heading: '和好友一起省',
  subtitle: '购物前，先查优惠和返利',
  codeLabel: '我的邀请码',
  copyFailed: '复制失败，请稍后重试。',
  openFailed: '暂时无法打开，请稍后重试。',
  retryPoster: '重试加载海报',
  retry: '重试',
  enlargePoster: '展开海报',
  shrinkPoster: '收起海报',
  posterDescription: '专属邀请海报',
  guest: '好友打开链接后',
  guestIntro:
    '只打开链接不会绑定。好友在邀请页面用手机号注册，符合条件即与你绑定，绑定后不能自行更改。',
  guestCheck: '如遇到已绑定其他邀请人的提示，请保留原有关系。',
  guestPrivacy: '邀请人看不到好友的身份、商品和订单号。',
  withCode: (code: string): string =>
    '和我一起用凑狸，购物前先查优惠和返利。我的邀请码是 ' + code + '。',
  blocked: '当前邀请内容无法分享，请检查后再试。',
  manual: '可将上方的邀请码告诉好友。',
  ledgerHint: '在余额流水中选择「邀请」，核对已入账的记录。',
  ruleLabels: ['邀请绑定', '补填邀请码', '核对收益', '好友隐私'],
  preview: '预览邀请并分享',
  previewOnly: '预览邀请消息',
  previewTitle: '好友收到的邀请',
  close: '关闭',
  messageTitle: '邀请你一起用凑狸',
  messageBody: '购物前先查返利，打开邀请链接了解如何加入。',
  shareLink: '分享邀请链接',
  sharePoster: '分享邀请海报',
  failed: '分享未完成，请稍后再试。',
  copyInstead: '可返回邀请页，复制链接发给好友。',
  posterHint: '查看海报',
  /** 海报缩略图（点开全屏预览）的读屏名。 */
  posterPreview: '预览邀请海报',
  /** 暂不可邀请态的按钮。 */
  contactSupport: '联系客服',
} as const;

/**
 * 邀请规则卡的规则摘要（画板 InviteShare-v2，四条；活动无效时其后再加字典 invite.share.rule.no_reward）。
 */
export function inviteRuleSummary(hours: number | null): readonly string[] {
  const window =
    hours === null ? null : hours % 24 === 0 ? String(hours / 24) + ' 天' : String(hours) + ' 小时';
  return [
    '好友通过你的邀请链接注册，或注册后填写你的邀请码，符合条件即与你绑定。只打开链接不会绑定，绑定后不能自行更改。',
    window === null
      ? '未绑定的好友可在凑狸 App 内查看是否能补填邀请码。'
      : '未绑定的好友符合条件时，可在注册 ' + window + '内、首次下单前补填一次。',
    '好友绑定后通过凑狸下单，符合条件的订单可带来推广收益。实际入账请看余额流水。',
    '你能看到邀请人数和推广收益金额与状态，看不到好友是谁、买了什么和订单号。',
  ];
}

/**
 * 奖励活动卡的活动规则摘要（画板 InviteShareReward，五条）。第二条的天数取配置 invite.eligibility_days，
 * 配置没给（或不是正整数）时整条不显示，不猜默认值。
 */
export const inviteRewardRules = {
  settle: '奖励在好友首单确认收货并结算后发放，发放后可在余额流水查看。',
  eligibility: (days: number): string =>
    `好友须在绑定后 ${days} 天内下单，之后下的订单不发放奖励。`,
  once: '每位好友只发放一次。',
  sameDevice: '你和好友使用同一台手机或同一网络的，不发放奖励。',
  limited: '活动奖励有限，发完即止。',
} as const;

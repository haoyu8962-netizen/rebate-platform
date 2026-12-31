// 报表页文案（01 F-ADM-20 资金看板，F1-08gb）。水位结论名取后台字典（admin_fund_water_level），
// 余额未录入 / 已过期 / 水位低的提醒与打款队列同一句（texts/withdrawals.ts），都不在这里另写。
export const reportsTexts = {
  title: '报表',
  refresh: '刷新',
  /** 四张卡的小标题，也是读取失败、无权限时的对象名。 */
  funds: '资金看板',
  /** 刷新标注（BR-TEXT-21）：数据截至时刻与刷新方式。 */
  asOf: (time: string): string => `截至 ${time}｜实时`,
  live: '实时',
  receivable: '已入账未回款',
  negative: '负余额',
  negativeUsers: (count: string): string => `${count} 人`,
  pending: '待打款',
  pendingUnit: '笔',
  openQueue: '去打款队列',
  water: '垫资水位',
  available: '企业支付宝余额 W',
  forecast: '预计提现 P',
  measuredAt: '取数时间',
  unentered: '未录入',
  stale: '已过期',
  noLevel: '暂无结论',
  notYet: '转链与成交漏斗、Agent 看板尚未接入。',
} as const;

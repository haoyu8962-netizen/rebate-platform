// 商品反馈（用户在商品卡上反馈价格、返利或信息不对；契约 adminListProductFeedbacks，只读）。
// 原因的叫法与 App 里用户选的一致（contracts/texts.default.json feedback.reason.*），后台字典没有这几行。
export const productFeedbacksTexts = {
  name: '商品反馈',
  dash: '—',
  guest: '访客',
  forbidden: '没有查看商品反馈的权限，请联系超级管理员开通。',
  invalid: '查询条件不正确，请核对后再查。',
  reasons: {
    price: '价格不对',
    rebate: '返利不对',
    info: '商品信息有误',
    other: '其他',
  } as Readonly<Record<string, string>>,
  filter: {
    platform: '平台',
    reason: '反馈原因',
    all: '全部',
    time: '反馈时间',
    from: '反馈时间起',
    to: '反馈时间止',
    invalid: '开始时间须早于结束时间',
  },
  columns: {
    createdAt: '反馈时间',
    platform: '平台',
    reason: '反馈原因',
    note: '用户说明',
    product: '商品编号',
    shown: '当时显示',
    quotedAt: '报价时间',
    user: '用户',
  },
  price: '到手价',
  rebate: '返利',
  noRebate: '未显示返利',
} as const;

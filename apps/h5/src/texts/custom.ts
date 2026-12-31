// Texts of the campaign page (F1-18b) that contracts/texts.default.json has no key for. The price
// words are those of 08 BR-PRICE-04 / BR-PRICE-05 and BR-PROD-04; every other text comes from t().
export const customTexts = {
  openInApp: '请在凑狸 App 内打开',
  ended: '活动已结束',
  openFailed: '没有打开，请重试',
  priceNote: '价格说明',
  closeNote: '关闭',
  bannerImage: '活动图片',
  coupon: '券',
  noCoupon: '无券',
  priceFrom: '起',
  price: { afterCoupon: '券后', beforeCoupon: '券前', plain: '售价' },
  pddPrice: { afterCoupon: '拼单券后', beforeCoupon: '拼单券前', plain: '拼单价' },
} as const;

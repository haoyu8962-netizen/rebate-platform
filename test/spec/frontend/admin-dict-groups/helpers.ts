// BR-TEXT-25 原文。归类测试也从这里取键，避免漏掉默认字典尚未收录的编码。
export const GROUPS = {
  platform: {
    taobao: '淘宝',
    jd: '京东',
    pdd: '拼多多',
    meituan: '美团',
    vip: '唯品会',
    douyin: '抖音',
    eleme: '饿了么',
    kuaishou: '快手',
    suning: '苏宁',
  },
  pay_anomaly_status: {
    open: '待退款',
    refunded: '已退款',
    closed: '已关闭',
  },
  pay_query_attempt_result: {
    prepay: '已下单',
    paid: '已支付',
    not_paid: '未支付',
    closed: '已关闭',
    not_exist: '渠道无此单',
    accepted: '已受理',
    success: '成功',
    processing: '处理中',
    failed: '失败',
    unknown: '结果未知',
  },
  'settle_batch.kind': {
    main: '首批',
    supplement: '补充批次',
  },
} as const;

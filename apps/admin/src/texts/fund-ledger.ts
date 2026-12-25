// 平台资金台账页文案（规格 admin-fund-dashboard.md「按日台账」，画板 AdmFundLedger；F1-08ga 只读段：
// 按日台账 = 资产快照视图，字段以契约 listAdminAssetSnapshots 为准）。平台名只从后台字典读
// （BR-TEXT-25 admin_dict.platform.*，经 providers/dict），缺键显示编码，所以这里不写平台名。
// 错误措辞按 contracts/error-codes.yaml。
export const fundLedgerTexts = {
  title: '平台资金台账',
  notYet: '录入联盟回款、概览、水位与导出尚未接入。',
  /** 「企业支付宝余额在「提现审核 › 打款队列」录入。」 with the middle part as the link. */
  balance: {
    before: '企业支付宝余额在「',
    link: '提现审核 › 打款队列',
    after: '」录入。',
  },
  empty: '暂无资产快照，没有写入快照的日子不补行。',
  invalidTitle: '查询条件不正确，请核对快照日期后再查。',
  notComparable: '不可比',
  notComparableHint: '当天快照确认得晚，已收货待结算与预估合计不能与其他日子直接比较。',
  receivableTotal: '合计',
  filter: {
    date: '快照日期',
    dateFrom: '快照日期起',
    dateTo: '快照日期止',
    dateInvalid: '请选择正确的日期',
    dateRange: '起始日期不能晚于截止日期',
    serverInvalid: '日期区间不正确',
  },
  columns: {
    date: '快照日期',
    receivables: '已入账未回款',
    available: '可用余额合计',
    negative: '负余额合计',
    frozen: '冻结合计',
    waiting: '已收货待结算合计',
    estimated: '预估合计',
  },
} as const;

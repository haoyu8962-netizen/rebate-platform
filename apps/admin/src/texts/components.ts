// Copy of the shared admin components (F1-07ec, 订单管理标准化 A 段; 后台界面标准): data table, filter
// bar, stat cards, list states, pre-checks, copy text, help tip, product / member cells and the
// detail drawer. 08 has no keys for these: agent default wording, registered as admin.components.*.
export const componentsTexts = {
  /** Shown for a missing value (null amount, null detail field). */
  placeholder: '—',
  dataTable: {
    columnSettings: '列设置',
    moveUp: (title: string): string => `上移 ${title}`,
    moveDown: (title: string): string => `下移 ${title}`,
    loadFailed: '加载失败',
    retry: '重试',
    empty: '暂无数据',
    total: (total: number): string => `共 ${total} 条`,
  },
  filterBar: {
    submit: '查询',
    reset: '重置',
    more: '更多条件',
    collapse: '收起',
    rangeSeparator: '至',
  },
  filterCard: {
    dirty: '条件已修改，点【查询】生效',
  },
  dateRange: {
    start: '开始',
    end: '结束',
    dayOrder: '开始日期不能晚于结束日期',
    timeOrder: '开始时间不能晚于结束时间',
  },
  statCards: {
    expand: '展开',
    collapse: '收起',
  },
  /** Empty, loading, failed and no-permission states (后台界面标准 §13); `name` is the object. */
  listState: {
    empty: (name: string): string => `暂无${name}`,
    noMatch: (name: string): string => `没有符合条件的${name}`,
    resetFilters: '重置条件',
    failed: (name: string): string => `${name}加载失败`,
    failedDescription: '网络错误或服务异常，请稍后重试。',
    retry: '重试',
    forbidden: '无权限查看',
    forbiddenDescription: (name: string): string =>
      `当前账号没有查看${name}的权限，请联系超级管理员开通。`,
    loading: '正在加载',
  },
  discard: {
    title: '放弃已填写的内容？',
    ok: '放弃',
    keep: '继续填写',
  },
  preChecks: {
    unmet: (count: number): string => `有 ${count} 项检查未满足，提交后很可能被拒绝`,
  },
  copyText: {
    copy: '复制',
    copied: '已复制',
    failed: '复制失败',
  },
  helpTip: {
    label: '说明',
  },
  productCell: {
    amount: '付款金额',
    commissionRate: '佣金比例',
    estimatedCommission: '预估佣金',
    shop: '店铺',
    paidAt: '付款时间',
  },
  memberCell: {
    unattributed: '未归因',
  },
} as const;

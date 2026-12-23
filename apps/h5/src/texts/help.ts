import { t } from '../shared/texts.ts';

export const helpTexts = {
  /** Page heading of the help home. */
  title: t('help.title'),
  /** Heading of the question list card. */
  faq: t('help.faq.title'),
  filters: '按帮助分类筛选',
  all: '全部',
  loadMore: '加载更多',
  /** A later page of the question list failed; the entries so far stay. */
  moreFailed: '更多问题加载失败',
  loadFailedTitle: t('state.load_failed.title'),
  loadFailedDescription: '网络不太稳定，请稍后重试',
  retry: t('state.retry'),
  emptyTitle: '暂无常见问题',
  emptyDescription: '问题发布后会显示在这里',
  /** Support card at the bottom of the help home. */
  supportTitle: t('help.no_answer.title'),
  supportDescription: t('help.no_answer.desc'),
  contactSupport: t('help.contact_cs'),
  /** Support entry under an article. */
  articleSupport: t('help.article.more_help'),
  /** Tag next to the date of an article. */
  articleTag: '帮助',
  /** "Updated on" line of an article; `date` is the Beijing calendar date. */
  updatedAt: (date: string): string => `更新于 ${date}`,
  notFoundTitle: '文章不存在或已下线',
  notFoundDescription: '回到帮助中心看看其他问题',
  backHome: '返回帮助首页',
} as const;

// App-only self-checks. They do not fetch or decide the status of an order.
export const orderHelp = {
  title: '订单问题',
  issues: [
    {
      label: '订单未显示',
      heading: '付款成功，凑狸里还没看到？',
      steps: [
        '先在购物平台确认付款成功，再核对登录的是下单前使用的凑狸账号。',
        '平台订单同步需要时间，稍后再看「我的订单」。同步前无法判断这笔订单的返利结果。',
      ],
    },
    {
      label: '金额有差异',
      heading: '先分清实付款和预估返利',
      steps: [
        '在购物平台核对实际付款金额、用券和退款记录。预估返利不会抵扣本次付款。',
        '在凑狸点开对应订单，区分预估和已结算金额。订单发生部分退款时，结算金额可能变化。',
      ],
    },
    {
      label: '还没结算',
      heading: '收到商品后，还要等平台结算',
      steps: [
        '在购物平台确认收货状态，看看这笔订单有没有正在处理的售后。',
        '在凑狸查看订单进度。等待联盟结算时，预估返利还没有入账。',
      ],
    },
    {
      label: '返利失效',
      heading: '先核对订单，再查看失效原因',
      steps: [
        '在购物平台查看取消、退货或退款记录，核对商品和付款时间。',
        '打开凑狸里的对应订单，查看状态和原因。失效订单的预估返利不会入账。',
      ],
    },
  ],
} as const;

export const helpActions = {
  orders: { label: '查看我的订单', path: '回到凑狸，点底部「订单」，查看自己的订单。' },
  ledger: { label: '查看余额流水', path: '回到凑狸，从「我的」进入钱包，核对余额流水。' },
  search: {
    label: (q: string): string => '试搜「' + q + '」',
    path: (q: string): string => '回到凑狸首页，在搜索框输入「' + q + '」。',
  },
  guide: '新手指南',
  manual: '暂时无法读取在线帮助。你可以先读下面的步骤，再回到凑狸 App 里练习。',
  guideIntro: '从查返利到核对结算',
  backGuide: '返回课程目录',
  progress: (done: number): string => '已读 ' + done + ' 课',
} as const;

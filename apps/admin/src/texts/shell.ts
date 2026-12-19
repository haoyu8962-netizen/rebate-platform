// Admin shell copy (design-hifi AdmHomeNoPerm, AdmStepUp). Admin copy stays here, not in
// contracts/texts.default.json (规划/03 §9).
export const shellTexts = {
  brand: '凑狸管理后台',
  brandLogo: '凑',
  mainNavigation: '主导航',
  breadcrumb: '面包屑',
  // The one sidebar toggle in the top bar; both names say what it acts on (侧栏).
  collapseSidebar: '收起侧栏',
  expandSidebar: '展开侧栏',
  nonProductionEnvironment: '测试环境',
  logout: '退出',
  welcomeCrumb: '欢迎',
  welcomeTitle: '欢迎使用凑狸管理后台',
  welcomeHint: '从左侧菜单选择要处理的业务。',
  loading: '正在加载权限…',
  loadFailedTitle: '权限加载失败',
  loadFailedDescription: '暂时取不到本账号的权限点，请稍后重试。',
  retry: '重试',
  // 某一页显示时出错（F1-08cw，components/error-boundary）：只换掉内容区。
  pageErrorTitle: '本页显示出错了',
  pageErrorRecovery: '别的页面不受影响：可以点【重试】，或从左侧换一个菜单。',
  pageErrorCheckFirst: '如果刚才提交过操作，请先到对应列表核对结果，不要直接重复提交。',
  pageErrorReport: '多次出现时，请把是哪一页、什么时间告诉技术人员。',
  // 外壳自身出错：整页兜底，只能刷新。
  shellErrorTitle: '后台显示出错了',
  shellErrorDescription: '请刷新页面。如果刚才提交过操作，刷新后请先核对结果，不要直接重复提交。',
  reloadPage: '刷新页面',
  pagePendingDescription: '该页面尚未接入，接入后在这里显示。',
} as const;

// 契约里仍标 planned 的接口（D10-284）：页面 / 页签占位与置灰按钮的标记。
export const plannedTexts = {
  title: '功能开发中',
  description: '这项功能的接口还在开发，上线后这里会自动恢复。',
} as const;

const timeToExit = (minutes: number, seconds: number): string =>
  minutes > 0
    ? `还有 ${minutes} 分 ${String(seconds).padStart(2, '0')} 秒自动退出`
    : `还有 ${seconds} 秒自动退出`;

// 当前页有没保存的修改时，从侧栏菜单或顶栏搜索离开前先确认一次（F1-08cv，components/unsaved）。
export const unsavedTexts = {
  title: '离开此页？',
  content: '当前页面有未保存的修改，离开后这些修改会丢失。',
  leave: '放弃修改并离开',
  stay: '继续编辑',
} as const;

// 会话到期前的提醒（F1-08cs，components/session-expiry）。
export const sessionExpiryTexts = {
  title: '登录即将到期',
  /** 到最长时限的那种：标题就说清这次续不了。 */
  titleAbsolute: '登录即将到期，这次不能延长',
  remaining: timeToExit,
  /** 点【知道了】之后留在页面底部的一条。 */
  remainingAbsolute: (minutes: number, seconds: number): string =>
    `本次登录不能延长，${timeToExit(minutes, seconds)}，请尽快保存。`,
  idle: '已有一段时间没有操作，到点会自动退出登录，没保存的内容会丢失。要接着用，请点【继续使用】。',
  absolute:
    '本次登录已接近最长时限，不能再延长，到点后需要重新登录。请先保存正在编辑的内容，没保存的会丢失。',
  stay: '继续使用',
  acknowledge: '知道了',
  failed: '没有续上，请稍后再试；到点仍会自动退出。',
} as const;

export const noPermissionTexts = {
  title: '还没有分配权限',
  description: (username: string): string =>
    `账号 ${username} 已经可以登录，但超级管理员还没有给它勾选任何权限点，所以左侧菜单里没有业务页面。请联系超管在「后台账号与权限」为你勾选需要的权限点，勾选后刷新本页即可看到对应菜单。`,
  refresh: '刷新权限',
  viewReports: '查看报表',
  availableTitle: '现在可以做的',
  reportsTitle: '报表',
  reportsDescription: '转链与成交漏斗、Agent 看板登录即可看；资金看板要有资金查看权限',
  auditLogsTitle: '操作日志',
  auditLogsDescription: '只能看本人的操作记录；看全部人的日志要有查看全部操作日志的权限',
  accountInfo: (username: string, displayName: string, count: number): string =>
    `账号信息：${username} · ${displayName} · 普通账号 · ${count} 项权限点`,
} as const;

// Local preview accounts (main.tsx, development builds only).
export const previewTexts = {
  superName: '超管',
  noPermissionName: '客服小狸',
} as const;

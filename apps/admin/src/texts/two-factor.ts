// Copy of the login two-step verification switch: the own account (top bar) and another account
// (后台账号与权限). 08 has no keys for these yet.
export const twoFactorTexts = {
  label: '两步验证',
  state: { on: '已开启', off: '已关闭' },
  action: { disable: '关闭两步验证', enable: '开启两步验证' },
  /** 「本次操作：」 and the dialog title for another account. */
  actionOf: {
    disable: (username: string): string => `关闭 ${username} 的两步验证`,
    enable: (username: string): string => `开启 ${username} 的两步验证`,
  },
  account: {
    title: '我的账号',
    username: '账号',
    verifyPhone: '验证手机号',
    verifyPhoneMissing: '未登记',
    consequence: {
      disable: '关闭后登录和敏感操作都不再验证动态码，当前登录会退出。',
      // The console does not know whether an authenticator is bound: true in both cases.
      enable: '开启后会退出登录，下次登录要动态码，未绑定的先绑定。',
    },
    /** On the login page after the change. */
    done: {
      disable: '两步验证已关闭，请重新登录。',
      enable: '两步验证已开启，请重新登录。',
    },
  },
  /** On the own row in 后台账号与权限: the change is made in 「我的账号」. */
  own: '到我的账号修改',
  other: {
    disable: '关闭后该账号登录和敏感操作都不再验证动态码，当前登录会失效。',
    enableBound: '开启后该账号当前登录会失效，下次登录要输入动态码。',
    enableUnbound: '开启后该账号当前登录会失效，下次登录要用身份验证器 App 绑定。',
    done: { disable: '已关闭两步验证', enable: '已开启两步验证' },
  },
  reason: {
    label: '原因',
    placeholder: '例如：联调账号，登录只用密码',
    empty: '请填写原因',
    tooLong: (max: number): string => `原因最多 ${max} 字`,
    refused: '原因不符合要求，请修改后重试',
  },
  cancel: '取消',
  close: '关闭',
  /** Reads the state again after an unknown result. */
  check: '刷新核对',
  error: {
    production: '生产环境暂不支持关闭两步验证。',
    forbidden: '当前账号没有这项操作的权限。',
    missing: '账号不存在，请刷新列表。',
    rateLimited: '操作太频繁，请稍后再试。',
    verifyPhoneMissing: '请先登记验证手机号。',
    failed: '没有改成功，请稍后重试。',
    unknown: '没有收到确定的结果，可能已经生效。',
    checkFailed: '没有读到最新状态，请稍后再试。',
  },
} as const;

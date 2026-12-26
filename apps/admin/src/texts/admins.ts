// Admin accounts list copy (design-hifi AdmAdmins; 08 has no admin.admins.* keys yet).
// Admin copy stays here, not in contracts/texts.default.json (规划/03 §9).
export const adminsTexts = {
  title: '后台账号与权限',
  note: '新建、停用账号和调整权限点尚未接入。',
  columns: {
    username: '账号',
    type: '类型',
    permissions: '权限点',
    totp: '动态码',
    verifyPhone: '验证手机号',
    status: '状态',
    createdAt: '创建时间',
  },
  type: { super: '超级管理员', ordinary: '普通账号' },
  permissionsAll: '全部',
  permissionCount: (count: number): string => `${count} 项`,
  permissionsOf: (username: string, count: number): string => `查看 ${username} 的 ${count} 项权限`,
  permissionsTitle: (username: string): string => `${username} 的权限点`,
  permissionMenus: '对应菜单',
  menuSeparator: '、',
  totp: { bound: '已绑定', unbound: '未绑定' },
  verifyPhoneMissing: '未登记',
  status: { active: '启用', disabled: '已停用' },
  lockedUntil: (time: string): string => `已锁定 至 ${time}`,
  /** The object's name in the empty and failed states. */
  name: '后台账号',
  // Only a super admin reads this page and the point cannot be granted: no 「联系开通」.
  forbiddenDescription: '当前账号没有查看后台账号的权限。',
} as const;

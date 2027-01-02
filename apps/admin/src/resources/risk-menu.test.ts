import { expect, it } from 'vitest';
import { selectAdminMenuGroups } from './index.ts';

function menus(...permissions: string[]): string[] {
  return selectAdminMenuGroups({ isSuper: false, permissions }).flatMap((group) =>
    group.items.map((item) => item.id),
  );
}

// 规则清单的查看与启停只要 config.risk（规划/04 §11.2），所以只持它的账号也要进得了风控页。
it('[AC-RISK-MENU-UNIT#1] 只持 config.risk 能看到「风控」；risk.* 照旧；其他配置权限不带出风控', () => {
  expect(menus('config.risk')).toContain('risk');
  for (const permission of ['risk.freeze', 'risk.ban', 'risk.blocklist', 'risk.appeal'])
    expect(menus(permission), permission).toContain('risk');
  expect(menus('config.general')).not.toContain('risk');
  expect(menus('config.business')).not.toContain('risk');
});

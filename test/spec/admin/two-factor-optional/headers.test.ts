import { expect, it } from 'vitest';
import { CONTRACT_ROUTE_SCHEMAS } from '../../../../apps/api/src/modules/platform/validation/route-schemas.gen.ts';

it('[AC-B1-34x#1] 五个操作的请求头校验只在两个关闭操作声明二次验证令牌', () => {
  const routes = new Map(Object.entries(CONTRACT_ROUTE_SCHEMAS));
  for (const [id, declaresToken] of [
    ['adminDisableMyTwoFactor', true],
    ['adminDisableAdminTwoFactor', true],
    ['adminEnableMyTwoFactor', false],
    ['adminEnableAdminTwoFactor', false],
    ['adminOpenSession', false],
  ] as const) {
    expect(routes.has(id), id).toBe(true);
    const schema = routes.get(id);
    const header = 'headers.properties.x-step-up-token';
    if (declaresToken) {
      expect(schema, id).toHaveProperty(header, expect.objectContaining({ type: 'string' }));
    } else {
      expect(schema, id).not.toHaveProperty(header);
    }
  }
});

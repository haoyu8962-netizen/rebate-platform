import { expect, it } from 'vitest';
import { switchSpecOf } from '../../../../apps/api/src/modules/content/domain/switch-registry.ts';

it('[AC-F1-10ke#4] 三个 Agent 开关的登记默认是关，白名单与降级开关仍是开', () => {
  expect(switchSpecOf('agent.enabled')?.defaultValue).toBe(false);
  expect(switchSpecOf('agent.tools.get_my_earnings.enabled')?.defaultValue).toBe(false);
  expect(switchSpecOf('agent.page_guide.enabled')?.defaultValue).toBe(false);
  expect(switchSpecOf('agent.whitelist_only')?.defaultValue).toBe(true);
  expect(switchSpecOf('agent.degraded.route_intents')?.defaultValue).toBe(true);
});

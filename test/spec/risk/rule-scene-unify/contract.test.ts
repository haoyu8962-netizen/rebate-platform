import { expect, it } from 'vitest';
import { contract } from '../admin-risk-rules/kit.ts';

it('[AC-B1-03zp#4] 契约 AdminRiskRule.scene 的描述以 withdraw 举例，不再举 withdrawal', async () => {
  const { schemas } = (await contract()).components;
  type Properties = { scene?: { description?: string } };
  const properties = schemas.AdminRiskRule?.properties as Properties | undefined;
  const scene = properties?.scene;
  expect(scene).toMatchObject({ type: 'string', minLength: 1, maxLength: 64 });
  expect(scene?.description).toMatch(/\bwithdraw\b/);
  expect(scene?.description).not.toMatch(/\bwithdrawal\b/);
});

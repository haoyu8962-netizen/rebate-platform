import { expect, it } from 'vitest';
import { commissionRuleVersionOf, versionPath } from './route.ts';

it('[AC-F1-08cj-UNIT#17] 地址解析：编号按 URL 解码，解码失败按原样', () => {
  expect(commissionRuleVersionOf('commission-rules/0199a3b4-5c6d')).toBe('0199a3b4-5c6d');
  expect(commissionRuleVersionOf('commission-rules/%E0%A4%A')).toBe('%E0%A4%A');
  expect(commissionRuleVersionOf(versionPath('a/b c').slice(1))).toBe('a/b c');
  for (const other of ['commission-rules', 'commission-rules/', 'commission-rules/a/b', 'config/a'])
    expect(commissionRuleVersionOf(other)).toBeUndefined();
});

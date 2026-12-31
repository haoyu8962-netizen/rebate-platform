import { expect, it } from 'vitest';
import {
  autoPayoutEnableAllowed,
  checkAutoPayoutEnable,
} from '../../../../apps/api/src/modules/payout/domain/auto-config.ts';
import {
  BILL_SUPPORTED,
  LIMITS_SUPPORTED,
  STATUS_CODES_SUPPORTED,
  enablePassing,
  expectedCheck,
} from '../auto-config/kit.ts';

it('[AC-B2-11g#5] 限额和失败码均支持即可开启，账单与对账天数仍按原顺序列出实际结果', () => {
  const values = enablePassing();
  values.set(BILL_SUPPORTED, false);
  const check = checkAutoPayoutEnable(values, 0);
  expect(check).toStrictEqual({
    passed: false,
    items: [
      { code: 'limits_supported', passed: true },
      { code: 'status_codes_supported', passed: true },
      { code: 'bill_out_biz_no_supported', passed: false },
      { code: 'recon_days', passed: false },
    ],
  });
  expect(autoPayoutEnableAllowed(check)).toBe(true);
});

it.each([
  { key: LIMITS_SUPPORTED, code: 'limits_supported' },
  { key: STATUS_CODES_SUPPORTED, code: 'status_codes_supported' },
] as const)(
  '[AC-B2-11g#6] $code 缺失或非 JSON true 均拒绝开启，补为 true 后无需等待对账',
  ({ key, code }) => {
    const values = enablePassing();
    values.delete(key);
    for (const value of [undefined, false, null, 1, 'true', 'on', [true], { value: true }]) {
      if (value !== undefined) values.set(key, value);
      const check = checkAutoPayoutEnable(values, 7);
      expect(check).toStrictEqual(expectedCheck([code]));
      expect(autoPayoutEnableAllowed(check)).toBe(false);
    }
    values.set(key, true);
    const check = checkAutoPayoutEnable(values, 0);
    expect(check).toStrictEqual(expectedCheck(['recon_days']));
    expect(autoPayoutEnableAllowed(check)).toBe(true);
  },
);

it.each(['limits_supported', 'status_codes_supported'] as const)(
  '[AC-B2-11g#7] 检查列表缺少 %s 时，即使汇总通过也不得开启',
  (missing) => {
    const check = checkAutoPayoutEnable(enablePassing(), 7);
    const items = check.items.filter((item) => item.code !== missing);
    expect(autoPayoutEnableAllowed({ ...check, items })).toBe(false);
  },
);

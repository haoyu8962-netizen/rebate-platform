// The names of enum options come from the console dictionary (admin_dict.config_option.*); the
// dictionary is replaced here, so the names are the stub's.
import { expect, it, vi } from 'vitest';
import { optionLabel, valueLabel, type ConfigRow } from './model.ts';

const dictionary = vi.hoisted((): { readonly texts: Readonly<Record<string, string>> } => ({
  texts: { 'admin_dict.config_option.coupon_only': '测试名：只扣券' },
}));
vi.mock('../../../../../contracts/texts.admin.default.json', () => ({ default: dictionary }));

function row(value_type: ConfigRow['value_type']): ConfigRow {
  return {
    key: 'price.taobao.basis',
    value: null,
    value_type,
    options: value_type === 'enum' ? ['coupon_only', 'new'] : null,
    permission: 'config.business',
    admin_editable: true,
    version: 1,
    updated_by: null,
    updated_at: null,
  };
}

it('[AC-ADMUI-FIX-system#2] an option takes its name from the dictionary, one without a name shows the code alone', () => {
  expect(optionLabel('coupon_only')).toBe('测试名：只扣券（coupon_only）');
  expect(optionLabel('new')).toBe('new');
  expect(valueLabel(row('enum'), 'coupon_only')).toBe('测试名：只扣券');
  expect(valueLabel(row('enum'), 'new')).toBe('new');
  // A text value is never read as an option.
  expect(valueLabel(row('string'), 'coupon_only')).toBe('coupon_only');
});

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { dictName } from '../../../../apps/admin/src/providers/dict/index.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('[AC-F1-08czc-LOOKUP#1] dictName 查到返回字典里的值，查不到返回 undefined，不把原型上的属性当成键', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const file = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../../contracts/texts.admin.default.json',
  );
  const { texts } = JSON.parse(readFileSync(file, 'utf8')) as { texts: Record<string, string> };

  for (const [enumName, code] of [
    ['risk_rule_status', 'enabled'],
    ['admin_withdrawal_display_status', 'paid_auto_review'],
    ['beneficiary_role', 'self'],
    ['order_sync_requests.status', 'done'],
  ] as const) {
    const key = `admin_dict.${enumName}.${code}`;
    expect(texts[key], key).toBeTruthy();
    expect(dictName(enumName, code), key).toBe(texts[key]);
  }
  for (const [enumName, code] of [
    ['f1_08czc_fake', 'lookup'],
    ['risk_rule_status', 'F1_08CZC_FAKE_LOOKUP'],
    ['risk_rule_status', 'constructor'],
    ['risk_rule_status', '__proto__'],
  ] as const) {
    expect(dictName(enumName, code), `admin_dict.${enumName}.${code}`).toBeUndefined();
  }
});

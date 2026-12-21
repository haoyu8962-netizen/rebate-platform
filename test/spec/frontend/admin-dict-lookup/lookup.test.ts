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

  for (const key of [
    'admin_dict.risk_rule_status.enabled',
    'admin_dict.admin_withdrawal_display_status.paid_auto_review',
    'admin_dict.beneficiary_role.self',
  ]) {
    expect(texts[key], key).toBeTruthy();
    expect(dictName(key), key).toBe(texts[key]);
  }
  for (const key of ['admin_dict.f1_08czc_fake.lookup', 'constructor', 'toString', '__proto__']) {
    expect(dictName(key), key).toBeUndefined();
  }
});

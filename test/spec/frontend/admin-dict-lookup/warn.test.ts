import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('[AC-F1-08czc-WARN#1] 开发构建里每个缺的键只告警一次、告警带键名；查到的键不告警', async () => {
  vi.stubEnv('DEV', true);
  vi.stubEnv('PROD', false);
  vi.resetModules();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { dictName } = await import('../../../../apps/admin/src/providers/dict/index.ts');
  const file = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../../contracts/texts.admin.default.json',
  );
  const { texts } = JSON.parse(readFileSync(file, 'utf8')) as { texts: Record<string, string> };
  const missingA = 'admin_dict.f1_08czc_fake.warnalpha';
  const missingB = 'admin_dict.f1_08czc_fake.warnbeta';
  const known = 'admin_dict.risk_rule_status.enabled';

  for (let attempt = 0; attempt < 3; attempt++) {
    expect(dictName('f1_08czc_fake', 'warnalpha')).toBeUndefined();
  }
  expect(dictName('f1_08czc_fake', 'warnbeta')).toBeUndefined();
  expect(texts[known]).toBeTruthy();
  expect(dictName('risk_rule_status', 'enabled')).toBe(texts[known]);
  expect(dictName('risk_rule_status', 'enabled')).toBe(texts[known]);

  const warnings = warn.mock.calls.map((args) => args.map((arg) => String(arg)).join(' '));
  expect(warnings.filter((message) => message.includes(missingA))).toHaveLength(1);
  expect(warnings.filter((message) => message.includes(missingB))).toHaveLength(1);
  expect(warnings.filter((message) => message.includes(known))).toHaveLength(0);
});

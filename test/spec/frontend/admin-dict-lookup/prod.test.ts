import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('[AC-F1-08czc-PROD#1] 生产构建里缺键不告警，查键结果不变', async () => {
  vi.stubEnv('DEV', false);
  vi.stubEnv('PROD', true);
  vi.resetModules();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { dictName } = await import('../../../../apps/admin/src/providers/dict/index.ts');
  const file = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../../contracts/texts.admin.default.json',
  );
  const { texts } = JSON.parse(readFileSync(file, 'utf8')) as { texts: Record<string, string> };
  const missing = 'admin_dict.f1_08czc_fake.production';
  const known = 'admin_dict.risk_rule_status.disabled';

  expect(dictName('f1_08czc_fake', 'production')).toBeUndefined();
  expect(dictName('f1_08czc_fake', 'production')).toBeUndefined();
  expect(texts[known]).toBeTruthy();
  expect(dictName('risk_rule_status', 'disabled')).toBe(texts[known]);

  const warnings = warn.mock.calls.map((args) => args.map((arg) => String(arg)).join(' '));
  expect(
    warnings.filter((message) => message.includes(missing) || message.includes('admin_dict.')),
  ).toHaveLength(0);
});

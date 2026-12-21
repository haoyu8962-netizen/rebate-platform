// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { rows } from '../admin-risk-rules/fixtures.ts';
import { loaded, mount, row } from '../admin-risk-rules/helpers.ts';

vi.hoisted(() => {
  vi.stubEnv('DEV', true);
  vi.stubEnv('PROD', false);
});

vi.mock('../../../../contracts/texts.admin.default.json', async (importOriginal) => {
  const actual = await importOriginal<{ default: { texts: Record<string, string> } }>();
  const texts = { ...actual.default.texts };
  delete texts['admin_dict.risk_rule_status.enabled'];
  return { default: { ...actual.default, texts } };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('[AC-F1-08czc-PAGE#1] 风控规则页缺一个状态名时显示编码、并在开发态告警带那个键名；查到的状态名照常显示、不告警', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const file = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../../contracts/texts.admin.default.json',
  );
  const { texts } = JSON.parse(readFileSync(file, 'utf8')) as { texts: Record<string, string> };
  const missing = 'admin_dict.risk_rule_status.enabled';
  const disabled = 'admin_dict.risk_rule_status.disabled';
  expect(texts[disabled]).toBeTruthy();

  await mount();
  await loaded('PASS_REGISTER');
  const entries = rows();
  for (const entry of entries) {
    const content = row(entry.rule_id).textContent;
    if (entry.status === 'enabled') {
      expect(content).toContain('enabled');
      expect(content).not.toMatch(/undefined|admin_dict\./);
    } else {
      expect(content).toContain(texts[disabled]);
    }
  }

  const warnings = warn.mock.calls.map((args) => args.map((arg) => String(arg)).join(' '));
  expect(warnings.some((message) => message.includes(missing))).toBe(true);
  const actionKeys = entries.map((entry) => `admin_dict.risk_action.${entry.risk_action}`);
  for (const key of [disabled, ...actionKeys]) {
    const matching = warnings.filter((message) => message.includes(key));
    expect(matching, key).toHaveLength(0);
  }
});

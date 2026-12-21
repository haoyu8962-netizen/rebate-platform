// @vitest-environment jsdom
import { within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { riskTexts as t } from '../../../../apps/admin/src/texts/risk.ts';
import { createServer, item } from '../admin-risk-rules/fixtures.ts';
import { loaded, mainElement, mount, row } from '../admin-risk-rules/helpers.ts';

const names = vi.hoisted(() => ({
  register: '测试注册场景',
  withdraw: '测试提款场景',
}));

vi.mock('../../../../contracts/texts.admin.default.json', async () => {
  const { NAMES } = await import('../admin-risk-rules/fixtures.ts');
  const texts = Object.fromEntries(
    Object.entries(NAMES).map(([code, name]) => [
      `admin_dict.${code === 'enabled' || code === 'disabled' ? 'risk_rule_status' : 'risk_action'}.${code}`,
      name,
    ]),
  );
  for (const [code, name] of Object.entries(names)) {
    texts[`admin_dict.risk_rules.scene.${code}`] = name;
  }
  return { default: { texts } };
});

it(
  '[AC-F1-08czb-SCENE#1] 风控规则清单的场景列主文字使用字典名称，保留编码作为次要文字，字典没有的取值只显示编码',
  { timeout: 40_000 },
  async () => {
    const entries = [
      item({ rule_id: 'TEST_REGISTER', scene: 'register' }),
      item({ rule_id: 'TEST_WITHDRAW', scene: 'withdraw' }),
      item({ rule_id: 'TEST_UNKNOWN', scene: 'example_scene' }),
    ];
    await mount(createServer(entries));
    await loaded('TEST_UNKNOWN');
    const index = within(mainElement())
      .getAllByRole('columnheader')
      .findIndex((header) => header.textContent?.trim() === t.rules.columns.scene);
    expect(index, '场景列').toBeGreaterThanOrEqual(0);
    const sceneOf = (id: string) => {
      const cells = within(row(id)).getAllByRole('cell');
      return cells[index]?.textContent?.trim();
    };

    expect(sceneOf('TEST_UNKNOWN')).toBe('example_scene');
    for (const [id, code, name] of [
      ['TEST_REGISTER', 'register', names.register],
      ['TEST_WITHDRAW', 'withdraw', names.withdraw],
    ] as const) {
      const text = sceneOf(id);
      expect(text).toContain(name);
      expect(text).toContain(code);
      expect(text!.indexOf(name)).toBeLessThan(text!.indexOf(code));
    }
  },
);

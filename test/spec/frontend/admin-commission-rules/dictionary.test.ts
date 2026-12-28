// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { createServer, v4, v5 } from './fixtures.ts';
import { FLOW_TIMEOUT, cell, copy, listed, mount } from './helpers.ts';

vi.mock('../../../../contracts/texts.admin.default.json', async (importOriginal) => {
  const original = await importOriginal<{ default: { texts: Record<string, string> } }>();
  const texts = { ...original.default.texts };
  delete texts['admin_dict.commission_rules.status.draft'];
  return { default: { ...original.default, texts } };
});

it(
  '[AC-F1-08cj-004#1] 后台字典缺少草稿状态时显示原编码，其余状态仍取字典',
  async () => {
    await mount(createServer());
    await listed(v4);
    expect(copy(cell(v4, '状态'))).toBe('draft');
    expect(copy(cell(v5, '状态'))).toBe('已撤销');
  },
  FLOW_TIMEOUT,
);

// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RISK_LABELS, createServer, rows } from '../admin-users/fixtures.ts';
import {
  FLOW_TIMEOUT,
  detailLoaded,
  loaded,
  mainElement,
  mount,
  openDetail,
  row,
} from '../admin-users/helpers.ts';

const states = ['normal', 'frozen', 'appealing', 'banned'] as const;

vi.mock('../../../../contracts/texts.admin.default.json', async (importOriginal) => {
  const actual = await importOriginal<{ default: { texts: Record<string, string> } }>();
  const texts = { ...actual.default.texts };
  for (const key of Object.keys(texts)) {
    if (key.startsWith('admin_dict.risk_state.')) delete texts[key];
  }
  return { default: { ...actual.default, texts } };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function expectRiskTag(container: Element | null | undefined, code: keyof typeof RISK_LABELS) {
  const text = container?.querySelector('.ant-tag')?.textContent?.trim();
  expect(text).toBe(code);
  expect(text).not.toContain(RISK_LABELS[code]);
}

it(
  '[AC-F1-08czi#2] 用户列表风控状态列的标签在字典缺键时显示编码',
  async () => {
    const sample = rows();
    const users = states.map((risk_state, index) => ({ ...sample[index]!, risk_state }));
    await mount(createServer(users));
    await loaded();
    const index = within(mainElement())
      .queryAllByRole('columnheader')
      .findIndex((column) => column.textContent?.trim() === '风控状态');
    for (const user of users) {
      const cell = within(row(user.user_id)).queryAllByRole('cell')[index];
      expectRiskTag(cell, user.risk_state);
    }
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czi#2] 风控筛选下拉框的四个状态选项在字典缺键时显示编码',
  async () => {
    await mount();
    await loaded();
    const input = within(mainElement()).queryByRole('combobox', { name: /风控状态/ });
    expect(input).not.toBeNull();
    await act(async () => {
      fireEvent.mouseDown(input!);
    });
    // 只读可见选项，避免把虚拟列表的读屏副本当成显示的编码。
    const options = () =>
      Array.from(
        document.querySelectorAll('.ant-select-dropdown .ant-select-item-option-content'),
        (node) => node.textContent?.trim(),
      );
    await waitFor(() => expect(options().length).toBeGreaterThanOrEqual(states.length));
    const labels = options();
    for (const code of states) {
      expect(labels).toContain(code);
      expect(labels.join(' ')).not.toContain(RISK_LABELS[code]);
    }
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czi#2] 用户详情标题行的风控标签在字典缺键时显示编码',
  async () => {
    const server = createServer();
    server.state[0]!.risk_state = 'banned';
    await mount(server);
    await openDetail();
    await detailLoaded();
    const heading = within(mainElement()).queryByRole('heading', { name: '用户详情' });
    expectRiskTag(heading?.parentElement, 'banned');
  },
  FLOW_TIMEOUT,
);

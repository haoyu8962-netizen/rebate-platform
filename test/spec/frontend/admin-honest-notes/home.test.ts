// @vitest-environment jsdom
import { cleanup, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  FLOW_TIMEOUT,
  history,
  loaded,
  mainElement,
  mount,
  versionRow,
} from '../admin-home-config/helpers.ts';
import { noteBeforeTable } from './table-notes.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it(
  '[AC-F1-08ct-HOME#1] 版本历史说明暂无上报及自动回滚未接入，保留原计数',
  async () => {
    const { server } = await mount();
    await loaded();
    await history(server);
    const draft = await versionRow(mainElement(), 8);
    const table = draft.closest('table');
    expect(table).not.toBeNull();
    const note = noteBeforeTable(mainElement(), table!, ['暂无上报', '自动回滚', '未接入']);
    expect(note.textContent).not.toContain('://');

    const headers = within(table!).getAllByRole('columnheader');
    for (const title of ['渲染次数', '错误次数']) {
      const index = headers.findIndex((node) => node.textContent?.includes(title));
      expect(index, title).toBeGreaterThanOrEqual(0);
      for (const version of [8, 7, 6, 5, 4]) {
        const row = await versionRow(mainElement(), version);
        expect(row.children[index]?.textContent?.trim(), `v${version} ${title}`).toBe('0');
      }
    }
  },
  FLOW_TIMEOUT,
);

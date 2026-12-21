// @vitest-environment jsdom
import { cleanup, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { configCenterTexts as t } from '../../../../apps/admin/src/texts/config-center.ts';
import { createServer, item, rows } from '../admin-config-center/fixtures.ts';
import {
  button,
  click,
  loaded,
  mainElement,
  mount,
  openDrawers,
  openEditor,
  settled,
} from '../admin-config-center/helpers.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function effectOf(drawer: HTMLElement): string {
  const label = within(drawer).getByText(t.drawer.effect, { exact: true });
  return label.parentElement?.textContent ?? '';
}

it(
  '[AC-F1-08cz-CONFIG#1] 提现设置抽屉明确立即生效且已提交的提现单不受影响，其他分组照旧',
  { timeout: 120_000 },
  async () => {
    const key = 'withdraw.min_amount_fen';
    const server = createServer([...rows(), item(key, { value: 1234 })]);
    await mount(server);
    await loaded();
    await click(within(mainElement()).getByRole('menuitem', { name: /提现设置/u }));
    await loaded(key);
    await settled(server);
    const groupNote = within(mainElement())
      .queryAllByRole('note')
      .find((note) => note.textContent?.includes(t.placeholderTitle));
    expect(groupNote?.textContent).toContain('立即生效');
    const withdrawal = await openEditor(server, key);
    const withdrawalEffect = effectOf(withdrawal);
    await click(button(withdrawal, t.drawer.cancel));
    await waitFor(() => expect(openDrawers()).toHaveLength(0));

    const other = await openEditor(server, 'favorites.max_per_user');
    expect(effectOf(other)).toContain('不一定立刻生效');
    expect(withdrawalEffect).toContain('立即生效');
    expect(withdrawalEffect).not.toContain('不一定立刻生效');
    expect(withdrawalEffect).toMatch(/已(?:经)?提交的?提现单[^。]*不受(?:新配置)?影响/u);
  },
);

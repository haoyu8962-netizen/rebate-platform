// @vitest-environment jsdom
import { cleanup, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { configCenterTexts as t } from '../../../../apps/admin/src/texts/config-center.ts';
import { createServer, item, rows } from '../admin-config-center/fixtures.ts';
import {
  button,
  click,
  column,
  loaded,
  mainElement,
  mount,
  openDrawers,
  openEditor,
  reveal,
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

async function closeEditor(drawer: HTMLElement): Promise<void> {
  await click(button(drawer, t.drawer.cancel));
  await waitFor(() => expect(openDrawers()).toHaveLength(0));
}

it(
  '[AC-F1-08czb-CONFIG#1] 自动到账两组键的生效说明照实写，分组占位说明不再一概说已提交的提现单不受影响',
  { timeout: 120_000 },
  async () => {
    const auto = 'withdraw.auto_payout.max_amount_fen';
    const check = 'payout.auto_enable_check.recon_required_days';
    const minimum = 'withdraw.min_amount_fen';
    const server = createServer([
      ...rows(),
      item(auto, { value: 4321 }),
      item(check, { value: 7 }),
      item(minimum, { value: 1234 }),
    ]);
    await mount(server);
    await loaded();
    await click(within(mainElement()).getByRole('menuitem', { name: /提现设置/u }));
    await loaded(auto);
    await settled(server);
    const groupNote = within(mainElement())
      .queryAllByRole('note')
      .find((note) => note.textContent?.includes(t.placeholderTitle))?.textContent;

    const autoDrawer = await openEditor(server, auto);
    const autoEffect = effectOf(autoDrawer);
    await closeEditor(autoDrawer);
    const checkDrawer = await openEditor(server, check);
    const checkEffect = effectOf(checkDrawer);
    await closeEditor(checkDrawer);
    const minimumDrawer = await openEditor(server, minimum);
    const minimumEffect = effectOf(minimumDrawer);

    expect(autoEffect).toContain('立即生效');
    expect(autoEffect).toContain('自动到账');
    expect(autoEffect).not.toMatch(/不受(?:新配置)?影响/u);
    expect(checkEffect).toContain('开启自动到账');
    expect(checkEffect).not.toContain('之后的处理也按新配置进行');
    expect(minimumEffect).toContain('立即生效');
    expect(minimumEffect).toMatch(/已(?:经)?提交的?提现单[^。]*不受(?:新配置)?影响/u);
    expect(groupNote).toContain('立即生效');
    expect(groupNote).not.toMatch(/已(?:经)?提交的?提现单[^。]*不受/u);
  },
);

it(
  '[AC-F1-08czb-CONFIG#2] AI 结果核对配置项有中文名与未接入说明',
  { timeout: 120_000 },
  async () => {
    const key = 'agent.result_check.provider';
    const server = createServer([
      ...rows(),
      item(key, {
        value: 'rules',
        value_type: 'enum',
        options: ['rules', 'jev'],
        permission: 'config.risk',
      }),
    ]);
    await mount(server);
    await reveal(key, server);
    // Only the configuration-name cell counts, since the type and edit columns also have Chinese.
    const name = column(key, new RegExp(`^${t.columns.item}$`)).textContent ?? '';
    const drawer = await openEditor(server, key);
    const description = drawer.textContent;
    await closeEditor(drawer);
    const other = await openEditor(server, 'favorites.max_per_user');

    expect(name).toContain(key);
    expect(name.replace(key, '')).toMatch(/\p{Script=Han}/u);
    expect(description).toContain('未接入');
    expect(other.textContent).not.toContain('未接入');
  },
);

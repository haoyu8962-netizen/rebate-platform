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

async function closeEditor(drawer: HTMLElement): Promise<void> {
  await click(button(drawer, t.drawer.cancel));
  await waitFor(() => expect(openDrawers()).toHaveLength(0));
}

it(
  '[AC-F1-08czd-CONFIG#1] 提现前重新验证与收款账号核验的生效说明写明影响对象，最低提现金额说明照旧',
  { timeout: 120_000 },
  async () => {
    const reverify = 'withdraw.dormant_reverify_days';
    const verification = [
      item('withdraw.payout_account_verify_per_day', { value: 3 }),
      item('withdraw.payout_account_verify_inflight_timeout_sec', { value: 60 }),
      item('withdraw.payout_account_verify_recheck_minutes', { value: 5 }),
      item('withdraw.payout_account_verify_reuse_hours', { value: 24 }),
    ];
    const minimum = 'withdraw.min_amount_fen';
    const server = createServer([
      ...rows(),
      item(reverify, { value: 90 }),
      ...verification,
      item(minimum, { value: 1234 }),
    ]);
    await mount(server);
    await loaded();
    await click(within(mainElement()).getByRole('menuitem', { name: /提现设置/u }));
    await loaded(reverify);
    await settled(server);

    for (const key of [reverify, ...verification.map((row) => row.key)]) {
      const drawer = await openEditor(server, key);
      const effect = effectOf(drawer);
      await closeEditor(drawer);
      expect.soft(effect, key).toContain('立即生效');
      expect.soft(effect, key).not.toMatch(/提现单[^。]*不受/u);
      expect.soft(effect, key).toContain(key === reverify ? '重新验证' : '核验');
    }

    const drawer = await openEditor(server, minimum);
    const effect = effectOf(drawer);
    expect(effect).toContain('立即生效');
    expect(effect).toMatch(/已(?:经)?提交的?提现单[^。]*不受(?:新配置)?影响/u);
  },
);

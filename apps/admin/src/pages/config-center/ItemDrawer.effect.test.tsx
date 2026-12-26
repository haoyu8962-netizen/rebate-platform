// F1-08cz: the drawer's 生效信息 in 提现设置. `payout.*` is read again when the payout runs, so the
// drawer does not promise that submitted withdrawals keep their terms; `withdraw.*` is read at
// submission and keeps that wording; other groups keep the general note.
import { Refine } from '@refinedev/core';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDataProvider } from '../../providers/data/index.ts';
import { configCenterTexts as t } from '../../texts/config-center.ts';
import { ItemDrawer } from './ItemDrawer.tsx';
import type { ConfigRow } from './model.ts';

// antd Drawer 在 jsdom 下注入样式后 getComputedStyle 变慢，单条可能超过默认 5 秒。
vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function row(key: string, value: number): ConfigRow {
  return {
    key,
    value,
    value_type: 'number',
    options: null,
    permission: 'config.general',
    admin_editable: true,
    version: 3,
    updated_by: null,
    updated_at: null,
  };
}

/** No version history: every read answers an empty page. */
const noVersions: typeof globalThis.fetch = async () =>
  Response.json({ code: 0, msg: '', data: { items: [], total: 0 }, trace_id: 'test-trace' });

/** The drawer of `item` opened read-only; returns the text under 生效信息. */
async function effectOf(item: ConfigRow): Promise<string> {
  await act(async () => {
    render(
      <Refine
        dataProvider={createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch: noVersions,
          getToken: () => 'test-admin-token',
          onError: () => {},
        })}
        options={{ disableTelemetry: true }}
      >
        <ItemDrawer
          row={item}
          editable={false}
          permitted
          busy={false}
          writing={false}
          unconfirmed={false}
          notice={null}
          onClose={() => {}}
          onOpenLogs={() => {}}
          onSave={() => {}}
          onRollback={() => {}}
        />
      </Refine>,
    );
  });
  const drawer = await screen.findByRole('dialog');
  const label = within(drawer).getByText(t.drawer.effect, { exact: true });
  const text = label.parentElement?.textContent ?? '';
  cleanup();
  return text;
}

it('[AC-F1-08cz-UNIT#8] payout.* says submitted withdrawals follow the new value; withdraw.* keeps its terms; others as before', async () => {
  const payout = await effectOf(row('payout.single_cap_fen', 500000));
  expect(payout).toContain(t.drawer.payoutEffectText);
  expect(payout).not.toContain('不受新配置影响');
  expect(payout).not.toContain(t.drawer.effectText);

  const withdraw = await effectOf(row('withdraw.min_amount_fen', 1234));
  expect(withdraw).toContain(t.drawer.withdrawEffectText);
  expect(withdraw).not.toContain(t.drawer.payoutEffectText);

  const other = await effectOf(row('favorites.max_per_user', 200));
  expect(other).toContain(t.drawer.effectText);
  expect(other).not.toContain(t.drawer.withdrawEffectText);
  expect(other).not.toContain(t.drawer.payoutEffectText);
});

it('[AC-F1-08czd-UNIT#2] the re-verification, payout-account verification and change-limit keys show their own note in the drawer', async () => {
  const reverify = await effectOf(row('withdraw.dormant_reverify_days', 90));
  expect(reverify).toContain(t.drawer.dormantReverifyEffectText);
  expect(reverify).not.toContain(t.drawer.withdrawEffectText);

  const verify = await effectOf(row('withdraw.payout_account_verify_per_day', 3));
  expect(verify).toContain(t.drawer.payoutAccountVerifyEffectText);
  expect(verify).not.toContain(t.drawer.withdrawEffectText);

  const change = await effectOf(row('withdraw.payout_account_change_per_month', 2));
  expect(change).toContain(t.drawer.payoutAccountChangeEffectText);
  expect(change).not.toContain(t.drawer.withdrawEffectText);
});

/// <reference types="@vitest/browser-playwright" />
// F1-12c · 余额流水第 4 批不得改坏的已有行为：金额颜色。jsdom 不算样式，只能在真实 Chromium 里验。
// 依据 design/specs/app-ledger.md 第 2 节「金额颜色」（返利类入账用返利强调色；REWARD、扣回、调账、核销、提现用墨棕）
// 与第 7 节；design/colors/colors.md「返利金额统一用返利强调色」。色值取 contracts/design-tokens.json。
// 挂载写法同 ../h5-ledger/ledger.browser.test.ts。
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { LedgerPage } from '../../../../apps/h5/src/entries/app/pages/ledger/index.ts';
import { MemoryRouter } from '../../../../apps/h5/src/entries/app/pages/help/router.ts';
import { ApiProvider } from '../../../../apps/h5/src/shared/api/app-api.ts';
import { createQueryClient, createQueryProvider } from '../../../../apps/h5/src/shared/query.ts';
import '../../../../apps/h5/src/shared/styles/index.css';
import tokens from '../../../../contracts/design-tokens.json' with { type: 'json' };
import {
  invite,
  ledgerServer,
  list,
  paid,
  posting,
  reply,
  type LedgerEntry,
} from '../h5-ledger/ledger-fixtures.ts';

let root: Root | undefined;
let client: ReturnType<typeof createQueryClient> | undefined;
let originalTheme: string | null;

beforeEach(() => {
  originalTheme = document.documentElement.getAttribute('data-theme');
  document.documentElement.removeAttribute('data-theme');
});

afterEach(() => {
  root?.unmount();
  root = undefined;
  client?.clear();
  client = undefined;
  document.body.replaceChildren();
  if (originalTheme !== null) document.documentElement.setAttribute('data-theme', originalTheme);
  vi.unstubAllGlobals();
});

function mount(items: LedgerEntry[]): void {
  const http = ledgerServer(() => reply(list(items)));
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  client = createQueryClient();
  flushSync(() =>
    root!.render(
      createQueryProvider(
        createElement(
          ApiProvider,
          { api: http.api },
          createElement(
            MemoryRouter,
            { initialEntries: ['/ledger'] },
            createElement(LedgerPage, {}),
          ),
        ),
        client!,
      ),
    ),
  );
}

/** 令牌色值换成浏览器算出来的写法，方便和页面上的颜色比。 */
function computed(value: string): string {
  const probe = document.createElement('span');
  probe.style.color = value;
  document.body.append(probe);
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color;
}

it('[AC-F1-12c-LEDGER#34] 自购返利、分享收益、邀请分佣入账的金额用返利强调色', async () => {
  mount([
    posting({ amount_fen: 101 }),
    posting({ ledger_type: 'SHARE_CREDIT', amount_fen: 102 }),
    posting({
      ledger_type: 'REFERRAL_CREDIT',
      sub_type: 'DIRECT',
      masked: true,
      amount_fen: 103,
    }),
  ]);
  // 先确认流水已经显示出来，再比颜色。
  await expect.element(page.getByText('+¥1.01', { exact: true })).toBeVisible();
  const color = computed(tokens.tokens.color.rebate.text.value);
  for (const text of ['+¥1.01', '+¥1.02', '+¥1.03'])
    await expect.element(page.getByText(text, { exact: true })).toHaveStyle({ color });
});

it('[AC-F1-12c-LEDGER#35] 邀请奖励、扣回、调账、核销和提现的金额用墨棕，不用返利强调色', async () => {
  mount([
    invite,
    posting({ ledger_type: 'CLAWBACK', sub_type: 'FULL', amount_fen: -201 }),
    posting({ ledger_type: 'ADMIN_ADJUST', sub_type: 'RESTORE', amount_fen: 202 }),
    posting({ ledger_type: 'BAD_DEBT_WRITEOFF', amount_fen: 203 }),
    posting({ ledger_type: 'WITHDRAW_RETURN', amount_fen: 204 }),
    paid,
  ]);
  await expect.element(page.getByText('+¥10.01', { exact: true })).toBeVisible();
  const color = computed(tokens.tokens.color.text.primary.value);
  for (const text of ['+¥10.01', '-¥2.01', '+¥2.02', '+¥2.03', '+¥2.04', '¥98.76'])
    await expect.element(page.getByText(text, { exact: true })).toHaveStyle({ color });
});

// F1-08cy：差错单【核销】的动态码弹窗在差错单号之后写类型中文名与「我方已记 · 对方 · 差额」；差额照列表的
// 写法带正负号（差额为负就带负号，不取绝对值）。经真实外壳进「对账与差错」页，假服务端只记请求、按脚本作答。
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createDataProvider } from '../../providers/data/index.ts';
import { reconTexts as t } from '../../texts/recon.ts';
import { stepUpTexts } from '../../texts/step-up.ts';
import { STEP_UP_URL, money, typeLabel, type ReconDiffDetail } from './model.ts';

// antd Modal 在 jsdom 下注入样式后 getComputedStyle 变慢，整条流程可能超过默认 5 秒。
vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ID = 'e0000000-0000-4000-8000-0000000000e1';
const LIST = '/admin/v1/recon-diffs';
const DETAIL_PATH = `${LIST}/${ID}`;
const WRITE_OFF = `${DETAIL_PATH}/write-off`;

/** The other side holds more than we recorded: a negative difference. */
const DETAIL: ReconDiffDetail = {
  recon_diff_id: ID,
  source: 'R2',
  type: 'channel_mismatch',
  period: '2026-10-19',
  ref_type: 'withdrawal',
  ref_id: 'test-wd-0003',
  expected_fen: 0,
  actual_fen: 12345,
  diff_fen: -12345,
  status: 'open',
  created_at: '2026-10-20T23:40:00+08:00',
  closed_at: null,
  handler_id: null,
  updated_at: '2026-10-20T23:40:00+08:00',
  resolution: null,
};

function envelope(code: number, data: unknown, status = 200): Response {
  return Response.json(
    { code, msg: code === 0 ? '' : '测试', data, trace_id: 'test-trace' },
    { status },
  );
}

/** Answers the list, the detail and the step-up; records every request. */
function createServer() {
  const log: { readonly method: string; readonly path: string }[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    log.push({ method, path: url.pathname });
    if (method === 'GET' && url.pathname === LIST)
      return Promise.resolve(envelope(0, { items: [DETAIL], page: 1, page_size: 20, total: 1 }));
    if (method === 'GET' && url.pathname === DETAIL_PATH)
      return Promise.resolve(envelope(0, DETAIL));
    if (method === 'POST' && url.pathname === STEP_UP_URL)
      return Promise.resolve(
        envelope(0, {
          step_up_token: 'test-step-up-1',
          tier: 'totp',
          expire_at: '2026-10-21T10:05:00+08:00',
        }),
      );
    return Promise.reject(new TypeError('unexpected request'));
  };
  return {
    fetch,
    posts: (path: string) => log.filter((entry) => entry.method === 'POST' && entry.path === path),
  };
}

async function mount(fetch: typeof globalThis.fetch): Promise<void> {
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
  const dataProvider = createDataProvider({
    baseUrl: 'https://admin.example.test',
    fetch,
    getToken: () => 'test-admin-token',
    onError: () => {},
  });
  await act(async () => {
    render(
      createAdminShell({
        router: 'memory',
        permissionsProvider: async () => ({
          isSuper: false,
          permissions: ['fund.recon', 'payout.execute'],
        }),
        account: { username: 'test-fin', displayName: 'test-fin' },
        environment: 'test',
        onLogout: () => {},
        initialRoute: { menuId: 'recon' },
        dataProvider,
      }),
    );
  });
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
}

const squash = (text: string | null | undefined): string => (text ?? '').replace(/\s/g, '');

function dialogsTitled(title: string): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.ant-modal-title'))
    .filter((node) => node.textContent?.trim() === title)
    .map((node) => node.closest<HTMLElement>('.ant-modal'))
    .filter((node): node is HTMLElement => node !== null);
}

function buttonIn(root: HTMLElement, text: string): HTMLButtonElement {
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).filter(
    (node) => squash(node.textContent) === text,
  );
  expect(buttons).toHaveLength(1);
  return buttons[0]!;
}

/** A button name, whatever spaces antd puts between two Chinese characters. */
const named = (text: string): RegExp => new RegExp(`^${text.split('').join('\\s*')}$`);

/** The text of the list's 差额 cell in the row of `id`. */
function diffCell(id: string): string {
  const headers = Array.from(document.querySelectorAll<HTMLElement>('thead th'));
  const column = headers.findIndex((node) => squash(node.textContent) === squash(t.columns.diff));
  expect(column).toBeGreaterThanOrEqual(0);
  const row = document.querySelector<HTMLElement>(`tr[data-row-key="${id}"]`);
  expect(row).not.toBeNull();
  return squash(row!.querySelectorAll<HTMLElement>('td')[column]?.textContent);
}

it('[AC-F1-08cy-UNIT#3] 核销差额为负的差错单：动态码弹窗在差错单号后写类型中文名与「我方已记 · 对方 · 差额」，差额带负号、与列表差额列相同', async () => {
  const server = createServer();
  await mount(server.fetch);
  await waitFor(() => expect(document.querySelector(`tr[data-row-key="${ID}"]`)).not.toBeNull());
  const listed = diffCell(ID);
  // The list writes the negative difference with its sign, as the format function does.
  expect(listed).toBe(squash(money(DETAIL.diff_fen)));
  expect(listed).toContain('-');

  await click(await screen.findByRole('button', { name: named('详情') }));
  await click(await screen.findByRole('button', { name: named(t.drawer.writeOffEntry) }));
  await waitFor(() => expect(dialogsTitled(t.writeOff.title)).toHaveLength(1));
  await click(buttonIn(dialogsTitled(t.writeOff.title)[0]!, t.writeOff.submit));
  await waitFor(() => expect(dialogsTitled(stepUpTexts.totp.title)).toHaveLength(1));

  const text = squash(dialogsTitled(stepUpTexts.totp.title)[0]!.textContent);
  const target = squash(t.writeOff.target(ID));
  const kind = squash(t.stepUpFacts.type(typeLabel(DETAIL.type)));
  const diff = squash(
    t.stepUpFacts.amounts(money(DETAIL.expected_fen), money(DETAIL.actual_fen), listed),
  );
  expect(text).toContain(target);
  expect(text).toContain(kind);
  expect(text).toContain(diff);
  // 差额 is followed by the list's own text of the difference (sign included).
  expect(text).toContain(`差额${listed}`);
  // In that order, after the operation line; no amount without its sign.
  expect(text.indexOf(target)).toBeLessThan(text.indexOf(kind));
  expect(text.indexOf(kind)).toBeLessThan(text.indexOf(diff));
  expect(text).not.toContain(`差额${squash(money(-DETAIL.diff_fen))}`);
  expect(text).toContain(squash(t.writeOff.stepUpOperation));
  // Nothing is written before the code is verified.
  expect(server.posts(WRITE_OFF)).toEqual([]);
});

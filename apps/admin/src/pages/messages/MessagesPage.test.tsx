// Writes started from a row of the SMS tab, while another row is worked on.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createDataProvider } from '../../providers/data/index.ts';
import { messagesTexts as t } from '../../texts/messages.ts';
import { LIST_URL, ME_URL, STEP_UP_URL, displayName, enableUrl, pendingUrl } from './model.ts';
import type { ChannelItem } from './model.ts';

vi.setConfig({ testTimeout: 60_000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const config = (template_code: string) => ({
  sign_name: '凑狸',
  template_code,
  template_type: 'notice',
  preview_text: '正文',
});
const item = (code: string, status: string): ChannelItem =>
  ({
    code,
    category: 'service',
    fund_terms: false,
    channels: ['inbox'],
    default_channels: ['inbox'],
    sms_code_ttl_sec: null,
    sms_registrations: [
      {
        variant: 'default',
        active: config('SMS_000000001'),
        pending: {
          ...config('SMS_000000002'),
          saved_at: '2026-11-05T09:30:00+08:00',
          test: { status, tested_at: '2026-11-05T09:30:01+08:00' },
        },
        variables: [],
      },
    ],
    row_version: 1,
  }) as unknown as ChannelItem;
const ENABLING = 'WD_SUCCESS';
const DISCARDING = 'WD_FAILED';

/** The SMS tab over a server that answers the writes on a row only once `answer` is called. */
async function mount(): Promise<{ writes: string[]; answer: () => Promise<void> }> {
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
  const items = [item(ENABLING, 'accepted'), item(DISCARDING, 'failed')];
  const writes: string[] = [];
  let answer = (): void => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const ok = (data: unknown) => Response.json({ code: 0, msg: '', data, trace_id: 't' });
  const fetch: typeof globalThis.fetch = async (input) => {
    const { pathname } = new URL(String(input));
    if (pathname === LIST_URL) return ok({ items });
    if (pathname === ME_URL) return ok({ verify_phone_masked: '138****5678' });
    if (pathname === STEP_UP_URL) return ok({ step_up_token: 'step-up' });
    const written = items.find(
      ({ code }) => pathname === enableUrl(code) || pathname === pendingUrl(code),
    );
    if (written === undefined) throw new TypeError('connection reset');
    writes.push(pathname);
    await answered;
    const [row] = written.sms_registrations;
    return ok({ ...written, row_version: 2, sms_registrations: [{ ...row, pending: null }] });
  };
  await act(async () => {
    render(
      createAdminShell({
        router: 'memory',
        initialRoute: { menuId: 'messages' },
        permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
        account: { username: 'ops-yi', displayName: 'ops-yi' },
        environment: 'test',
        onLogout: () => {},
        dataProvider: createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch,
          getToken: () => 'admin-token',
          onError: () => {},
        }),
      }),
    );
  });
  await press(await screen.findByRole('tab', { name: t.tabs.sms }));
  return { writes, answer: async () => act(async () => answer()) };
}

async function press(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
}
const action = (label: string, code: string) =>
  screen.getByRole<HTMLButtonElement>('button', { name: t.actionOf(label, displayName(code)) });

it('[AC-ADMUI-FIX-content#6] 放弃新配置在途时，该行其他操作照旧可用', async () => {
  const { writes, answer } = await mount();
  await press(action(t.discard, DISCARDING));
  await press(await screen.findByRole('button', { name: t.discardConfirm.ok }));
  await waitFor(() => expect(writes).toEqual([pendingUrl(DISCARDING)]));
  expect(action(t.edit, DISCARDING).disabled).toBe(false);
  expect(action(t.retest, DISCARDING).disabled).toBe(false);
  await answer();
  expect(await screen.findByText(t.discarded(displayName(DISCARDING)))).toBeTruthy();
});

it('[AC-ADMUI-FIX-content#7] 行内启用在途时打开另一行填写，启用成功不关掉那一行的抽屉', async () => {
  const { writes, answer } = await mount();
  await press(screen.getByRole('button', { name: t.enableOf(displayName(ENABLING)) }));
  const verify = await screen.findByRole('dialog');
  await act(async () => {
    fireEvent.change(within(verify).getByLabelText('动态码'), { target: { value: '123456' } });
  });
  await press(within(verify).getByRole('button', { name: '验证并继续' }));
  await waitFor(() => expect(writes).toEqual([enableUrl(ENABLING)]));
  expect(action(t.edit, ENABLING).disabled).toBe(true);
  await press(action(t.edit, DISCARDING));
  const preview = await screen.findByLabelText<HTMLTextAreaElement>(t.drawer.preview);
  await act(async () => {
    fireEvent.change(preview, { target: { value: '填写中的正文' } });
  });
  await answer();
  expect(await screen.findByText(t.enabled(displayName(ENABLING)))).toBeTruthy();
  expect(screen.getByLabelText<HTMLTextAreaElement>(t.drawer.preview).value).toBe('填写中的正文');
});

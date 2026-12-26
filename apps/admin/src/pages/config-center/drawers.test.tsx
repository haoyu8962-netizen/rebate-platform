// The way out of the two drawers: what was typed is not dropped without a question, and saving a
// batch with nothing changed says so instead of being blocked.
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDataProvider } from '../../providers/data/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { configCenterTexts as t } from '../../texts/config-center.ts';
import { BatchDrawer } from './BatchDrawer.tsx';
import { ItemDrawer } from './ItemDrawer.tsx';
import type { ConfigRow } from './model.ts';

// antd Drawer 在 jsdom 下注入样式后 getComputedStyle 变慢，单条可能超过默认 5 秒。
vi.setConfig({ testTimeout: 60_000 });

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

const ask = componentsTexts.discard;
const ROW: ConfigRow = {
  key: 'favorites.max_per_user',
  value: 200,
  value_type: 'number',
  options: null,
  permission: 'config.general',
  admin_editable: true,
  version: 3,
  updated_by: null,
  updated_at: null,
};

const noVersions: typeof globalThis.fetch = async () =>
  Response.json({ code: 0, msg: '', data: { items: [], total: 0 }, trace_id: 'test-trace' });
const provider = createDataProvider({
  baseUrl: 'https://admin.example.test',
  fetch: noVersions,
  getToken: () => 'test-admin-token',
  onError: () => {},
});

const press = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
const type = (name: RegExp, value: string) =>
  act(async () => {
    fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox', { name }), {
      target: { value },
    });
  });
const asked = () => screen.queryByText(ask.title) !== null;

/** As in the app shell: no space inserted between two-character button labels. */
const shell = (drawer: ReactElement) => (
  <ConfigProvider button={{ autoInsertSpace: false }}>{drawer}</ConfigProvider>
);

type Drawer = (notice: string | null, onClose: () => void) => ReactElement;
const batch =
  (onSave = vi.fn()): Drawer =>
  (notice, onClose) => (
    <BatchDrawer
      group="other"
      rows={[ROW]}
      busy={false}
      notice={notice}
      onClose={onClose}
      onSave={onSave}
    />
  );
const single: Drawer = (notice, onClose) => (
  <Refine dataProvider={provider} options={{ disableTelemetry: true }}>
    <ItemDrawer
      row={ROW}
      editable
      permitted
      busy={false}
      writing={false}
      unconfirmed={false}
      notice={notice}
      onClose={onClose}
      onOpenLogs={() => {}}
      onSave={() => {}}
      onRollback={() => {}}
    />
  </Refine>
);

it.each([
  ['single', single],
  ['batch', batch()],
] as const)(
  '[AC-ADMUI-FIX-system#3] %s drawer: 【取消】 and × ask once something is typed, not when it is taken back or was answered',
  async (_, drawer) => {
    const onClose = vi.fn<() => void>();
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(shell(drawer(null, onClose)));
    });
    const reason = new RegExp(t.drawer.reason);
    await type(reason, 'example');
    await press(t.drawer.cancel);
    expect(asked()).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    await press(ask.keep);
    await press('Close');
    expect(onClose).not.toHaveBeenCalled();
    await press(ask.ok);
    expect(onClose).toHaveBeenCalledTimes(1);

    await type(reason, '');
    await press(t.drawer.cancel);
    expect(onClose).toHaveBeenCalledTimes(2);

    // The answer to a write arrives: what was sent is not asked about, what is typed after it is.
    await type(reason, 'example');
    await act(async () => view.rerender(shell(drawer('refused', onClose))));
    await press(t.drawer.cancel);
    expect(onClose).toHaveBeenCalledTimes(3);
    await type(reason, 'another');
    await press(t.drawer.cancel);
    expect(onClose).toHaveBeenCalledTimes(3);
  },
);

it('[AC-ADMUI-FIX-system#4] saving a batch with nothing changed is allowed and says what is missing', async () => {
  const onSave = vi.fn();
  await act(async () => {
    render(shell(batch(onSave)(null, () => {})));
  });
  const save = screen.getByRole('button', { name: t.batchDrawer.save });
  expect(save.hasAttribute('disabled')).toBe(false);
  await type(new RegExp(t.drawer.reason), 'example');
  await press(t.batchDrawer.save);
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(t.validation.batchNone));
  expect(onSave).not.toHaveBeenCalled();
});

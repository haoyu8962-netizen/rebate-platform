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

const UNSET: ConfigRow = {
  ...ROW,
  key: 'clipboard.enabled.jd',
  value: null,
  value_type: 'boolean',
  version: 0,
};
const WRITTEN: ConfigRow = { ...UNSET, key: 'clipboard.enabled.pdd', value: false, version: 1 };
const BUSINESS: ConfigRow = { ...ROW, key: 'example.business', permission: 'config.business' };

const batchOf = (
  rows: readonly ConfigRow[],
  {
    notice = null,
    onClose = () => {},
    onSave = () => {},
  }: {
    readonly notice?: string | null;
    readonly onClose?: () => void;
    readonly onSave?: (...sent: unknown[]) => void;
  } = {},
) =>
  shell(
    <BatchDrawer
      group="other"
      rows={rows}
      busy={false}
      notice={notice}
      onClose={onClose}
      onSave={onSave}
    />,
  );
const open = (drawer: ReactElement) => act(async () => render(drawer));
const onThenOff = async () => {
  for (const checked of ['true', 'false']) {
    const toggle = screen.getByRole('switch', { name: /clipboard\.enabled\.jd/ });
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(toggle.getAttribute('aria-checked')).toBe(checked);
  }
};
const enter = (value: string) =>
  act(async () => {
    fireEvent.change(screen.getByRole('spinbutton', { name: /favorites\.max_per_user/ }), {
      target: { value },
    });
  });
const range = async (name: string) => {
  await act(async () => {
    fireEvent.mouseDown(screen.getByRole('combobox', { name: t.batchDrawer.scope }));
  });
  const option = [...document.querySelectorAll('.ant-select-item-option')].find((node) =>
    node.textContent.startsWith(name),
  );
  await act(async () => {
    fireEvent.click(option!);
  });
};
/** To the other range and back: the rows of the first one unmount and mount again. */
const awayAndBack = async () => {
  await range(t.batchDrawer.scopes['config.business']);
  expect(screen.queryByRole('spinbutton', { name: /favorites\.max_per_user/ })).toBeNull();
  await range(t.batchDrawer.scopes['config.general']);
  expect(screen.getByRole('spinbutton', { name: /favorites\.max_per_user/ })).toBeTruthy();
};
const counted = (n: number) => screen.queryByText(t.batchDrawer.changedCount(n)) !== null;

it('[AC-F1-02zzzj#u16] batch drawer: a never-written switch clicked on and off, no reason typed, is asked about on 【取消】', async () => {
  const onClose = vi.fn<() => void>();
  await open(batchOf([UNSET, ROW], { onClose }));
  await onThenOff();
  expect(counted(1)).toBe(true);
  await press(t.drawer.cancel);
  expect(asked()).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
});

it('[AC-F1-02zzzj#u17] batch drawer: what was changed before going to another range and back is still counted, marked and sent', async () => {
  const onSave = vi.fn();
  await open(batchOf([UNSET, ROW, BUSINESS], { onSave }));
  await onThenOff();
  await enter('300');
  await awayAndBack();
  expect(counted(2)).toBe(true);
  expect(screen.getAllByText(t.batchDrawer.changed)).toHaveLength(2);
  await type(new RegExp(t.drawer.reason), 'example');
  await press(t.batchDrawer.save);
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave).toHaveBeenCalledWith(
    'config.general',
    [
      { row: UNSET, value: false },
      { row: ROW, value: 300 },
    ],
    'example',
  );
});

it('[AC-F1-02zzzj#u18] batch drawer: after a re-read brought a value someone else wrote, only the item the operator changed is counted and sent', async () => {
  const onSave = vi.fn();
  const view = await open(batchOf([WRITTEN, ROW], { onSave }));
  await enter('300');
  await type(new RegExp(t.drawer.reason), 'example');
  const theirs: ConfigRow = { ...WRITTEN, value: true, version: 2 };
  await act(async () => view.rerender(batchOf([theirs, ROW], { onSave, notice: 'conflict' })));
  expect(counted(1)).toBe(true);
  expect(screen.getAllByText(t.batchDrawer.changed)).toHaveLength(1);
  await press(t.batchDrawer.save);
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave).toHaveBeenCalledWith('config.general', [{ row: ROW, value: 300 }], 'example');
});

it('[AC-F1-02zzzj#u19] batch drawer: going to another range and back changes nothing; saving says so and sends nothing', async () => {
  const onSave = vi.fn();
  await open(batchOf([UNSET, WRITTEN, ROW, BUSINESS], { onSave }));
  await awayAndBack();
  expect(counted(0)).toBe(true);
  await type(new RegExp(t.drawer.reason), 'example');
  await press(t.batchDrawer.save);
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(t.validation.batchNone));
  expect(onSave).not.toHaveBeenCalled();
});

const click = (key: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole('switch', { name: new RegExp(key.replaceAll('.', '\\.')) }));
  });
const TAOBAO: ConfigRow = { ...UNSET, key: 'clipboard.enabled.taobao', value: true, version: 1 };

it('[AC-F1-02zzzj#u20] batch drawer: an item set back to its value is not taken up again when a re-read brings what someone else wrote', async () => {
  const onSave = vi.fn();
  const view = await open(batchOf([TAOBAO, ROW], { onSave }));
  await click(TAOBAO.key);
  expect(counted(1)).toBe(true);
  await click(TAOBAO.key);
  expect(counted(0)).toBe(true);
  await enter('300');
  await type(new RegExp(t.drawer.reason), 'example');
  const theirs: ConfigRow = { ...TAOBAO, value: false, version: 2 };
  await act(async () => view.rerender(batchOf([theirs, ROW], { onSave, notice: 'conflict' })));
  expect(counted(1)).toBe(true);
  expect(screen.getAllByText(t.batchDrawer.changed)).toHaveLength(1);
  const row = screen.getByRole('switch', { name: /clipboard\.enabled\.taobao/ }).closest('tr')!;
  expect(within(row).queryByText(t.batchDrawer.changed)).toBeNull();
  await press(t.batchDrawer.save);
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave).toHaveBeenCalledWith('config.general', [{ row: ROW, value: 300 }], 'example');
});

it('[AC-F1-02zzzj#u21] batch drawer: an item left changed is still counted and sent with its own version after a re-read changed another', async () => {
  const onSave = vi.fn();
  const view = await open(batchOf([TAOBAO, ROW], { onSave }));
  await click(TAOBAO.key);
  await type(new RegExp(t.drawer.reason), 'example');
  const theirs: ConfigRow = { ...ROW, value: 250, version: 4 };
  await act(async () => view.rerender(batchOf([TAOBAO, theirs], { onSave, notice: 'conflict' })));
  expect(counted(1)).toBe(true);
  expect(screen.getAllByText(t.batchDrawer.changed)).toHaveLength(1);
  await press(t.batchDrawer.save);
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave).toHaveBeenCalledWith('config.general', [{ row: TAOBAO, value: false }], 'example');
});

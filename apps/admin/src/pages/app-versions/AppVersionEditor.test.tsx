// Results of a save (F1-10h): a refusal shows the server's reason; an unknown result is never called
// a failure nor sent again, and reading the row tells whether it was saved.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Refine } from '@refinedev/core';
import { afterEach, expect, it, vi } from 'vitest';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { createDataProvider } from '../../providers/data/index.ts';
import { appVersionsTexts as t } from '../../texts/app-versions.ts';
import { AppVersionEditor } from './AppVersionEditor.tsx';
import type { AppVersionRow } from './model.ts';

vi.setConfig({ testTimeout: 60_000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ROW: AppVersionRow = {
  platform: 'ios',
  channel: 'appstore',
  latest_version: '4.12.3',
  min_supported_version: null,
  recommended_version: null,
  update_title: '',
  update_notes: '',
  store_url: 'https://example.test/app',
  default_store: 'demo_store',
  store_listings: [{ store: 'demo_store', listed_version: '4.12.3' }],
  row_version: 3,
  updated_at: '2026-10-22T03:45:09Z',
};

interface State {
  row: AppVersionRow;
  writes: number;
  /** While set, reads wait for it. */
  hold: Promise<void> | undefined;
}

/** The editor over a server that answers reads with `state.row` and writes with `put`. */
async function mount(put: () => Response): Promise<State> {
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
  const state: State = { row: ROW, writes: 0, hold: undefined };
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    if (init?.method?.toUpperCase() !== 'PUT') {
      await state.hold;
      return Response.json({ code: 0, msg: '', data: state.row, trace_id: 't' });
    }
    state.writes += 1;
    return put();
  };
  render(
    <Refine
      dataProvider={createDataProvider({
        baseUrl: 'https://admin.example.test',
        fetch,
        getToken: () => 'admin-token',
        onError: () => {},
      })}
      options={{ disableTelemetry: true }}
    >
      <AppVersionEditor access={{} as AccessControl} platform="ios" channel="appstore" />
    </Refine>,
  );
  await waitFor(() => expect(title()).toBeTruthy());
  await act(async () => {
    fireEvent.change(title(), { target: { value: '新标题' } });
  });
  await press(t.editor.save);
  return state;
}

const title = () => screen.getByLabelText<HTMLInputElement>(t.editor.updateTitle);
async function press(name: string): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

it('[AC-F1-10h-UNIT#4] 服务端拒绝时显示它给的原因，填写的内容保留', async () => {
  await mount(() =>
    Response.json({ code: 20100, msg: '本版本已下架', data: null, trace_id: 't' }, { status: 400 }),
  );
  expect(await screen.findByText(t.errors.refused('本版本已下架'))).toBeTruthy();
  expect(title().value).toBe('新标题');
  expect(screen.queryByRole('button', { name: t.errors.reload })).toBeNull();
});

it('[AC-F1-10h-UNIT#5] 断线后说明可能已保存，不自动重发；读取最新内容前后填写的内容不丢', async () => {
  const state = await mount(() => {
    throw new TypeError('connection reset');
  });
  expect(await screen.findByText(t.errors.unknown)).toBeTruthy();
  expect(state.writes).toBe(1);
  await press(t.errors.reload);
  expect(await screen.findByText(t.errors.unchanged)).toBeTruthy();
  expect(title().value).toBe('新标题');
  state.row = { ...ROW, update_title: '服务端的标题', row_version: 4 };
  await press(t.errors.reload);
  expect(await screen.findByText(t.errors.reloaded)).toBeTruthy();
  expect(title().value).toBe('服务端的标题');
  expect(state.writes).toBe(1);
});

/** Makes the next reads wait; the function returned answers them. */
function holdReads(state: State): () => Promise<void> {
  let release = (): void => {};
  state.hold = new Promise((resolve) => {
    release = resolve;
  });
  return async () => {
    state.hold = undefined;
    await act(async () => release());
  };
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const inputs = () => [title(), screen.getByLabelText<HTMLInputElement>(t.editor.latest)];

it('[AC-ADMUI-FIX-content#4] 读取最新内容期间表单与保存锁定，答复不会盖掉读取时填写的内容；没有变化时解锁并保留填写', async () => {
  const state = await mount(() => {
    throw new TypeError('connection reset');
  });
  await screen.findByText(t.errors.unknown);
  const answer = holdReads(state);
  await press(t.errors.reload);
  expect(inputs().map((input) => input.disabled)).toEqual([true, true]);
  expect(button(t.editor.addStore).disabled).toBe(true);
  expect(button(t.editor.save).disabled).toBe(true);
  await answer();
  expect(await screen.findByText(t.errors.unchanged)).toBeTruthy();
  expect(inputs().map((input) => input.disabled)).toEqual([false, false]);
  expect(button(t.editor.save).disabled).toBe(false);
  expect(title().value).toBe('新标题');
  expect(state.writes).toBe(1);
});

it('[AC-ADMUI-FIX-content#5] 20902 后重新读取期间表单锁定，读到后解锁并显示最新内容', async () => {
  let answer = async (): Promise<void> => {};
  const holder: { state?: State } = {};
  const refused = () => {
    answer = holdReads(holder.state!);
    return Response.json({ code: 20902, msg: '', data: null, trace_id: 't' }, { status: 409 });
  };
  let first = true;
  holder.state = await mount(() => {
    if (!first) return refused();
    first = false;
    return Response.json(
      { code: 20100, msg: '稍后再试', data: null, trace_id: 't' },
      { status: 400 },
    );
  });
  await screen.findByText(t.errors.refused('稍后再试'));
  holder.state.row = { ...ROW, update_title: '他人的标题', row_version: 4 };
  await press(t.editor.save);
  expect(await screen.findByText(t.errors.conflict)).toBeTruthy();
  expect(inputs().map((input) => input.disabled)).toEqual([true, true]);
  await answer();
  await waitFor(() => expect(title().value).toBe('他人的标题'));
  expect(inputs().map((input) => input.disabled)).toEqual([false, false]);
});

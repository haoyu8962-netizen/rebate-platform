// @vitest-environment jsdom
// The manual sync dialog, the status bar and the records with a stub server. The file runs in New
// York, where 2027-03-14 02:00–03:00 does not exist: what is typed is Beijing wall-clock time.
import { Refine } from '@refinedev/core';
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createDataProvider } from '../../providers/data/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { ordersTexts } from '../../texts/orders.ts';
import { platformLabel, type SyncItem } from './model.ts';
import { SyncDialog } from './SyncDialog.tsx';
import { SyncRecords } from './SyncRecords.tsx';
import { SyncStatusBar } from './SyncStatusBar.tsx';

configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 30_000 });

const t = ordersTexts.sync;
const NUMBERS = ['260101000000000001', '260101000000000002', '260101000000000003'];

const RECORD: SyncItem = {
  sync_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6a01',
  platform: 'pdd',
  mode: 'order_nos',
  from: null,
  to: null,
  status_filter: null,
  order_nos: NUMBERS,
  status: 'failed',
  fetched_count: 3,
  stored_count: 0,
  requested_by_name: null,
  created_at: '2027-03-14T17:00:00+08:00',
  finished_at: null,
} as SyncItem;

let sent: unknown[] = [];

const answer = (data: unknown): Response =>
  new Response(JSON.stringify({ code: 0, msg: 'ok', data, trace_id: 'trace' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

const server: typeof globalThis.fetch = (input, init) =>
  Promise.resolve(reply(String(input), init));

function reply(url: string, init: RequestInit | undefined): Response {
  if (init?.method === 'POST') {
    sent.push(JSON.parse(String(init.body)));
    return answer({ ...RECORD, status: 'queued', reused: false });
  }
  if (new URL(url).pathname.endsWith('/limits'))
    return answer({
      items: [{ platform: 'pdd', earliest_from: '2027-03-01T00:00:00+08:00', max_order_nos: 50 }],
    });
  return answer({ items: [RECORD], total: 1, page: 1, page_size: 1 });
}

function mount(element: ReactElement): void {
  render(
    <Refine
      dataProvider={createDataProvider({
        baseUrl: 'https://admin.example.test',
        fetch: server,
        getToken: () => 'admin-token',
        onError: () => {},
      })}
      options={{ disableTelemetry: true }}
    >
      {element}
    </Refine>,
  );
}

beforeAll(() => {
  vi.stubEnv('TZ', 'America/New_York');
});
afterAll(() => {
  vi.unstubAllEnvs();
});
beforeEach(() => {
  sent = [];
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('手动同步：夏令时跳过的钟点原样按北京时间提交，不点【确定】也算数', async () => {
  const done = vi.fn();
  mount(<SyncDialog onClose={() => {}} onDone={done} />);
  const start = await screen.findByRole('textbox', { name: t.start });
  fireEvent.mouseDown(start);
  fireEvent.change(start, { target: { value: '2027-03-14 02:30' } });
  fireEvent.blur(start);
  const end = screen.getByRole('textbox', { name: t.end });
  fireEvent.mouseDown(end);
  fireEvent.change(end, { target: { value: '2027-03-14 03:30' } });
  fireEvent.blur(end);
  fireEvent.click(screen.getByRole('button', { name: t.submit }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual({
    platform: 'pdd',
    from: '2027-03-14T02:30:00+08:00',
    to: '2027-03-14T03:30:00+08:00',
  });
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
});

it('最近一次同步失败时给出提示和两个去处，不自动发请求', async () => {
  const records = vi.fn();
  const resync = vi.fn();
  mount(<SyncStatusBar onRecords={records} onResync={resync} />);
  await screen.findByText(t.bar.lastFailed(platformLabel('pdd')));
  fireEvent.click(screen.getByRole('button', { name: t.bar.viewRecords }));
  fireEvent.click(screen.getByRole('button', { name: t.bar.resync }));
  expect(records).toHaveBeenCalledOnce();
  expect(resync).toHaveBeenCalledOnce();
  expect(sent).toEqual([]);
});

it('同步记录只显示第一个订单号，点「等 N 个」看到全部', async () => {
  mount(<SyncRecords onClose={() => {}} />);
  const more = await screen.findByRole('button', { name: t.moreOrderNos(NUMBERS.length) });
  expect(screen.queryByText(NUMBERS[2]!)).toBeNull();
  fireEvent.click(more);
  await screen.findByText(NUMBERS[2]!);
});

it('[AC-ADMUI-FIX-users-orders#6] 手动同步：没填内容【取消】直接关闭，填了时间先问，放弃才关', async () => {
  const close = vi.fn();
  mount(<SyncDialog onClose={close} onDone={() => {}} />);
  const start = await screen.findByRole('textbox', { name: t.start });
  fireEvent.click(screen.getByRole('button', { name: t.cancel }));
  expect(close).toHaveBeenCalledOnce();

  fireEvent.mouseDown(start);
  fireEvent.change(start, { target: { value: '2027-03-14 02:30' } });
  fireEvent.blur(start);
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', code: 'Escape', keyCode: 27 });
  fireEvent.click(screen.getByRole('button', { name: t.cancel }));
  expect(await screen.findByText(componentsTexts.discard.title)).toBeTruthy();
  expect(close).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: /^放\s*弃$/ }));
  expect(close).toHaveBeenCalledTimes(2);
  expect(sent).toEqual([]);
});

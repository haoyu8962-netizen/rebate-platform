// @vitest-environment jsdom
// Rights and punishment imports with a stub server: what is sent, what is stopped before sending,
// and what happens without a definite answer.
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDataProvider } from '../../../providers/data/index.ts';
import { ordersTexts } from '../../../texts/orders.ts';
import { platformLabel } from '../model.ts';
import { OrdersPage } from '../OrdersPage.tsx';
import {
  EMPTY_FORM,
  FILE_MAX_BYTES,
  RIGHTS_IMPORTS_ADDRESS,
  bodyOf,
  checkForm,
  failureName,
  failuresCsv,
  fileError,
  kindName,
  kindsFor,
  type ImportForm,
} from './model.ts';

vi.setConfig({ testTimeout: 60_000 });

const t = ordersTexts.rightsImports;
const ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6c01';
const ACCOUNT = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6d02';
const TASK = {
  import_id: ID,
  kind: 'punish',
  platform: 'taobao',
  status: 'done',
  total_rows: 5,
  succeeded_rows: 2,
  failed_rows: 1,
  skipped_rows: 1,
  duplicate_rows: 1,
  created_by: ACCOUNT,
  reason_sub: null,
  created_by_name: 'ops',
  created_at: '2026-12-01T02:00:00Z',
  finished_at: '2026-12-01T02:01:00Z',
};
const xlsx = (name = 'punish.xlsx') => new File(['PK'], name);
const can = (...points: string[]) => ({ can: (point: string) => points.includes(point) });

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}
let calls: Call[] = [];
let onCreate: () => Response | Promise<Response>;
let detail: Record<string, unknown>;
const answer = (data: unknown, code = 0, status = 200): Response =>
  Response.json({ code, msg: '', data, trace_id: 't' }, { status });

const server: typeof globalThis.fetch = async (input, init) => {
  const path = new URL(String(input)).pathname;
  calls.push({ method: init?.method ?? 'GET', path, body: init?.body });
  if (init?.method === 'POST') return onCreate();
  if (path.endsWith(ID)) return answer({ ...TASK, ...detail });
  if (!path.endsWith('/rights-imports'))
    return answer({ items: [], page: 1, page_size: 20, total: 0 });
  return answer({ items: [TASK], page: 1, page_size: 20, total: 1 });
};
const posts = () => calls.filter((call) => call.method === 'POST');
const lists = () =>
  calls.filter((call) => call.method === 'GET' && call.path.endsWith('/rights-imports'));

beforeEach(() => {
  calls = [];
  detail = { failures: [{ row_no: 7, reason: 'order_not_found' }] };
  onCreate = () => answer({ import_id: ID, status: 'queued' });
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

function mount(points: readonly string[], address = RIGHTS_IMPORTS_ADDRESS) {
  render(
    <MemoryRouter initialEntries={[address]}>
      <ConfigProvider button={{ autoInsertSpace: false }}>
        <Refine
          dataProvider={createDataProvider({
            baseUrl: 'https://admin.example.test',
            fetch: server,
            getToken: () => 'admin-token',
            onError: () => {},
          })}
          options={{ disableTelemetry: true }}
        >
          <OrdersPage access={{ ...can(...points) } as never} />
        </Refine>
      </ConfigProvider>
    </MemoryRouter>,
  );
}
const press = (name: string, scope: HTMLElement = document.body) =>
  act(async () => {
    fireEvent.click(within(scope).getByRole('button', { name }));
  });
const choosePlatform = async () => {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: t.form.platform }));
  const option = await screen.findByTitle(platformLabel('taobao'));
  await act(async () => {
    fireEvent.click(option);
  });
};
const chooseFile = (file: File) =>
  act(async () => {
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
  });

/** Fills in a punishment import and goes on to the confirmation. */
async function toConfirmation(): Promise<HTMLElement> {
  await screen.findByText(kindName('punish'));
  await press(t.create);
  await act(async () => {
    fireEvent.click(screen.getByRole('radio', { name: kindName('punish') }));
  });
  await choosePlatform();
  await chooseFile(xlsx());
  await waitFor(() => expect(screen.getByText(/punish\.xlsx/)).toBeTruthy());
  await press(t.form.next);
  await screen.findByText(t.confirm.punishImpact);
  return screen.getByRole('dialog');
}

it('[F1-10m-OPS-UNIT#1] 请求体只带该类型的字段：违规单带时间与原因细分，渠道单只带联盟账号', () => {
  const file = xlsx();
  const filled: ImportForm = {
    ...EMPTY_FORM,
    platform: 'taobao',
    basis: 'received',
    from: '2026-12-01 00:00',
    to: '2026-12-02 00:00',
    reasonSub: 'none',
    account: ACCOUNT,
    file,
  };
  const parts = (form: ImportForm) =>
    [...bodyOf(form).entries()].map(([name, value]) => [
      name,
      typeof value === 'string' ? value : value.name,
    ]);
  const window = [
    ['time_basis', 'received'],
    ['from', '2026-12-01T00:00:00+08:00'],
    ['to', '2026-12-02T00:00:00+08:00'],
  ];
  const head = (kind: string) => [
    ['kind', kind],
    ['platform', 'taobao'],
  ];
  const tail = ['file', 'punish.xlsx'];
  expect(parts({ ...filled, kind: 'punish' })).toEqual([
    ...head('punish'),
    ...window,
    ['reason_sub', 'none'],
    tail,
  ]);
  expect(parts({ ...filled, kind: 'rights' })).toEqual([...head('rights'), ...window, tail]);
  expect(parts({ ...filled, kind: 'channel' })).toEqual([
    ...head('channel'),
    ['union_account_id', ACCOUNT],
    tail,
  ]);
  expect(parts({ ...filled, kind: 'punish', basis: undefined, reasonSub: undefined })).toEqual([
    ...head('punish'),
    tail,
  ]);
});

it('[F1-10m-OPS-UNIT#2] 上传前拦下格式、空文件与超限文件，时间倒置与缺项指到对应字段', () => {
  expect(fileError({ name: 'a.XLSX', size: FILE_MAX_BYTES })).toBeUndefined();
  expect(fileError({ name: 'a.xls', size: 10 })).toBe(t.errors.fileType);
  expect(fileError({ name: 'a.xlsx', size: 0 })).toBe(t.errors.fileEmpty);
  expect(fileError({ name: 'a.xlsx', size: FILE_MAX_BYTES + 1 })).toBe(t.errors.fileSize);
  expect(checkForm(EMPTY_FORM)).toEqual({
    platform: t.errors.platform,
    file: t.errors.fileMissing,
  });
  expect(
    checkForm({
      ...EMPTY_FORM,
      platform: 'jd',
      basis: 'paid',
      from: '2026-12-02 00:00',
      to: '2026-12-01 00:00',
      file: xlsx(),
    }),
  ).toEqual({ to: t.errors.timeOrder });
});

it('[F1-10m-OPS-UNIT#3] 入口按权限显示：没有导入权限看不到按钮也不发请求；渠道单另要黑名单权限', async () => {
  mount(['order.view'], '/orders');
  await screen.findByRole('button', { name: ordersTexts.sync.manualEntry });
  expect(screen.queryByRole('button', { name: t.entry })).toBeNull();
  cleanup();
  mount(['order.view', 'order.claim'], '/orders');
  await press(t.entry);
  expect(await screen.findByRole('heading', { name: t.title })).toBeTruthy();
  cleanup();
  calls = [];
  mount(['order.view']);
  expect(screen.getByText(t.forbidden)).toBeTruthy();
  expect(calls).toEqual([]);
  expect(kindsFor(can('order.claim'))).toEqual(['rights', 'punish']);
  expect(kindsFor(can('order.claim', 'risk.blocklist'))).toContain('channel');
});

it('[F1-10m-OPS-UNIT#4] 确认框写明文件、类型、平台与影响，确认后只提交一次并刷新列表', async () => {
  mount(['order.view', 'order.claim']);
  const dialog = await toConfirmation();
  const shown = within(dialog);
  expect(shown.getByText(/^punish\.xlsx/)).toBeTruthy();
  expect(shown.getByText(kindName('punish'))).toBeTruthy();
  expect(shown.getByText(platformLabel('taobao'))).toBeTruthy();
  expect(shown.getByText(t.confirm.warning)).toBeTruthy();
  expect(posts()).toHaveLength(0);
  const read = lists().length;
  await press(t.confirm.submit, dialog);
  await waitFor(() => expect(lists().length).toBe(read + 1));
  expect(posts()).toHaveLength(1);
  expect((posts()[0]!.body as FormData).get('kind')).toBe('punish');
  await screen.findByText(t.submitted);
});

it('[F1-10m-OPS-UNIT#5] 结果未知：不再提供提交按钮、不自动重发，重读列表并提示先核对', async () => {
  onCreate = () => {
    throw new TypeError('connection reset');
  };
  mount(['order.view', 'order.claim']);
  const dialog = await toConfirmation();
  const read = lists().length;
  await press(t.confirm.submit, dialog);
  await within(dialog).findByText(t.confirm.unknown);
  expect(within(dialog).queryByRole('button', { name: t.confirm.submit })).toBeNull();
  await waitFor(() => expect(lists().length).toBe(read + 1));
  expect(posts()).toHaveLength(1);
  await press(t.confirm.close, dialog);
  expect(screen.getByText(t.unknownListed)).toBeTruthy();
});

it('[F1-10m-OPS-UNIT#6] 服务端拒绝文件：回到表单、原因写在文件下、已填内容保留', async () => {
  onCreate = () => answer({ fields: ['file'] }, 20001);
  mount(['order.view', 'order.claim']);
  const dialog = await toConfirmation();
  await press(t.confirm.submit, dialog);
  expect(await screen.findByText(t.errors.server['file']!)).toBeTruthy();
  expect(screen.getByText(/punish\.xlsx/)).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>('radio', { name: kindName('punish') }).checked).toBe(
    true,
  );
});

it('[F1-10m-OPS-UNIT#7] 导入结果逐行显示文件行号与失败原因', async () => {
  mount(['order.view', 'order.claim']);
  const view = await screen.findByRole('button', { name: /^查看 / });
  await act(async () => {
    fireEvent.click(view);
  });
  const row = (await screen.findByText(failureName('order_not_found'))).closest('tr')!;
  expect(within(row).getByText('7')).toBeTruthy();
});

it('[F1-10m-REVIEW-UNIT#12] 下载失败的行：全部失败行都在文件里，带表头，Excel 能按 UTF-8 读', async () => {
  const many = Array.from({ length: 21 }, (_, index) => ({
    row_no: index + 2,
    reason: 'order_not_found' as const,
  }));
  const csv = failuresCsv(many);
  expect(csv.startsWith('\uFEFF')).toBe(true);
  const lines = csv.slice(1).trimEnd().split('\r\n');
  expect(lines).toHaveLength(22);
  expect(lines[0]).toBe(`"${t.detail.rowNo}","${t.detail.reason}"`);
  expect(lines[21]).toBe(`"22","${failureName('order_not_found')}"`);
});

it('[F1-10m-REVIEW-UNIT#13] 选过原因细分后换类型再换回违规单：不留先前的手选原因', async () => {
  mount(['order.view', 'order.claim']);
  await screen.findByText(kindName('punish'));
  await press(t.create);
  const kind = (value: 'rights' | 'punish') =>
    act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: kindName(value) }));
    });
  await kind('punish');
  fireEvent.mouseDown(screen.getByRole('combobox', { name: t.form.reasonSub }));
  const option = await screen.findByTitle(t.form.reasonSubNone);
  await act(async () => {
    fireEvent.click(option);
  });
  await kind('rights');
  await kind('punish');
  await choosePlatform();
  await chooseFile(xlsx());
  await press(t.form.next);
  await press(t.confirm.submit);
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect((posts()[0]!.body as FormData).has('reason_sub')).toBe(false);
});

it('[F1-10m-REVIEW-UNIT#14] 整批导入失败且没有逐行结果：不写「没有失败的行」', async () => {
  detail = { status: 'failed', failures: [] };
  mount(['order.view', 'order.claim']);
  const view = await screen.findByRole('button', { name: /^查看 / });
  await act(async () => {
    fireEvent.click(view);
  });
  expect(await screen.findByText(t.detail.stopped)).toBeTruthy();
  expect(screen.queryByText(t.detail.noFailures)).toBeNull();
});

it('[F1-10m-REVIEW-UNIT#15] 没有订单查看权限：导入页不给返回订单查询的按钮', async () => {
  mount(['order.claim']);
  await screen.findByText(kindName('punish'));
  expect(screen.queryByRole('button', { name: t.back })).toBeNull();
});

// The forms on the page (JSON text in, JSON text out, first save of a page) and the image field.
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDataProvider } from '../../../providers/data/index.ts';
import { componentsTexts } from '../../../texts/components.ts';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { HomeConfigPage } from '../HomeConfigPage.tsx';
import type { Json } from './convert.ts';
import { RangeFields } from './Field.tsx';
import { imageError } from './image.ts';
import { ImageField } from './ImageField.tsx';

vi.setConfig({ testTimeout: 60_000 });

const t = homeConfigTexts.slots;
const SECTIONS = [
  {
    id: 'grid',
    type: 'icon_grid',
    version: 1,
    kept: { by: 'hand' },
    props: { columns: 5 },
    data_source: {
      kind: 'static',
      items: [
        { icon: 'builtin:a', title: '一', action: { route: 'Rules' } },
        { icon: 'builtin:b', title: '二', action: { route: 'Rules' } },
      ],
    },
  },
  { id: 'later', type: 'topic' },
];
const DETAIL = {
  page_key: 'home',
  current_version: 1,
  gray_version: null,
  gray_percent: 0,
  revision: 3,
  latest_version: 1,
  updated_by: 'ops',
  updated_at: '2026-12-01T02:00:00Z',
  scheduled: null,
};
const VERSION = {
  page_key: 'home',
  version: 1,
  status: 'published',
  render_count: 0,
  error_count: 0,
  publisher: null,
  publish_at: null,
  created_by: 'ops',
  created_at: '2026-12-01T02:00:00Z',
};

/** The saved pages by key, in list order; any other page answers 30701. */
let saved: Readonly<Record<string, readonly unknown[]>>;
/** Every read fails while set. */
let down = false;
let writes: { readonly path: string; readonly body: unknown }[] = [];
let onWrite: () => Response | Promise<Response>;
const answer = (data: unknown, code = 0, status = 200): Response =>
  Response.json({ code, msg: '', data, trace_id: 't' }, { status });
const server: typeof globalThis.fetch = async (input, init) => {
  const { pathname } = new URL(String(input));
  if ((init?.method ?? 'GET') !== 'GET') {
    writes.push({ path: pathname, body: init?.body });
    return onWrite();
  }
  if (down) return answer(null, 50000, 500);
  const pages = Object.keys(saved).map((page_key) => ({ ...DETAIL, page_key }));
  if (pathname === '/admin/v1/pages')
    return answer({ items: pages, page: 1, page_size: 200, total: pages.length });
  for (const page of pages) {
    const path = `/admin/v1/pages/${page.page_key}`;
    if (pathname === path) return answer(page);
    if (pathname === `${path}/versions/1`)
      return answer({ ...VERSION, page_key: page.page_key, sections: saved[page.page_key] });
  }
  return answer(null, 30701, 404);
};

beforeEach(() => {
  saved = { home: SECTIONS };
  down = false;
  writes = [];
  onWrite = () => answer({});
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

function mount(element: ReactElement) {
  return render(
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
        <MemoryRouter>{element}</MemoryRouter>
      </Refine>
    </ConfigProvider>,
  );
}
const press = (element: HTMLElement) =>
  act(async () => {
    fireEvent.click(element);
  });
const type = (element: HTMLElement, value: string) =>
  act(async () => {
    fireEvent.change(element, { target: { value } });
  });
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const editor = () => screen.getByLabelText<HTMLTextAreaElement>(homeConfigTexts.editor.label);
const sections = () => JSON.parse(editor().value) as typeof SECTIONS;
const GRID = 'icon_grid grid';

async function openPage(shown: readonly unknown[] = SECTIONS): Promise<void> {
  mount(<HomeConfigPage access={{ can: () => true } as never} />);
  await waitFor(() => expect(sections()).toEqual(shown));
}
async function choosePage(name: RegExp): Promise<void> {
  await act(async () => {
    fireEvent.mouseDown(screen.getByRole('combobox', { name: /页面/ }));
  });
  await press(await screen.findByRole('option', { name }));
}

it('[AC-F1-16a#7] 编辑一条再填入：只改这一条的名称，其余内容不变；认不出的区块不能编辑', async () => {
  await openPage();
  expect(button(t.rowAction(t.edit, 'topic later')).disabled).toBe(true);
  await press(button(t.rowAction(t.edit, GRID)));
  const drawer = await screen.findByRole('dialog');
  expect(within(drawer).getByText('builtin:a')).toBeTruthy();
  const [title] = within(drawer).getAllByLabelText(t.fields.title);
  await type(title!, '');
  await press(button(t.fill));
  expect(within(drawer).getByText(t.errors.title)).toBeTruthy();
  await type(title!, '新名');
  await press(button(t.fill));
  const wanted = structuredClone(SECTIONS);
  wanted[0]!.data_source!.items[0]!.title = '新名';
  expect(sections()).toEqual(wanted);
  expect(writes).toEqual([]);
});

it('[AC-F1-16a#8] 条目排序、新增、删除，区块排序、删除都写回 JSON 文本', async () => {
  await openPage();
  await press(button(t.rowAction(t.edit, GRID)));
  const second = t.itemAt(2);
  await press(button(t.rowAction(t.up, second)));
  await press(button(t.addItem));
  await press(button(t.rowAction(t.remove, t.itemAt(3))));
  await press(button(t.fill));
  expect(sections()[0]!.data_source!.items.map((item) => item.title)).toEqual(['二', '一']);
  await press(button(t.rowAction(t.down, GRID)));
  expect(sections().map((section) => section.id)).toEqual(['later', 'grid']);
  await press(button(t.rowAction(t.remove, 'topic later')));
  await press(await screen.findByRole('button', { name: t.remove }));
  expect(sections().map((section) => section.id)).toEqual(['grid']);
});

it('[AC-F1-16a#9] JSON 写错时表单入口不可用，改对后恢复', async () => {
  await openPage();
  await type(editor(), '[{');
  expect(button(t.add).disabled).toBe(true);
  expect(button(t.rowAction(t.edit, GRID)).disabled).toBe(true);
  expect(button(t.rowAction(t.remove, GRID)).disabled).toBe(true);
  await type(editor(), JSON.stringify(SECTIONS));
  expect(button(t.add).disabled).toBe(false);
  expect(button(t.rowAction(t.edit, GRID)).disabled).toBe(false);
});

it('[AC-F1-16a#10] 保存被拒绝：列出原始路径和中文位置，打开抽屉标到对应的一条', async () => {
  await openPage();
  await press(button(t.rowAction(t.down, GRID)));
  const path = 'sections.1.data_source.items.1.title';
  onWrite = () => answer({ fields: [path] }, 20001);
  await press(button(homeConfigTexts.actions.save));
  const row = (await screen.findByText(new RegExp(path))).textContent;
  expect(row).toBe(`${path}（第 2 个区块 首页金刚区 · 第 2 条 · 名称）`);
  await press(button(t.rowAction(t.edit, GRID)));
  const drawer = await screen.findByRole('dialog');
  expect(within(drawer).getAllByText(t.errors.refused)).toHaveLength(1);
  const [first, second] = within(drawer).getAllByLabelText(t.fields.title);
  expect(first!.getAttribute('aria-invalid')).toBeNull();
  expect(second!.getAttribute('aria-invalid')).toBe('true');
});

it('[AC-F1-16a#11] 「我的」还没保存过也能选；首次保存带修订号 0', async () => {
  await openPage();
  await choosePage(/（me）/);
  await waitFor(() => expect(editor().value).toBe('[]'));
  const section = { id: 'more_services', type: 'icon_grid' };
  await type(editor(), JSON.stringify([section]));
  await press(button(homeConfigTexts.actions.save));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.path).toContain('/admin/v1/pages/me');
  expect(JSON.parse(String(writes[0]!.body))).toEqual({
    sections: [section],
    expected_revision: 0,
  });
});

const png = (name: string) =>
  new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], name);
const choose = (file: File) =>
  act(async () => {
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
  });

it('[AC-F1-16a#12] 图片：先选的那张后到，结果丢掉；上传中会告诉外层', async () => {
  const onChange = vi.fn();
  const onBusyChange = vi.fn();
  const waiting: ((response: Response) => void)[] = [];
  onWrite = () => new Promise((resolve) => waiting.push(resolve));
  mount(<ImageField purpose="page_image" onChange={onChange} onBusyChange={onBusyChange} />);
  await choose(png('old.png'));
  await waitFor(() => expect(waiting).toHaveLength(1));
  await choose(png('new.png'));
  await waitFor(() => expect(waiting).toHaveLength(2));
  expect(writes[0]!.path).toBe('/admin/v1/image-assets/page_image');
  expect([...(writes[0]!.body as FormData).keys()]).toEqual(['file']);
  await act(async () => waiting[1]!(answer({ url: 'new', sha256: 'n', bytes: 8 })));
  await act(async () => waiting[0]!(answer({ url: 'old', sha256: 'o', bytes: 8 })));
  await waitFor(() => expect(onBusyChange).toHaveBeenLastCalledWith(false));
  expect(onChange.mock.calls).toEqual([[{ url: 'new', sha256: 'n', bytes: 8 }]]);
  expect(onBusyChange.mock.calls).toEqual([[true], [false]]);
});

it('[AC-F1-16a#13] 图片：不合格的文件不发送，上传失败说明原因并保留原图', async () => {
  const onChange = vi.fn();
  const errors = homeConfigTexts.image.errors;
  mount(<ImageField purpose="page_icon" value={{ url: 'kept' }} onChange={onChange} />);
  await choose(png('small.png'));
  expect(await screen.findByText(errors.page_icon.dimensions)).toBeTruthy();
  await choose(new File(['GIF89a'], 'a.png'));
  expect(await screen.findByText(errors.page_icon.format)).toBeTruthy();
  expect(writes).toEqual([]);
  onWrite = () => answer({ fields: ['file'], reason: 'svg_unconvertible' }, 20001);
  await choose(new File(['<svg viewBox="0 0 1 1"/>'], 'a.svg'));
  expect(await screen.findByText(errors.page_icon.svg_unconvertible)).toBeTruthy();
  expect(onChange).not.toHaveBeenCalled();
  expect(document.querySelector('img')!.getAttribute('src')).toBe('kept');
});

it('[AC-F1-16a#14] 只保存过「我的」时，「首页」仍能选；首次保存带修订号 0', async () => {
  const kept = [{ id: 'more_services', type: 'icon_grid' }];
  saved = { me: kept };
  await openPage(kept);
  await choosePage(/（home）/);
  await waitFor(() => expect(editor().value).toBe('[]'));
  await press(button(homeConfigTexts.actions.save));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.path).toContain('/admin/v1/pages/home');
  expect(JSON.parse(String(writes[0]!.body))).toEqual({ sections: [], expected_revision: 0 });
});

it('[AC-F1-16a#15] 切到没保存过的「我的」时读取失败，重试后仍是「我的」', async () => {
  await openPage();
  down = true;
  await choosePage(/（me）/);
  const retry = await screen.findByRole('button', { name: componentsTexts.listState.retry });
  down = false;
  await press(retry);
  await waitFor(() => expect(editor().value).toBe('[]'));
  await press(button(homeConfigTexts.actions.save));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.path).toContain('/admin/v1/pages/me');
});

it('[AC-F1-16a#16] 「更多服务」删光后填入，整个区块从 JSON 里去掉', async () => {
  const item = { icon: 'builtin:a', title: '一', action: { route: 'Rules' } };
  const grid = {
    id: 'more_services',
    type: 'icon_grid',
    data_source: { kind: 'static', items: [item] },
  };
  saved = { me: [grid] };
  await openPage([grid]);
  await press(button(t.rowAction(t.edit, 'icon_grid more_services')));
  await press(button(t.rowAction(t.remove, t.itemAt(1))));
  await press(button(t.fill));
  expect(sections()).toEqual([]);
});

it('[AC-F1-16a#17] 起止时间写成带 +08:00 的时刻', async () => {
  const onChange = vi.fn<(change: (value: Json) => Json) => void>();
  mount(<RangeFields value={{ id: 'x' }} errors={{}} onChange={onChange} />);
  await type(screen.getByLabelText(t.itemRanges.start_at), '2026-12-20 09:30');
  expect(onChange).toHaveBeenCalled();
  expect(onChange.mock.lastCall![0]({ id: 'x' })).toEqual({
    id: 'x',
    start_at: '2026-12-20T09:30:00+08:00',
  });
});

it('[AC-F1-16a#18] 大图只收 PNG 和 JPEG，不超过 1,000,000 字节', async () => {
  const errors = homeConfigTexts.image.errors.page_image;
  const jpeg = (size: number) => {
    const bytes = new Uint8Array(size);
    bytes.set([0xff, 0xd8, 0xff]);
    return new File([bytes], 'a.jpg');
  };
  expect(await imageError('page_image', png('a.png'))).toBeUndefined();
  expect(await imageError('page_image', jpeg(1_000_000))).toBeUndefined();
  expect(await imageError('page_image', jpeg(1_000_001))).toBe(errors.too_large);
  expect(await imageError('page_image', new File(['GIF89a'], 'a.png'))).toBe(errors.format);
});

it('[AC-F1-16a#19] 抽屉里有没填入的修改时，刷新或关标签页由浏览器先确认', async () => {
  await openPage();
  const leaving = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  await press(button(t.rowAction(t.edit, GRID)));
  expect(leaving()).toBe(false);
  await type(screen.getAllByLabelText(t.fields.title)[0]!, '新名');
  expect(leaving()).toBe(true);
});

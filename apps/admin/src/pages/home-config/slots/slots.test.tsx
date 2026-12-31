// The forms on the page (JSON text in, JSON text out, first save of a page) and the image field.
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import homeFull from '../../../../../../contracts/fixtures/home-golden/home-full.json?raw';
import { createDataProvider } from '../../../providers/data/index.ts';
import { componentsTexts } from '../../../texts/components.ts';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { HomeConfigPage } from '../HomeConfigPage.tsx';
import type { Json } from './convert.ts';
import { RangeFields } from './Field.tsx';
import { imageError } from './image.ts';
import { ImageField } from './ImageField.tsx';
import { SlotDrawer } from './SlotDrawer.tsx';
import { SLOTS, slotErrors } from './slots.ts';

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
const CONTRACT = (JSON.parse(homeFull) as { readonly sections: readonly Json[] }).sections;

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
  // Without readable text a row is named by its place.
  const first = t.sectionAt(1, '');
  expect(button(t.rowAction(t.edit, first)).disabled).toBe(true);
  expect(button(t.rowAction(t.remove, first)).disabled).toBe(true);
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

it('[AC-F1-16a#16] 「更多服务」没有名称不能填入；删光后填入，整个区块从 JSON 里去掉', async () => {
  const item = { icon: 'builtin:a', title: '一', action: { route: 'Rules' } };
  const grid = {
    id: 'more_services',
    type: 'icon_grid',
    data_source: { kind: 'static', items: [item] },
  };
  saved = { me: [grid] };
  await openPage([grid]);
  await press(button(t.rowAction(t.edit, 'icon_grid more_services')));
  const [title] = screen.getAllByLabelText(t.fields.title);
  await type(title!, '');
  await press(button(t.fill));
  expect(screen.getByText(t.errors.title)).toBeTruthy();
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

it('[AC-F1-16a#20] 契约样例：没有名称的金刚区只调顺序就能填入，其余原样不变', async () => {
  saved = { home: CONTRACT };
  await openPage(CONTRACT);
  await press(button(t.rowAction(t.edit, 'icon_grid icons')));
  await press(button(t.rowAction(t.down, t.itemAt(1))));
  await press(button(t.fill));
  const wanted = structuredClone(CONTRACT) as unknown as typeof SECTIONS;
  const { items } = wanted[1]!.data_source!;
  items.splice(0, 2, items[1]!, items[0]!);
  expect(sections()).toEqual(wanted);
});

it('[AC-F1-16a#21] 契约样例：改弹窗的次数，人群条件等表单没有的内容原样保留，并说明用 JSON 改', async () => {
  saved = { home: CONTRACT };
  await openPage(CONTRACT);
  await press(button(t.rowAction(t.edit, 'popup popup')));
  const drawer = await screen.findByRole('dialog');
  expect(within(drawer).getByText(t.jsonFields)).toBeTruthy();
  await type(within(drawer).getByLabelText(t.fields.daily_max), '3');
  await press(button(t.fill));
  const wanted = CONTRACT.map((one) =>
    one['id'] === 'popup' ? { ...one, props: { ...(one['props'] as Json), daily_max: 3 } } : one,
  );
  expect(wanted.at(-1)!['condition']).toEqual({ login: 'yes', has_order: 'no' });
  expect(sections()).toEqual(wanted);
});

it('[AC-F1-16a#22] 没有表单的区块（活动入口、手写公告、商品类）不能编辑，并写明用 JSON 修改', async () => {
  saved = { home: CONTRACT };
  await openPage(CONTRACT);
  const closed = CONTRACT.filter(
    (one) => button(t.rowAction(t.edit, `${String(one['type'])} ${String(one['id'])}`)).disabled,
  );
  expect(closed.map((one) => one['id'])).toEqual([
    'hot_scroll',
    'p1',
    'activity',
    'notice',
    'feed',
  ]);
  expect(screen.getAllByText(t.jsonOnly)).toHaveLength(closed.length);
});

const POPUP: Json = {
  id: 'popup',
  type: 'popup',
  props: {
    image: 'I',
    lottie: { url: 'old', sha256: 'o' },
    daily_max: 1,
    time_window: ['09:00', '22:00'],
  },
  data_source: { kind: 'static', items: [] },
};
const LOTTIE = new File(
  [JSON.stringify({ v: '5.7', fr: 30, ip: 0, op: 60, w: 3, h: 4, layers: [], assets: [] })],
  'a.json',
);

it('[AC-F1-16a#23] 替换动画还在上传时不能删除动画；传完后能删，删掉就没有了', async () => {
  const onFill = vi.fn();
  const waiting: ((response: Response) => void)[] = [];
  onWrite = () => new Promise((resolve) => waiting.push(resolve));
  const slot = SLOTS.find((one) => one.kind === 'popup')!;
  mount(<SlotDrawer slot={slot} section={POPUP} refused={[]} onClose={vi.fn()} onFill={onFill} />);
  const remove = () => button(t.removeLottie);
  expect(remove().disabled).toBe(false);
  await choose(LOTTIE);
  await waitFor(() => expect(waiting).toHaveLength(1));
  expect(remove().disabled).toBe(true);
  await act(async () =>
    waiting[0]!(answer({ url: 'new', sha256: 'n', bytes: 9, width: 3, height: 4 })),
  );
  await waitFor(() => expect(remove().disabled).toBe(false));
  await press(remove());
  await press(button(t.fill));
  const { lottie, ...props } = POPUP['props'] as Json;
  expect(lottie).toBeTruthy();
  expect(onFill).toHaveBeenCalledWith({ ...POPUP, props });
});

it('[AC-F1-16a#24] 图片上传中不能移动、删除、添加条目和填入；关掉抽屉后结果丢掉', async () => {
  const onFill = vi.fn();
  const waiting: ((response: Response) => void)[] = [];
  onWrite = () => new Promise((resolve) => waiting.push(resolve));
  const slot = SLOTS.find((one) => one.kind === 'banner')!;
  const banner: Json = {
    id: 'hero',
    type: 'banner',
    data_source: { kind: 'static', items: [{ image: 'I' }, { image: 'J' }] },
  };
  const { unmount } = mount(
    <SlotDrawer slot={slot} section={banner} refused={[]} onClose={vi.fn()} onFill={onFill} />,
  );
  await choose(png('a.png'));
  await waitFor(() => expect(waiting).toHaveLength(1));
  for (const name of [
    t.rowAction(t.down, t.itemAt(1)),
    t.rowAction(t.remove, t.itemAt(1)),
    t.addItem,
    t.fill,
  ])
    expect(button(name).disabled).toBe(true);
  unmount();
  await act(async () => waiting[0]!(answer({ url: 'late', sha256: 'n', bytes: 9 })));
  expect(onFill).not.toHaveBeenCalled();
});

it('[AC-F1-16a#27] 已有弹窗没写次数和时段（契约允许）能原样填入；新建的弹窗要填全', async () => {
  const onFill = vi.fn();
  const slot = SLOTS.find((one) => one.kind === 'popup')!;
  const bare: Json = { ...POPUP, props: { image: 'I' } };
  const form = { slot, section: bare, refused: [], onClose: vi.fn(), onFill };
  const { unmount } = mount(<SlotDrawer {...form} />);
  await press(button(t.fill));
  expect(onFill.mock.calls).toEqual([[bare]]);
  unmount();
  mount(<SlotDrawer {...form} added />);
  await press(button(t.fill));
  expect(screen.getByText(t.errors.daily)).toBeTruthy();
  expect(onFill).toHaveBeenCalledTimes(1);
});

it('[AC-F1-16a#41] 新增搜索置顶图：商品编号只填两个字符不能填入，补到三个能填入', async () => {
  const onFill = vi.fn();
  const slot = SLOTS.find((one) => one.kind === 'searchBanner')!;
  const banner = (product_key: string): Json => ({
    id: 'search_top',
    ...slot.start,
    data_source: {
      kind: 'static',
      items: [
        { image: 'I', action: { route: 'ProductDetail', params: { platform: 'jd', product_key } } },
      ],
    },
  });
  const form = { slot, added: true, refused: [], onClose: vi.fn(), onFill };
  mount(<SlotDrawer {...form} section={banner('')} />);
  const key = screen.getByLabelText(homeConfigTexts.target.names['product_key']!);
  await type(key, '12');
  await press(button(t.fill));
  expect(screen.getByText(homeConfigTexts.target.errors.short(3))).toBeTruthy();
  expect(onFill).not.toHaveBeenCalled();
  await type(key, '123');
  await press(button(t.fill));
  expect(onFill.mock.calls).toEqual([[banner('123')]]);
});

it('[AC-F1-16a#42] 契约没有的参数照原样显示，错误标在这一项上', async () => {
  const onFill = vi.fn();
  const slot = SLOTS.find((one) => one.kind === 'searchBanner')!;
  const action = { route: 'Rules', params: { tab: 'later' } };
  const section: Json = {
    id: 'search_top',
    type: 'banner',
    data_source: { kind: 'static', items: [{ image: 'I', action }] },
  };
  mount(
    <SlotDrawer slot={slot} section={section} refused={[]} onClose={vi.fn()} onFill={onFill} />,
  );
  expect(screen.getByText('later')).toBeTruthy();
  await press(button(t.fill));
  expect(screen.getByText(homeConfigTexts.target.errors.unknown)).toBeTruthy();
  expect(onFill).not.toHaveBeenCalled();
});

it('[AC-F1-16a#43] 没有输入框的参数只查类型：取值不在契约里时表单不拦，照原样显示和保留', async () => {
  const slot = SLOTS.find((one) => one.kind === 'banner')!;
  const actions: readonly (readonly [Json, string])[] = [
    [{ route: 'InviteBackfill', params: { source: 'later' } }, 'later'],
    [{ route: 'ExternalPage', params: { url: 'https://a.example/', nav_style: 'later' } }, 'later'],
    [
      {
        route: 'ProductDetail',
        params: { platform: 'jd', product_key: '123', item_ref: 'r'.repeat(1025) },
      },
      'r'.repeat(1025),
    ],
  ];
  for (const [action, shown] of actions) {
    const onFill = vi.fn();
    const items = [{ image: 'I', action }];
    const section: Json = { id: 'hero', type: 'banner', data_source: { kind: 'static', items } };
    expect(slotErrors(slot, section)).toEqual({});
    mount(
      <SlotDrawer
        added
        slot={slot}
        section={section}
        refused={[]}
        onClose={vi.fn()}
        onFill={onFill}
      />,
    );
    expect(screen.getByText(shown)).toBeTruthy();
    await press(button(t.fill));
    expect(onFill.mock.calls[0]?.[0]).toEqual(section);
    cleanup();
  }
});

const slotNamed = (kind: (typeof SLOTS)[number]['kind']) => SLOTS.find((one) => one.kind === kind)!;
const JUMP = { route: 'Rules' };
const withStatic = (kind: Parameters<typeof slotNamed>[0], items: readonly unknown[]): Json => ({
  id: 'one',
  ...slotNamed(kind).start,
  data_source: { kind: 'static', items },
});
function mountDrawer(
  kind: Parameters<typeof slotNamed>[0],
  section: Json,
  refused: readonly string[] = [],
) {
  const onFill = vi.fn();
  mount(
    <SlotDrawer
      added
      slot={slotNamed(kind)}
      section={section}
      refused={refused}
      onClose={vi.fn()}
      onFill={onFill}
    />,
  );
  return onFill;
}

/** Every element scrolled into view, in order; antd draws the red text a moment later. */
function watchScroll(): Element[] {
  const seen: Element[] = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    seen.push(this);
  };
  return seen;
}
const shows = (element: Element | undefined, text: string, kind?: string) =>
  waitFor(() => expect(element?.textContent, kind).toContain(text));
afterEach(() => {
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
});

it('[AC-F1-16a#44] 填入没通过时滚到第一处出错的字段，每点一次滚一次，输入时不滚', async () => {
  const seen = watchScroll();
  const good = { image: 'I', action: JUMP };
  const bad = (product_key: string) => ({
    image: 'I',
    action: { route: 'ProductDetail', params: { platform: 'jd', product_key } },
  });
  const onFill = mountDrawer('banner', withStatic('banner', [good, bad('12'), bad('1')]));
  expect(seen).toEqual([]);
  const short = homeConfigTexts.target.errors.short(3);
  await press(button(t.fill));
  expect(seen).toHaveLength(1);
  await shows(seen[0], short);
  await press(button(t.fill));
  expect(seen).toHaveLength(2);
  const [second, third] = screen.getAllByLabelText(homeConfigTexts.target.names['product_key']!);
  await type(second!, '');
  await type(second!, '123');
  await type(third!, '');
  expect(seen).toHaveLength(2);
  await press(button(t.fill));
  expect(seen).toHaveLength(3);
  expect(seen[2]!.contains(third!)).toBe(true);
  await shows(seen[2], homeConfigTexts.target.errors.param);
  await type(third!, '123');
  await press(button(t.fill));
  expect(seen).toHaveLength(3);
  expect(onFill).toHaveBeenCalledTimes(1);
});

it('[AC-F1-16a#45] 各种表单没填对时都滚到标红的位置', async () => {
  const seen = watchScroll();
  const range = { start_at: '2027-02-10T00:00:00+08:00', end_at: '2027-02-01T00:00:00+08:00' };
  const badge = { kind: 'text', text: '超值购' };
  const item = { icon: 'builtin:a', title: '一', action: JUMP };
  const popup = { image: 'I', daily_max: 1, time_window: ['23:00', '22:00'] };
  const cases: readonly (readonly [Parameters<typeof slotNamed>[0], Json, string])[] = [
    ['banner', withStatic('banner', []), t.errors.empty],
    ['icons', withStatic('icons', [item, { ...item, badge }]), t.errors.badge],
    ['popup', { ...withStatic('popup', []), props: popup }, t.errors.window],
    ['popup', withStatic('popup', []), t.errors.image],
    ['notice', { id: 'one', ...slotNamed('notice').start, ...range }, t.errors.order],
    ['services', withStatic('services', [{ ...item, title: undefined }]), t.errors.title],
    [
      'searchBanner',
      withStatic('searchBanner', [{ image: 'I', action: JUMP, ...range }]),
      t.errors.order,
    ],
  ];
  for (const [kind, section, text] of cases) {
    seen.length = 0;
    const onFill = mountDrawer(kind, section);
    await press(button(t.fill));
    expect(seen, kind).toHaveLength(1);
    await shows(seen[0], text, kind);
    expect(onFill).not.toHaveBeenCalled();
    cleanup();
  }
});

it('[AC-F1-16a#46] 上次保存被拒的字段不拦填入：滚到后面真正拦住的那一处', async () => {
  const seen = watchScroll();
  mountDrawer(
    'banner',
    withStatic('banner', [{ image: 'I', alt: '甲', action: JUMP }, { action: JUMP }]),
    ['data_source.items.0.alt'],
  );
  expect(screen.getByText(t.errors.refused)).toBeTruthy();
  await press(button(t.fill));
  expect(seen).toHaveLength(1);
  await shows(seen[0], t.errors.image);
});

it('[AC-F1-16a#47] 手填的页面代号正好是能选的页面：离开输入框后列出它的参数，缺的能标红', async () => {
  const seen = watchScroll();
  const target = homeConfigTexts.target;
  mountDrawer('banner', withStatic('banner', [{ image: 'I', action: { route: 'Later' } }]));
  const route = screen.getByLabelText(target.route);
  await type(route, 'ProductDetail');
  expect(screen.queryByLabelText(target.names['product_key']!)).toBeNull();
  await act(async () => {
    fireEvent.blur(route);
  });
  expect(screen.getByLabelText(target.names['product_key']!)).toBeTruthy();
  await press(button(t.fill));
  await shows(seen[0], target.errors.param);
});

it('[AC-F1-16a#48] 搜索词按字数算 100 个：含扩展汉字时输入框不截断，101 个填入时拦下', async () => {
  const onFill = mountDrawer(
    'banner',
    withStatic('banner', [{ image: 'I', action: { route: 'Search' } }]),
  );
  const box = screen.getByLabelText<HTMLInputElement>(homeConfigTexts.target.names['q']!);
  // jsdom does not cut a set value, so the attribute that cuts in a browser is checked itself.
  expect(box.maxLength).toBe(-1);
  const full = `${'字'.repeat(99)}𠮷`;
  await type(box, `${full}字`);
  await press(button(t.fill));
  expect(screen.getByText(homeConfigTexts.target.errors.long(100))).toBeTruthy();
  expect(onFill).not.toHaveBeenCalled();
  await type(box, full);
  await press(button(t.fill));
  expect(onFill.mock.calls).toEqual([
    [withStatic('banner', [{ image: 'I', action: { route: 'Search', params: { q: full } } }])],
  ]);
});

it('[AC-F1-16a#49] 必填的跳转带必填标记，弹窗的跳转可以不填、不带', () => {
  const marked = () =>
    screen.getByText(homeConfigTexts.target.label).classList.contains('ant-form-item-required');
  for (const kind of ['banner', 'icons', 'services', 'searchBanner'] as const) {
    mountDrawer(kind, withStatic(kind, [{}]));
    expect(marked(), kind).toBe(true);
    cleanup();
  }
  mountDrawer('popup', withStatic('popup', []));
  expect(marked()).toBe(false);
});

it('[AC-F1-16a#50] 旧写法的图标：说明上传后会换成新图标，上传后旧地址确实被替换', async () => {
  onWrite = () => answer({ url: 'new', sha256: 'n', bytes: 9 });
  const item = { title: '一', action: JUMP };
  const onFill = mountDrawer('icons', withStatic('icons', [{ ...item, image: 'old' }]));
  expect(screen.getByText('old')).toBeTruthy();
  expect(screen.getByText(t.rawIcon)).toBeTruthy();
  expect(screen.queryByText(t.raw)).toBeNull();
  await choose(new File(['<svg viewBox="0 0 1 1"/>'], 'a.svg'));
  await waitFor(() => expect(screen.queryByText(t.rawIcon)).toBeNull());
  await waitFor(() => expect(button(t.fill).disabled).toBe(false));
  await press(button(t.fill));
  expect(onFill.mock.calls).toEqual([
    [withStatic('icons', [{ ...item, icon: { url: 'new', sha256: 'n' } }])],
  ]);
});

it('[AC-F1-16a#51] 轮播和搜索置顶图说明带「推广」标识；首页原来没有标识的轮播不说', () => {
  const note = t.adLabel(t.promotion);
  const says = (kind: Parameters<typeof slotNamed>[0], section: Json) => {
    mountDrawer(kind, section);
    const shown = screen.queryByText(note) !== null;
    cleanup();
    return shown;
  };
  const bare = { ad_label: undefined };
  expect(says('banner', withStatic('banner', []))).toBe(true);
  expect(says('banner', { ...withStatic('banner', []), ...bare })).toBe(false);
  // The server writes it on search whatever is stored.
  expect(says('searchBanner', { ...withStatic('searchBanner', []), ...bare })).toBe(true);
  expect(says('icons', withStatic('icons', []))).toBe(false);
});

it('[AC-F1-16a#52] 「已填入」的提示在再次打开抽屉或开始保存时收起', async () => {
  // jsdom ends no animation: with motion the closed message would stay.
  mount(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <HomeConfigPage access={{ can: () => true } as never} />
    </ConfigProvider>,
  );
  await waitFor(() => expect(sections()).toEqual(SECTIONS));
  const edit = async () => {
    await press(button(t.rowAction(t.edit, GRID)));
    await type(screen.getAllByLabelText(t.fields.title)[0]!, `名${String(writes.length)}`);
  };
  const gone = () => waitFor(() => expect(screen.queryByText(t.applied)).toBeNull());
  await edit();
  await press(button(t.fill));
  expect(await screen.findByText(t.applied)).toBeTruthy();
  await edit();
  await gone();
  await press(button(t.fill));
  expect(await screen.findByText(t.applied)).toBeTruthy();
  onWrite = () => answer({ fields: ['sections.0.data_source'] }, 20001);
  await press(button(homeConfigTexts.actions.save));
  await gone();
  expect(screen.getByText(homeConfigTexts.errors.invalid)).toBeTruthy();
});

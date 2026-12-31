// Activity pages in the editor (F1-18c): a new one by its name, kept while it is not saved, its two
// forms, the pools they choose from, its address and the notes about gray releases.
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDataProvider } from '../../providers/data/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { homeConfigTexts as t } from '../../texts/home-config.ts';
import { poolsTexts } from '../../texts/pools.ts';
import { HomeConfigPage } from './HomeConfigPage.tsx';
import { customNameProblem, pageLabel } from './model.ts';
import { withItems, withSource, type Json } from './slots/convert.ts';
import { SlotDrawer } from './slots/SlotDrawer.tsx';
import {
  adLabelOf,
  blockingErrors,
  canAdd,
  newSection,
  positionOf,
  slotErrors,
  slotOf,
  slotsOn,
  type Slot,
} from './slots/slots.ts';

vi.setConfig({ testTimeout: 60_000 });

const PAGE_KEY = 'custom:autumn';
const HOME = [{ id: 'later', type: 'topic' }];
const ADDRESS = 'https://h5.example.test/custom?slug=autumn';

interface Saved {
  readonly sections: readonly unknown[];
  /** More of the page detail. */
  readonly detail?: Json;
}
/** The saved pages by key; any other page answers 30701. */
let saved: Readonly<Record<string, Saved>>;
/** Every read fails while set. */
let down = false;
let writes: { readonly path: string; readonly body: unknown }[] = [];
let onWrite: () => Response;
/** One answer per page of the pool list; none: it cannot be read. */
let poolPages: readonly Json[][] = [];
let poolReads: string[] = [];

const answer = (data: unknown, code = 0, status = 200): Response =>
  Response.json({ code, msg: '', data, trace_id: 't' }, { status });
const detailOf = (page_key: string, more: Json = {}) => ({
  page_key,
  current_version: 1,
  gray_version: null,
  gray_percent: 0,
  revision: 3,
  latest_version: 1,
  updated_by: 'ops',
  updated_at: '2026-12-01T02:00:00Z',
  scheduled: null,
  ...more,
});
const server: typeof globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  const path = decodeURIComponent(url.pathname);
  if ((init?.method ?? 'GET') !== 'GET') {
    writes.push({ path, body: init?.body });
    return onWrite();
  }
  if (down) return answer(null, 50000, 500);
  if (path === '/admin/v1/product-pools') {
    poolReads.push(url.search);
    const page = Number(url.searchParams.get('page'));
    const items = poolPages[page - 1];
    if (items === undefined) return answer({ reason: 'admin_permission_denied' }, 10403, 403);
    return answer({ items, page, page_size: 200, total: poolPages.flat().length });
  }
  if (path === '/admin/v1/pages') {
    const items = Object.keys(saved).map((key) => detailOf(key));
    return answer({ items, page: 1, page_size: 200, total: items.length });
  }
  for (const [key, { sections, detail }] of Object.entries(saved)) {
    if (path === `/admin/v1/pages/${key}`) return answer(detailOf(key, detail));
    if (path === `/admin/v1/pages/${key}/versions/1`)
      return answer({
        page_key: key,
        version: 1,
        status: 'draft',
        render_count: 0,
        error_count: 0,
        publisher: null,
        publish_at: null,
        created_by: 'ops',
        created_at: '2026-12-01T02:00:00Z',
        sections,
      });
  }
  return answer(null, 30701, 404);
};

beforeEach(() => {
  saved = { home: { sections: HOME } };
  down = false;
  writes = [];
  onWrite = () => answer({});
  poolPages = [];
  poolReads = [];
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
const editor = () => screen.getByLabelText<HTMLTextAreaElement>(t.editor.label);

async function openPage(shown: readonly unknown[] = HOME): Promise<void> {
  mount(<HomeConfigPage access={{ can: () => true } as never} />);
  await waitFor(() => expect(JSON.parse(editor().value)).toEqual(shown));
}
/** Types a name into the dialog of a new page and submits it. */
async function submitName(name: string): Promise<void> {
  if (screen.queryByLabelText(t.customPage.name) === null) await press(button(t.customPage.create));
  await type(screen.getByLabelText(t.customPage.name), name);
  await press(button(t.customPage.submit));
}
async function save(count: number): Promise<{ path: string; body: Json }> {
  await press(button(t.actions.save));
  await waitFor(() => expect(writes).toHaveLength(count));
  const { path, body } = writes.at(-1)!;
  return { path, body: JSON.parse(String(body)) as Json };
}

it('[AC-F1-18c#1] 填标识后切到空页，不发写请求；首次保存写到这个页面，修订号为 0', async () => {
  await openPage();
  await submitName('autumn');
  await waitFor(() => expect(editor().value).toBe('[]'));
  expect(screen.getByText(t.customPage.unsaved)).toBeTruthy();
  expect(writes).toEqual([]);
  const { path, body } = await save(1);
  expect(path).toBe(`/admin/v1/pages/${PAGE_KEY}/versions`);
  expect(body).toEqual({ sections: [], expected_revision: 0 });
});

it('[AC-F1-18c#2] 标识只收 1–57 位小写字母、数字、下划线和短横线，不能与已有的重名', () => {
  for (const name of ['a', 'autumn-2026_1', 'x'.repeat(57)])
    expect(customNameProblem(name, ['home']), name).toBeUndefined();
  for (const name of ['', 'Autumn', 'x'.repeat(58), 'a b', 'a:b', '秋'])
    expect(customNameProblem(name, []), name).toBe('format');
  expect(customNameProblem('autumn', ['home', PAGE_KEY])).toBe('taken');
});

it('[AC-F1-18c#3] 标识不合格或重名时错误显示在输入框下，不切页', async () => {
  saved = { home: { sections: HOME }, [PAGE_KEY]: { sections: [] } };
  await openPage();
  await submitName('Autumn');
  expect(await screen.findByText(t.customPage.errors.format)).toBeTruthy();
  await submitName('autumn');
  expect(await screen.findByText(t.customPage.errors.taken)).toBeTruthy();
  expect(screen.getByLabelText(t.customPage.name).getAttribute('aria-invalid')).toBe('true');
  expect(JSON.parse(editor().value)).toEqual(HOME);
});

it('[AC-F1-18c#4] 当前页有未保存的修改时，新建前先确认', async () => {
  await openPage();
  await type(editor(), '[ ]');
  await submitName('autumn');
  expect(await screen.findByText(t.leave.content)).toBeTruthy();
  expect(editor().value).toBe('[ ]');
  await press(button(t.leave.ok));
  await waitFor(() => expect(editor().value).toBe('[]'));
  expect((await save(1)).path).toContain(PAGE_KEY);
});

it('[AC-F1-18c#5] 没保存过的专题页读取失败，重试后仍在这一页', async () => {
  await openPage();
  down = true;
  await submitName('autumn');
  const retry = await screen.findByRole('button', { name: componentsTexts.listState.retry });
  down = false;
  await press(retry);
  await waitFor(() => expect(editor().value).toBe('[]'));
  expect((await save(1)).path).toContain(PAGE_KEY);
});

it('[AC-F1-18c#6] 没保存过的专题页点【重新读取】，仍在这一页，编辑内容还在', async () => {
  await openPage();
  await submitName('autumn');
  await waitFor(() => expect(editor().value).toBe('[]'));
  const text = JSON.stringify([{ id: 'one', type: 'banner' }]);
  await type(editor(), text);
  onWrite = () => {
    down = true;
    return answer(null, 20902);
  };
  await save(1);
  const reload = await screen.findByRole('button', { name: t.actions.reload });
  down = false;
  onWrite = () => answer({});
  await press(reload);
  await waitFor(() => expect(screen.queryByRole('button', { name: t.actions.reload })).toBeNull());
  expect(editor().value).toBe(text);
  expect((await save(2)).path).toContain(PAGE_KEY);
});

const slotNamed = (kind: Slot['kind']): Slot =>
  slotsOn(PAGE_KEY).find((slot) => slot.kind === kind)!;
const PRODUCTS: Json = {
  id: 'list',
  type: 'product_grid',
  version: 1,
  later: { kept: [1] },
  condition: { login: 'yes' },
  props: { title: '秋季', columns: 1, other: true },
  data_source: { kind: 'product_pool', pool_id: 'pool-1', limit: 50, tags: ['热卖'], more: 1 },
};
const BANNER: Json = {
  id: 'hero',
  type: 'banner',
  version: 1,
  later: { kept: [1] },
  props: { height_ratio: 0.5, autoplay_ms: 4000 },
  data_source: {
    kind: 'static',
    items: [{ image: 'I', alt: 'a', extra: null, action: { route: 'Rules' } }],
  },
};
function mountDrawer(section: Json, added = false, refused: readonly string[] = []) {
  const onFill = vi.fn();
  const slot = slotOf(PAGE_KEY, section)!;
  mount(
    <SlotDrawer
      slot={slot}
      section={section}
      added={added}
      refused={refused}
      onClose={vi.fn()}
      onFill={onFill}
    />,
  );
  return onFill;
}
const fill = () => press(button(t.slots.fill));
const p = t.slots.products;

it('[AC-F1-18c#7] 专题页只有横幅和商品列表两种表单，数量不限；接联盟物料的商品列表用 JSON 改', async () => {
  expect(slotsOn(PAGE_KEY).map((slot) => slot.kind)).toEqual(['pageBanner', 'products']);
  expect(slotOf(PAGE_KEY, PRODUCTS)?.kind).toBe('products');
  expect(slotOf('home', PRODUCTS)).toBeUndefined();
  const union = { ...PRODUCTS, data_source: { kind: 'union_material' } };
  expect(slotOf(PAGE_KEY, union)).toBeUndefined();
  expect(slotOf(PAGE_KEY, { id: 'p', type: 'popup' })).toBeUndefined();
  const second = newSection(slotNamed('products'), [{ id: 'product_grid_1' }]);
  expect(second).toEqual({
    id: 'product_grid_2',
    type: 'product_grid',
    version: 1,
    props: { columns: 2 },
    data_source: { kind: 'product_pool', limit: 20 },
  });
  const banner = newSection(slotNamed('pageBanner'), []);
  expect(banner['props']).toEqual({ height_ratio: 0.4 });
  expect(adLabelOf(slotNamed('pageBanner'), { ...banner, ad_label: undefined })).toBe(
    t.slots.promotion,
  );

  // One of each is there already: the menu still offers both and adds a second one.
  const sections = [BANNER, PRODUCTS];
  for (const slot of slotsOn(PAGE_KEY)) expect(canAdd(slot, sections), slot.kind).toBe(true);
  saved = { [PAGE_KEY]: { sections } };
  await openPage(sections);
  const types = () => (JSON.parse(editor().value) as Json[]).map((section) => section['type']);
  const addFromMenu = async (kind: Slot['kind']) => {
    await press(button(t.slots.add));
    await press(await screen.findByRole('menuitem', { name: t.slots.kinds[kind] }));
  };
  await addFromMenu('pageBanner');
  await press(button(t.slots.addItem));
  onWrite = () => answer({ url: 'stored', sha256: 'a', bytes: 8 });
  const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'a.png');
  await act(async () => {
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [png] } });
  });
  expect(await screen.findByText(t.popupAsset.reselect)).toBeTruthy();
  await act(async () => {
    fireEvent.mouseDown(screen.getByRole('combobox', { name: t.target.label }));
  });
  await press(await screen.findByRole('option', { name: t.target.routes['Rules']! }));
  await fill();
  await waitFor(() => expect(types()).toEqual(['banner', 'product_grid', 'banner']));
  await addFromMenu('products');
  expect(await screen.findByText(p.poolFailed)).toBeTruthy();
  await type(screen.getByLabelText(p.fields.pool_id), 'pool-9');
  await fill();
  await waitFor(() =>
    expect(types()).toEqual(['banner', 'product_grid', 'banner', 'product_grid']),
  );
});

it('[AC-F1-18c#8] 横幅改一处，表单不认识的键和已有的 autoplay_ms 原样保留', async () => {
  const onFill = mountDrawer(BANNER);
  await type(screen.getByLabelText(t.slots.fields.alt), 'b');
  await fill();
  const items = [{ image: 'I', alt: 'b', extra: null, action: { route: 'Rules' } }];
  expect(onFill.mock.calls).toEqual([[withItems(BANNER, items)]]);
});

it('[AC-F1-18c#9] 商品列表改标题，其余原样保留；超过 20 的件数不改就不拦，并提示', async () => {
  poolPages = [[{ pool_id: 'pool-1', name: '爆款' }]];
  const onFill = mountDrawer(PRODUCTS);
  expect(screen.getByText(p.limitOver)).toBeTruthy();
  // Only a stored number is kept: a typed one over 20 is stopped and says nothing else.
  await type(screen.getByLabelText(p.fields.limit), '21');
  expect(screen.queryByText(p.limitOver)).toBeNull();
  await fill();
  expect(screen.getByText(p.errors.limit)).toBeTruthy();
  expect(screen.queryByText(p.limitOver)).toBeNull();
  expect(onFill).not.toHaveBeenCalled();
  await type(screen.getByLabelText(p.fields.limit), '50');
  expect(screen.getByText(p.limitOver)).toBeTruthy();
  await type(screen.getByLabelText(p.fields.title), '');
  await fill();
  expect(onFill.mock.calls).toEqual([[{ ...PRODUCTS, props: { columns: 1, other: true } }]]);
});

it('[AC-F1-18c#10] 商品列表填入前检查商品池、件数和标签；改过的件数不能超过 20', () => {
  const slot = slotNamed('products');
  expect(slotErrors(slot, newSection(slot, []))).toEqual({
    'data_source.pool_id': p.errors.pool,
  });
  const check = (key: string, value: unknown) =>
    blockingErrors(slot, withSource(PRODUCTS, key, value), PRODUCTS, [0]);
  expect(check('limit', 50)).toEqual({});
  expect(check('limit', 20)).toEqual({});
  for (const limit of [21, 0, 2.5, undefined])
    expect(check('limit', limit), String(limit)).toEqual({ 'data_source.limit': p.errors.limit });
  const { tagsProblem } = poolsTexts.settings;
  expect(check('tags', ['字'.repeat(16)])).toEqual({});
  expect(check('tags', ['字'.repeat(17)])).toEqual({ 'data_source.tags': tagsProblem.long });
  const many = Array.from({ length: 11 }, (_, index) => String(index));
  expect(check('tags', many)).toEqual({ 'data_source.tags': tagsProblem.many });
});

it('[AC-F1-18c#11] 商品池从启用的池里选，多于一页继续读', async () => {
  poolPages = [[{ pool_id: 'pool-1', name: '爆款' }], [{ pool_id: 'pool-2', name: '秋装' }]];
  const section = newSection(slotNamed('products'), []);
  const onFill = mountDrawer(section, true);
  await waitFor(() => expect(poolReads).toHaveLength(2));
  for (const query of poolReads) expect(query).toContain('status=active');
  await act(async () => {
    fireEvent.mouseDown(screen.getByRole('combobox', { name: p.fields.pool_id }));
  });
  await press(await screen.findByRole('option', { name: p.pool('秋装', 'pool-2') }));
  await fill();
  expect(onFill.mock.calls).toEqual([[withSource(section, 'pool_id', 'pool-2')]]);
});

it('[AC-F1-18c#12] 商品池列表读不到时说明原因并手填编号，照样能填入', async () => {
  const section = newSection(slotNamed('products'), []);
  const onFill = mountDrawer(section, true);
  expect(await screen.findByText(p.poolFailed)).toBeTruthy();
  await type(screen.getByLabelText(p.fields.pool_id), ' pool-9 ');
  await fill();
  expect(onFill.mock.calls).toEqual([[withSource(section, 'pool_id', 'pool-9')]]);
});

it('[AC-F1-18c#13] 横幅跳 App 外的页面在表单里就拦下，没动过也拦', async () => {
  const action = { route: 'ExternalPage', params: { url: 'https://a.example' } };
  const banner = withItems(BANNER, [{ image: 'I', action }]);
  expect(blockingErrors(slotNamed('pageBanner'), banner, banner, [0])).toEqual({
    'data_source.items.0.action.route': t.target.errors.external,
  });
  const onFill = mountDrawer(banner);
  await fill();
  expect(await screen.findByText(t.target.errors.external)).toBeTruthy();
  expect(onFill).not.toHaveBeenCalled();
});

it('[AC-F1-18c#14] 服务端拒收时说成中文位置，并标到商品列表的这一项', async () => {
  expect(positionOf('sections.1.data_source.limit', PAGE_KEY, [BANNER, PRODUCTS])).toBe(
    '（第 2 个区块 商品列表 · 件数）',
  );
  expect(positionOf('sections.0.props.title', PAGE_KEY, [PRODUCTS])).toBe(
    '（第 1 个区块 商品列表 · 标题）',
  );
  mountDrawer(PRODUCTS, false, ['data_source.limit']);
  expect(screen.getByText(t.slots.errors.refused)).toBeTruthy();
  expect(screen.queryByText(p.limitOver)).toBeNull();
  expect(screen.getByLabelText(p.fields.limit).getAttribute('aria-invalid')).toBe('true');
});

it('[AC-F1-18c#15] 专题页显示可复制的地址；没有可用基址时说明去哪里设置；其他页面不显示', async () => {
  const writeText = vi.fn(() => Promise.resolve());
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  saved = { [PAGE_KEY]: { sections: [], detail: { h5_url: ADDRESS } } };
  await openPage([]);
  expect(screen.getByText(ADDRESS)).toBeTruthy();
  await press(button(componentsTexts.copyText.copy));
  expect(writeText.mock.calls).toEqual([[ADDRESS]]);
  expect(screen.getByText(t.customPage.takeDown)).toBeTruthy();
  cleanup();

  saved = { [PAGE_KEY]: { sections: [], detail: { h5_url: null } } };
  await openPage([]);
  expect(screen.getByText(t.customPage.noBase)).toBeTruthy();
  cleanup();

  saved = { home: { sections: HOME } };
  await openPage();
  expect(screen.queryByText(t.customPage.usage)).toBeNull();
});

it('[AC-F1-18c#16] 专题页选灰度时提示看不到，仍可选择；首页不提示', async () => {
  const notes = async (): Promise<number> => {
    await press(button(t.actions.publish));
    const dialog = await screen.findByRole('dialog');
    await press(within(dialog).getByLabelText(t.publish.gray));
    expect(within(dialog).getByRole('spinbutton')).toBeTruthy();
    return within(dialog).queryAllByText(t.customPage.gray).length;
  };
  saved = { [PAGE_KEY]: { sections: [] } };
  await openPage([]);
  expect(await notes()).toBe(1);
  cleanup();
  saved = { home: { sections: HOME } };
  await openPage();
  expect(await notes()).toBe(0);
});

it('[AC-F1-18c#17] 服务端拒收专题页时逐条说明位置，打开表单能看到是哪一项；其他拒绝照实显示服务端的话', async () => {
  const sections = [BANNER, PRODUCTS];
  saved = { [PAGE_KEY]: { sections, detail: { h5_url: ADDRESS } } };
  await openPage(sections);
  onWrite = () =>
    answer(
      { fields: ['sections.0.data_source.items.0.action', 'sections.1.data_source.limit'] },
      20001,
      400,
    );
  await save(1);
  expect(await screen.findByText(t.errors.invalid)).toBeTruthy();
  expect(screen.getByText(/第 1 个区块 横幅 · 第 1 条 · 跳转/)).toBeTruthy();
  expect(screen.getByText(/第 2 个区块 商品列表 · 件数/)).toBeTruthy();
  await press(button(t.slots.rowAction(t.slots.edit, 'banner hero')));
  expect(await screen.findByText(t.slots.errors.refused)).toBeTruthy();
  cleanup();

  await openPage(sections);
  onWrite = () => Response.json({ code: 20003, msg: '服务端的说明', data: null, trace_id: 't' });
  await save(2);
  expect(await screen.findByText(t.errors.failed('服务端的说明'))).toBeTruthy();
});

const pageSelect = () => screen.getByRole('combobox', { name: t.pageLabel });
async function pageChoices(): Promise<(string | null)[]> {
  await act(async () => {
    fireEvent.mouseDown(pageSelect());
  });
  const options = await screen.findAllByRole('option');
  return options.map((option) => option.getAttribute('aria-label') ?? option.textContent);
}

it('[AC-F1-18c#18] 没保存过的专题页在页面下拉里，没保存就切走后消失', async () => {
  await openPage();
  await submitName('autumn');
  await waitFor(() => expect(editor().value).toBe('[]'));
  expect(await pageChoices()).toContain(pageLabel(PAGE_KEY));
  await press(screen.getByRole('option', { name: pageLabel('home') }));
  await waitFor(() => expect(JSON.parse(editor().value)).toEqual(HOME));
  expect(await pageChoices()).not.toContain(pageLabel(PAGE_KEY));
});

it('[AC-F1-18c#19] 调整灰度比例时，专题页提示看不到，首页不提示', async () => {
  const notes = async (): Promise<number> => {
    await press(button(t.actions.history));
    await press(button(t.actions.adjust));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(t.gray.title(2))).toBeTruthy();
    return within(dialog).queryAllByText(t.customPage.gray).length;
  };
  const detail = { gray_version: 2, gray_percent: 10 };
  saved = { [PAGE_KEY]: { sections: [], detail } };
  await openPage([]);
  expect(await notes()).toBe(1);
  cleanup();
  saved = { home: { sections: HOME, detail } };
  await openPage();
  expect(await notes()).toBe(0);
});

it('[AC-F1-18c#20] 专题页的预览二维码旁说明以发布后的页面为准，首页没有这句', async () => {
  const notes = async (key: string): Promise<number> => {
    onWrite = () =>
      answer({ page_key: key, version: 1, token: 'demo', expire_at: '2026-12-01T03:00:00Z' });
    await press(button(t.actions.preview));
    expect(await screen.findByText(t.preview.title(1))).toBeTruthy();
    return screen.queryAllByText(t.customPage.preview).length;
  };
  saved = { [PAGE_KEY]: { sections: [], detail: { h5_url: ADDRESS } } };
  await openPage([]);
  expect(await notes(PAGE_KEY)).toBe(1);
  cleanup();
  saved = { home: { sections: HOME } };
  await openPage();
  expect(await notes('home')).toBe(0);
});

it('[AC-F1-18c#21] 商品列表的列数、件数和标签写到各自的键；标签清空就删键', async () => {
  poolPages = [[{ pool_id: 'pool-1', name: '爆款' }]];
  const onFill = mountDrawer(PRODUCTS);
  await press(screen.getByRole('radio', { name: p.column(2) }));
  await type(screen.getByLabelText(p.fields.limit), '12');
  await act(async () => {
    fireEvent.keyDown(screen.getByLabelText(p.fields.tags), { key: 'Backspace', keyCode: 8 });
  });
  await fill();
  expect(onFill.mock.calls).toEqual([
    [
      {
        ...PRODUCTS,
        props: { title: '秋季', columns: 2, other: true },
        data_source: { kind: 'product_pool', pool_id: 'pool-1', limit: 12, more: 1 },
      },
    ],
  ]);
});

it('[AC-F1-18c#22] 已停用的商品池照原编号显示；表单不认识的值照原样显示', async () => {
  poolPages = [[{ pool_id: 'pool-2', name: '秋装' }]];
  mountDrawer(PRODUCTS);
  await waitFor(() => expect(poolReads).toHaveLength(1));
  expect(screen.getByText('pool-1')).toBeTruthy();
  cleanup();

  const odd: Json = {
    ...PRODUCTS,
    props: { title: 71, columns: 3 },
    data_source: { kind: 'product_pool', pool_id: 72, limit: '73', tags: [74] },
  };
  mountDrawer(odd);
  for (const shown of ['71', '3', '72', '73', '[74]'])
    expect(screen.getByText(shown), shown).toBeTruthy();
});

it('[AC-F1-18c#23] 标签是空列表或全是空白时在表单里拦下并说明，没动过也拦；没有这个键不拦', async () => {
  const slot = slotNamed('products');
  for (const tags of [[], [' ', '\u3000']]) {
    const section = withSource(PRODUCTS, 'tags', tags);
    expect(blockingErrors(slot, section, section, [0]), JSON.stringify(tags)).toEqual({
      'data_source.tags': p.errors.noTags,
    });
  }
  const without = withSource(PRODUCTS, 'tags', undefined);
  expect(blockingErrors(slot, without, without, [0])).toEqual({});
  const onFill = mountDrawer(withSource(PRODUCTS, 'tags', []));
  await fill();
  expect(await screen.findByText(p.errors.noTags)).toBeTruthy();
  expect(screen.getByLabelText(p.fields.tags).getAttribute('aria-invalid')).toBe('true');
  expect(onFill).not.toHaveBeenCalled();
});

/** The reload button of the notice; the address card has its own. */
const noticeReload = () =>
  within(
    screen.getByText(new RegExp(t.errors.rereadFailed)).closest<HTMLElement>('[role="alert"]')!,
  ).getByRole<HTMLButtonElement>('button', { name: t.actions.reload });

it('[AC-F1-18c#24] 新专题页保存成功但重新读取失败：地址卡说明已保存但没读到，重读后显示地址；切走后仍在页面下拉里', async () => {
  await openPage();
  await submitName('autumn');
  await waitFor(() => expect(editor().value).toBe('[]'));
  onWrite = () => {
    down = true;
    return answer({ page_key: PAGE_KEY, version: 1, status: 'draft', sections: [] });
  };
  await save(1);
  await screen.findAllByRole('button', { name: t.actions.reload });
  expect(screen.getByText(t.customPage.unread)).toBeTruthy();
  expect(screen.queryByText(t.customPage.unsaved)).toBeNull();
  // A failed second read changes nothing.
  await press(noticeReload());
  await waitFor(() => expect(noticeReload().disabled).toBe(false));
  expect(screen.getByText(t.customPage.unread)).toBeTruthy();
  down = false;
  expect(await pageChoices()).toContain(pageLabel(PAGE_KEY));

  saved = { ...saved, [PAGE_KEY]: { sections: [], detail: { h5_url: ADDRESS } } };
  await press(noticeReload());
  expect(await screen.findByText(ADDRESS)).toBeTruthy();
  expect(screen.queryByText(t.customPage.unread)).toBeNull();

  await press(screen.getByRole('option', { name: pageLabel('home') }));
  await waitFor(() => expect(JSON.parse(editor().value)).toEqual(HOME));
  expect(await pageChoices()).toContain(pageLabel(PAGE_KEY));
});

it('[AC-F1-18c#25] 已有线上版本时，专题页的发布框默认全量，首页仍默认灰度', async () => {
  const chosen = async (): Promise<string[]> => {
    await press(button(t.actions.publish));
    const dialog = await screen.findByRole('dialog');
    return [t.publish.gray, t.publish.full].filter(
      (name) => within(dialog).getByLabelText<HTMLInputElement>(name).checked,
    );
  };
  saved = { [PAGE_KEY]: { sections: [] } };
  await openPage([]);
  expect(await chosen()).toEqual([t.publish.full]);
  onWrite = () => answer(detailOf(PAGE_KEY));
  await press(button(t.publish.submit));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(JSON.parse(String(writes[0]!.body))).toEqual({
    version: 1,
    gray_percent: 100,
    expected_revision: 3,
  });
  cleanup();
  saved = { home: { sections: HOME } };
  await openPage();
  expect(await chosen()).toEqual([t.publish.gray]);
});

it.each([
  { key: PAGE_KEY, before: 0, version: 1 },
  { key: 'home', before: 3, version: 2 },
])(
  '[AC-F1-18c#26] $key 保存成功但重新读取失败：不再说没保存过，直接再保存或发布都带保存后的修订号',
  async ({ key, before, version }) => {
    await openPage();
    if (key !== 'home') {
      await submitName('autumn');
      await waitFor(() => expect(editor().value).toBe('[]'));
      expect(screen.getByText(t.empty)).toBeTruthy();
    }
    let number = version;
    onWrite = () => {
      down = true;
      return answer({
        page_key: key,
        version: number++,
        status: 'draft',
        created_by: 'ops-editor',
        created_at: '2026-12-02T02:00:00Z',
        sections: [],
      });
    };
    expect((await save(1)).body['expected_revision']).toBe(before);
    await screen.findAllByRole('button', { name: t.actions.reload });
    expect(screen.queryByText(t.empty)).toBeNull();
    expect(screen.queryByText(new RegExp(t.neverSaved))).toBeNull();
    expect(screen.getByText(/ops-editor 2026-12-02 10:00:00/)).toBeTruthy();
    expect(screen.getByText(t.tags.draft(version))).toBeTruthy();
    await waitFor(() => expect(button(t.actions.save).disabled).toBe(false));

    expect((await save(2)).body['expected_revision']).toBe(before + 1);
    await waitFor(() => expect(button(t.actions.publish).disabled).toBe(false));
    await press(button(t.actions.publish));
    await press(button(t.publish.submit));
    await waitFor(() => expect(writes).toHaveLength(3));
    expect(JSON.parse(String(writes[2]!.body))).toMatchObject({
      version: version + 1,
      expected_revision: before + 2,
    });
  },
);

it('[AC-F1-18c#29] 新专题页保存后没读到最新状态，期间别人又存了一版：直接再保存带的是 1，提示冲突，编辑内容还在；读到新修订号后可再保存', async () => {
  await openPage();
  await submitName('autumn');
  await waitFor(() => expect(editor().value).toBe('[]'));
  onWrite = () => {
    down = true;
    return answer({ page_key: PAGE_KEY, version: 1, status: 'draft', sections: [] });
  };
  expect((await save(1)).body['expected_revision']).toBe(0);
  await screen.findAllByRole('button', { name: t.actions.reload });
  await waitFor(() => expect(button(t.actions.save).disabled).toBe(false));

  const mine = JSON.stringify([{ id: 'mine', type: 'banner' }]);
  await type(editor(), mine);
  // Someone else has saved since; the read after the conflict works again. The fake server serves
  // every page's content as version 1, so only the revision tells the two saves apart.
  onWrite = () => {
    down = false;
    const theirs = [{ id: 'theirs', type: 'banner' }];
    saved = { ...saved, [PAGE_KEY]: { sections: theirs, detail: { revision: 2 } } };
    return answer(null, 20902);
  };
  expect((await save(2)).body['expected_revision']).toBe(1);
  expect(await screen.findByText(t.errors.conflict)).toBeTruthy();
  await waitFor(() => expect(button(t.actions.save).disabled).toBe(false));
  // The read worked: the notice stays without the reload button, and nothing was sent again.
  expect(screen.getByText(t.errors.conflict)).toBeTruthy();
  expect(screen.queryByRole('button', { name: t.actions.reload })).toBeNull();
  expect(writes).toHaveLength(2);
  expect(editor().value).toBe(mine);

  onWrite = () => answer(null, 20902);
  const third = await save(3);
  expect(third.body).toEqual({ sections: JSON.parse(mine) as unknown, expected_revision: 2 });
});

it('[AC-F1-18c#27] 新建专题页的弹窗打开后，焦点在标识输入框', async () => {
  // jsdom ends no animation, and the dialog has opened only when its animation is over.
  mount(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <HomeConfigPage access={{ can: () => true } as never} />
    </ConfigProvider>,
  );
  await waitFor(() => expect(JSON.parse(editor().value)).toEqual(HOME));
  await press(button(t.customPage.create));
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByLabelText(t.customPage.name)),
  );
});

it('[AC-F1-18c#28] 页面下拉的选项悬停能看到完整标识', async () => {
  const long = 'custom:double11-women-2026';
  saved = { home: { sections: HOME }, [long]: { sections: [] } };
  await openPage();
  await pageChoices();
  expect(screen.getByTitle(long).textContent).toBe(long);
});

it('[AC-F1-18c#30] 新专题页已保存但地址没读到：打开发布弹窗再取消后，地址卡上的【重新读取】仍在，读取中不可点，读到后显示地址', async () => {
  await openPage();
  await submitName('autumn');
  await waitFor(() => expect(editor().value).toBe('[]'));
  onWrite = () => {
    down = true;
    return answer({ page_key: PAGE_KEY, version: 1, status: 'draft', sections: [] });
  };
  await save(1);
  await waitFor(() => expect(button(t.actions.publish).disabled).toBe(false));
  await press(button(t.actions.publish));
  const dialog = await screen.findByRole('dialog');
  await press(within(dialog).getByRole('button', { name: t.actions.cancel }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  // The notice went when the dialog opened: the only button left is the one of the card.
  expect(screen.queryByText(new RegExp(t.errors.rereadFailed))).toBeNull();
  expect(screen.getByText(t.customPage.unread)).toBeTruthy();

  down = false;
  saved = { ...saved, [PAGE_KEY]: { sections: [], detail: { h5_url: ADDRESS } } };
  const reload = button(t.actions.reload);
  fireEvent.click(reload);
  expect(reload.disabled).toBe(true);
  expect(await screen.findByText(ADDRESS)).toBeTruthy();
  expect(screen.queryByText(t.customPage.unread)).toBeNull();
  expect(screen.queryByRole('button', { name: t.actions.reload })).toBeNull();
  expect(writes).toHaveLength(1);
});

it.each<{ name: string; fail: () => Response }>([
  {
    name: '网络中断',
    fail: () => {
      throw new TypeError('Failed to fetch');
    },
  },
  { name: '服务端 50000', fail: () => answer(null, 50000, 500) },
])(
  '[AC-F1-18c#31] 新专题页保存结果未知（$name）且重新读取失败：不自动重发，编辑内容还在，再保存仍带修订号 0',
  async ({ fail }) => {
    await openPage();
    await submitName('autumn');
    await waitFor(() => expect(editor().value).toBe('[]'));
    const mine = [{ id: 'mine', type: 'banner' }];
    const text = JSON.stringify(mine);
    await type(editor(), text);
    onWrite = () => {
      down = true;
      return fail();
    };
    expect((await save(1)).body).toEqual({ sections: mine, expected_revision: 0 });
    expect(await screen.findByText(`${t.errors.unknown} ${t.errors.rereadFailed}`)).toBeTruthy();
    await waitFor(() => expect(button(t.actions.save).disabled).toBe(false));
    expect(writes).toHaveLength(1);
    expect(editor().value).toBe(text);
    // Not known to be saved: the card does not say so.
    expect(screen.queryByText(t.customPage.unread)).toBeNull();

    expect((await save(2)).body).toEqual({ sections: mine, expected_revision: 0 });
  },
);

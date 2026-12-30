// The pool pages over a fake server: what is sent, and what each kind of answer leaves on screen.
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createAccessControl } from '../../providers/access-control/index.ts';
import { createDataProvider } from '../../providers/data/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { poolsTexts as t } from '../../texts/pools.ts';
import { PoolDetailPage, PoolsPage } from './index.ts';
import type { Candidate, Pool, PoolItem } from './model.ts';

vi.setConfig({ testTimeout: 60_000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7a01';
const POOL: Pool = {
  pool_id: ID,
  name: '首页爆款',
  status: 'active',
  revision: 3,
  created_at: '2026-10-20T10:00:00+08:00',
  updated_at: '2026-10-22T10:00:00+08:00',
};
const ITEM: PoolItem = {
  product_key: 'tb:7Kq9LmN3pQ',
  platform: 'taobao',
  title: '蓝牙耳机',
  image: null,
  price_fen: 123990,
  coupon_fen: 1000,
  final_price_fen: 122990,
  quoted_at: '2026-10-22T10:00:00+08:00',
  status: 'online',
  sort: 10,
  start_at: null,
  end_at: null,
  invalid_reason: null,
  tags: ['新品', '大促', '数码'],
  created_by: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b05',
  created_at: '2026-10-20T10:00:00+08:00',
  updated_at: '2026-10-22T10:00:00+08:00',
};
const CANDIDATE: Candidate = {
  item_ref: 'v1.ref.sig',
  product_key: 'tb:new',
  platform: 'taobao',
  title: '收纳盒',
  image: null,
  price_fen: 990,
  coupon_fen: 0,
  final_price_fen: 990,
  quoted_at: '2026-10-22T10:00:00+08:00',
};

const ok = (data: unknown) => Response.json({ code: 0, msg: '', data, trace_id: 't' });
const no = (code: number, status: number, data: unknown = null) =>
  Response.json({ code, msg: '', data, trace_id: 't' }, { status });
const lost = (): never => {
  throw new TypeError('connection reset');
};

interface Call {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly body: unknown;
}

interface Server {
  pools: readonly Pool[];
  pool: Pool | undefined;
  items: readonly PoolItem[];
  /** Answers the next writes in turn. */
  readonly answers: ((call: Call) => Response)[];
  candidates: (call: Call) => Response;
  readonly calls: Call[];
}

function mount(element: ReactElement, given: Partial<Server> = {}): Server {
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
  const server: Server = {
    pools: [POOL],
    pool: POOL,
    items: [ITEM],
    answers: [],
    candidates: () => ok({ items: [CANDIDATE], next_cursor: null }),
    calls: [],
    ...given,
  };
  const page = <T,>(items: readonly T[]) =>
    ok({ items, page: 1, page_size: 20, total: items.length });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const call: Call = {
      method: init?.method?.toUpperCase() ?? 'GET',
      path: decodeURIComponent(url.pathname.replace('/admin/v1/product-pools', '')),
      query: Object.fromEntries(url.searchParams),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    server.calls.push(call);
    if (call.method !== 'GET') return server.answers.shift()!(call);
    if (call.path === '') return page(server.pools);
    if (call.path === '/candidates') return server.candidates(call);
    if (server.pool === undefined) return no(30701, 404);
    return call.path.endsWith('/items') ? page(server.items) : ok(server.pool);
  };
  render(
    <MemoryRouter>
      <Refine
        dataProvider={createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch,
          getToken: () => 'admin-token',
          onError: () => {},
        })}
        options={{ disableTelemetry: true }}
      >
        {element}
      </Refine>
    </MemoryRouter>,
  );
  return server;
}

const allowed = createAccessControl({ isSuper: false, permissions: ['content.pool'] });
const denied = createAccessControl({ isSuper: false, permissions: ['content.home'] });
const detail = (onName?: (name: string) => void) => (
  <PoolDetailPage access={allowed} poolId={ID} onName={onName} />
);

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
// The loading icon of a button leaves with a transition, which jsdom never ends.
async function press(name: string): Promise<void> {
  const target = await screen.findByRole('button', {
    name: (found) => found.replace(/^(loading|search) ?/, '') === name,
  });
  await act(async () => {
    fireEvent.click(target);
  });
}
async function type(label: string, value: string): Promise<void> {
  await act(async () => {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  });
}
const dialog = () => screen.queryByRole('dialog');
const closed = () => waitFor(() => expect(dialog()).toBeNull());
const writes = (server: Server) => server.calls.filter((call) => call.method !== 'GET');
const reads = (server: Server, path: string) =>
  server.calls.filter((call) => call.method === 'GET' && call.path === path);

const nameLabel = t.form.name;
const itemPath = `/${ID}/items/${ITEM.product_key}`;

it('[F1-10m-POOL-UNIT#13] 没有商品池权限：两页都只显示无权限，不发请求', () => {
  const server = mount(
    <>
      <PoolsPage access={denied} />
      <PoolDetailPage access={denied} poolId={ID} />
    </>,
  );
  expect(screen.getAllByText(componentsTexts.listState.forbidden)).toHaveLength(2);
  expect(server.calls).toEqual([]);
});

it('[F1-10m-POOL-UNIT#14] 新建：断线后锁定并原样重发同一编号；已存在时读回，算已新建', async () => {
  const server = mount(<PoolsPage access={allowed} />);
  await press(t.form.create);
  await type(nameLabel, ' 囤货 ');
  server.answers.push(lost, () => no(20902, 409, { resource: 'product_pool' }));
  await press(t.form.submitCreate);
  expect(await screen.findByText(t.write.unknown)).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>(nameLabel).disabled).toBe(true);
  expect(writes(server)).toHaveLength(1);

  server.pool = { ...POOL, name: '囤货' };
  await press(t.write.retry);
  expect(await screen.findByText(t.form.created('囤货'))).toBeTruthy();
  await closed();
  const [first, second] = writes(server);
  expect(first!.body).toEqual({
    pool_id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
    name: '囤货',
    status: 'active',
  });
  expect(second).toEqual(first);
  const { pool_id: created } = first!.body as { pool_id: string };
  expect(reads(server, `/${created}`)).toHaveLength(1);
});

it('[F1-10m-POOL-UNIT#15] 编辑池撞上别人的修改：改过的项保留，再保存用最新版本', async () => {
  const server = mount(<PoolsPage access={allowed} />);
  await press(t.editOf(POOL.name));
  await type(nameLabel, '我的名字');
  server.pool = { ...POOL, name: '别人的名字', status: 'disabled', revision: 4 };
  server.answers.push(
    () => no(20902, 409, { resource: 'product_pool' }),
    () => ok({ ...POOL, name: '我的名字', status: 'disabled', revision: 5 }),
  );
  await press(t.form.save);
  expect(await screen.findByText(t.form.conflict)).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>(nameLabel).value).toBe('我的名字');
  expect(screen.getByLabelText<HTMLInputElement>(t.form.statusOptions.disabled).checked).toBe(true);
  await press(t.form.save);
  await closed();
  expect(writes(server).map((call) => call.body)).toEqual([
    { name: '我的名字', expected_revision: 3 },
    { name: '我的名字', expected_revision: 4 },
  ]);
});

it('[F1-10m-POOL-UNIT#16] 编辑池结果未知后重发被答冲突：读回已是本次的值就算已保存', async () => {
  const server = mount(<PoolsPage access={allowed} />);
  await press(t.editOf(POOL.name));
  await type(nameLabel, '我的名字');
  server.answers.push(lost, () => no(20902, 409, { resource: 'product_pool' }));
  await press(t.form.save);
  await screen.findByText(t.write.unknown);
  server.pool = { ...POOL, name: '我的名字', revision: 4 };
  await press(t.write.retry);
  expect(await screen.findByText(t.form.saved('我的名字'))).toBeTruthy();
  await closed();
});

it('[F1-10m-POOL-UNIT#17] 详情：报出池名，商品按契约字段显示，标签最多露两个', async () => {
  const onName = vi.fn();
  mount(detail(onName), {
    items: [ITEM, { ...ITEM, product_key: 'tb:2', title: '纸巾', status: 'offline', tags: [] }],
  });
  expect(await screen.findByText(ITEM.title)).toBeTruthy();
  await waitFor(() => expect(onName).toHaveBeenCalledWith(POOL.name));
  const row = screen.getByText(ITEM.title).closest('tr')!;
  expect(within(row).getByText('¥1,229.90')).toBeTruthy();
  expect(within(row).getByText(t.items.coupon('¥10.00'))).toBeTruthy();
  expect(within(row).queryByText('数码')).toBeNull();
  expect(within(row).getByText(t.items.moreTags(1))).toBeTruthy();
  const offline = screen.getByText('纸巾').closest('tr')!;
  expect(within(offline).getByText(t.items.manual)).toBeTruthy();
  expect(within(offline).getByText(t.items.online)).toBeTruthy();
});

it('[F1-10m-POOL-UNIT#18] 池不存在时整页说明，不留可操作的按钮', async () => {
  mount(detail(), { pool: undefined });
  expect(await screen.findByText(t.detail.missingTitle)).toBeTruthy();
  expect(screen.queryByRole('button', { name: t.items.add })).toBeNull();
});

it('[F1-10m-POOL-UNIT#19] 标签筛选：点查询才请求，只有空格时就地提示且不请求', async () => {
  const server = mount(detail());
  await screen.findByText(ITEM.title);
  const path = `/${ID}/items`;
  await type(t.items.tag, ' 新品 ');
  expect(reads(server, path)).toHaveLength(1);
  await press(componentsTexts.filterBar.submit);
  await waitFor(() => expect(reads(server, path)).toHaveLength(2));
  expect(reads(server, path)[1]!.query).toEqual({ tag: '新品', page: '1', page_size: '20' });
  await type(t.items.tag, '  ');
  await press(componentsTexts.filterBar.submit);
  expect(await screen.findByText(t.items.tagInvalid)).toBeTruthy();
  expect(reads(server, path)).toHaveLength(2);
});

it('[F1-10m-POOL-UNIT#20] 编辑商品只发改过的排序；服务端拒绝标签时标在标签下，内容保留', async () => {
  const server = mount(detail());
  await press(t.editOf(ITEM.title));
  expect(button(t.itemForm.save).disabled).toBe(true);
  await type(t.settings.sort, '5');
  server.answers.push(
    () => no(20001, 400, { fields: ['tags'] }),
    () => ok({ ...ITEM, sort: 5 }),
  );
  await press(t.itemForm.save);
  expect(await screen.findByText(t.settings.tagsRefused)).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>(t.settings.sort).value).toBe('5');
  await press(t.itemForm.save);
  await closed();
  expect(writes(server)[1]).toMatchObject({ method: 'PATCH', path: itemPath, body: { sort: 5 } });
});

it('[F1-10m-POOL-UNIT#21] 上架复核没通过：弹窗留着写明原因，不说已上架；联盟没回应算明确失败', async () => {
  const offline: PoolItem = { ...ITEM, status: 'offline' };
  const server = mount(detail(), { items: [offline] });
  await press(t.items.actionOf(t.items.online, ITEM.title));
  server.answers.push(
    () => no(50401, 504),
    () => ok({ ...offline, invalid_reason: '联盟返回下架' }),
  );
  await press(t.action.online.submit);
  expect(await screen.findByText(t.errors.noAnswer)).toBeTruthy();
  await press(t.action.online.submit);
  expect(await screen.findByText(t.action.notPassed('联盟返回下架'))).toBeTruthy();
  expect(screen.queryByText(t.action.online.done(ITEM.title))).toBeNull();
  expect(writes(server).map((call) => call.body)).toEqual([
    { status: 'online' },
    { status: 'online' },
  ]);
});

it('[F1-10m-POOL-UNIT#22] 移除：断线后重发答不存在，算已移除；第一次就不存在则提示并刷新', async () => {
  const server = mount(detail());
  const remove = t.items.actionOf(t.items.remove, ITEM.title);
  await press(remove);
  server.answers.push(lost, () => no(30701, 404));
  await press(t.action.remove.submit);
  await screen.findByText(t.write.unknown);
  await press(t.write.retry);
  expect(await screen.findByText(t.action.remove.done(ITEM.title))).toBeTruthy();
  await closed();
  expect(writes(server).map(({ method, path }) => [method, path])).toEqual([
    ['DELETE', itemPath],
    ['DELETE', itemPath],
  ]);
  const before = reads(server, `/${ID}/items`).length;
  await press(remove);
  server.answers.push(() => no(30701, 404));
  await press(t.action.remove.submit);
  expect(await screen.findByText(t.items.gone)).toBeTruthy();
  await waitFor(() => expect(reads(server, `/${ID}/items`).length).toBe(before + 1));
});

it('[F1-10m-POOL-UNIT#23] 结果未知后的重发被拒绝，不当成前一次没生效：仍锁定，去列表核对会重读', async () => {
  const server = mount(detail());
  await press(t.items.actionOf(t.items.offline, ITEM.title));
  server.answers.push(lost, () => no(10403, 403));
  await press(t.action.offline.submit);
  await screen.findByText(t.write.unknown);
  await press(t.write.retry);
  expect(await screen.findByText(t.write.stillUnknown(t.errors.forbidden))).toBeTruthy();
  const before = reads(server, `/${ID}/items`).length;
  await press(t.write.check);
  await closed();
  await waitFor(() => expect(reads(server, `/${ID}/items`).length).toBe(before + 1));
});

async function search(keyword: string): Promise<void> {
  await type(t.add.keyword, keyword);
  await press(t.add.search);
}

it('[F1-10m-POOL-UNIT#24] 候选搜索入池：原样回传 item_ref 与设置，抽屉留着，该行标为已在池里', async () => {
  const server = mount(detail());
  await press(t.items.add);
  await search(' 收纳 ');
  expect(await screen.findByText(CANDIDATE.title)).toBeTruthy();
  expect(reads(server, '/candidates')[0]!.query).toEqual({ platform: 'taobao', q: '收纳' });
  await type(t.settings.sort, '7');
  const time = '2026-12-26T10:00:00+08:00';
  server.answers.push(() =>
    ok({ ...ITEM, ...CANDIDATE, item_ref: undefined, created_at: time, updated_at: time }),
  );
  await press(t.add.submitOf(CANDIDATE.title));
  expect(await screen.findByText(t.add.added(CANDIDATE.title))).toBeTruthy();
  expect(writes(server)[0]).toMatchObject({
    method: 'POST',
    path: `/${ID}/items`,
    body: { item_ref: 'v1.ref.sig', sort: 7, start_at: null, end_at: null },
  });
  expect(dialog()).not.toBeNull();
  expect(screen.getByText(t.add.already)).toBeTruthy();
  // Adding it again would overwrite it: asked first, nothing sent yet.
  await press(t.add.submitOf(CANDIDATE.title));
  expect(await screen.findByText(t.add.confirmText)).toBeTruthy();
  expect(writes(server)).toHaveLength(1);
});

it('[F1-10m-POOL-UNIT#25] 候选翻页带回游标，去掉重复；游标失效时清空结果并请重新搜索', async () => {
  const pages = [
    () => ok({ items: [CANDIDATE], next_cursor: 'c1' }),
    () =>
      ok({
        items: [CANDIDATE, { ...CANDIDATE, product_key: 'tb:3', title: '垃圾桶' }],
        next_cursor: 'c2',
      }),
    () => no(20001, 400, { fields: ['cursor'] }),
  ];
  const server = mount(detail(), { candidates: () => pages.shift()!() });
  await press(t.items.add);
  await search('收纳');
  await press(t.add.more);
  expect(await screen.findByText('垃圾桶')).toBeTruthy();
  expect(screen.getAllByText(CANDIDATE.title)).toHaveLength(1);
  expect(reads(server, '/candidates')[1]!.query).toEqual({
    platform: 'taobao',
    q: '收纳',
    cursor: 'c1',
  });
  await press(t.add.more);
  expect(await screen.findByText(t.add.searchExpired)).toBeTruthy();
  expect(screen.queryByText('垃圾桶')).toBeNull();
});

it('[F1-10m-POOL-UNIT#26] 链接入池：多件商品标在输入框下；覆盖但复核没通过时写明原因', async () => {
  const server = mount(detail());
  await press(t.items.add);
  await act(async () => {
    fireEvent.click(await screen.findByRole('tab', { name: t.add.tabs.link }));
  });
  const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: t.add.link });
  await press(t.add.submit);
  expect(await screen.findByText(t.add.linkRequired)).toBeTruthy();
  expect(writes(server)).toEqual([]);
  const paste = (value: string) =>
    act(async () => {
      fireEvent.change(box(), { target: { value } });
    });
  await paste(' 两个链接 ');
  server.answers.push(
    () => no(20001, 400, { fields: ['link_text'] }),
    () => ok({ ...ITEM, status: 'offline', invalid_reason: '联盟返回的价格异常' }),
  );
  await press(t.add.submit);
  expect(await screen.findByText(t.add.linkMany)).toBeTruthy();
  expect(box().value).toBe(' 两个链接 ');
  await paste('一个链接');
  await press(t.add.submit);
  expect(await screen.findByText(t.add.notPassed(ITEM.title, '联盟返回的价格异常'))).toBeTruthy();
  expect(box().value).toBe('');
  expect(writes(server)[1]!.body).toEqual({
    link_text: '一个链接',
    sort: 0,
    start_at: null,
    end_at: null,
  });
});

it('[F1-10n-REVIEW-UNIT#11] 商品的展示时段按注入的时钟判断；券后价缺失时显示占位，不报错', async () => {
  const end = Date.parse('2026-10-07T10:00:00+08:00');
  const item = { ...ITEM, status: 'online', start_at: null, end_at: new Date(end).toISOString() };
  const items = [{ ...item, final_price_fen: null }] as unknown as Server['items'];
  mount(<PoolDetailPage access={allowed} poolId={ID} clock={{ now: () => end }} />, { items });
  expect((await screen.findAllByText(componentsTexts.placeholder)).length).toBeGreaterThan(0);
  expect(screen.queryByText(t.items.over)).toBeNull();
  cleanup();
  mount(<PoolDetailPage access={allowed} poolId={ID} clock={{ now: () => end + 1 }} />, { items });
  expect(await screen.findByText(t.items.over)).toBeTruthy();
});

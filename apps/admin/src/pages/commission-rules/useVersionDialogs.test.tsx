// 撤销与删除的确认框，从真实的列表页 / 详情页打开；只有网络是假的。
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createDataProvider } from '../../providers/data/index.ts';
import type { Version } from './model.ts';

vi.setConfig({ testTimeout: 60_000 });
// The first mount loads antd and the shell; a cold start takes longer than the 1 s default.
configure({ asyncUtilTimeout: 10_000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const LIST = '/admin/v1/commission-rules';
const NOW = '2026-03-24T00:00:00+08:00';

function version(number: number, overrides: Partial<Version> = {}): Version {
  return {
    rule_version_id: `version-${number}`,
    version_no: number,
    note: null,
    status: 'published',
    effective_from: '2026-03-01T00:00:00+08:00',
    base_version_id: null,
    indirect_enabled: false,
    drafter_id: 'drafter',
    publisher_id: 'publisher',
    created_at: '2026-02-01T00:00:00+08:00',
    published_at: '2026-02-02T00:00:00+08:00',
    revoked_at: null,
    in_effect: false,
    ...overrides,
  };
}

const draft = (number: number, base: Version): Version =>
  version(number, {
    status: 'draft',
    effective_from: '2026-06-01T00:00:00+08:00',
    base_version_id: base.rule_version_id,
    publisher_id: null,
    published_at: null,
  });

const v2 = version(2, { in_effect: true });
const v3 = version(3, { effective_from: '2026-04-01T00:00:00+08:00' });
const v4: Version = { ...draft(4, v3), note: '草稿备注' };
const v6 = version(6, { effective_from: '2026-05-02T00:00:00+08:00' });
const v8 = version(8, { effective_from: '2026-06-01T00:00:00+08:00' });

const ok = (data: unknown): Response => Response.json({ code: 0, msg: '', data, trace_id: 't' });
const failed = (status: number, code: number): Response =>
  Response.json({ code, msg: '', data: null, trace_id: 't' }, { status });
const listOf = (items: readonly Version[]): Response =>
  ok({ items, page: 1, page_size: 200, total: items.length });

interface Call {
  readonly method: string;
  readonly path: string;
  readonly status: string | null;
  readonly page: number;
  readonly size: number;
}
type Reply = () => Response | Promise<Response>;

/** Answers from `versions` (newest first), except for the full readings and writes queued here. */
function createServer(versions: readonly Version[]) {
  const state = { versions };
  const calls: Call[] = [];
  const drafts: Reply[] = [];
  const published: Reply[] = [];
  const writes: Reply[] = [];
  const queueOf = ({ status, size }: Call): Reply[] | undefined => {
    if (size !== 200) return undefined;
    return status === 'draft' ? drafts : published;
  };
  const answer = (call: Call): Response | Promise<Response> => {
    if (call.method !== 'GET') return writes.shift()?.() ?? failed(500, 50001);
    if (call.path === LIST) {
      const { size } = call;
      const queued = queueOf(call)?.shift();
      if (queued !== undefined) return queued();
      const rows = state.versions.filter(
        (row) => call.status === null || row.status === call.status,
      );
      const start = (call.page - 1) * size;
      return ok({
        items: rows.slice(start, start + size),
        page: call.page,
        page_size: size,
        total: rows.length,
      });
    }
    const found = state.versions.find((row) => call.path === `${LIST}/${row.rule_version_id}`);
    return found === undefined ? failed(500, 50001) : ok({ ...found, rules: [], reserves: [] });
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const call: Call = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: url.pathname,
      status: url.searchParams.get('status'),
      page: Number(url.searchParams.get('page') ?? 1),
      size: Number(url.searchParams.get('page_size') ?? 20),
    };
    calls.push(call);
    return answer(call);
  };
  return {
    state,
    drafts,
    published,
    writes,
    fetch,
    publishedReads: () =>
      calls.filter(({ status, size }) => status === 'published' && size === 200).length,
    draftPages: () => calls.filter(({ status }) => status === 'draft').map(({ page }) => page),
    sentWrites: () =>
      calls.filter(({ method }) => method !== 'GET').map(({ method, path }) => [method, path]),
  };
}
type Server = ReturnType<typeof createServer>;

async function mount(server: Server, route = 'commission-rules', strict = false): Promise<void> {
  // antd reads breakpoints through matchMedia, which jsdom does not provide.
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
  await act(async () => {
    const shell = createAdminShell({
      router: 'memory',
      permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
      account: { username: 'ops-yi', displayName: 'ops-yi' },
      environment: 'test',
      onLogout: () => {},
      initialRoute: { menuId: route },
      clock: { now: () => Date.parse(NOW) },
      dataProvider: createDataProvider({
        baseUrl: 'https://admin.example.test',
        fetch: server.fetch,
        getToken: () => 'admin-token',
        onError: () => {},
      }),
    });
    render(strict ? <StrictMode>{shell}</StrictMode> : shell);
  });
}

const textOf = (node: Element): string => node.textContent ?? '';
const pageText = (): string => textOf(document.body);
const dialog = (): HTMLElement => screen.getByRole('dialog');
const labels = (root: Element): string[] => [...root.querySelectorAll('button')].map(textOf);
function button(root: Element, name: string): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].filter((node) => textOf(node) === name);
  if (found.length !== 1) throw new Error(`${found.length} buttons 「${name}」`);
  return found[0]!;
}
const press = (root: Element, name: string): Promise<void> =>
  act(async () => {
    fireEvent.click(button(root, name));
  });

function row(item: Version): HTMLElement {
  const found = [...document.querySelectorAll<HTMLTableRowElement>('main tbody tr')].find((line) =>
    textOf(line.cells[0] ?? line).startsWith(`v${item.version_no}`),
  );
  if (found === undefined) throw new Error(`v${item.version_no} is not in the list`);
  return found;
}
function strip(item: Version): HTMLElement {
  const name = `待生效版本 v${item.version_no}`;
  const found = document.querySelector<HTMLElement>(`[role="region"][aria-label="${name}"]`);
  if (found === null) throw new Error(`${name} is not shown`);
  return found;
}

/** Opens the dialog with the button `name` found in `where()`. */
async function open(where: () => Element, name: string): Promise<void> {
  await waitFor(() => button(where(), name));
  await press(where(), name);
  await waitFor(dialog);
}
const noDialog = (): void => {
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(pageText()).not.toContain('确认撤销');
};
/** Gives an answer that arrived all the time it needs to show. */
const arrive = (answer: PromiseWithResolvers<Response>, response: Response): Promise<void> =>
  act(async () => {
    answer.resolve(response);
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
const main = (): Element => document.querySelector('main') ?? document.body;

const REVOKED_V3: Version = { ...v3, status: 'revoked', revoked_at: NOW };

it.each([
  ['撤销', '没有内容', null],
  ['撤销', '编号不符', { ...REVOKED_V3, rule_version_id: 'version-9' }],
  ['撤销', '仍是已发布', v3],
  ['删除草稿', '没有内容', null],
  ['删除草稿', '编号不符', { rule_version_id: 'version-9', deleted_at: NOW }],
  ['删除草稿', '没有删除时间', { rule_version_id: v4.rule_version_id }],
] as const)(
  '[AC-F1-08cj-UNIT#35] %s 得到成功回答但%s：结果未知，只能核对，不报成功、不重发',
  async (entry, _case, data) => {
    const revoking = entry === '撤销';
    const item = revoking ? v3 : v4;
    const confirm = revoking ? '确认撤销' : '删除';
    const done = revoking ? '已撤销 v3' : '已删除草稿 v4';
    const sent = revoking
      ? [['POST', `${LIST}/version-3/revoke`]]
      : [['DELETE', `${LIST}/version-4`]];
    const server = createServer([v4, v3, v2]);
    server.writes.push(() => ok(data));
    await mount(server);
    await open(() => row(item), entry);
    await press(dialog(), confirm);
    await waitFor(() => expect(labels(dialog())).toEqual(['刷新列表核对']));
    expect(textOf(dialog())).toContain('没拿到服务器的明确结果，不知道');
    expect(pageText()).not.toContain(done);
    expect(server.sentWrites()).toEqual(sent);

    // The detail says that nothing was changed: the operator may confirm again.
    await press(dialog(), '刷新列表核对');
    await waitFor(() => expect(textOf(dialog())).toContain('核对过了'));
    // A revocation is looked up again first.
    await waitFor(() => expect(button(dialog(), confirm).disabled).toBe(false));
    expect(pageText()).not.toContain(done);
    expect(server.sentWrites()).toEqual(sent);
  },
);

it.each([
  [
    '后面没有更晚的版本',
    [v4, v3, v2],
    '；2026-04-01 00:00:00 起付款的订单仍按 v2 计算。只有到生效时间之前才能撤销。',
  ],
  [
    '后面还有两个更晚的版本，只写到紧接着的那一版生效之前',
    [v8, v6, v4, v3, v2],
    '；2026-04-01 00:00:00 起、2026-05-02 00:00:00 之前付款的订单按 v2 计算；2026-05-02 00:00:00 起付款的订单不受这次撤销影响。只有到生效时间之前才能撤销。',
  ],
  ['前面没有已发布版本', [v4, v3], '不会再生效。只有到生效时间之前才能撤销。'],
] as const)('[AC-F1-08cj-UNIT#36] 撤销说明：%s', async (_case, versions, text) => {
  await mount(createServer(versions));
  await open(() => row(v3), '撤销');
  expect(textOf(dialog())).toContain(text);
  // Which version applies after that is not said: more than one may follow.
  expect(textOf(dialog())).not.toMatch(/v[68]/);
});

it('[AC-F1-08cj-UNIT#37] 列表筛成「已发布」时，从待生效条撤销仍查得到受影响草稿；查完之前没有对话框、不能确认', async () => {
  const server = createServer([v4, v3, v2]);
  await mount(server);
  await waitFor(() => row(v4));
  await act(async () => {
    fireEvent.mouseDown(screen.getByRole('combobox', { name: /状态/ }));
  });
  const option = await waitFor(() => {
    const found = [...document.querySelectorAll('.ant-select-item-option-content')].find(
      (node) => textOf(node) === '已发布',
    );
    if (found === undefined) throw new Error('option is not shown');
    return found;
  });
  await act(async () => {
    fireEvent.click(option);
  });
  await press(main(), '查询');
  await waitFor(() => expect(textOf(main())).not.toContain('草稿备注'));

  const answer = Promise.withResolvers<Response>();
  server.drafts.push(() => answer.promise);
  await press(strip(v3), '撤销');
  await waitFor(() => expect(server.draftPages()).toEqual([1]));
  noDialog();
  await act(async () => answer.resolve(listOf([v4])));
  // The first thing it shows has the affected drafts in it.
  const opened = await waitFor(dialog);
  expect(textOf(opened)).toContain('会影响草稿 v4');
  expect(button(opened, '确认撤销').disabled).toBe(false);
  expect(labels(opened)).not.toContain('重新查');
  expect(server.sentWrites()).toEqual([]);
});

it('[AC-F1-08cj-UNIT#38] 从详情页撤销也把草稿全部读完：受影响的在第 2 页照样列出，别的草稿不列', async () => {
  const others = Array.from({ length: 200 }, (_, index) => draft(300 - index, v2));
  const server = createServer([...others, v4, v3, v2]);
  await mount(server, 'commission-rules/version-3');
  await open(main, '撤销');
  expect(textOf(dialog())).toContain('会影响草稿 v4');
  expect(textOf(dialog())).toContain('草稿 v4 以 v3 为基准');
  expect(textOf(dialog())).not.toContain('v300');
  expect(server.draftPages()).toEqual([1, 2, 1, 2]);
});

it('[AC-F1-08cj-UNIT#39] 草稿没读到时写明没查到，不拦确认；【重新查】期间不能确认，查完列出受影响草稿', async () => {
  const server = createServer([v4, v3, v2]);
  server.drafts.push(() => failed(500, 50001));
  await mount(server, 'commission-rules/version-3');
  await open(main, '撤销');
  expect(textOf(dialog())).toContain('没查到哪些草稿会受影响');
  expect(textOf(dialog())).toContain('以 v3 为基准的草稿，撤销后都不能发布，要重新新建');
  expect(textOf(dialog())).not.toContain('会影响草稿');
  expect(textOf(dialog())).not.toContain('版本没能重新核对');
  expect(button(dialog(), '确认撤销').disabled).toBe(false);

  // Once more in vain: the confirm button is given back all the same.
  for (const reply of [failed(500, 50001), listOf([v4])]) {
    const answer = Promise.withResolvers<Response>();
    server.drafts.push(() => answer.promise);
    await press(dialog(), '重新查');
    expect(textOf(dialog())).toContain('正在重新查');
    expect(button(dialog(), '确认撤销').disabled).toBe(true);
    expect(button(dialog(), '重新查').disabled).toBe(true);
    await act(async () => answer.resolve(reply));
    await waitFor(() => expect(textOf(dialog())).not.toContain('正在重新查'));
    expect(button(dialog(), '确认撤销').disabled).toBe(false);
  }
  expect(textOf(dialog())).toContain('会影响草稿 v4');
  expect(textOf(dialog())).not.toContain('没查到哪些草稿会受影响');
  expect(labels(dialog())).not.toContain('重新查');
  expect(server.draftPages()).toEqual([1, 1, 1]);
  expect(server.sentWrites()).toEqual([]);
});

it('[AC-F1-08cj-UNIT#41] 后面还有更晚的已发布版本时，不说草稿受这次撤销影响；草稿没读到仍写明没查到、可以重新查', async () => {
  const server = createServer([v6, v4, v3, v2]);
  await mount(server);
  await open(() => row(v3), '撤销');
  expect(textOf(dialog())).toContain('不会再生效');
  expect(textOf(dialog())).not.toContain('会影响草稿');
  await press(dialog(), '取消');
  await waitFor(noDialog);

  server.drafts.push(() => failed(500, 50001));
  await open(() => row(v3), '撤销');
  expect(textOf(dialog())).toContain('没查到哪些草稿会受影响');
  expect(button(dialog(), '重新查').disabled).toBe(false);
});

it('[AC-F1-08cj-UNIT#42] 撤销被拒、回到确认时保留已查到的内容，不再读一遍，可以再确认', async () => {
  const server = createServer([v4, v3, v2]);
  server.writes.push(() => failed(409, 40901));
  await mount(server);
  await open(() => row(v3), '撤销');
  await press(dialog(), '确认撤销');
  await waitFor(() => expect(textOf(dialog())).toContain('出了点问题，请稍后再试'));
  expect(textOf(dialog())).toContain('会影响草稿 v4');
  expect(button(dialog(), '确认撤销').disabled).toBe(false);
  expect(server.draftPages()).toEqual([1]);
  expect(server.sentWrites()).toHaveLength(1);
});

it('[AC-F1-08cj-UNIT#53] 打开页面后别人又发布了更晚的版本：说明按重新读到的写，不按页面上的旧数据', async () => {
  const server = createServer([v4, v3, v2]);
  await mount(server);
  await waitFor(() => button(row(v3), '撤销'));
  server.state.versions = [v6, v4, v3, v2];
  await open(() => row(v3), '撤销');
  expect(textOf(dialog())).toContain(
    '2026-04-01 00:00:00 起、2026-05-02 00:00:00 之前付款的订单按 v2 计算；2026-05-02 00:00:00 起付款的订单不受这次撤销影响',
  );
  expect(textOf(dialog())).not.toContain('会影响草稿');
});

it('[AC-F1-08cj-UNIT#54] 版本没能重新核对：按页面上已有的写并写明可能不准，不拦确认；【重新查】后说明与草稿一起换新', async () => {
  const server = createServer([v4, v3, v2]);
  await mount(server);
  await waitFor(() => button(strip(v3), '撤销'));
  server.state.versions = [v6, v4, v3, v2];
  server.published.push(() => failed(500, 50001));
  await open(() => strip(v3), '撤销');
  expect(textOf(dialog())).toContain('版本没能重新核对，下面按打开页面时读到的写，可能不准');
  expect(textOf(dialog())).not.toContain('以上是刚才查到的情况');
  expect(textOf(dialog())).toContain('2026-04-01 00:00:00 起付款的订单仍按 v2 计算');
  expect(textOf(dialog())).toContain('会影响草稿 v4');
  expect(button(dialog(), '确认撤销').disabled).toBe(false);
  await press(dialog(), '重新查');
  await waitFor(() =>
    expect(textOf(dialog())).toContain('2026-05-02 00:00:00 起付款的订单不受这次撤销影响'),
  );
  expect(textOf(dialog())).not.toContain('版本没能重新核对');
  expect(textOf(dialog())).not.toContain('会影响草稿');
  expect(labels(dialog())).not.toContain('重新查');
  // Checked just now, and it says so.
  expect(textOf(dialog())).toContain(
    '以上是刚才查到的情况；之后别人再新建草稿、发布或撤销，以实际为准。',
  );
});

it('[AC-F1-08cj-UNIT#55] 两样都等不到回答：满 10 秒也打开对话框，写明没查到，可以确认也可以重新查', async () => {
  const server = createServer([v4, v3, v2]);
  await mount(server);
  await waitFor(() => button(row(v3), '撤销'));
  const never = new Promise<Response>(() => {});
  server.published.push(() => never);
  server.drafts.push(() => never);
  const wait = (ms: number): Promise<void> =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await press(row(v3), '撤销');
    await wait(9_999);
    noDialog();
    await wait(1);
    expect(textOf(dialog())).toContain('版本没能重新核对');
    expect(textOf(dialog())).toContain('没查到哪些草稿会受影响');
    expect(textOf(dialog())).toContain('2026-04-01 00:00:00 起付款的订单仍按 v2 计算');
    expect(button(dialog(), '确认撤销').disabled).toBe(false);
    expect(button(dialog(), '重新查').disabled).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it('[AC-F1-08cj-UNIT#56] 同一刻连点【撤销】只查一次、只开一个框；严格模式下也只发一次撤销', async () => {
  const server = createServer([v4, v3, v2]);
  server.writes.push(() => ok(REVOKED_V3));
  await mount(server, 'commission-rules', true);
  await waitFor(() => button(row(v3), '撤销'));
  const before = server.publishedReads();
  await act(async () => {
    const entry = button(row(v3), '撤销');
    fireEvent.click(entry);
    fireEvent.click(entry);
  });
  await waitFor(dialog);
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(server.publishedReads()).toBe(before + 1);
  expect(server.draftPages()).toEqual([1]);
  await press(dialog(), '确认撤销');
  await waitFor(() => expect(pageText()).toContain('已撤销 v3'));
  expect(server.sentWrites()).toEqual([['POST', `${LIST}/version-3/revoke`]]);
});

it('[AC-F1-08cj-UNIT#57] 查的过程中离开页面：晚到的结果不打开对话框', async () => {
  const server = createServer([v4, v3, v2]);
  await mount(server);
  await waitFor(() => button(row(v3), '撤销'));
  const answer = Promise.withResolvers<Response>();
  server.drafts.push(() => answer.promise);
  await press(row(v3), '撤销');
  await waitFor(() => expect(server.draftPages()).toEqual([1]));
  await press(row(v2), '查看');
  await waitFor(() => expect(textOf(main())).toContain('保存时间'));
  await arrive(answer, listOf([v4]));
  noDialog();
});

it('[AC-F1-08cj-UNIT#58] 查的过程中又点了别的入口：以后点的为准，先前的结果丢掉', async () => {
  const server = createServer([v6, v4, v3, v2]);
  await mount(server);
  await waitFor(() => button(row(v3), '撤销'));

  const first = Promise.withResolvers<Response>();
  server.drafts.push(() => first.promise);
  await press(row(v3), '撤销');
  await open(() => row(v4), '删除草稿');
  expect(textOf(dialog())).toContain('删除草稿 v4');
  await arrive(first, listOf([v4]));
  expect(textOf(dialog())).toContain('删除草稿 v4');
  expect(pageText()).not.toContain('确认撤销');
  await press(dialog(), '取消');
  await waitFor(noDialog);

  const second = Promise.withResolvers<Response>();
  server.drafts.push(() => second.promise);
  await press(row(v3), '撤销');
  await open(() => row(v6), '撤销');
  expect(textOf(dialog())).toContain('撤销待生效版本 v6');
  await arrive(second, listOf([v4]));
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(textOf(dialog())).toContain('撤销待生效版本 v6');
  expect(textOf(dialog())).toContain('2026-05-02 00:00:00 起付款的订单仍按 v3 计算');
  expect(server.sentWrites()).toEqual([]);
});

it('[AC-F1-08cj-UNIT#59] 读页面时正好跨过生效时刻：状态以全部已发布版本那次读取为准；重新读到它已生效就不给确认', async () => {
  // The list page was read after v3 took effect, the full reading before.
  const server = createServer([v4, { ...v3, in_effect: true }, { ...v2, in_effect: false }]);
  server.published.push(() => listOf([v3, v2]));
  await mount(server);
  await waitFor(() => button(row(v3), '撤销'));
  expect(textOf(row(v3))).toContain('待生效');
  expect(textOf(row(v2))).toContain('生效中');

  await open(() => row(v3), '撤销');
  expect(textOf(dialog())).toContain('v3 已经到生效时间，不能撤销');
  expect(labels(dialog())).toEqual(['关闭']);
  await press(dialog(), '关闭');
  await waitFor(() => expect(textOf(row(v3))).toContain('生效中'));
  expect(textOf(row(v2))).toContain('已被取代');
  expect(server.sentWrites()).toEqual([]);
});

it('[AC-F1-08cj-UNIT#60] 重新读到它已经被别人撤销：写明状态变了，不给确认，关闭后刷新', async () => {
  const server = createServer([v4, v3, v2]);
  await mount(server);
  await waitFor(() => button(row(v3), '撤销'));
  server.state.versions = [v4, REVOKED_V3, v2];
  await open(() => row(v3), '撤销');
  expect(textOf(dialog())).toContain('v3 的状态已经变了，请刷新列表');
  expect(labels(dialog())).toEqual(['刷新列表']);
  await press(dialog(), '刷新列表');
  await waitFor(() => expect(textOf(row(v3))).toContain('已撤销'));
  expect(server.sentWrites()).toEqual([]);
});

/** Published after v3, and revoked by someone else later on. */
const next = version(4, { effective_from: '2026-05-02T00:00:00+08:00' });
const nextRevoked: Version = { ...next, status: 'revoked', revoked_at: NOW };
const v5 = draft(5, v3);

it('[AC-F1-08cj-UNIT#65] 先读到后面还有 v4、草稿没读到；v4 被撤、又有了以 v3 为基准的 v5 后【重新查】，这次版本没读到：列出 v5、写明可能不准、仍能重新查', async () => {
  const server = createServer([next, v3, v2]);
  server.drafts.push(() => failed(500, 50001));
  await mount(server);
  await open(() => row(v3), '撤销');
  expect(textOf(dialog())).toContain('2026-05-02 00:00:00 起付款的订单不受这次撤销影响');
  expect(textOf(dialog())).toContain('没查到哪些草稿会受影响');

  server.state.versions = [v5, nextRevoked, v3, v2];
  server.published.push(() => failed(500, 50001));
  await press(dialog(), '重新查');
  await waitFor(() => expect(textOf(dialog())).toContain('会影响草稿 v5'));
  expect(textOf(dialog())).toContain('版本没能重新核对，下面按打开页面时读到的写，可能不准');
  expect(button(dialog(), '重新查').disabled).toBe(false);
  expect(button(dialog(), '确认撤销').disabled).toBe(false);

  await press(dialog(), '重新查');
  await waitFor(() => expect(labels(dialog())).not.toContain('重新查'));
  expect(textOf(dialog())).toContain('2026-04-01 00:00:00 起付款的订单仍按 v2 计算');
  expect(textOf(dialog())).toContain('会影响草稿 v5');
  expect(textOf(dialog())).not.toContain('版本没能重新核对');
  expect(server.sentWrites()).toEqual([]);
});

it('[AC-F1-08cj-UNIT#66] 反过来：先读到草稿、版本没读到，【重新查】时版本读到、草稿没读到：写明没查到，不沿用旧草稿', async () => {
  const server = createServer([v4, v3, v2]);
  await mount(server);
  await waitFor(() => button(row(v3), '撤销'));
  server.published.push(() => failed(500, 50001));
  await open(() => row(v3), '撤销');
  expect(textOf(dialog())).toContain('会影响草稿 v4');

  server.drafts.push(() => failed(500, 50001));
  await press(dialog(), '重新查');
  await waitFor(() => expect(textOf(dialog())).toContain('没查到哪些草稿会受影响'));
  expect(textOf(dialog())).not.toContain('会影响草稿');
  expect(textOf(dialog())).not.toContain('草稿 v4');
  expect(textOf(dialog())).not.toContain('版本没能重新核对');
  expect(button(dialog(), '重新查').disabled).toBe(false);
  expect(server.sentWrites()).toEqual([]);
});

/**
 * Revokes v3 from its row without an answer, then finds by a check that it is not revoked. By then
 * `versions` is what the server has. Returns while the drafts are being looked up again.
 */
async function checkUnrevoked(
  server: Server,
  versions: readonly Version[],
): Promise<PromiseWithResolvers<Response>> {
  server.writes.push(() => Promise.reject(new Error('connection lost')));
  await mount(server);
  await open(() => row(v3), '撤销');
  await press(dialog(), '确认撤销');
  await waitFor(() => expect(labels(dialog())).toEqual(['刷新列表核对']));
  server.state.versions = versions;
  const again = Promise.withResolvers<Response>();
  server.drafts.push(() => again.promise);
  const before = server.draftPages().length;
  await press(dialog(), '刷新列表核对');
  await waitFor(() => {
    expect(server.draftPages()).toHaveLength(before + 1);
    expect(textOf(dialog())).toContain('正在重新查');
  });
  expect(textOf(dialog())).toContain('核对过了，v3 现在还没有撤销');
  expect(button(dialog(), '确认撤销').disabled).toBe(true);
  return again;
}
const ONE_REVOCATION = [['POST', `${LIST}/version-3/revoke`]];

it('[AC-F1-08cj-UNIT#67] 核对后还没撤销：自动再查一次影响，查完才能确认，内容换成这次的；撤销不重发', async () => {
  const server = createServer([v4, v3, v2]);
  const again = await checkUnrevoked(server, [v5, v4, v3, v2]);
  // It cannot be confirmed by a click on the button either.
  await press(dialog(), '确认撤销');
  await act(async () => again.resolve(listOf([v5, v4])));
  await waitFor(() => expect(button(dialog(), '确认撤销').disabled).toBe(false));
  expect(textOf(dialog())).toContain('会影响草稿 v5、v4');
  expect(textOf(dialog())).not.toContain('正在重新查');
  expect(labels(dialog())).not.toContain('重新查');
  expect(server.draftPages()).toEqual([1, 1]);
  expect(server.sentWrites()).toEqual(ONE_REVOCATION);
});

it('[AC-F1-08cj-UNIT#68] 核对后自动再查没读到：恢复确认，写明没查到，不留当初查到的草稿；撤销不重发', async () => {
  const server = createServer([v4, v3, v2]);
  const again = await checkUnrevoked(server, [v4, v3, v2]);
  await act(async () => again.resolve(failed(500, 50001)));
  await waitFor(() => expect(button(dialog(), '确认撤销').disabled).toBe(false));
  expect(textOf(dialog())).toContain('没查到哪些草稿会受影响');
  expect(textOf(dialog())).not.toContain('会影响草稿');
  expect(textOf(dialog())).not.toContain('正在重新查');
  expect(button(dialog(), '重新查').disabled).toBe(false);
  expect(server.draftPages()).toEqual([1, 1]);
  expect(server.sentWrites()).toEqual(ONE_REVOCATION);
});

it('[AC-F1-08cj-UNIT#69] 核对后自动再查，查出它已经生效：直接写明不能撤销，不再给确认', async () => {
  const server = createServer([v4, v3, v2]);
  const again = await checkUnrevoked(server, [
    v4,
    { ...v3, in_effect: true },
    { ...v2, in_effect: false },
  ]);
  await act(async () => again.resolve(listOf([v4])));
  await waitFor(() => expect(textOf(dialog())).toContain('v3 已经到生效时间，不能撤销'));
  expect(labels(dialog())).toEqual(['关闭']);
  expect(server.sentWrites()).toEqual(ONE_REVOCATION);
});

it('[AC-F1-08cj-UNIT#70] 自动再查期间关掉对话框：晚到的结果丢掉，不再打开', async () => {
  const server = createServer([v4, v3, v2]);
  const again = await checkUnrevoked(server, [v4, v3, v2]);
  await press(dialog(), '取消');
  await waitFor(noDialog);
  await arrive(again, listOf([v4]));
  noDialog();
  expect(server.sentWrites()).toEqual(ONE_REVOCATION);
});

it('[AC-F1-08cj-UNIT#71] 自动再查期间又点了别的撤销入口：先前的框一直不能确认，查完换成后点的那个', async () => {
  const server = createServer([v6, v4, v3, v2]);
  const first = await checkUnrevoked(server, [v6, v4, v3, v2]);
  const second = Promise.withResolvers<Response>();
  server.drafts.push(() => second.promise);
  await press(row(v6), '撤销');
  await arrive(first, listOf([v4]));
  expect(textOf(dialog())).toContain('撤销待生效版本 v3');
  expect(button(dialog(), '确认撤销').disabled).toBe(true);
  await act(async () => second.resolve(listOf([v4])));
  await waitFor(() => expect(textOf(dialog())).toContain('撤销待生效版本 v6'));
  expect(button(dialog(), '确认撤销').disabled).toBe(false);
  expect(server.sentWrites()).toEqual(ONE_REVOCATION);
});

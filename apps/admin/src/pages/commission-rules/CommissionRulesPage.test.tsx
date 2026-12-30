// 从后台外壳里走一遍分佣规则页：改比例、自动保存、撤销、没保存成、只读和修改记录；只有网络是假的。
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
import { LEVELS, ORDER_TYPES, type Rule, type VersionDetail } from './model.ts';

vi.setConfig({ testTimeout: 60_000 });
// The first mount loads antd and the shell; a cold start takes longer than the 1 s default.
configure({ asyncUtilTimeout: 10_000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const LIST = '/admin/v1/commission-rules';
const ok = (data: unknown): Response => Response.json({ code: 0, msg: '', data, trace_id: 't' });
const failed = (code: number, data: unknown = null): Response =>
  Response.json({ code, msg: '', data, trace_id: 't' }, { status: 400 });

const rulesOf = (own: number): Rule[] =>
  (['taobao', 'jd'] as const).flatMap((platform) =>
    LEVELS.flatMap((level) =>
      ORDER_TYPES.map((order_type) => ({
        platform,
        level,
        order_type,
        r_own_bp: own,
        r_direct_bp: 1000,
        r_indirect_bp: 0,
      })),
    ),
  );
function detail(number: number, overrides: Partial<VersionDetail> = {}): VersionDetail {
  return {
    rule_version_id: `version-${number}`,
    version_no: number,
    note: null,
    status: 'published',
    effective_from: `2026-03-0${number}T00:00:00+08:00`,
    base_version_id: null,
    indirect_enabled: false,
    drafter_id: 'drafter',
    publisher_id: 'publisher',
    created_at: '2026-02-01T00:00:00+08:00',
    published_at: `2026-03-0${number}T00:00:00+08:00`,
    revoked_at: null,
    in_effect: false,
    rules: rulesOf(5000),
    reserves: [
      { platform: 'taobao', reserve_bp: 1000 },
      { platform: 'jd', reserve_bp: 1000 },
    ],
    ...overrides,
  };
}
const TOTALS = {
  reserve_bp: 1000,
  reserve_fen: 0,
  own_fen: 0,
  direct_fen: 0,
  indirect_fen: 0,
  platform_retain_fen: 0,
};
const TRIAL = {
  trial_id: 'trial-1',
  sample_from: '2026-03-17T00:00:00+08:00',
  sample_to: '2026-03-24T00:00:00+08:00',
  sample_count: 0,
  expires_at: '2026-03-24T00:10:00+08:00',
  report: { platforms: [{ platform: 'taobao', current: TOTALS, draft: TOTALS }] },
};

/** Keeps the versions as the real one does; `problems` and `base` say how the next save goes. */
function createServer(start: readonly VersionDetail[]) {
  const state = {
    versions: [...start],
    problems: [] as object[],
    outdated: false,
    denied: false,
    off: [] as string[],
  };
  const writes: { readonly step: string; readonly body: unknown }[] = [];
  const replace = (id: string, next: Partial<VersionDetail>): VersionDetail => {
    state.versions = state.versions.map((row) =>
      row.rule_version_id === id ? { ...row, ...next } : row,
    );
    return state.versions.find((row) => row.rule_version_id === id)!;
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    const [id = '', step = ''] = url.pathname.slice(LIST.length + 1).split('/');
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (method !== 'GET')
      writes.push({ step: step || (method === 'DELETE' ? 'delete' : 'save'), body });
    if (id === '' && method === 'POST') {
      if ((body as VersionDetail).reserves.some((row) => state.off.includes(row.platform)))
        return failed(20001, { reason: 'commission_rule_invalid', fields: ['reserves'] });
      const number = Math.max(0, ...state.versions.map((row) => row.version_no)) + 1;
      const draft = detail(number, {
        ...(body as Partial<VersionDetail>),
        status: 'draft',
        publisher_id: null,
        published_at: null,
      });
      state.versions.push(draft);
      return ok(draft);
    }
    if (id === '') {
      const status = url.searchParams.get('status');
      const items = state.versions.filter((row) => row.status === status);
      return ok({ items, page: 1, page_size: 200, total: items.length });
    }
    const found = state.versions.find((row) => row.rule_version_id === id);
    if (found === undefined) return failed(20001, { fields: ['rule_version_id'] });
    // Only drafts are checked or deleted.
    if ((step === 'validation' || method === 'DELETE') && found.status !== 'draft')
      return state.denied
        ? failed(10403, { reason: 'admin_permission_denied' })
        : failed(20902, { resource: 'commission_rule_version' });
    if (step === 'validation')
      return ok({ valid: state.problems.length === 0, problems: state.problems });
    if (step === 'trials')
      return state.outdated ? failed(20902, { reason: 'base_version_changed' }) : ok(TRIAL);
    if (step === 'revoke')
      return ok(replace(id, { status: 'revoked', revoked_at: '2026-03-24T00:00:00+08:00' }));
    if (step === 'publish') {
      state.versions = state.versions.map((row) => ({ ...row, in_effect: false }));
      const at = '2026-03-24T00:00:01+08:00';
      return ok(
        replace(id, {
          status: 'published',
          effective_from: at,
          published_at: at,
          publisher_id: 'publisher',
          in_effect: true,
        }),
      );
    }
    if (method === 'DELETE') {
      state.versions = state.versions.filter((row) => row !== found);
      return ok({ rule_version_id: id, deleted_at: '2026-03-24T00:00:00+08:00' });
    }
    return ok(found);
  };
  return { state, writes, fetch, steps: () => writes.map((write) => write.step) };
}
type Server = ReturnType<typeof createServer>;

async function mount(server: Server, route = 'commission-rules', permissions?: readonly string[]) {
  // antd reads breakpoints through matchMedia, which jsdom does not provide. Reduced motion: jsdom
  // runs no animation, so what is being closed would stay in the page.
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: media === '(prefers-reduced-motion: reduce)',
    media,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  }));
  await act(async () => {
    render(
      <StrictMode>
        {createAdminShell({
          router: 'memory',
          permissionsProvider: async () => ({
            isSuper: permissions === undefined,
            permissions: permissions ?? [],
          }),
          account: { username: 'ops-yi', displayName: 'ops-yi' },
          environment: 'test',
          onLogout: () => {},
          initialRoute: { menuId: route },
          dataProvider: createDataProvider({
            baseUrl: 'https://admin.example.test',
            fetch: server.fetch,
            getToken: () => 'admin-token',
            onError: () => {},
          }),
        })}
      </StrictMode>,
    );
  });
}

const textOf = (node: Element): string => node.textContent ?? '';
const main = (): Element => document.querySelector('main')!;
/** By its text: jsdom runs no animation, so the loading icon would stay in the accessible name. */
const button = (name: string): HTMLButtonElement =>
  screen.getByText(name, { selector: 'main button, main button *' }).closest('button')!;
const press = (name: string): Promise<void> =>
  act(async () => {
    fireEvent.click(button(name));
  });
const field = (name: string): HTMLInputElement => screen.getByLabelText<HTMLInputElement>(name);
const type = (name: string, value: string): Promise<void> =>
  act(async () => {
    fireEvent.change(field(name), { target: { value } });
  });
/** What was typed is saved once the field is left. */
const leave = (name: string): Promise<void> =>
  act(async () => {
    fireEvent.blur(field(name));
  });
const RESERVE = '京东 平台预留，百分比';
const OTHER = '淘宝 平台预留，百分比';
const OWN = '京东 自购 L2 本人 比例，百分比';
const inUse = detail(2, { in_effect: true });
const labelOf = (input: HTMLInputElement): string =>
  input.getAttribute('aria-label') ?? input.labels?.[0]?.textContent ?? '';

it('[F1-08czn-UNIT#21] 改一格离开：一次就生效，不问时间，表单换成新比例，记录多一条', async () => {
  const server = createServer([detail(1), inUse]);
  await mount(server);
  await waitFor(() => field(OWN));
  expect(screen.queryByText('保存', { selector: 'main button *' })).toBeNull();
  expect(textOf(main())).not.toMatch(/草稿|试算|发布|生效时间/);
  await type(OWN, '60.5');
  expect(textOf(main())).toContain('改了 1 处，还没保存');
  expect(server.steps()).toEqual([]);
  await leave(OWN);
  await waitFor(() => expect(document.body.textContent).toContain('已保存，已经生效'));
  await waitFor(() => expect(textOf(main())).toContain('v3'));
  expect(server.steps()).toEqual(['save', 'trials', 'publish']);
  expect(server.writes[0]?.body).toMatchObject({
    effective_from: null,
    base_version_id: 'version-2',
  });
  expect(field(OWN).value).toBe('60.50');
  expect(textOf(main())).not.toContain('还没保存');
  // And again at once, on the ratios just saved.
  await type(OWN, '61');
  await leave(OWN);
  await waitFor(() => expect(textOf(main())).toContain('v4'));
  expect(server.writes[3]?.body).toMatchObject({ base_version_id: 'version-3' });
});

it('[F1-08czn-UNIT#22] 合计超上限：没有保存、写明是哪里和合计，填的都在，改好能再存', async () => {
  const server = createServer([inUse]);
  server.state.problems = [{ code: 'total_ratio_exceeded', platform: 'jd', order_type: 'self' }];
  await mount(server);
  await waitFor(() => field(OWN));
  await type(OWN, '95');
  await leave(OWN);
  await waitFor(() => expect(textOf(main())).toContain('没有保存，比例没变'));
  expect(textOf(main())).toContain('本人最高 95.00% + 直推最高 10.00% + 间推最高 0.00% = 105.00%');
  expect(server.steps()).toEqual(['save', 'delete']);
  expect(field(OWN).value).toBe('95.00');
  expect(field(OWN).getAttribute('aria-invalid')).toBe('true');
  // The same is not sent again by itself.
  await leave(OWN);
  expect(server.steps()).toEqual(['save', 'delete']);
  server.state.problems = [];
  await type(OWN, '60');
  await leave(OWN);
  await waitFor(() => expect(textOf(main())).toContain('已保存，已经生效'));
});

it('[F1-08czn-UNIT#23] 别人刚改过：不覆盖，要重新加载才能再改', async () => {
  const server = createServer([inUse]);
  server.state.outdated = true;
  await mount(server);
  await waitFor(() => field(OWN));
  await type(OWN, '60');
  await leave(OWN);
  await waitFor(() => expect(textOf(main())).toContain('刚才有别人改过比例'));
  expect(field(OWN).disabled).toBe(true);
  server.state.versions = [detail(5, { in_effect: true, rules: rulesOf(4000) })];
  await press('重新加载');
  await waitFor(() => expect(field(OWN).value).toBe('40.00'));
  expect(field(OWN).disabled).toBe(false);
});

it('[F1-08czn-UNIT#41] 别人刚改过、填的没存上：离开前先问，留下则填的还在', async () => {
  const server = createServer([detail(1), inUse]);
  server.state.outdated = true;
  await mount(server);
  await waitFor(() => field(OWN));
  await type(OWN, '60');
  await leave(OWN);
  await waitFor(() => expect(textOf(main())).toContain('刚才有别人改过比例'));
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: '查看' })[1]!);
  });
  await waitFor(() => expect(document.body.textContent).toContain('离开后这些改动会丢失'));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '留下' }));
  });
  expect(field(OWN).value).toBe('60.00');
});

it('[F1-08czn-UNIT#42] 保存成功后马上再存、这次没存上：不再显示上一次的已保存', async () => {
  const server = createServer([inUse]);
  await mount(server);
  await waitFor(() => field(OWN));
  await type(OWN, '60');
  await leave(OWN);
  await waitFor(() => expect(textOf(main())).toContain('v3'));
  expect(document.body.textContent).toContain('已保存，已经生效');
  server.state.problems = [{ code: 'total_ratio_exceeded', platform: 'jd', order_type: 'self' }];
  await type(OWN, '95');
  await leave(OWN);
  await waitFor(() => expect(textOf(main())).toContain('没有保存，比例没变'));
  expect(document.body.textContent).not.toContain('已保存');
});

it('[F1-08czn-UNIT#43] 保存成功、新比例还没读回来：不再说还没保存', async () => {
  const server = createServer([inUse]);
  const gate = Promise.withResolvers<void>();
  const answer = server.fetch;
  await mount({
    ...server,
    fetch: async (input, init) => {
      if (server.steps().includes('publish') && new URL(String(input)).pathname === LIST)
        await gate.promise;
      return answer(input, init);
    },
  });
  await waitFor(() => field(OWN));
  await type(OWN, '60');
  await leave(OWN);
  await waitFor(() => expect(document.body.textContent).toContain('已保存，已经生效'));
  expect(textOf(main())).not.toContain('还没保存');
  await act(async () => gate.resolve());
  await waitFor(() => expect(textOf(main())).toContain('v3'));
});

it('[F1-08czn-UNIT#39] 核实不了有没有保存成功：不说已保存，也不说还没保存', async () => {
  const server = createServer([inUse]);
  server.state.denied = true;
  await mount(server);
  await waitFor(() => field(OWN));
  await type(OWN, '60');
  await leave(OWN);
  await waitFor(() => expect(textOf(main())).toContain('不确定是否保存成功'));
  expect(document.body.textContent).not.toMatch(/已保存|还没保存/);
  expect(field(OWN).disabled).toBe(true);
  // What is typed may still be needed: leaving asks, in words that fit.
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: '查看' })[0]!);
  });
  await waitFor(() => expect(document.body.textContent).toContain('这里填的内容会丢失'));
  expect(document.body.textContent).not.toMatch(/已保存|还没保存/);
});

it('[F1-08czn-UNIT#24] 填错、没填全都不保存；撤回改动就回到原来的', async () => {
  const server = createServer([inUse]);
  await mount(server);
  await waitFor(() => field(OWN));
  await type(OWN, '101');
  await leave(OWN);
  expect(textOf(main())).toContain('有填错的地方');
  await type(OWN, '');
  await leave(OWN);
  expect(textOf(main())).toContain('还有没填的比例');
  await press('撤回改动');
  expect(field(OWN).value).toBe('50.00');
  expect(server.steps()).toEqual([]);
});

it('[F1-08czn-UNIT#25] 以前定了时间的比例挡住保存；撤销后就能改', async () => {
  const waiting = detail(3, { effective_from: '2026-05-01T00:00:00+08:00', rules: rulesOf(7000) });
  const server = createServer([inUse, waiting]);
  await mount(server);
  await waitFor(() => expect(textOf(main())).toContain('2026-05-01 00:00:00 才开始用'));
  // What is shown is in use now, not the ratios that wait for their time.
  expect(field(OWN).value).toBe('50.00');
  expect(field(OWN).disabled).toBe(true);
  await press('撤销');
  const confirm = await waitFor(() => {
    const found = screen.getAllByRole('button', { name: '撤销' });
    expect(found).toHaveLength(2);
    return found.find((node) => !main().contains(node))!;
  });
  await act(async () => {
    fireEvent.click(confirm);
  });
  await waitFor(() => expect(textOf(main())).not.toContain('才开始用'));
  expect(server.steps()).toEqual(['revoke']);
  expect(field(OWN).value).toBe('50.00');
  expect(field(OWN).disabled).toBe(false);
});

it('[F1-08czn-UNIT#26] 只能查看的账号：看得到比例和记录，没有输入框和保存', async () => {
  await mount(createServer([inUse]), 'commission-rules', ['fund.view']);
  await waitFor(() => expect(textOf(main())).toContain('本人 50.00%'));
  expect(main().querySelector('input')).toBeNull();
  expect(textOf(main())).toContain('修改记录');
});

it('[F1-08czn-UNIT#27] 修改记录点查看：那一次的全部比例，只读', async () => {
  await mount(createServer([detail(1, { rules: rulesOf(4500) }), inUse]));
  await waitFor(() => field(OWN));
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: '查看' })[1]!);
  });
  await waitFor(() => expect(textOf(main())).toContain('本人 45.00%'));
  expect(textOf(main())).toContain('分佣规则 v1');
  expect(textOf(main())).toContain('以前用的');
  expect(main().querySelector('input')).toBeNull();
});

it('[F1-08czq-UNIT#3] 修改人显示账号名，查看里也是；名字查不到才显示编号', async () => {
  const named = detail(1, { publisher_id: 'account-one', publisher_name: '运营小林' });
  const gone = detail(2, { in_effect: true, publisher_id: 'account-two', publisher_name: null });
  await mount(createServer([named, gone]));
  await waitFor(() => expect(textOf(main())).toContain('运营小林'));
  expect(textOf(main())).not.toContain('account-one');
  expect(textOf(main())).toContain('account-two');
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: '查看' })[1]!);
  });
  await waitFor(() => expect(textOf(main())).toContain('分佣规则 v1'));
  expect(textOf(main())).toContain('运营小林');
});

it('[F1-08czn-UNIT#28] 一版都没有：填全就能保存第一组比例，不带基准', async () => {
  const server = createServer([]);
  await mount(server);
  await waitFor(() => field(OWN));
  expect(textOf(main())).toContain('还没有任何分佣比例');
  await type(OWN, '50');
  await leave(OWN);
  expect(textOf(main())).toContain('还有没填的比例');
  expect(server.steps()).toEqual([]);
  for (const input of main().querySelectorAll<HTMLInputElement>('input:not(:disabled)'))
    await act(async () => {
      fireEvent.change(input, { target: { value: '10' } });
    });
  expect(textOf(main())).not.toContain('原 ');
  await leave(OWN);
  await waitFor(() => expect(textOf(main())).toContain('v1'));
  expect(server.writes[0]?.body).toMatchObject({ base_version_id: null, indirect_enabled: false });
  expect(field(OWN).value).toBe('10.00');
});

it('[F1-08czn-UNIT#29] 只有还没到时间的一版：照样提示，能撤销', async () => {
  await mount(createServer([detail(3, { effective_from: '2026-05-01T00:00:00+08:00' })]));
  await waitFor(() => expect(textOf(main())).toContain('2026-05-01 00:00:00 才开始用'));
  expect(button('撤销').disabled).toBe(false);
});

it('[F1-08czn-UNIT#30] 开着页面等到了时间：自己重新读，换成新生效的比例', async () => {
  const waiting = detail(3, {
    effective_from: new Date(Date.now() + 1500).toISOString(),
    rules: rulesOf(7000),
  });
  const server = createServer([inUse, waiting]);
  await mount(server);
  await waitFor(() => expect(textOf(main())).toContain('才开始用'));
  server.state.versions = [
    { ...inUse, in_effect: false },
    { ...waiting, in_effect: true },
  ];
  await waitFor(() => expect(field(OWN).value).toBe('70.00'));
  expect(textOf(main())).not.toContain('才开始用');
});

it('[F1-08czn-UNIT#31] 有没保存的改动时点查看：先问，留下则填的还在', async () => {
  await mount(createServer([detail(1), inUse]));
  await waitFor(() => field(OWN));
  await type(OWN, '60');
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: '查看' })[1]!);
  });
  await waitFor(() => expect(document.body.textContent).toContain('有改动还没保存'));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '留下' }));
  });
  expect(field(OWN).value).toBe('60');
});

it('[F1-08czn-UNIT#32] 保存中要离开：说明离开不会取消保存', async () => {
  const server = createServer([detail(1), inUse]);
  const gate = Promise.withResolvers<void>();
  const answer = server.fetch;
  await mount({
    ...server,
    fetch: async (input, init) => {
      if (String(input).endsWith('/trials')) await gate.promise;
      return answer(input, init);
    },
  });
  await waitFor(() => field(OWN));
  await type(OWN, '60');
  await leave(OWN);
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: '查看' })[1]!);
  });
  await waitFor(() => expect(document.body.textContent).toContain('现在离开不会取消保存'));
  expect(document.body.textContent).not.toContain('离开后这些改动会丢失');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '留下' }));
    gate.resolve();
  });
  await waitFor(() => expect(textOf(main())).toContain('v3'));
});

it('[F1-08czn-UNIT#33] 保存中真的离开：保存照常做完，不留草稿', async () => {
  const server = createServer([detail(1), inUse]);
  const gate = Promise.withResolvers<void>();
  const answer = server.fetch;
  await mount({
    ...server,
    fetch: async (input, init) => {
      if (String(input).endsWith('/trials')) await gate.promise;
      return answer(input, init);
    },
  });
  await waitFor(() => field(OWN));
  await type(OWN, '60');
  await leave(OWN);
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: '查看' })[1]!);
  });
  await waitFor(() => expect(document.body.textContent).toContain('现在离开不会取消保存'));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '离开' }));
  });
  await waitFor(() => expect(main().querySelector('input')).toBeNull());
  await act(async () => gate.resolve());
  await waitFor(() => expect(server.steps()).toContain('publish'));
  expect(server.state.versions.filter((row) => row.status === 'draft')).toEqual([]);
});

it('[F1-08czn-UNIT#35] 只启用了京东：填了没启用的会说清楚，把它们清空就保存第一组', async () => {
  const server = createServer([]);
  server.state.off = ['taobao', 'pdd'];
  await mount(server);
  await waitFor(() => field(OWN));
  const fill = async (platform: string, value: string) => {
    for (const input of main().querySelectorAll<HTMLInputElement>('input:not(:disabled)'))
      if (labelOf(input).startsWith(platform))
        await act(async () => {
          fireEvent.change(input, { target: { value } });
        });
  };
  await fill('京东', '10');
  await leave(OWN);
  expect(server.steps()).toEqual([]);
  await fill('淘宝', '10');
  await fill('拼多多', '10');
  await leave(OWN);
  await waitFor(() => expect(textOf(main())).toContain('没启用的平台'));
  await fill('淘宝', '');
  await fill('拼多多', '');
  await leave(OWN);
  await waitFor(() => expect(textOf(main())).toContain('v1'));
  const body = server.writes.findLast((write) => write.step === 'save')?.body as VersionDetail;
  expect(body.reserves).toEqual([{ platform: 'jd', reserve_bp: 1000 }]);
  expect(body.rules).toHaveLength(6);
});

it('[F1-08czn-UNIT#36] 有还没到时间的比例：比例先不能改；电脑时间快很多也会一直重新读', async () => {
  const timers = vi.spyOn(globalThis, 'setTimeout');
  // Long past by the clock of this computer, still waiting by the server's.
  const waiting = detail(3, {
    effective_from: '2026-03-24T00:10:00+08:00',
    rules: rulesOf(7000),
  });
  const server = createServer([inUse, waiting]);
  await mount(server);
  await waitFor(() => expect(textOf(main())).toContain('才开始用'));
  expect(field(OWN).disabled).toBe(true);
  server.state.versions = [
    { ...inUse, in_effect: false },
    { ...waiting, in_effect: true },
  ];
  const again = timers.mock.calls.findLast(([, delay]) => delay === 30_000);
  timers.mockRestore();
  await act(async () => (again?.[0] as () => void)());
  await waitFor(() => expect(field(OWN).value).toBe('70.00'));
  expect(field(OWN).disabled).toBe(false);
});

/** Holds back the answers `slow` picks until they are let go, one after the other. */
function slowly(server: Server, slow: (url: string, method: string) => boolean) {
  const held: (() => void)[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const answer = await server.fetch(input, init);
    if (slow(String(input), init?.method ?? 'GET'))
      await new Promise<void>((resolve) => held.push(resolve));
    return answer;
  };
  return { held, server: { ...server, fetch } };
}

it('[F1-08czn-UNIT#37] 重新读得慢：读完之前不再安排下一次，不会把回答丢掉', async () => {
  const timers = vi.spyOn(globalThis, 'setTimeout');
  const again = () => timers.mock.calls.filter(([, delay]) => delay === 30_000);
  const waiting = detail(3, { effective_from: '2026-03-24T00:10:00+08:00' });
  let slow = false;
  const { held, server } = slowly(
    createServer([inUse, waiting]),
    (url) => slow && url.includes('status='),
  );
  await mount(server);
  await waitFor(() => expect(textOf(main())).toContain('才开始用'));
  slow = true;
  const before = again().length;
  await act(async () => (again().at(-1)![0] as () => void)());
  await waitFor(() => expect(held.length).toBeGreaterThan(0));
  expect(again()).toHaveLength(before);
  await act(async () => held.forEach((release) => release()));
  await waitFor(() => expect(again().length).toBeGreaterThan(before));
  timers.mockRestore();
});

it('[F1-08czn-UNIT#38] 撤销的回应来得比重新读还晚：不再刷新，刚填的还在', async () => {
  const timers = vi.spyOn(globalThis, 'setTimeout');
  const waiting = detail(3, { effective_from: '2026-03-24T00:10:00+08:00' });
  const { held, server } = slowly(createServer([inUse, waiting]), (url) => url.endsWith('/revoke'));
  await mount(server);
  await waitFor(() => expect(textOf(main())).toContain('才开始用'));
  const again = timers.mock.calls.findLast(([, delay]) => delay === 30_000);
  timers.mockRestore();
  await press('撤销');
  await act(async () => {
    fireEvent.click(await screen.findByText('撤销', { selector: '.ant-modal-confirm-btns *' }));
  });
  await waitFor(() => expect(held).toHaveLength(1));
  await act(async () => (again![0] as () => void)());
  await waitFor(() => expect(field(OWN).disabled).toBe(false));
  await type(OWN, '34.56');
  await act(async () => held[0]!());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(field(OWN).value).toBe('34.56');
});

it('[F1-08czp-UNIT#1] 保存中接着改：不丢、不同时存，第一次好了再按新的基准存一次', async () => {
  const { held, server } = slowly(createServer([inUse]), (url) => url.endsWith('/trials'));
  await mount(server);
  await waitFor(() => field(OWN));
  await type(OWN, '60');
  await leave(OWN);
  await waitFor(() => expect(held).toHaveLength(1));
  await type(RESERVE, '12');
  await leave(RESERVE);
  await type(OTHER, '7');
  expect(server.steps()).toEqual(['save', 'trials']);
  await act(async () => held[0]!());
  await waitFor(() => expect(held).toHaveLength(2), { timeout: 5000 });
  await act(async () => held[1]!());
  await waitFor(() => expect(textOf(main())).toContain('v4'));
  const second = server.writes.filter(({ step }) => step === 'save')[1]?.body as VersionDetail;
  expect(second.base_version_id).toBe('version-3');
  expect(second.reserves).toContainEqual({ platform: 'jd', reserve_bp: 1200 });
  // Not left yet, so not sent; reading again did not take it away.
  expect(second.reserves).toContainEqual({ platform: 'taobao', reserve_bp: 1000 });
  expect(field(OTHER).value).toBe('7');
  await waitFor(() => expect(textOf(main())).toContain('刚才离开的那处已保存'), { timeout: 5000 });
  expect(textOf(main())).toContain('改了 1 处，还没保存');
});

it('[F1-08czp-UNIT#2] 撤销：上一次的比例作为新版本再存一次，只能撤一次', async () => {
  const server = createServer([inUse]);
  await mount(server);
  await waitFor(() => field(OWN));
  expect(screen.queryByText('撤销')).toBeNull();
  await type(OWN, '60');
  await leave(OWN);
  await waitFor(() => expect(textOf(main())).toContain('已保存，已经生效'));
  await press('撤销');
  await waitFor(() => expect(textOf(main())).toContain('已撤销'));
  await waitFor(() => expect(textOf(main())).toContain('v4'));
  expect(server.steps()).toEqual(['save', 'trials', 'publish', 'save', 'trials', 'publish']);
  expect(server.writes[3]?.body).toMatchObject({ base_version_id: 'version-3' });
  expect(server.state.versions.at(-1)?.rules.every((rule) => rule.r_own_bp === 5000)).toBe(true);
  expect(field(OWN).value).toBe('50.00');
  expect(screen.queryByText('撤销')).toBeNull();
});

it('[F1-08czp-UNIT#3] 存好后修改记录没读回来：正在填的还在，记录可以单独重新加载', async () => {
  const base = createServer([inUse]);
  let broken = false;
  await mount({
    ...base,
    fetch: async (input, init) =>
      broken && new URL(String(input)).pathname === LIST && init?.method !== 'POST'
        ? failed(50000)
        : base.fetch(input, init),
  });
  await waitFor(() => field(OWN));
  broken = true;
  await type(OWN, '60');
  await leave(OWN);
  await waitFor(() => expect(textOf(main())).toContain('没有读到最新的修改记录'));
  await type(RESERVE, '12');
  broken = false;
  await press('重新加载');
  await waitFor(() => expect(textOf(main())).toContain('v3'));
  expect(field(RESERVE).value).toBe('12');
});

it('[F1-08czp-UNIT#4] 没存上又改回原来的：不再说没有保存', async () => {
  const server = createServer([inUse]);
  server.state.problems = [{ code: 'total_ratio_exceeded', platform: 'jd', order_type: 'self' }];
  await mount(server);
  await waitFor(() => field(OWN));
  await type(OWN, '95');
  await leave(OWN);
  await waitFor(() => expect(textOf(main())).toContain('没有保存，比例没变'));
  await type(OWN, '50');
  await leave(OWN);
  expect(textOf(main())).not.toContain('没有保存');
  expect(server.steps()).toEqual(['save', 'delete']);
  // Typed anew it is a new wish, also when it is what was refused before.
  await type(OWN, '95');
  await leave(OWN);
  await waitFor(() => expect(server.steps()).toEqual(['save', 'delete', 'save', 'delete']));
});

it('[F1-08czp-UNIT#5] 还在输入框里就点撤回改动：不先离开输入框，所以不会存', async () => {
  const server = createServer([inUse]);
  await mount(server);
  await waitFor(() => field(OWN));
  await type(OWN, '60');
  // False: the default, which moves the focus, was prevented.
  expect(fireEvent.mouseDown(button('撤回改动'))).toBe(false);
  await press('撤回改动');
  expect(field(OWN).value).toBe('50.00');
  await leave(OWN);
  expect(server.steps()).toEqual([]);
});

it('[F1-08czp-UNIT#6] 保存中改回原来的、那次又被拒：再填同样的值照样会存', async () => {
  const base = createServer([inUse]);
  base.state.problems = [{ code: 'total_ratio_exceeded', platform: 'jd', order_type: 'self' }];
  const { held, server } = slowly(base, (url) => url.endsWith('/validation'));
  await mount(server);
  await waitFor(() => field(OWN));
  await type(OWN, '95');
  await leave(OWN);
  await waitFor(() => expect(held).toHaveLength(1));
  await type(OWN, '50');
  await leave(OWN);
  await act(async () => held[0]!());
  await waitFor(() => expect(textOf(main())).toContain('填完自动保存'));
  expect(textOf(main())).not.toContain('没有保存');
  await type(OWN, '95');
  await leave(OWN);
  await waitFor(() => expect(held).toHaveLength(2));
});

it('[F1-08czp-UNIT#7] 别人定的比例到点生效时这里还有没存的：填的留着，再存时说别人改过', async () => {
  const timers = vi.spyOn(globalThis, 'setTimeout');
  const server = createServer([inUse]);
  await mount(server);
  await waitFor(() => field(OWN));
  const waiting = detail(4, { effective_from: '2026-03-24T00:10:00+08:00', rules: rulesOf(7000) });
  await type(OWN, '60');
  await leave(OWN);
  await type(RESERVE, '12');
  await waitFor(() => expect(server.steps()).toContain('publish'));
  server.state.versions.push(waiting);
  await waitFor(() => expect(textOf(main())).toContain('才开始用'));
  server.state.versions = server.state.versions.map((row) => ({
    ...row,
    in_effect: row.version_no === 4,
  }));
  const again = timers.mock.calls.findLast(([, delay]) => delay === 30_000);
  timers.mockRestore();
  await act(async () => (again![0] as () => void)());
  await waitFor(() => expect(textOf(main())).not.toContain('才开始用'));
  expect(field(RESERVE).value).toBe('12');
  server.state.outdated = true;
  await leave(RESERVE);
  await waitFor(() => expect(textOf(main())).toContain('刚才有别人改过比例'));
  expect(field(RESERVE).value).toBe('12.00');
});

it('[F1-08czp-UNIT#8] 有没存的时候别人的比例生效了：撤回改动后是现在生效的，不是旧的', async () => {
  const timers = vi.spyOn(globalThis, 'setTimeout');
  const waiting = detail(3, { effective_from: '2026-03-24T00:10:00+08:00', rules: rulesOf(7000) });
  const server = createServer([inUse]);
  await mount(server);
  await waitFor(() => field(OWN));
  await type(OWN, '60');
  await leave(OWN);
  await type(RESERVE, '12');
  await waitFor(() => expect(server.steps()).toContain('publish'));
  server.state.versions.push({ ...waiting, rule_version_id: 'version-4', version_no: 4 });
  await waitFor(() => expect(textOf(main())).toContain('才开始用'));
  server.state.versions = server.state.versions.map((row) => ({
    ...row,
    in_effect: row.version_no === 4,
  }));
  const again = timers.mock.calls.findLast(([, delay]) => delay === 30_000);
  timers.mockRestore();
  await act(async () => (again![0] as () => void)());
  await waitFor(() => expect(textOf(main())).not.toContain('才开始用'));
  expect(field(RESERVE).value).toBe('12');
  // Still typing: also what is the former ratio for a moment is not taken away.
  await type(RESERVE, '10');
  expect(field(RESERVE).value).toBe('10');
  expect(field(OWN).value).toBe('60.00');
  await type(RESERVE, '12');
  await press('撤回改动');
  expect(field(OWN).value).toBe('70.00');
  expect(field(RESERVE).value).toBe('10.00');
});

it('[F1-08czp-UNIT#9] 到点重新读时断网：说明可能不是最新的，会自己接着读', async () => {
  const timers = vi.spyOn(globalThis, 'setTimeout');
  const again = () => timers.mock.calls.filter(([, delay]) => delay === 30_000);
  const waiting = detail(3, { effective_from: '2026-03-24T00:10:00+08:00', rules: rulesOf(7000) });
  const base = createServer([inUse, waiting]);
  let broken = false;
  await mount({
    ...base,
    fetch: async (input, init) => (broken ? failed(50000) : base.fetch(input, init)),
  });
  await waitFor(() => expect(textOf(main())).toContain('才开始用'));
  broken = true;
  const before = again().length;
  await act(async () => (again().at(-1)![0] as () => void)());
  await waitFor(() => expect(textOf(main())).toContain('可能不是最新的'));
  await waitFor(() => expect(again().length).toBeGreaterThan(before));
  broken = false;
  base.state.versions = [
    { ...inUse, in_effect: false },
    { ...waiting, in_effect: true },
  ];
  await act(async () => (again().at(-1)![0] as () => void)());
  await waitFor(() => expect(field(OWN).value).toBe('70.00'));
  expect(textOf(main())).not.toContain('可能不是最新的');
  timers.mockRestore();
});

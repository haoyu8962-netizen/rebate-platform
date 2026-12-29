// 编辑器从真实的列表页 / 草稿页走一遍：保存、校验、试算、发布，以及它们没办成的时候；只有网络是假的。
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
import { LEVELS, ORDER_TYPES, type Rule, type Version, type VersionDetail } from './model.ts';

vi.setConfig({ testTimeout: 60_000 });
// The first mount loads antd and the shell; a cold start takes longer than the 1 s default.
configure({ asyncUtilTimeout: 10_000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const LIST = '/admin/v1/commission-rules';
const NOW = '2026-03-24T00:00:00+08:00';
const OFFLINE = (): Promise<Response> => Promise.reject(new TypeError('offline'));

const rulesOf = (own: number, indirect: number): Rule[] =>
  (['taobao', 'jd'] as const).flatMap((platform) =>
    LEVELS.flatMap((level) =>
      ORDER_TYPES.map((order_type) => ({
        platform,
        level,
        order_type,
        r_own_bp: own,
        r_direct_bp: 1000,
        r_indirect_bp: indirect,
      })),
    ),
  );

function detail(number: number, overrides: Partial<VersionDetail> = {}): VersionDetail {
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
    rules: rulesOf(5000, 0),
    reserves: [
      { platform: 'taobao', reserve_bp: 1000 },
      { platform: 'jd', reserve_bp: 1000 },
    ],
    ...overrides,
  };
}
const v2 = detail(2, { in_effect: true });
const v4 = detail(4, {
  status: 'draft',
  effective_from: '2026-06-01T00:00:00+08:00',
  base_version_id: v2.rule_version_id,
  publisher_id: null,
  published_at: null,
  rules: rulesOf(5500, 0),
});
const v7 = detail(7, { effective_from: '2026-05-01T00:00:00+08:00' });

const TOTALS = {
  reserve_bp: 1000,
  reserve_fen: 100,
  own_fen: 450,
  direct_fen: 90,
  indirect_fen: 0,
  platform_retain_fen: 360,
};
const trialData = (overrides: object = {}): object => ({
  trial_id: 'trial-1',
  sample_from: '2026-03-17T00:00:00+08:00',
  sample_to: NOW,
  sample_count: 3,
  expires_at: '2026-03-24T00:10:00+08:00',
  report: {
    platforms: [{ platform: 'taobao', current: TOTALS, draft: { ...TOTALS, own_fen: 495 } }],
  },
  ...overrides,
});

const ok = (data: unknown): Response => Response.json({ code: 0, msg: '', data, trace_id: 't' });
const failed = (status: number, code: number, data: unknown = null): Response =>
  Response.json({ code, msg: '', data, trace_id: 't' }, { status });

type Action = 'save' | 'validation' | 'trials' | 'publish' | 'delete';
type Reply = (body: unknown) => Response | Promise<Response>;

/** Reads answer from `versions`; every write and validation from what is queued for it. */
function createServer(versions: readonly VersionDetail[]) {
  const state = { versions, versionsOffline: false };
  const queued: Record<Action, Reply[]> = {
    save: [],
    validation: [],
    trials: [],
    publish: [],
    delete: [],
  };
  const sent: { readonly action: Action; readonly path: string; readonly body: unknown }[] = [];
  const actionOf = (method: string, path: string): Action | undefined => {
    if (method === 'POST' && path === LIST) return 'save';
    if (method === 'DELETE') return 'delete';
    return (['validation', 'trials', 'publish'] as const).find((name) => path.endsWith(`/${name}`));
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    const action = actionOf(method, url.pathname);
    if (action !== undefined) {
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      sent.push({ action, path: url.pathname, body });
      return queued[action].shift()?.(body) ?? failed(500, 50001);
    }
    if (url.pathname === LIST) {
      if (state.versionsOffline) return OFFLINE();
      const status = url.searchParams.get('status');
      const items = state.versions.filter((row) => status === null || row.status === status);
      return ok({ items, page: 1, page_size: 200, total: items.length });
    }
    const found = state.versions.find((row) => url.pathname === `${LIST}/${row.rule_version_id}`);
    return found === undefined ? failed(400, 20001, { fields: ['rule_version_id'] }) : ok(found);
  };
  return {
    state,
    queued,
    fetch,
    sent: (action: Action) => sent.filter((one) => one.action === action),
  };
}
type Server = ReturnType<typeof createServer>;

const clock = { value: Date.parse(NOW) };

async function mount(server: Server, route: string, permissions?: readonly string[]) {
  clock.value = Date.parse(NOW);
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
          clock: { now: () => clock.value },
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

const DRAFT = `commission-rules/${v4.rule_version_id}`;
const textOf = (node: Element): string => node.textContent ?? '';
const page = (): string => textOf(document.body);
const main = (): Element => document.querySelector('main')!;
const dialog = (): HTMLElement => screen.getByRole('dialog');
function button(root: Element, name: string): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].filter((node) => textOf(node) === name);
  if (found.length !== 1) throw new Error(`${found.length} buttons 「${name}」`);
  return found[0]!;
}
const press = (root: Element, name: string): Promise<void> =>
  act(async () => {
    fireEvent.click(button(root, name));
  });
const field = (name: string): HTMLInputElement => screen.getByLabelText<HTMLInputElement>(name);
const type = (name: string, value: string): Promise<void> =>
  act(async () => {
    fireEvent.change(field(name), { target: { value } });
  });
const OWN = '京东 自购 L2 本人 比例，百分比';

const PASSES: Reply = () => ok({ valid: true, problems: [] });
const saves: (server: Server) => Reply = (server) => (body) => {
  const { effective_from, note, base_version_id, indirect_enabled, rules, reserves } =
    body as VersionDetail;
  const draft = {
    ...v4,
    rule_version_id: 'version-5',
    version_no: 5,
    created_at: NOW,
    effective_from,
    note,
    base_version_id,
    indirect_enabled,
    rules,
    reserves,
  };
  server.state.versions = [draft, ...server.state.versions];
  return ok(draft);
};

/** Opens v4 and takes it as far as the publish dialog. */
async function openPublish(server: Server, now?: string): Promise<void> {
  server.queued.validation.push(PASSES);
  server.queued.trials.push(() => ok(trialData()));
  await mount(server, DRAFT);
  if (now !== undefined) clock.value = Date.parse(now);
  await waitFor(() => button(main(), '校验'));
  await press(main(), '校验');
  await waitFor(() => expect(button(main(), '生成试算报告').disabled).toBe(false));
  await press(main(), '生成试算报告');
  await waitFor(() => expect(button(main(), '发布').disabled).toBe(false));
  await press(main(), '发布');
  await waitFor(dialog);
}

it('[F1-08ck-UNIT#18] 改一格再保存：原基准不变、生成新草稿并自动校验一次，原草稿还在、可以删', async () => {
  const server = createServer([v4, v2]);
  server.queued.save.push(saves(server));
  server.queued.validation.push(PASSES);
  await mount(server, DRAFT);
  await waitFor(() => field(OWN));
  // Opening a draft sends nothing by itself.
  expect(server.sent('validation')).toEqual([]);
  expect(button(main(), '保存草稿').disabled).toBe(true);
  await type(OWN, '60.5');
  expect(page()).toContain('= 6050 bp');
  expect(page()).toContain('有未保存的改动');
  expect(page()).toContain('先保存草稿');
  expect(button(main(), '校验').disabled).toBe(true);
  await press(main(), '保存草稿');
  await waitFor(() => expect(page()).toContain('已保存为新草稿 v5。原来的草稿 v4 还在'));
  await waitFor(() => expect(page()).toContain('全部通过'));
  expect(server.sent('validation').map(({ path }) => path)).toEqual([
    `${LIST}/version-5/validation`,
  ]);
  const [saved] = server.sent('save');
  expect(server.sent('save')).toHaveLength(1);
  expect(saved?.body).toMatchObject({
    base_version_id: 'version-2',
    effective_from: '2026-06-01T00:00:00+08:00',
    note: null,
  });
  expect((saved?.body as VersionDetail).rules.filter((rule) => rule.r_own_bp === 6050)).toEqual([
    {
      platform: 'jd',
      level: 'L2',
      order_type: 'self',
      r_own_bp: 6050,
      r_direct_bp: 1000,
      r_indirect_bp: 0,
    },
  ]);

  server.queued.delete.push(() => ok({ rule_version_id: 'version-4', deleted_at: NOW }));
  await press(main(), '删除旧草稿 v4');
  await waitFor(dialog);
  await press(dialog(), '删除');
  await waitFor(() => expect(textOf(main())).not.toContain('原来的草稿 v4 还在'));
  expect(server.sent('delete').map(({ path }) => path)).toEqual([`${LIST}/version-4`]);
  expect(textOf(main())).toContain('编辑草稿 v5');
});

it('[F1-08ck-UNIT#19] 保存结果未知：不重发、表单还在，列出刚存的草稿可以打开', async () => {
  const server = createServer([v4, v2]);
  server.queued.save.push((body) => {
    void saves(server)(body);
    return OFFLINE();
  });
  await mount(server, DRAFT);
  await waitFor(() => field(OWN));
  await type(OWN, '60');
  await press(main(), '保存草稿');
  // One draft only: v4 was saved long before the click.
  await waitFor(() => button(main(), '打开'));
  expect(page()).toContain('没有收到服务器的回应');
  expect(textOf(button(main(), '打开').parentElement!)).toMatch(/^v5/);
  // Written in full once the field is left.
  expect(field(OWN).value).toBe('60');
  expect(server.sent('save')).toHaveLength(1);
});

it('[F1-08ck-UNIT#20] 保存被拒：标在服务端说的那一格，改了那一格就不再标红，其他内容不丢', async () => {
  const server = createServer([v4, v2]);
  // jd / L2 / self: the 9th of the rules sent.
  server.queued.save.push(() => failed(400, 20001, { fields: ['rules.8.r_own_bp'] }));
  await mount(server, DRAFT);
  await waitFor(() => field(OWN));
  await type(OWN, '99');
  await press(main(), '保存草稿');
  await waitFor(() => expect(page()).toContain('没有保存：标红的地方服务端不接受'));
  expect(field(OWN).getAttribute('aria-invalid')).toBe('true');
  expect(page()).toContain('这个比例超出了系统允许的范围，没能保存');
  expect(document.querySelectorAll('main input[aria-invalid="true"]')).toHaveLength(1);
  await type(OWN, '60');
  expect(field(OWN).getAttribute('aria-invalid')).toBeNull();
});

it('[F1-08ck-UNIT#21] 校验没通过：写明是哪里、算出的合计，定位把焦点放到那一格；不能试算和发布', async () => {
  const server = createServer([v4, v2]);
  server.queued.validation.push(() =>
    ok({
      valid: false,
      problems: [
        { code: 'total_ratio_exceeded', platform: 'jd', order_type: 'self' },
        { code: 'effective_not_increasing' },
        { code: 'something_new' },
      ],
    }),
  );
  await mount(server, DRAFT);
  await waitFor(() => button(main(), '校验'));
  await press(main(), '校验');
  await waitFor(() => expect(page()).toContain('3 项未通过，不能试算和发布'));
  expect(page()).toContain(
    '京东 · 自购：本人最高 55.00%（L1）+ 直推最高 10.00% + 间推最高 0.00% = 65.00%，超过了系统允许的上限',
  );
  expect(page()).toContain('其他问题：something_new');
  await act(async () => {
    fireEvent.click(screen.getByLabelText(/^定位：京东 · 自购/));
  });
  expect(document.activeElement).toBe(field('京东 自购 L1 本人 比例，百分比'));
  expect(button(main(), '生成试算报告').disabled).toBe(true);
  expect(button(main(), '发布').disabled).toBe(true);

  // A run without an answer does not leave the earlier result standing.
  server.queued.validation.push(OFFLINE);
  await press(main(), '重新校验');
  await waitFor(() => expect(page()).toContain('校验没能完成'));
  expect(page()).not.toContain('超过了系统允许的上限');
});

it('[F1-08ck-UNIT#22] 基准版本不是最新：提示并给重新起草，校验通过也不能试算；重新起草从最新一版开始', async () => {
  const server = createServer([v7, v4, v2]);
  server.queued.validation.push(PASSES);
  await mount(server, DRAFT);
  await waitFor(() =>
    expect(page()).toContain('这份草稿基于 v2，但现在最新发布的是 v7，不能再试算和发布。'),
  );
  await press(main(), '校验');
  await waitFor(() => expect(page()).toContain('1 项未通过'));
  expect(button(main(), '生成试算报告').disabled).toBe(true);
  await press(main(), '以最新版本重新起草');
  await waitFor(() => expect(page()).toContain('基于 v7 · 还没保存'));
  expect(field(OWN).value).toBe('50.00');
  expect(page()).toContain('与 v7 相同');
  expect(button(main(), '保存草稿').disabled).toBe(true);
});

it('[F1-08ck-UNIT#26] 有没保存的修改时，返回和取消都先问；没改过直接走', async () => {
  const server = createServer([v4, v2]);
  await mount(server, DRAFT);
  await waitFor(() => field(OWN));
  await type(OWN, '60');
  await press(main(), '取消');
  await waitFor(() => expect(textOf(dialog())).toContain('有改动还没保存'));
  await press(dialog(), '留下');
  expect(field(OWN).value).toBe('60');
  await type(OWN, '55');
  await press(main(), '返回');
  await waitFor(() => expect(page()).toContain('当前生效版本 v2'));
});

it('[F1-08ck-UNIT#27] 新建：从最新一版预填，填了生效时间才能保存，基准就是那一版', async () => {
  const server = createServer([v7, v2]);
  server.queued.save.push(saves(server));
  server.queued.validation.push(PASSES);
  await mount(server, 'commission-rules/new');
  await waitFor(() => field(OWN));
  expect(field(OWN).value).toBe('50.00');
  expect(button(main(), '保存草稿').disabled).toBe(true);
  const time = screen.getByPlaceholderText('选择日期和时间');
  await act(async () => {
    fireEvent.mouseDown(time);
    time.focus();
    fireEvent.click(time);
    fireEvent.change(time, { target: { value: '2026-06-01 08:30:00' } });
  });
  await waitFor(() => expect(button(main(), '保存草稿').disabled).toBe(false));
  await press(main(), '保存草稿');
  await waitFor(() => expect(page()).toContain('已保存草稿 v5'));
  expect(server.sent('save').map(({ body }) => body)).toMatchObject([
    { effective_from: '2026-06-01T08:30:00+08:00', base_version_id: 'version-7' },
  ]);
  await waitFor(() => expect(page()).toContain('全部通过'));
  expect(server.sent('validation')).toHaveLength(1);
});

it('[F1-08ck-UNIT#23] 只能查看的账号打开草稿：没有输入框，也不请求校验', async () => {
  const server = createServer([v4, v2]);
  await mount(server, DRAFT, ['fund.view']);
  await waitFor(() => expect(page()).toContain('55.00%'));
  expect(main().querySelector('input, textarea')).toBeNull();
  expect(server.sent('validation')).toEqual([]);
});

it('[F1-08cl-UNIT#9] 发布确认写明何时起算、差异与 10 元例子；只带试算号发一次，成功后回列表说一次', async () => {
  const server = createServer([v4, v2]);
  await openPublish(server);
  const shown = textOf(dialog());
  expect(shown).toContain('2026-06-01 00:00:00（北京时间）起付款的订单，按这一版比例算');
  expect(shown).toContain('假设一笔订单联盟给了 10 元佣金（L1 会员自己买、上级也是 L1）');
  // 10 yuan, 10% reserve, 55% own, 10% direct.
  expect(shown).toMatch(/淘宝¥1\.00¥4\.95¥0\.90¥3\.15/);
  expect(shown).toContain('全部 50.00% → 全部 55.00%');
  expect(shown).toContain('近 7 天样本 3 单');
  expect(shown).toContain('发布后不能修改');
  const published = {
    ...v4,
    status: 'published' as const,
    publisher_id: 'ops-yi',
    published_at: NOW,
  } satisfies Version;
  const answer = Promise.withResolvers<Response>();
  server.queued.publish.push(() => answer.promise);
  const confirm = button(dialog(), '确认发布');
  await act(async () => {
    fireEvent.click(confirm);
    fireEvent.click(confirm);
  });
  expect(server.sent('publish')).toEqual([
    { action: 'publish', path: `${LIST}/version-4/publish`, body: { trial_id: 'trial-1' } },
  ]);
  server.state.versions = [published, v2];
  await act(async () => answer.resolve(ok(published)));
  await waitFor(() =>
    expect(page()).toContain('已发布 v4。2026-06-01 00:00:00 起付款的订单按新比例算'),
  );
  expect(page()).toContain('版本列表');
  expect(server.sent('publish')).toHaveLength(1);
});

it('[F1-08cl-UNIT#10] 发布没有回应：锁住不能再点确认，查询还是草稿才能重新确认，查到已发布就当成功', async () => {
  const server = createServer([v4, v2]);
  await openPublish(server);
  server.queued.publish.push(OFFLINE);
  await press(dialog(), '确认发布');
  await waitFor(() => expect(textOf(dialog())).toContain('结果未知：没有收到服务器的回应'));
  expect(textOf(dialog())).not.toContain('确认发布');
  expect([...dialog().querySelectorAll('button')].map(textOf)).toEqual([
    '回版本列表核对',
    '查询发布结果',
  ]);
  await press(dialog(), '查询发布结果');
  await waitFor(() =>
    expect(textOf(dialog())).toContain('v4 目前还是草稿，刚才的发布可能仍在处理'),
  );
  server.queued.publish.push(() => failed(500, 50001));
  await press(dialog(), '确认发布');
  await waitFor(() => button(dialog(), '查询发布结果'));
  expect(server.sent('publish')).toHaveLength(2);
  server.state.versions = [{ ...v4, status: 'published', published_at: NOW }, v2];
  await press(dialog(), '查询发布结果');
  await waitFor(() => expect(page()).toContain('已发布 v4。'));
  expect(server.sent('publish')).toHaveLength(2);
});

it('[F1-08cl-UNIT#11] 试算报告到时间就不能发布；重新生成后才行', async () => {
  const server = createServer([v4, v2]);
  await openPublish(server);
  clock.value = Date.parse('2026-03-24T00:10:00+08:00');
  await waitFor(() => expect(textOf(dialog())).toContain('试算报告已过期，请重新生成。'));
  expect(button(dialog(), '确认发布').disabled).toBe(true);
  server.queued.trials.push(() =>
    ok(
      trialData({
        trial_id: 'trial-2',
        expires_at: '2026-03-24T00:20:00+08:00',
        sample_count: 0,
        report: { platforms: [] },
      }),
    ),
  );
  await press(dialog(), '重新生成试算报告');
  // Without a sample order it can still be published.
  await waitFor(() => expect(page()).toContain('样本 0 单：看不出对金额的影响'));
  expect(button(main(), '发布').disabled).toBe(false);
  expect(server.sent('publish')).toEqual([]);
});

it('[F1-08cl-UNIT#12] 发布时样本变了、基准变了：报告只供参考，写明下一步，不能再确认', async () => {
  const server = createServer([v4, v2]);
  await openPublish(server);
  server.queued.publish.push(() =>
    failed(409, 20902, { resource: 'commission_rule_trial', reason: 'trial_sample_changed' }),
  );
  await press(dialog(), '确认发布');
  await waitFor(() => expect(textOf(dialog())).toContain('没有发布：试算之后样本订单有变化'));
  expect(textOf(dialog())).not.toContain('确认发布');
  await press(dialog(), '关闭');
  expect(textOf(main())).toContain('试算之后样本订单有变化，请重新生成。下面的数字只供参考。');
  expect(button(main(), '发布').disabled).toBe(true);

  server.state.versions = [v7, v4, v2];
  server.queued.trials.push(() =>
    failed(409, 20902, { resource: 'commission_rule_version', reason: 'base_version_changed' }),
  );
  await press(main(), '重新生成试算报告');
  await waitFor(() => expect(page()).toContain('但现在最新发布的是 v7'));
  expect(button(main(), '发布').disabled).toBe(true);
});

it('[F1-08cl-UNIT#13] 试算没有回应可以直接再来；草稿已被别人发布时写操作都不能点，内容还在', async () => {
  const server = createServer([v4, v2]);
  server.queued.validation.push(PASSES);
  server.queued.trials.push(OFFLINE, () =>
    failed(409, 20902, { resource: 'commission_rule_version' }),
  );
  await mount(server, `${DRAFT}`);
  await waitFor(() => button(main(), '校验'));
  await press(main(), '校验');
  await waitFor(() => expect(button(main(), '生成试算报告').disabled).toBe(false));
  await press(main(), '生成试算报告');
  await waitFor(() => expect(page()).toContain('试算结果没有返回，可以直接重新生成。'));
  await press(main(), '重新生成试算报告');
  await waitFor(() => expect(page()).toContain('v4 的状态已经变了（可能已被发布）'));
  expect(field(OWN).value).toBe('55.00');
  expect(field(OWN).disabled).toBe(true);
  for (const name of ['保存草稿', '校验', '生成试算报告', '发布'])
    for (const node of [...main().querySelectorAll('button')].filter((one) => textOf(one) === name))
      expect(node.disabled, name).toBe(true);
});

it('[F1-10m-REVIEW-UNIT#7] 本机时钟快：刚生成就显示到期的试算报告仍可提交发布，由服务端判断', async () => {
  const server = createServer([v4, v2]);
  await openPublish(server, '2026-03-24T01:00:00+08:00');
  expect(button(dialog(), '确认发布').disabled).toBe(false);
});

it('[F1-08ck-UNIT#29] 离开输入框才补成两位小数；不是百分比的内容原样留着并报错', async () => {
  const server = createServer([v4, v2]);
  await mount(server, DRAFT);
  await waitFor(() => field(OWN));
  const leave = () => act(async () => void fireEvent.blur(field(OWN)));
  await type(OWN, '60.5');
  expect(field(OWN).value).toBe('60.5');
  await leave();
  expect(field(OWN).value).toBe('60.50');
  await type(OWN, '6x');
  await leave();
  expect(field(OWN).value).toBe('6x');
  expect(field(OWN).getAttribute('aria-invalid')).toBe('true');
});

it('[F1-08ck-UNIT#30] 备注按字算满 40 个：多出的不进框，写明上限；改短后不再报错', async () => {
  const server = createServer([v4, v2]);
  await mount(server, DRAFT);
  await waitFor(() => field('备注（选填）'));
  await type('备注（选填）', '𠮷'.repeat(41));
  expect(field('备注（选填）').value).toBe('𠮷'.repeat(40));
  expect(page()).toContain('备注最多 40 个字');
  await type('备注（选填）', '𠮷'.repeat(39));
  expect(field('备注（选填）').getAttribute('aria-invalid')).toBeNull();
});

it('[F1-08cj-REVIEW-UNIT#1] 打开草稿后别人撤销了待生效版本：试算报告按重读到的版本写现行是哪一版；读不出就不写版本号', async () => {
  // v2 is in effect, v3 takes effect in a day, the draft is based on v7, the latest.
  const v3 = detail(3, { effective_from: '2026-03-25T00:00:00+08:00' });
  const draft = { ...v4, base_version_id: v7.rule_version_id };
  const server = createServer([v7, draft, v3, v2]);
  server.queued.validation.push(PASSES);
  await mount(server, DRAFT);
  await waitFor(() => button(main(), '校验'));
  await press(main(), '校验');
  await waitFor(() => expect(button(main(), '生成试算报告').disabled).toBe(false));
  // Another tab revokes v3; the trial runs after v3 would have taken effect.
  server.state.versions = [v7, draft, { ...v3, status: 'revoked', revoked_at: NOW }, v2];
  clock.value = Date.parse('2026-03-26T00:00:00+08:00');
  const later = trialData({
    sample_from: '2026-03-19T00:00:00+08:00',
    sample_to: '2026-03-26T00:00:00+08:00',
    expires_at: '2026-03-26T00:10:00+08:00',
  });
  server.queued.trials.push(() => ok(later));
  await press(main(), '生成试算报告');
  await waitFor(() => expect(page()).toContain('草稿与现行 v2对比'));
  expect(page()).toContain('试算报告 · 草稿 v4 对比 v2');
  expect(page()).not.toContain('现行 v3');

  server.queued.trials.push(() => ok(later));
  server.state.versionsOffline = true;
  await press(main(), '重新生成试算报告');
  await waitFor(() => expect(page()).toContain('草稿与现行版本对比'));
  expect(page()).not.toContain('现行 v2');
  // The report itself still counts.
  expect(button(main(), '发布').disabled).toBe(false);
});

it('[F1-08cj-REVIEW-UNIT#2] 间推关闭却存着非零间推比例的草稿：说明原因，不改别的也能保存成全 0', async () => {
  const stray = { ...v4, rules: rulesOf(5500, 500) };
  const server = createServer([stray, v2]);
  await mount(server, DRAFT);
  await waitFor(() => expect(page()).toContain('这份草稿存的间推比例不全是 0'));
  expect(field('京东 自购 L2 间推 比例，百分比').value).toBe('0.00');
  // Turning the switch on brings back what the draft holds, not the base version's zeros.
  await act(async () => {
    fireEvent.click(screen.getByRole('switch', { name: '间推（直推上级的上级）' }));
  });
  expect(field('京东 自购 L2 间推 比例，百分比').value).toBe('5.00');
  expect(page()).not.toContain('这份草稿存的间推比例不全是 0');
  await act(async () => {
    fireEvent.click(screen.getByRole('switch', { name: '间推（直推上级的上级）' }));
  });
  server.queued.save.push(saves(server));
  server.queued.validation.push(PASSES);
  expect(button(main(), '保存草稿').disabled).toBe(false);
  await press(main(), '保存草稿');
  await waitFor(() => expect(server.sent('save')).toHaveLength(1));
  const body = server.sent('save')[0]!.body as VersionDetail;
  expect(body.indirect_enabled).toBe(false);
  expect(body.rules).toEqual(rulesOf(5500, 0));
  await waitFor(() => expect(page()).toContain('v5'));
  expect(page()).not.toContain('这份草稿存的间推比例不全是 0');
});

/** Chooses 「生效方式」 in the version's parameters. */
async function chooseMode(label: string): Promise<void> {
  await act(async () => {
    fireEvent.mouseDown(field('生效方式'));
  });
  await act(async () => {
    fireEvent.click(document.querySelector(`.ant-select-item-option[title="${label}"]`)!);
  });
}
const v6 = detail(6, {
  ...v4,
  rule_version_id: 'version-6',
  version_no: 6,
  effective_from: null,
});
const PENDING: Reply = () => ok({ valid: false, problems: [{ code: 'effective_not_increasing' }] });

it('[AC-B2-03zd-UNIT#6] 改成发布后立即生效：不用填时间就能保存，发出去的时间为空；改回来时原来填的还在', async () => {
  const server = createServer([v4, v2]);
  server.queued.save.push(saves(server));
  server.queued.validation.push(PASSES);
  await mount(server, DRAFT);
  await waitFor(() => field('生效时间'));
  const typed = field('生效时间').value;
  expect(typed).toBe('2026-06-01 00:00:00');
  await chooseMode('发布后立即生效');
  expect(screen.queryByLabelText('生效时间')).toBeNull();
  expect(page()).toContain('从发布后的第一个整秒起，付款的订单按这一版算。');
  await chooseMode('指定时间');
  expect(field('生效时间').value).toBe(typed);
  expect(button(main(), '保存草稿').disabled).toBe(true);
  await chooseMode('发布后立即生效');
  await press(main(), '保存草稿');
  await waitFor(() => expect(page()).toContain('已保存为新草稿 v5'));
  expect(server.sent('save').map(({ body }) => body)).toMatchObject([{ effective_from: null }]);
  // Opened again it is still the same choice, and nothing counts as changed.
  expect(screen.queryByLabelText('生效时间')).toBeNull();
  expect(button(main(), '保存草稿').disabled).toBe(true);
});

it('[AC-B2-03zd-UNIT#7] 立即生效的草稿：试算与发布确认写明立即生效、不能撤销，成功后也不说可以撤销；过了生效那一秒列表自己更新', async () => {
  const server = createServer([v6, v2]);
  server.queued.validation.push(PASSES);
  server.queued.trials.push(() => ok(trialData()));
  // The server: v6 is in effect one second after the list is first read, however slow this run is.
  let firstRead: number | undefined;
  const fetch: Server['fetch'] = (input, init) => {
    const [first] = server.state.versions;
    if (first?.status === 'published' && (init?.method ?? 'GET') === 'GET') {
      firstRead ??= performance.now();
      const reached = performance.now() - firstRead >= 1_000;
      server.state.versions = [
        { ...first, in_effect: reached },
        { ...v2, in_effect: !reached },
      ];
    }
    return server.fetch(input, init);
  };
  await mount({ ...server, fetch }, `commission-rules/${v6.rule_version_id}`);
  await waitFor(() => button(main(), '校验'));
  await press(main(), '校验');
  await waitFor(() => expect(button(main(), '生成试算报告').disabled).toBe(false));
  await press(main(), '生成试算报告');
  await waitFor(() => expect(button(main(), '发布').disabled).toBe(false));
  expect(page()).toMatch(/生效时间\s*发布后立即生效/);
  await press(main(), '发布');
  await waitFor(dialog);
  expect(textOf(dialog())).toContain('发布后立即生效：发布成功后付款的订单，按这一版比例算');
  expect(textOf(dialog())).toContain('不能撤销');
  expect(page()).not.toContain('1970');
  const at = '2026-03-24T00:00:05+08:00';
  server.queued.publish.push(() => {
    const done = { ...v6, status: 'published' as const, effective_from: at, published_at: NOW };
    server.state.versions = [done, v2];
    return ok(done);
  });
  await press(dialog(), '确认发布');
  await waitFor(() => expect(page()).toContain('已发布 v6，2026-03-24 00:00:05 起付款的订单'));
  expect(page()).not.toContain('生效前可以撤销');
  // The first read came before that second; the page reads again by itself.
  await waitFor(() => expect(page()).toContain('当前生效版本 v6'));
  expect(page()).not.toContain('待生效');
  expect(screen.queryAllByRole('button', { name: '撤销' })).toEqual([]);
});

it('[AC-B2-03zd-UNIT#8] 还有版本没到生效时间：说明怎么办，定位到生效方式；改成指定时间后不再标红', async () => {
  const server = createServer([v6, v7, v2]);
  server.queued.validation.push(PENDING);
  await mount(server, `commission-rules/${v6.rule_version_id}`);
  await waitFor(() => button(main(), '校验'));
  await press(main(), '校验');
  await waitFor(() => expect(page()).toContain('还有已发布的版本没到生效时间，这一版不能立即生效'));
  expect(field('生效方式').getAttribute('aria-invalid')).toBe('true');
  await press(main(), '定位');
  expect(document.activeElement).toBe(field('生效方式'));
  await chooseMode('指定时间');
  expect(field('生效方式').getAttribute('aria-invalid')).toBeNull();
  expect(page()).toContain('选「指定时间」时要填生效时间');
});

it('[AC-B2-03zd-UNIT#9] 保存结果未知又没有刚存的草稿：列出最新的一份让人认，不断言没存上', async () => {
  const server = createServer([v4, v2]);
  server.queued.save.push((body) => {
    void saves(server)(body);
    const [draft, ...others] = server.state.versions;
    // This computer's clock is five minutes ahead of the server's.
    server.state.versions = [{ ...draft!, created_at: '2026-03-23T23:55:00+08:00' }, ...others];
    return OFFLINE();
  });
  await mount(server, DRAFT);
  await waitFor(() => field(OWN));
  await type(OWN, '60');
  await press(main(), '保存草稿');
  await waitFor(() => button(main(), '打开'));
  expect(page()).toContain('如果这台电脑的时间不准');
  expect(textOf(button(main(), '打开').parentElement!)).toMatch(/^v5/);
});

it('[AC-B2-03zd-UNIT#10] 重新查还没回来又保存了一次：旧的回答不盖掉这一次的结果', async () => {
  const server = createServer([v4, v2]);
  server.queued.save.push(OFFLINE, () => failed(400, 20001, { fields: ['rules.8.r_own_bp'] }));
  const held = Promise.withResolvers<void>();
  let hold = false;
  const { fetch } = server;
  await mount(
    {
      ...server,
      fetch: async (input, init) => {
        if (hold && String(input).includes('page_size=5')) await held.promise;
        return fetch(input, init);
      },
    },
    DRAFT,
  );
  await waitFor(() => field(OWN));
  await type(OWN, '99');
  await press(main(), '保存草稿');
  await waitFor(() => button(main(), '重新查'));
  // The newest draft is the one being edited: nothing was saved after it.
  await waitFor(() => expect(page()).toContain('最近没有新存的草稿，可以再保存一次'));
  hold = true;
  await press(main(), '重新查');
  await press(main(), '保存草稿');
  await waitFor(() => expect(page()).toContain('没有保存：标红的地方服务端不接受'));
  await act(async () => held.resolve());
  expect(page()).toContain('没有保存：标红的地方服务端不接受');
  expect(page()).not.toContain('没有收到服务器的回应');
});

it('[AC-B2-03zd-UNIT#11] 有效期按服务端给的两个时间算，不随本机时钟变', async () => {
  const server = createServer([v4, v2]);
  await openPublish(server, '2026-03-24T00:07:00+08:00');
  expect(textOf(main())).toMatch(/有效期\s*10 分钟/);
  expect(textOf(main())).toContain('10 分钟内有效');
});

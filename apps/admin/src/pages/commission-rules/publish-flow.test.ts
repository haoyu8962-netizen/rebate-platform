// @vitest-environment jsdom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import type { Schema } from '@couli/contracts-ts';
// The console as the browser opens it: the real shell and its own guard over a fake /admin/v1.

function installMediaQuery(): void {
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
}

configure({ asyncUtilTimeout: 10_000 });
const FLOW_TIMEOUT = 60_000;
const TODAY = '2026-11-05T15:30:00+08:00';
const ADMIN_ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01';
const STEP_UP = 'POST /admin/v1/auth/step-up';
const ME = 'GET /admin/v1/me/permissions';
const TRACE_ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b';
/** What the page may say of a write it knows nothing definite about: never that it failed. */
const SAYS_FAILED = /失败|没有(?:录入|批准|发布|导入|保存)成功|未导入|没有发布：/;

interface Sent {
  readonly key: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Headers;
  readonly raw: string | null;
  readonly form: FormData | undefined;
}
type Reply = (request: Sent) => Response | Promise<Response>;

const ok =
  (data: unknown): Reply =>
  () =>
    Response.json({ code: 0, msg: '', data, trace_id: TRACE_ID });
const refused =
  (status: number, code: number, data: unknown = null): Reply =>
  () =>
    Response.json({ code, msg: '请求未完成', data, trace_id: TRACE_ID }, { status });
/** The request left and no answer came back. */
const lost: Reply = () => Promise.reject(new TypeError('connection reset'));
const pageOf = (...items: readonly unknown[]): unknown => ({
  items,
  page: 1,
  page_size: 20,
  total: items.length,
});

interface Account {
  readonly permissions?: readonly string[];
  readonly isSuper?: boolean;
  readonly verifyPhone?: string | null;
}

/**
 * `routes` answers `METHOD /path`; `queue` goes first, one answer per request. Anything else fails
 * the test, unless `fallback` answers it.
 */
function createServer(account: Account, routes: Readonly<Record<string, Reply>>, fallback?: Reply) {
  const log: Sent[] = [];
  const unexpected: string[] = [];
  const queued = new Map<string, Reply[]>();
  let proofs = 0;
  const me = {
    admin_id: ADMIN_ID,
    username: 'ops-yi',
    display_name: '运营小狸',
    is_super: account.isSuper ?? false,
    verify_phone_masked: account.verifyPhone ?? null,
    permissions: (account.permissions ?? []).map((key) => ({
      key,
      step_up_tier: null,
      step_up_operations: [],
    })),
  };
  const known: Record<string, Reply> = {
    [ME]: ok(me),
    [STEP_UP]: (request) => {
      const body = JSON.parse(request.raw ?? '{}') as Schema<'AdminStepUpRequest'>;
      if (body.tier !== 'totp' || body.code !== '123456') return refused(400, 20002)(request);
      proofs += 1;
      return ok({
        step_up_token: `proof-${proofs}`,
        tier: 'totp',
        expire_at: '2099-01-01T00:00:00Z',
      })(request);
    },
    ...routes,
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    const request: Sent = {
      key: `${method} ${decodeURIComponent(url.pathname)}`,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: new Headers(init?.headers),
      raw: typeof init?.body === 'string' ? init.body : null,
      form: init?.body instanceof FormData ? init.body : undefined,
    };
    log.push(request);
    const reply = queued.get(request.key)?.shift() ?? known[request.key] ?? fallback;
    if (reply === undefined) {
      unexpected.push(request.key);
      return refused(500, 50001)(request);
    }
    return reply(request);
  };
  return {
    log,
    unexpected,
    fetch,
    sent: (key: string) => log.filter((request) => request.key === key),
    /** Everything that is not a read, step-up included. */
    writes: () => log.filter(({ key }) => !key.startsWith('GET ')),
    queue(key: string, ...replies: readonly Reply[]) {
      queued.set(key, [...(queued.get(key) ?? []), ...replies]);
    },
  };
}
type Server = ReturnType<typeof createServer>;

const mounted = new Set<Server>();
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  const unexpected = [...mounted].flatMap((server) => server.unexpected);
  mounted.clear();
  expect(unexpected, 'requests the fake server does not know').toEqual([]);
});

/** Opens `address` signed in, as the browser entry does (its guard reads /me/permissions). */
async function open(server: Server, address: string, now = TODAY): Promise<void> {
  mounted.add(server);
  installMediaQuery();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now));
  vi.stubGlobal('fetch', server.fetch);
  window.sessionStorage.setItem(
    'couli.admin.session',
    JSON.stringify({
      admin_token: 'example-admin-token',
      expires_at: new Date(Date.parse(now) + 8 * 3_600_000).toISOString(),
      idle_timeout_sec: 1800,
      last_active_at: new Date(now).toISOString(),
    }),
  );
  window.history.replaceState(null, '', address);
  await act(async () => {
    render(
      createAdminShell({
        router: 'browser',
        permissionsProvider: () => Promise.reject(new Error('the guard reads the permissions')),
        account: { username: '', displayName: '' },
        environment: 'test',
        onLogout: () => undefined,
      }),
    );
  });
  await waitFor(() => expect(document.querySelector('main')).not.toBeNull());
}

const bodyOf = (request: Sent | undefined): unknown => JSON.parse(request?.raw ?? 'null');
const IDEMPOTENCY_KEY = 'Idempotency-Key';
const PROOF = 'X-Step-Up-Token';

function main(): HTMLElement {
  const found = document.querySelector('main');
  expect(found, 'main content').not.toBeNull();
  return found!;
}
const text = (root: Element = document.body): string => root.textContent ?? '';
const seen = (value: string | RegExp, root?: Element): Promise<void> =>
  waitFor(() => {
    if (typeof value === 'string') expect(text(root)).toContain(value);
    else expect(text(root)).toMatch(value);
  });

const squash = (value: string | null | undefined): string => (value ?? '').replace(/\s/g, '');
/** Buttons and links by their text or accessible name (jsdom keeps a finished loading icon). */
function actions(name: string | RegExp, root: ParentNode = document.body): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('button, a')].filter((node) =>
    [node.textContent, node.getAttribute('aria-label')].some((label) =>
      typeof name === 'string'
        ? squash(label) === squash(name)
        : label !== null && name.test(label.trim()),
    ),
  );
}
function action(name: string | RegExp, root: ParentNode = document.body): HTMLButtonElement {
  const found = actions(name, root);
  expect(found, `one action ${String(name)}`).toHaveLength(1);
  return found[0] as HTMLButtonElement;
}
async function click(node: Element): Promise<void> {
  await act(async () => {
    fireEvent.click(node);
  });
}
/** Presses the one action of that name, once it is there and can be used. */
async function press(name: string | RegExp, root: ParentNode = document.body): Promise<void> {
  await waitFor(() => expect(action(name, root).disabled).not.toBe(true));
  await click(action(name, root));
}

/** The open dialog or drawer that has this title. */
function dialogs(title: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.ant-modal-title, .ant-drawer-title')]
    .filter((node) => text(node) === title)
    .map((node) => node.closest<HTMLElement>('.ant-modal, .ant-drawer')!);
}
async function dialog(title: string): Promise<HTMLElement> {
  await waitFor(() => expect(dialogs(title), `dialog ${title}`).toHaveLength(1));
  return dialogs(title)[0]!;
}

/** Lets answers already given, and whatever they start, run out. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

type Version = Schema<'AdminCommissionRuleVersion'>;
type Rule = Schema<'AdminCommissionRule'>;
const LIST = '/admin/v1/commission-rules';
const NOW = '2026-03-24T00:00:00+08:00';
const versionId = (number: number) => `0199a3b4-5c6d-7e8f-9a0b-00000000000${number}`;
const v2: Version = {
  rule_version_id: versionId(2),
  version_no: 2,
  note: null,
  status: 'published',
  effective_from: '2026-03-01T00:00:00+08:00',
  base_version_id: versionId(1),
  indirect_enabled: false,
  drafter_id: null,
  publisher_id: null,
  created_at: '2026-02-20T08:20:31+08:00',
  published_at: '2026-02-21T12:45:12+08:00',
  revoked_at: null,
  in_effect: true,
};
/** The latest published version: what the draft is based on. */
const v3: Version = {
  ...v2,
  rule_version_id: versionId(3),
  version_no: 3,
  effective_from: '2026-04-01T00:00:00+08:00',
  base_version_id: versionId(2),
  created_at: '2026-03-02T08:28:19+08:00',
  published_at: '2026-03-03T06:54:32+08:00',
  in_effect: false,
};
const v4: Version = {
  ...v3,
  rule_version_id: versionId(4),
  version_no: 4,
  note: '十一月调整',
  status: 'draft',
  effective_from: '2026-05-01T07:08:09+08:00',
  base_version_id: versionId(3),
  indirect_enabled: true,
  created_at: '2026-03-12T07:08:09+08:00',
  published_at: null,
};
const PLATFORMS = ['taobao', 'jd', 'pdd'] as const;
/** Every ratio of the matrix is another number, so that a cell put in a wrong place shows. */
const V4_RULES: Rule[] = PLATFORMS.flatMap((platform, first) =>
  (['self', 'share'] as const).flatMap((order_type, second) =>
    (['L1', 'L2', 'L3'] as const).map((level, third) => {
      const index = (first * 2 + second) * 3 + third;
      return {
        platform,
        level,
        order_type,
        r_own_bp: 2117 + index * 23,
        r_direct_bp: 831 + index * 17,
        r_indirect_bp: 205 + index * 13,
      };
    }),
  ),
);
const RESERVES = { taobao: 1234, jd: 500, pdd: 5 } as const;
const detailReply = (item: Version): Reply => {
  const data: Schema<'AdminCommissionRuleVersionDetail'> = {
    ...item,
    reserves: PLATFORMS.map((platform) => ({ platform, reserve_bp: RESERVES[platform] })),
    // Not in the order of the matrix: a cell is found by platform, level and order type.
    rules: V4_RULES.toReversed(),
  };
  return ok(data);
};

const DRAFT = `${LIST}/${v4.rule_version_id}`;
const SAVE = `POST ${LIST}`;
const VALIDATION = `GET ${DRAFT}/validation`;
const TRIALS = `POST ${DRAFT}/trials`;
const PUBLISH = `POST ${DRAFT}/publish`;
const EDITOR = { permissions: ['config.business'] };
const TOTALS = {
  reserve_bp: 1234,
  reserve_fen: 123,
  own_fen: 450,
  direct_fen: 90,
  indirect_fen: 20,
  platform_retain_fen: 317,
};
/** BR-CALC-22: a trial report is good for 10 minutes. */
const trial = (id: string, expires: string) =>
  ok({
    trial_id: id,
    sample_from: '2026-03-17T00:00:00+08:00',
    sample_to: NOW,
    sample_count: 3,
    expires_at: expires,
    report: { platforms: [{ platform: 'taobao', current: TOTALS, draft: TOTALS }] },
  });
const FIRST_TRIAL = trial('trial-one', '2026-03-24T00:10:00+08:00');
const PASSED = ok({ valid: true, problems: [] });

function serverOf(account: Account = EDITOR): Server {
  const versions: Version[] = [v4, v3, v2];
  return createServer(account, {
    [`GET ${LIST}`]: (request) => {
      const { status } = request.query;
      return ok(pageOf(...versions.filter((one) => status === undefined || one.status === status)))(
        request,
      );
    },
    ...Object.fromEntries(
      versions.map((one) => [`GET ${LIST}/${one.rule_version_id}`, detailReply(one)]),
    ),
  });
}
const openDraft = async (server: Server): Promise<void> => {
  await open(server, `/commission-rules/${v4.rule_version_id}`, NOW);
  await seen('发布前校验', main());
};
const publishClosed = () => {
  expect(action('发布', main()).disabled).toBe(true);
};
/** Validated and tried: the publish dialog of v4, before its confirmation. */
async function toPublish(server: Server): Promise<HTMLElement> {
  server.queue(VALIDATION, PASSED);
  server.queue(TRIALS, FIRST_TRIAL);
  await openDraft(server);
  await press('校验', main());
  await press('生成试算报告', main());
  await press('发布', main());
  return dialog('发布分佣规则 v4');
}

it(
  '[F1-08cj-PUBLISH-FLOW#1] 保存草稿：比例与预留都是 bp 整数（0.29% 是 29、4.35% 是 435），只带契约字段，不带幂等键与动态码',
  async () => {
    const server = serverOf();
    const saved = { ...v4, rule_version_id: `${v4.rule_version_id.slice(0, -1)}9`, version_no: 9 };
    server.queue(SAVE, ok(saved));
    server.queue(`GET ${LIST}/${saved.rule_version_id}`, detailReply(saved));
    server.queue(`GET ${LIST}/${saved.rule_version_id}/validation`, PASSED);
    await openDraft(server);
    const set = async (name: string, value: string) => {
      await act(async () => {
        fireEvent.change(within(main()).getByLabelText(name), { target: { value } });
      });
    };
    await set('淘宝 平台预留，百分比', '0.29');
    await set('京东 自购 L1 本人 比例，百分比', '4.35');
    await press('保存草稿', main());
    await waitFor(() => expect(server.sent(SAVE)).toHaveLength(1));
    const [request] = server.sent(SAVE);
    const body = bodyOf(request) as {
      effective_from: string;
      rules: Rule[];
      reserves: { platform: string; reserve_bp: number }[];
    };
    const { effective_from, rules, reserves, ...rest } = body;
    expect(rest).toEqual({
      base_version_id: v3.rule_version_id,
      indirect_enabled: true,
      note: v4.note,
    });
    expect(effective_from).toMatch(/(?:Z|[+-]\d{2}:\d{2})$/);
    expect(Date.parse(effective_from)).toBe(Date.parse(v4.effective_from));
    const order = (list: readonly object[]) => list.map((one) => JSON.stringify(one)).toSorted();
    const sorted = (list: Rule[]) =>
      order(
        list.map(
          ({ platform, level, order_type, r_own_bp, r_direct_bp, r_indirect_bp, ...more }) => {
            expect(more).toEqual({});
            return { platform, level, order_type, r_own_bp, r_direct_bp, r_indirect_bp };
          },
        ),
      );
    expect(sorted(rules)).toEqual(
      sorted(
        V4_RULES.map((rule) =>
          rule.platform === 'jd' && rule.order_type === 'self' && rule.level === 'L1'
            ? { ...rule, r_own_bp: 435 }
            : rule,
        ),
      ),
    );
    expect(reserves).toHaveLength(3);
    expect(reserves).toEqual(
      expect.arrayContaining([
        { platform: 'taobao', reserve_bp: 29 },
        { platform: 'jd', reserve_bp: 500 },
        { platform: 'pdd', reserve_bp: 5 },
      ]),
    );
    // Not even a number that only prints as an integer.
    expect(request!.raw!.replace(/"[^"]*"/g, '')).not.toMatch(/[.eE]\d|\d[eE]/);
    expect(request!.headers.has(IDEMPOTENCY_KEY)).toBe(false);
    expect(request!.headers.has(PROOF)).toBe(false);
    await settle();
    expect(server.sent(STEP_UP)).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[F1-08cj-PUBLISH-FLOW#2] 校验没通过不能试算也不能发布；通过了但没有试算报告仍不能发布',
  async () => {
    const server = serverOf();
    server.queue(
      VALIDATION,
      ok({
        valid: false,
        problems: [{ code: 'missing_rule', platform: 'jd', level: 'L1', order_type: 'share' }],
      }),
      PASSED,
    );
    await openDraft(server);
    publishClosed();
    expect(action('生成试算报告', main()).disabled).toBe(true);
    await press('校验', main());
    await seen(/1 项未通过/, main());
    expect(action('生成试算报告', main()).disabled).toBe(true);
    publishClosed();
    await press('重新校验', main());
    await waitFor(() => expect(action('生成试算报告', main()).disabled).toBe(false));
    publishClosed();
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[F1-08cj-PUBLISH-FLOW#3] 试算报告满 10 分钟就不能发布，重新试算后发布带的是新的试算号',
  async () => {
    const server = serverOf();
    const modal = await toPublish(server);
    expect(actions('确认发布', modal)).toHaveLength(1);
    vi.setSystemTime(new Date('2026-03-24T00:10:00+08:00'));
    await waitFor(() => expect(actions('确认发布', modal)).toEqual([]));
    expect(action('发布', main()).disabled).toBe(true);
    expect(server.sent(PUBLISH)).toEqual([]);
    server.queue(TRIALS, trial('trial-two', '2026-03-24T00:20:00+08:00'));
    server.queue(PUBLISH, refused(409, 20902, { resource: 'commission_rule_version' }));
    await press('重新生成试算报告', modal);
    await waitFor(() => expect(server.sent(TRIALS)).toHaveLength(2));
    await press('发布', main());
    await press('确认发布', await dialog('发布分佣规则 v4'));
    await waitFor(() => expect(server.sent(PUBLISH)).toHaveLength(1));
    expect(bodyOf(server.sent(PUBLISH)[0])).toEqual({ trial_id: 'trial-two' });
    await settle();
  },
  FLOW_TIMEOUT,
);

it(
  '[F1-08cj-PUBLISH-FLOW#4] 发布只带 trial_id，确认前不发、连点只发一次，不要动态码',
  async () => {
    const server = serverOf();
    const modal = await toPublish(server);
    expect(server.sent(PUBLISH)).toEqual([]);
    // BR-CALC-22: orders paid from the effective moment on use the new version.
    expect(text(modal)).toContain('2026-05-01 07:08:09');
    const answer = Promise.withResolvers<Response>();
    server.queue(PUBLISH, () => answer.promise);
    const confirm = action('确认发布', modal);
    await act(async () => {
      fireEvent.click(confirm);
      fireEvent.click(confirm);
    });
    await settle();
    expect(server.sent(PUBLISH)).toHaveLength(1);
    const [request] = server.sent(PUBLISH);
    expect(bodyOf(request)).toEqual({ trial_id: 'trial-one' });
    expect(request!.headers.has(PROOF)).toBe(false);
    expect(request!.headers.has(IDEMPOTENCY_KEY)).toBe(false);
    await act(async () => {
      answer.resolve(
        Response.json({
          code: 0,
          msg: '',
          data: { ...v4, status: 'published', published_at: NOW },
          trace_id: 't',
        }),
      );
    });
    await seen('已发布 v4');
    expect(server.sent(STEP_UP)).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it.each([
  { name: '断线', first: lost },
  { name: 'HTTP 500', first: refused(500, 50001) },
])(
  '[F1-08cj-PUBLISH-FLOW#5] 发布结果未知（$name）：不说失败、不自动重发、不能直接再确认，只能先查结果；查到还是草稿也只说可能仍在处理，离开后列表仍提示',
  async ({ first }) => {
    const server = serverOf();
    const modal = await toPublish(server);
    server.queue(PUBLISH, first);
    await press('确认发布', modal);
    await seen('可能已经发布', modal);
    await settle();
    expect(text(modal)).not.toMatch(SAYS_FAILED);
    expect(actions('确认发布', modal)).toEqual([]);
    const reads = server.sent(`GET ${DRAFT}`).length;
    await press('查询发布结果', modal);
    await waitFor(() => expect(server.sent(`GET ${DRAFT}`).length).toBeGreaterThan(reads));
    // Still a draft when read back: the publish may yet be running, so nothing is settled.
    await seen('可能仍在处理');
    await press('取消', modal);
    await press('取消', main());
    // The version list goes on saying it, from the moment of that publish.
    await seen('版本列表', main());
    await seen('2026-03-24 00:00:00', main());
    expect(text(main())).toMatch(/结果未知|没有收到确定的结果/);
    await settle();
    expect(text()).not.toMatch(SAYS_FAILED);
    expect(server.sent(PUBLISH)).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[F1-08cj-PUBLISH-FLOW#6] 只有 fund.view：列表、草稿与新建地址都没有写入口，也不发任何写请求或校验',
  async () => {
    const entries = /^(?:新建|编辑|保存|校验|重新校验|生成试算|试算|发布$|撤销|删除|确认)/;
    const server = serverOf({ permissions: ['fund.view'] });
    await open(server, '/commission-rules', NOW);
    await seen('版本列表', main());
    await waitFor(() => expect(text(main())).toContain('v4'));
    expect(actions(entries, main())).toEqual([]);
    window.history.pushState(null, '', `/commission-rules/${v4.rule_version_id}`);
    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(server.sent(`GET ${DRAFT}`)).toHaveLength(1));
    await seen('12.34%', main());
    expect(actions(entries, main())).toEqual([]);
    expect(within(main()).queryAllByRole('textbox')).toEqual([]);
    window.history.pushState(null, '', '/commission-rules/new');
    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await seen(/没有.*权限/, main());
    expect(actions(entries, main())).toEqual([]);
    expect(within(main()).queryAllByRole('textbox')).toEqual([]);
    await settle();
    expect(server.writes()).toEqual([]);
    expect(server.sent(VALIDATION)).toEqual([]);
  },
  FLOW_TIMEOUT,
);

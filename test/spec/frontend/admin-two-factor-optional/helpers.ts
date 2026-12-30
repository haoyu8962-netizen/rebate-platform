import { act } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import { createAdminShell } from '../../../../apps/admin/src/shell.ts';
import { admin_permission } from '../../../../packages/contracts-ts/src/index.ts';
import { ME, NOW, SESSION, TRACE, ok, stepData } from '../admin-auth/fixtures.ts';
import { installMediaQuery } from '../admin-auth-qr/helpers.ts';

vi.setConfig({ testTimeout: 30_000 });

export { ok };
export const KEY = 'couli.admin.session';
export const LOGIN = '/admin/v1/auth/login';
export const EXCHANGE = '/admin/v1/auth/session';
export const PERMISSIONS = '/admin/v1/me/permissions';
export const VERIFY = '/admin/v1/auth/step-up';
export const PASS = 'example-admin-step-up-token-totp';
export const OFF = { two_factor_off: true, step_up_waived: true } as const;
export const USER = { ...ME, verify_phone_masked: null, permissions: [] };
export const TICKET = {
  ...stepData('session'),
  login_ticket: 'example-login-ticket-session',
};

export interface Call {
  path: string;
  method: string;
  body: unknown;
  headers: Headers;
  token: string | null;
  url: URL;
}

export type Reply = (call: Call) => Response | Promise<Response> | undefined;

export function error(status: number, code: number, data?: unknown) {
  return Response.json({ code, msg: '', trace_id: TRACE, data }, { status });
}

export function challenge(tier: 'strict' | 'sudo' = 'strict') {
  return error(403, 10003, { tier });
}

let monitor: MutationObserver | undefined;

function watchCodes() {
  // 进后台或退出后输入框已经卸载，也要能发现过程中出现过的第二步。
  let seen = false;
  const selector = 'input[autocomplete="one-time-code"]';
  monitor = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(selector) || node.querySelector(selector)) seen = true;
      }
    }
  });
  monitor.observe(document.body, { childList: true, subtree: true });
  return () => seen;
}

export function unmount() {
  monitor?.disconnect();
  cleanup();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
}

afterEach(() => {
  unmount();
  vi.unstubAllGlobals();
});

export async function mount(route: string, reply: Reply) {
  installMediaQuery();
  window.history.replaceState(null, '', route);
  window.sessionStorage.clear();
  if (route !== '/login') {
    const session = { ...SESSION, last_active_at: new Date(NOW).toISOString() };
    window.sessionStorage.setItem(KEY, JSON.stringify(session));
  }
  const calls: Call[] = [];
  const sawCode = watchCodes();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const { headers, method } = request;
    const raw = await request.text();
    const call: Call = {
      path: url.pathname,
      url,
      method,
      headers,
      body: raw === '' ? undefined : JSON.parse(raw),
      token: headers.get('X-Step-Up-Token'),
    };
    calls.push(call);
    const response = reply(call);
    if (response !== undefined) return response;
    switch (call.path) {
      case LOGIN:
        return ok(TICKET);
      case EXCHANGE:
      case '/admin/v1/auth/totp':
        return ok(SESSION);
      case PERMISSIONS:
        return ok({ ...USER, ...OFF });
      case '/admin/v1/auth/logout':
        return ok({});
      case VERIFY:
        return ok({ step_up_token: PASS, tier: 'totp', expire_at: '2099-01-01T00:00:00Z' });
      case VERIFY + '/sms-codes':
        return error(403, 10003, { reason: 'verify_phone_missing' });
      default:
        return error(500, 50001);
    }
  };
  vi.stubGlobal('fetch', fetch);
  await act(async () => {
    render(
      createAdminShell({
        router: 'browser',
        environment: 'test',
        account: { username: 'placeholder', displayName: 'placeholder' },
        permissionsProvider: async () => ({ isSuper: false, permissions: [] }),
        onLogout: vi.fn(),
        clock: { now: () => NOW },
      }),
    );
  });
  return {
    calls,
    sawCode,
    at: (path: string) => calls.filter((call) => call.path === path),
    verification: () => calls.filter((call) => call.path.startsWith(VERIFY)),
  };
}

export type App = Awaited<ReturnType<typeof mount>>;

export async function visible(query: () => HTMLElement | null | undefined, hint: string) {
  return waitFor(
    () => {
      const element = query();
      expect(element, hint).toBeTruthy();
      return element!;
    },
    { timeout: 4000 },
  );
}

export function button(name: string | RegExp, root = document.body) {
  return visible(() => within(root).queryAllByRole('button', { name })[0], String(name));
}

export async function click(target: HTMLElement) {
  await act(async () => {
    fireEvent.click(target);
  });
}

export async function press(name: string | RegExp, root = document.body) {
  await click(await button(name, root));
}

export async function fill(input: HTMLElement, value: string) {
  await act(async () => {
    fireEvent.change(input, { target: { value } });
  });
}

export function queryDialog(name: string | RegExp) {
  // 测试下多个框的 aria-labelledby 可能同名。先看各自标题，只给无标题的框按名称兜底。
  const untitled = new Set<HTMLElement>();
  const selector = 'h1,h2,h3,h4,h5,h6,[role="heading"],.ant-modal-title,.ant-drawer-title';
  for (const box of screen.queryAllByRole('dialog').reverse()) {
    const titles = Array.from(box.querySelectorAll(selector)).filter(
      (title) => title.closest('[role="dialog"]') === box,
    );
    if (!titles.length) untitled.add(box);
    for (const title of titles) {
      const text = (title.textContent ?? '').trim().replace(/\s+/g, ' ');
      if (typeof name === 'string' ? text === name : name.test(text)) return box;
    }
  }
  if (!untitled.size) return null;
  const named = screen.queryAllByRole('dialog', { name });
  return named.filter((box) => untitled.has(box)).at(-1) ?? null;
}

export function dialog(name: string | RegExp) {
  return visible(() => queryDialog(name), String(name));
}

export async function cancelDialog(box: HTMLElement) {
  await press(/取\s*消/, box);
  // 填过内容的表单可能先询问是否放弃输入，等到出现放弃提示或表单关闭。
  const closed = () => !screen.queryAllByRole('dialog').includes(box);
  const discard = () => screen.queryByRole('button', { name: /^放\s*弃$/ });
  await waitFor(() => expect(closed() || discard() !== null).toBe(true));
  if (!closed()) await press(/^放\s*弃$/);
  await waitFor(() => expect(closed()).toBe(true));
}

export async function confirm(box: HTMLElement) {
  await press(/确\s*认|确\s*定|^(关闭|开启)两步验证$/, box);
}

export async function openMine(username = USER.username) {
  const bar = await banner(username);
  const entry = within(bar).queryByRole('button', { name: (name) => name.includes(username) });
  expect(entry, '顶栏账号可点击').not.toBeNull();
  await click(entry!);
  const item = await visible(
    () => screen.queryByRole('menuitem', { name: '我的账号' }),
    '我的账号',
  );
  await click(item);
  return dialog('我的账号');
}

export function otp() {
  return screen.queryByRole('textbox', { name: '动态码' });
}

async function submitCode() {
  await fill(await visible(otp, '动态码'), '123456');
  await press('验证并继续');
}

export async function verify(app: App) {
  expect(app.at(VERIFY)).toEqual([]);
  await submitCode();
  await waitFor(() => expect(app.at(VERIFY)).toHaveLength(1));
  const request = app.at(VERIFY)[0]!;
  expect(request).toMatchObject({ method: 'POST', body: { code: '123456' } });
  // 契约仍接受旧字段 tier。两者同时提供时以 method 为准。
  const body = request.body as { method?: string; tier?: string };
  expect(body.method ?? body.tier).toBe('totp');
}

// none 档对照允许直接提交、普通确认或既有的动态码弹窗。
export async function verifyIfPrompted(writes: () => Call[]) {
  const box = await waitFor(() => {
    const confirmation = queryDialog('确认操作');
    expect(writes().length > 0 || otp() !== null || confirmation !== null).toBe(true);
    return confirmation;
  });
  if (box) await press('确认执行', box);
  else if (otp()) await submitCode();
}

export async function expectStableWrites(writes: () => Call[], count = 1) {
  await waitFor(() => expect(writes()).toHaveLength(count));
  // 让出一个宏任务，等响应引起的更新完成后再查，避免漏掉紧随其后的重复提交。
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  expect(writes()).toHaveLength(count);
}

export async function expectUnsupportedAlert(previous: HTMLElement[]) {
  await waitFor(() => {
    const alerts = screen.queryAllByRole('alert').filter((alert) => !previous.includes(alert));
    const messages = alerts.map((alert) => alert.textContent ?? '');
    expect(messages).toContainEqual(expect.stringMatching(/不支持|不能|无法|不允许/));
  });
}

export function expectNoVerification(app: App) {
  expect(otp()).toBeNull();
  expect(app.sawCode(), '免验过程中不应出现验证码输入框').toBe(false);
  expect(app.verification()).toEqual([]);
}

export async function navigate(path: string) {
  await act(async () => {
    window.history.pushState(null, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}

// 权限列表在两组回答中完全相同，只改变当前会话的两个免验标志。
export function operator(waived: boolean) {
  const strict = [
    'fund.adjust',
    'fund.writeoff',
    'config.business',
    'switch.all',
    'payout.execute',
  ];
  const sudo = [
    'pii.reveal_phone',
    'risk.freeze',
    'union.binding_reset',
    'union.account_auth',
    'union.pid',
    'withdraw.review',
    'fund.recon',
    'tax.export_full',
  ];
  return {
    ...USER,
    is_super: true,
    permissions: admin_permission.map((key) => ({
      key,
      step_up_tier: strict.includes(key) ? 'strict' : sudo.includes(key) ? 'sudo' : null,
      step_up_operations: [],
    })),
    ...(waived ? OFF : {}),
  };
}

export function tab(name: RegExp) {
  return visible(() => screen.queryAllByRole('tab', { name })[0], String(name)).then(click);
}

export function field(root: HTMLElement, name: string | RegExp) {
  return visible(() => within(root).queryAllByLabelText(name)[0], String(name));
}

export function page(items: readonly unknown[], url: URL) {
  const size = Number(url.searchParams.get('page_size') ?? 20);
  const current = Number(url.searchParams.get('page') ?? 1);
  const start = (current - 1) * size;
  return ok({
    items: items.slice(start, start + size),
    total: items.length,
    page: current,
    page_size: size,
  });
}

interface FundsCase {
  route: string;
  path: string;
  method?: 'POST' | 'PUT';
  keyed?: boolean;
  allowDirectWrite?: boolean;
  reply: Reply;
  prepare?: () => Promise<void>;
  // 自带表单的入口返回已填妥的表单。直接操作则先点入口，由通用确认框接手。
  open: () => Promise<HTMLElement | void>;
  submit?: string | RegExp;
  operation?: string;
  impact?: string | string[];
}

async function compareMode(test: FundsCase, waived: boolean) {
  const app = await mount(test.route, (call) => {
    if (call.path === PERMISSIONS) return ok(operator(waived));
    return test.reply(call);
  });
  const writes = () =>
    app.calls.filter((call) => call.method !== 'GET' && !call.path.startsWith(VERIFY));
  const pending = () => {
    expectNoVerification(app);
    expect(writes()).toEqual([]);
  };
  await test.prepare?.();
  async function open() {
    const form = await test.open();
    if (form) return form;
    if (!waived) return undefined;
    pending();
    const box = await dialog('确认操作');
    expect(box.textContent).toContain(`本次操作：${test.operation}`);
    const impact = test.impact ?? [];
    for (const detail of Array.isArray(impact) ? impact : [impact]) {
      expect(box.textContent).toContain(detail);
    }
    return box;
  }
  if (waived) {
    const first = await open();
    expect(first).toBeDefined();
    pending();
    await cancelDialog(first!);
    pending();
  }
  const box = await open();
  if (box) {
    pending();
    await press(test.submit ?? '确认执行', box);
  }
  if (waived) {
    expectNoVerification(app);
    await waitFor(() => expect(queryDialog('确认操作')).toBeNull());
  } else if (test.allowDirectWrite) {
    await verifyIfPrompted(writes);
  } else {
    await visible(otp, '相同输入在未免验时必须验证动态码');
    expect(writes()).toEqual([]);
    await verify(app);
  }
  // 调账列表的读取和新建共用路径，只按写请求计数。
  await expectStableWrites(writes);
  const sent = writes()[0]!;
  expect(sent.path).toBe(test.path);
  expect(sent.method).toBe(test.method ?? 'POST');
  if (test.keyed !== false) expect(sent.headers.get('Idempotency-Key') ?? '').toMatch(/\S/);
  if (waived) {
    expect(sent.token).toBeNull();
    expectNoVerification(app);
  } else if (!test.allowDirectWrite) {
    expect(sent.token).toBe(PASS);
    expect(app.at(VERIFY)).toHaveLength(1);
  }
  return sent.body;
}

export async function compare(test: FundsCase) {
  const waived = await compareMode(test, true);
  unmount();
  const normal = await compareMode(test, false);
  expect(waived).toStrictEqual(normal);
  return waived;
}

export function banner(username: string) {
  return visible(() => {
    const bar = screen.queryByRole('banner');
    return bar?.textContent?.includes(username) ? bar : null;
  }, username);
}

// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { TITLES } from '../admin-auth/fixtures.ts';
import {
  KEY,
  OFF,
  PASS,
  PERMISSIONS,
  USER,
  VERIFY,
  banner,
  challenge,
  confirm,
  dialog,
  error,
  expectNoVerification,
  expectUnsupportedAlert,
  mount,
  ok,
  openMine,
  otp,
  press,
  unmount,
  verify,
  visible,
  type App,
  type Reply,
} from './helpers.ts';

const DISABLE = '/admin/v1/me/two-factor/disable';
const ENABLE = '/admin/v1/me/two-factor/enable';
const CLOSE = '关闭两步验证';
const OPEN = '开启两步验证';

async function mine(off: boolean, respond: Reply = () => undefined) {
  const app = await mount('/', (call) => {
    if (call.path === PERMISSIONS) return ok(off ? { ...USER, ...OFF } : USER);
    return respond(call);
  });
  const drawer = await openMine();
  return { ...app, drawer };
}

function state(drawer: HTMLElement, off: boolean) {
  const view = within(drawer);
  expect(view.queryByText('两步验证')).not.toBeNull();
  expect(view.queryByText(off ? '已关闭' : '已开启')).not.toBeNull();
  expect(view.queryByRole('button', { name: off ? OPEN : CLOSE })).not.toBeNull();
  expect(view.queryByRole('button', { name: off ? CLOSE : OPEN })).toBeNull();
}

async function ask(drawer: HTMLElement, action: string) {
  await press(action, drawer);
  const box = await dialog(action);
  expect(box).not.toBe(drawer);
  expect(within(box).queryByRole('button', { name: /取\s*消/ })).not.toBeNull();
  expect(otp()).toBeNull();
  return box;
}

function attempts(app: App) {
  return app.calls
    .filter((call) => call.path.includes('/two-factor/'))
    .map(({ path, method, body, token }) => ({ path, method, body, token }));
}

const first = { path: DISABLE, method: 'POST', body: undefined, token: null };

async function startClose(cancelFirst = false) {
  const gate = Promise.withResolvers<Response>();
  const app = await mine(false, ({ path, token }) => {
    if (path === DISABLE) return token === null ? gate.promise : ok({});
    return undefined;
  });
  if (cancelFirst) {
    const cancelled = await ask(app.drawer, CLOSE);
    await press(/取\s*消/, cancelled);
    await waitFor(() => expect(screen.queryAllByRole('dialog')).not.toContain(cancelled));
    expect(attempts(app)).toEqual([]);
    expect(app.verification()).toEqual([]);
    state(app.drawer, false);
  }
  const box = await ask(app.drawer, CLOSE);
  expect(attempts(app)).toEqual([]);
  expect(app.verification()).toEqual([]);
  await confirm(box);
  await waitFor(() => expect(attempts(app)).toEqual([first]));
  expectNoVerification(app);
  await act(async () => {
    gate.resolve(challenge());
  });
  await visible(otp, '服务端要求严格验证后才弹动态码');
  expect(attempts(app)).toEqual([first]);
  expect(app.verification()).toEqual([]);
  return app;
}

async function loggedOut(status: string) {
  await visible(() => screen.queryByRole('heading', { name: TITLES.credentials }), '回到登录页');
  expect(window.location.pathname).toBe('/login');
  expect(window.sessionStorage.getItem(KEY)).toBeNull();
  expect(document.body.textContent).toContain(status);
}

it('[AC-F1-08czm#5] 本人状态和切换方向跟随权限接口，省略关闭标志时视为开启', async () => {
  const enabled = await mine(false);
  state(enabled.drawer, false);
  unmount();
  const disabled = await mine(true);
  state(disabled.drawer, true);
});

it('[AC-F1-08czm#6] 本人取消关闭不发请求，确认后按严格验证要求重发并退出', async () => {
  const app = await startClose(true);
  await verify(app);
  await loggedOut('已关闭');
  expect(document.body.textContent).toContain('重新登录');
  expect(attempts(app)).toEqual([first, { ...first, token: PASS }]);
  expect(app.at(VERIFY)).toHaveLength(1);
  expect(app.calls.map((call) => call.path).filter((p) => p === DISABLE || p === VERIFY)).toEqual([
    DISABLE,
    VERIFY,
    DISABLE,
  ]);
});

it('[AC-F1-08czm#7] 在动态码框取消关闭，原会话与开启状态保留，不再提交', async () => {
  const app = await startClose();
  await press(/取\s*消/, await dialog(/二次验证.*动态码/));
  await waitFor(() => expect(otp()).toBeNull());
  await banner(USER.username);
  expect(window.sessionStorage.getItem(KEY)).not.toBeNull();
  state(await dialog('我的账号'), false);
  expect(attempts(app)).toEqual([first]);
  expect(window.location.pathname).not.toBe('/login');
  expect(app.verification()).toEqual([]);
});

it('[AC-F1-08czm#8] 本人开启确认后直接提交，不验证，退出并说明已开启', async () => {
  const app = await mine(true, ({ path }) => (path === ENABLE ? ok({}) : undefined));
  const box = await ask(app.drawer, OPEN);
  expect(attempts(app)).toEqual([]);
  await confirm(box);
  await loggedOut('已开启');
  expect(attempts(app)).toEqual([{ ...first, path: ENABLE }]);
  expectNoVerification(app);
});

it('[AC-F1-08czm#9] 当前环境不允许关闭时说明原因，保持开启和登录，不重试', async () => {
  const app = await mine(false, ({ path }) => (path === DISABLE ? error(503, 50301) : undefined));
  const box = await ask(app.drawer, CLOSE);
  expect(attempts(app)).toEqual([]);
  const previous = screen.queryAllByRole('alert');
  await confirm(box);
  await expectUnsupportedAlert(previous);
  expect(screen.queryByRole('button', { name: /刷新核对/ })).toBeNull();
  expect(window.sessionStorage.getItem(KEY)).not.toBeNull();
  expect(window.location.pathname).not.toBe('/login');
  state(app.drawer, false);
  expect(attempts(app)).toEqual([first]);
  expectNoVerification(app);
});

it('[AC-F1-08czm#10] 刚关闭后登录步骤不再预告动态码，普通登录页照旧显示', async () => {
  const app = await startClose();
  await verify(app);
  await loggedOut('已关闭');
  const steps = () => screen.queryByRole('group', { name: '登录步骤' })?.textContent ?? '';
  expect(steps()).not.toContain('动态码');
  unmount();
  await mount('/login', () => undefined);
  await visible(() => screen.queryByRole('heading', { name: TITLES.credentials }), '登录');
  expect(steps()).toContain('动态码');
});

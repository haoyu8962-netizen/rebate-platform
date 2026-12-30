// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ADMIN_ONE, ADMIN_PAGE } from '../admin-data/fixtures.ts';
import {
  KEY,
  PASS,
  PERMISSIONS,
  VERIFY,
  cancelDialog,
  challenge,
  click,
  confirm,
  dialog,
  error,
  expectNoVerification,
  expectStableWrites,
  expectUnsupportedAlert,
  fill,
  mount,
  ok,
  operator,
  otp,
  press,
  unmount,
  verify,
  visible,
  type App,
} from './helpers.ts';

const OWNER = ADMIN_ONE.data;
const OTHER = { ...ADMIN_PAGE.data.items[0]!, row_version: 6 };
const LIST = '/admin/v1/admins';
const DETAIL = `${LIST}/${OTHER.admin_id}`;
const ENABLE = `${DETAIL}/two-factor/enable`;
const DISABLE = `${DETAIL}/two-factor/disable`;
const REASON = '联调账号由本人当面确认';
const TITLE = `账号 ${OTHER.username}`;

async function admins(off = false, failure?: 'network' | 'server' | 'unsupported') {
  let current = off;
  let version = OTHER.row_version;
  const target = () => ({
    ...OTHER,
    ...(current ? { two_factor_off: true } : {}),
    row_version: version,
  });
  const gate = Promise.withResolvers<Response>();
  const app = await mount('/admins', ({ path, token }) => {
    if (path === PERMISSIONS) {
      const { username, admin_id } = OWNER;
      return ok({ ...operator(false), username, admin_id });
    }
    if (path === LIST) return ok({ ...ADMIN_PAGE.data, items: [OWNER, target()] });
    if (path === DETAIL) return ok(target());
    if (path === `${LIST}/${OWNER.admin_id}`) return ok(OWNER);
    if (path === '/admin/v1/me/two-factor/disable') return challenge();
    if (path !== ENABLE && path !== DISABLE) return undefined;
    if (failure === 'unsupported') return error(503, 50301);
    if (path === DISABLE && token === null) return gate.promise;
    current = path === DISABLE;
    version++;
    // 服务端可能已改成功，但客户端没有收到确定答复。
    if (failure === 'network') return Promise.reject(new Error('network'));
    if (failure === 'server') return error(500, 50001);
    return ok(target());
  });
  return {
    ...app,
    async requireCode() {
      await act(async () => {
        gate.resolve(challenge());
      });
    },
  };
}

function row(name: string) {
  const rows = screen.queryAllByRole('row');
  return rows.find((line) => line.textContent?.includes(name));
}

async function account(name: string) {
  const line = await visible(() => row(name), name);
  const entry = within(line).queryByRole('link', { name });
  expect(entry, '账号名打开对应账号的抽屉').not.toBeNull();
  await click(entry!);
  return dialog(`账号 ${name}`);
}

async function edit(off = false, existing?: HTMLElement) {
  const drawer = existing ?? (await account(OTHER.username));
  expect(drawer.textContent).toContain('两步验证');
  expect(drawer.textContent).toContain(off ? '已关闭' : '已开启');
  const action = off ? '开启' : '关闭';
  await press(`${action}两步验证`, drawer);
  const box = await dialog(`${action} ${OTHER.username} 的两步验证`);
  const find = () => within(box).queryByRole('textbox', { name: /原因/ });
  const input = await visible(find, '原因');
  return { drawer, box, input };
}

function writes(app: App) {
  return app.calls.filter((call) => call.path.includes('/two-factor/'));
}

async function submit(app: App, off: boolean, existing?: HTMLElement) {
  const { drawer, box, input } = await edit(off, existing);
  await fill(input, REASON);
  expect(writes(app)).toEqual([]);
  expectNoVerification(app);
  await confirm(box);
  return drawer;
}

async function updated(off: boolean) {
  const drawer = await dialog(TITLE);
  const status = off ? '已关闭' : '已开启';
  await waitFor(() => expect(drawer.textContent).toContain(status));
  expect(window.location.pathname).toBe('/admins');
  expect(window.sessionStorage.getItem(KEY)).not.toBeNull();
}

it('[AC-F1-08czm#11] 超管代改必须填写原因，按码点计数，最多二百字', async () => {
  const app = await admins(true);
  const { box, input } = await edit(true);
  const reason = '核'.repeat(199) + '𠮷';
  for (const invalid of ['', '  　 ', reason + '字']) {
    await fill(input, invalid);
    await confirm(box);
    await waitFor(() => {
      expect(input.getAttribute('aria-invalid')).toBe('true');
      const ids = ['aria-errormessage', 'aria-describedby']
        .map((attr) => input.getAttribute(attr) ?? '')
        .join(' ')
        .split(/\s+/)
        .filter(Boolean);
      const messages = ids.map((id) => document.getElementById(id)?.textContent);
      expect(messages.join(' ')).toMatch(/\S/);
    });
    expect(writes(app)).toEqual([]);
    expectNoVerification(app);
  }
  await fill(input, reason);
  await waitFor(() => expect(input.getAttribute('aria-invalid')).not.toBe('true'));
  await confirm(box);
  await waitFor(() => expect(writes(app)).toHaveLength(1));
  expect(app.at(ENABLE)[0]?.body).toStrictEqual({ reason });
});

it('[AC-F1-08czm#12] 关闭他人先无令牌，按要求验证后原样重发，更新抽屉状态', async () => {
  const app = await admins();
  const { drawer, box, input } = await edit();
  await fill(input, REASON);
  await cancelDialog(box);
  expect(writes(app)).toEqual([]);
  expectNoVerification(app);
  await submit(app, false, drawer);
  await waitFor(() => expect(writes(app)).toHaveLength(1));
  expect(app.at(DISABLE)[0]?.token).toBeNull();
  expectNoVerification(app);
  await app.requireCode();
  await visible(otp, '关闭他人要求动态码');
  expect(writes(app)).toHaveLength(1);
  expect(app.verification()).toEqual([]);
  await verify(app);
  await updated(true);
  expect(writes(app)).toHaveLength(2);
  const sent = app.calls.filter((call) => [DISABLE, VERIFY].includes(call.path));
  expect(sent.map((call) => call.path)).toEqual([DISABLE, VERIFY, DISABLE]);
  expect(app.at(DISABLE).map((call) => call.token)).toEqual([null, PASS]);
  for (const call of app.at(DISABLE)) {
    expect(call.method).toBe('POST');
    expect(call.body).toStrictEqual({ reason: REASON });
  }
  expect(app.at(VERIFY)).toHaveLength(1);
});

it('[AC-F1-08czm#13] 开启他人的两步验证只向目标账号提交一次，不弹动态码', async () => {
  const app = await admins(true);
  await submit(app, true);
  await updated(false);
  expectNoVerification(app);
  expect(writes(app)).toHaveLength(1);
  expect(app.at(ENABLE)[0]).toMatchObject({ method: 'POST', token: null });
  expect(app.at(ENABLE)[0]?.body).toStrictEqual({ reason: REASON });
});

it('[AC-F1-08czm#14] 超管自己的账号只能跳转到我的账号，不可走代改接口', async () => {
  const app = await admins();
  const own = await account(OWNER.username);
  expect(within(own).queryByRole('button', { name: /^(开启|关闭)两步验证$/ })).toBeNull();
  await press('到我的账号修改', own);
  const mine = await dialog('我的账号');
  await press('关闭两步验证', mine);
  await confirm(await dialog('关闭两步验证'));
  await visible(otp, '超管关闭自己同样要验证');
  expect(writes(app).map((call) => call.path)).toEqual(['/admin/v1/me/two-factor/disable']);
});

it('[AC-F1-08czm#15] 代改遇断网或服务异常只提示刷新核对，核对只读新状态', async () => {
  for (const failure of ['network', 'server'] as const) {
    const app = await admins(true, failure);
    const drawer = await submit(app, true);
    const find = () => screen.queryByRole('button', { name: /刷新核对/ });
    const refresh = await visible(find, '核对');
    expect(drawer.textContent).toContain('已关闭');
    expect(writes(app)).toHaveLength(1);
    const before = app.calls.length;
    await click(refresh);
    await updated(false);
    const reads = app.calls.slice(before);
    expect(reads.some((call) => [LIST, DETAIL].includes(call.path))).toBe(true);
    expect(reads.every((call) => call.method === 'GET')).toBe(true);
    expect(app.at(ENABLE)).toHaveLength(1);
    expect(writes(app)).toHaveLength(1);
    unmount();
  }
});

it('[AC-F1-08czm#62] 关闭他人遇 50301 提示不支持，不刷新核对、不重试，保持开启和登录', async () => {
  const app = await admins(false, 'unsupported');
  const { box, input } = await edit();
  await fill(input, REASON);
  const previous = screen.queryAllByRole('alert');
  await confirm(box);
  await expectUnsupportedAlert(previous);
  await expectStableWrites(() => writes(app));
  expect(writes(app)[0]).toMatchObject({ method: 'POST', path: DISABLE, body: { reason: REASON } });
  expect(screen.queryByRole('button', { name: /刷新核对/ })).toBeNull();
  expect(screen.queryAllByText(/刷新核对/)).toHaveLength(0);
  await updated(false);
  expectNoVerification(app);
});

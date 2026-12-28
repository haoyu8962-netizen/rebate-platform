// @vitest-environment jsdom
import { inspect } from 'node:util';
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { detail } from '../admin-users/fixtures.ts';
import { ADMINS, ONE_ADMIN as ONE, account, openAccount, permissionBox } from './fixtures.ts';
import {
  ADMIN_ID,
  FLOW_TIMEOUT,
  PROOF,
  STEP_UP,
  STEP_UP_TITLE,
  actions,
  bodyOf,
  click,
  closed,
  createServer,
  dialog,
  dialogs,
  field,
  main,
  ok,
  open,
  pageOf,
  press,
  refused,
  seen,
  settle,
  text,
  type,
  verify,
  type Server,
} from './helpers.ts';

// ---- 后台账号（BR-ID-34、BR-ID-43；adminCreateAdmin 等）----
const PASSWORD = 'example-initial-password';
const COPY_PASSWORD = 'example-one-time-password';
const OWNER = { isSuper: true };
async function openAdmins(): Promise<Server> {
  const server = createServer(OWNER, {
    [`GET ${ADMINS}`]: ok(pageOf(account())),
    [`GET ${ONE}`]: ok(account()),
  });
  await open(server, '/admins');
  await seen('cs.xiaoli', main());
  return server;
}
/** The items of the 【更多】 that is open now. */
const menuItems = (): Element[] => [
  ...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) [role="menuitem"]'),
];
/** The entries a drawer offers, those under its 【更多】 included. */
async function entriesOf(drawer: HTMLElement): Promise<string> {
  await settle();
  const names = actions(/./, drawer).map((node) => text(node));
  const [more] = actions('更多', drawer);
  if (more !== undefined) {
    await click(more);
    await waitFor(() => expect(menuItems().length).toBeGreaterThan(0));
    names.push(...menuItems().map((node) => text(node)));
  }
  return names.join('|');
}
/** Presses an entry of the drawer, wherever it stands: on the drawer or under 【更多】. */
async function enter(name: string, drawer: HTMLElement): Promise<void> {
  await waitFor(() =>
    expect([...actions(name, drawer), ...actions('更多', drawer)].length).toBeGreaterThan(0),
  );
  if (actions(name, drawer).length > 0) {
    await press(name, drawer);
    return;
  }
  if (menuItems().length === 0) await press('更多', drawer);
  await pick(name);
}
async function pick(name: string): Promise<void> {
  const item = await waitFor(() => {
    const found = [...document.querySelectorAll('[role="menuitem"]')].filter(
      (node) => text(node) === name,
    );
    expect(found, `menu item ${name}`).toHaveLength(1);
    return found[0]!;
  });
  await click(item);
}
/** Nothing of a secret stays: page (attributes too), address, or either storage. */
function nowhere(secret: string): void {
  const inputs = [...document.querySelectorAll<HTMLInputElement>('input, textarea')];
  expect(document.documentElement.outerHTML).not.toContain(secret);
  expect(inputs.map(({ value }) => value).join('\n')).not.toContain(secret);
  expect(window.location.href + JSON.stringify(window.history.state)).not.toContain(secret);
  expect(JSON.stringify({ ...window.sessionStorage, ...window.localStorage })).not.toContain(
    secret,
  );
}

it(
  '[AC-F1-10n-ADMIN#1] 新建账号：只发登录名与显示名称、不要动态码；初始密码只显示一次，关闭后页面、地址与存储里都没有，重新打开该账号也没有',
  async () => {
    const server = await openAdmins();
    const created = account({
      admin_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b03',
      username: 'cs.new',
      permissions: [],
      row_version: 0,
    });
    server.queue(`POST ${ADMINS}`, ok({ account: created, initial_password: PASSWORD }));
    await press('新建账号', main());
    const form = await dialog('新建账号');
    await type(form, '登录名', 'cs.new');
    await type(form, '显示名称', '客服小狸');
    await press('确认新建', form);
    await seen(PASSWORD);
    expect(server.writes().map(({ key }) => key)).toEqual([`POST ${ADMINS}`]);
    expect(bodyOf(server.sent(`POST ${ADMINS}`)[0])).toEqual({
      username: 'cs.new',
      display_name: '客服小狸',
    });
    await press('已记录，关闭');
    await waitFor(() => expect(text()).not.toContain(PASSWORD));
    nowhere(PASSWORD);
    await openAccount();
    await settle();
    nowhere(PASSWORD);
    expect(server.writes()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-ADMIN#2] 调整权限点：先过动态码再提交；提交的是整组权限点加读到的 expected_row_version，不是增减量',
  async () => {
    const server = await openAdmins();
    // Someone else has changed the account since the list was read: this is what is edited.
    server.queue(
      `GET ${ONE}`,
      ok(account({ permissions: ['order.view', 'user.lookup', 'fund.view'], row_version: 6 })),
    );
    await openAccount();
    await press('调整权限点');
    expect((await permissionBox('fund.view')).checked).toBe(true);
    await click(await permissionBox('order.claim'));
    await click(await permissionBox('user.lookup'));
    const save = `PUT ${ONE}/permissions`;
    server.queue(save, ok(account({ permissions: ['order.view'], row_version: 7 })));
    await press('验证并保存');
    await dialog(STEP_UP_TITLE);
    expect(server.writes()).toEqual([]);
    await verify();
    await waitFor(() => expect(server.sent(save)).toHaveLength(1));
    expect(server.writes().map(({ key }) => key)).toEqual([STEP_UP, save]);
    const [request] = server.sent(save);
    const { permissions, ...rest } = bodyOf(request) as { permissions: string[] };
    expect(rest).toEqual({ expected_row_version: 6 });
    expect(permissions.toSorted()).toEqual(['fund.view', 'order.claim', 'order.view']);
    expect(request!.headers.get(PROOF)).toBe('proof-1');
    await settle();
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-ADMIN#3] 停用账号必须写原因：没写或只有空白不发；写了发一次，不要动态码',
  async () => {
    const server = await openAdmins();
    await openAccount();
    await press('更多');
    await pick('停用账号');
    const modal = await dialog('停用账号');
    await press('确认停用', modal);
    await type(modal, /原因/, '   ');
    await press('确认停用', modal);
    await settle();
    expect(server.writes()).toEqual([]);
    const disable = `POST ${ONE}/disable`;
    server.queue(disable, ok(account({ status: 'disabled', row_version: 5 })));
    await type(modal, /原因/, '已调岗，交接完成');
    await press('确认停用', modal);
    await closed('停用账号');
    expect(server.writes().map(({ key }) => key)).toEqual([disable]);
    expect(bodyOf(server.sent(disable)[0])).toEqual({ reason: '已调岗，交接完成' });
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-ADMIN#4] 普通账号进不了后台账号页：菜单里没有，直接打开地址也不请求、不显示账号',
  async () => {
    const sidebar = () => within(document.querySelector<HTMLElement>('nav, aside')!);
    // The same address for a super admin, so that what is absent below is known to exist.
    await openAdmins();
    expect(sidebar().queryAllByText('后台账号与权限').length).toBeGreaterThan(0);
    expect(main().querySelector('table')).not.toBeNull();
    // First red without the page: 【新建账号】 is not there yet.
    await waitFor(() => expect(actions('新建账号', main())).toHaveLength(1));
    await settle();
    cleanup();
    const server = createServer({ permissions: ['content.pool', 'audit.view_all'] }, {});
    await open(server, '/admins');
    await settle();
    const menu = sidebar();
    expect(menu.queryAllByText('商品池').length).toBeGreaterThan(0);
    expect(menu.queryAllByText('后台账号与权限')).toEqual([]);
    expect(actions('新建账号')).toEqual([]);
    expect(main().querySelector('table')).toBeNull();
    expect(server.log.filter(({ path }) => path.startsWith(ADMINS))).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-ADMIN#5] 超管账号的抽屉：看别的超管能重置动态码（写原因、先过动态码），没有停用、权限点、初始密码与改名；看自己没有重置、停用与权限点',
  async () => {
    const bound = { is_super: true, permissions: [], totp_bound: true };
    const mine = account({ ...bound, admin_id: ADMIN_ID, username: 'ops-yi' });
    const other = account({ ...bound, username: 'super.two' });
    const server = createServer(OWNER, {
      [`GET ${ADMINS}`]: ok(pageOf(mine, other)),
      [`GET ${ONE}`]: ok(other),
      [`GET ${ADMINS}/${ADMIN_ID}`]: ok(mine),
    });
    await open(server, '/admins');
    await seen('super.two', main());
    // The contract refuses these for every super admin (10403, 「不可修改」), one's own account
    // included; the reset is refused for one's own account only. Other entries are not judged.
    const refusedForSuper = /停用账号|调整权限点|重新生成初始密码|修改名称/;
    const own = await openAccount('ops-yi');
    const mineOffered = await entriesOf(own);
    expect(mineOffered).not.toMatch(refusedForSuper);
    expect(mineOffered).not.toContain('重置动态码');
    await click(own.querySelector('.ant-drawer-close')!);
    await closed('账号 ops-yi');
    const drawer = await openAccount('super.two');
    const offered = await entriesOf(drawer);
    expect(offered).toContain('重置动态码');
    expect(offered).not.toMatch(refusedForSuper);
    await enter('重置动态码', drawer);
    const modal = await dialog('重置动态码');
    await press('验证并重置', modal);
    await settle();
    expect(server.writes()).toEqual([]);
    const reset = `POST ${ONE}/totp/reset`;
    server.queue(reset, ok({ ...other, totp_bound: false, row_version: 5 }));
    await type(modal, /原因/, '当面核实本人');
    await press('验证并重置', modal);
    await verify();
    await closed('重置动态码');
    expect(server.writes().map(({ key }) => key)).toEqual([STEP_UP, reset]);
    expect(bodyOf(server.sent(reset)[0])).toEqual({ reason: '当面核实本人' });
    expect(server.sent(reset)[0]!.headers.get(PROOF)).toBe('proof-1');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-ADMIN#6] 同一会话连着保存两次权限点：每次都先过一次验证，两次请求带的凭证不同',
  async () => {
    const save = `PUT ${ONE}/permissions`;
    let current = account();
    const server = createServer(OWNER, {
      [`GET ${ADMINS}`]: (request) => ok(pageOf(current))(request),
      [`GET ${ONE}`]: (request) => ok(current)(request),
      [save]: (request) => {
        if (!request.headers.has(PROOF)) return refused(403, 10003, { tier: 'strict' })(request);
        const { permissions } = bodyOf(request) as { permissions: string[] };
        current = account({ permissions, row_version: (current.row_version ?? 0) + 1 });
        return ok(current)(request);
      },
    });
    await open(server, '/admins');
    await seen('cs.xiaoli', main());
    for (const [round, code] of ['order.claim', 'fund.view'].entries()) {
      if (dialogs('账号 cs.xiaoli').length === 0) await openAccount();
      await press('调整权限点');
      await click(await permissionBox(code));
      await press('验证并保存');
      // Asked again the second time as well, before anything is sent.
      await dialog(STEP_UP_TITLE);
      expect(server.sent(save)).toHaveLength(round);
      await verify();
      await waitFor(() => expect(server.sent(save)).toHaveLength(round + 1));
      await waitFor(() => expect(actions('验证并保存')).toEqual([]));
      await settle();
    }
    expect(server.writes().map(({ key }) => key)).toEqual([STEP_UP, save, STEP_UP, save]);
    const proofs = server.sent(save).map(({ headers }) => headers.get(PROOF));
    expect(proofs).toEqual(['proof-1', 'proof-2']);
  },
  FLOW_TIMEOUT,
);

const REGENERATE = `POST ${ONE}/initial-password`;
/** An account whose holder has not signed in yet. */
const FRESH = account({ totp_bound: false, permissions: [] });
const regenerated = ok({ account: { ...FRESH, row_version: 5 }, initial_password: PASSWORD });
async function openFreshAccount(): Promise<Server> {
  const server = createServer(OWNER, {
    [`GET ${ADMINS}`]: ok(pageOf(FRESH)),
    [`GET ${ONE}`]: ok(FRESH),
  });
  await open(server, '/admins');
  await seen('cs.xiaoli', main());
  return server;
}
/** 【重新生成初始密码】 as far as the verification. */
async function askForPassword(): Promise<void> {
  await enter('重新生成初始密码', dialogs('账号 cs.xiaoli')[0] ?? (await openAccount()));
  await press('验证并生成', await dialog('重新生成初始密码'));
  await dialog(STEP_UP_TITLE);
}
/** What an address or a storage would keep. */
const kept = (): string =>
  window.location.href +
  JSON.stringify([window.history.state, { ...window.sessionStorage }, { ...window.localStorage }]);

it(
  '[AC-F1-10n-ADMIN#7] 重新生成初始密码：先验证再请求；密码只显示一次，不进地址、存储与控制台日志',
  async () => {
    const printed: string[] = [];
    for (const level of ['debug', 'info', 'log', 'warn', 'error'] as const) {
      const spy = vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        printed.push(inspect(args, { depth: 6 }));
      });
      onTestFinished(() => spy.mockRestore());
    }
    const server = await openFreshAccount();
    server.queue(REGENERATE, regenerated);
    await askForPassword();
    expect(server.writes()).toEqual([]);
    await verify();
    const result = await dialog('新的初始密码');
    await seen(PASSWORD, result);
    expect(kept()).not.toContain(PASSWORD);
    expect(server.writes().map(({ key }) => key)).toEqual([STEP_UP, REGENERATE]);
    const [request] = server.sent(REGENERATE);
    expect(request!.headers.get(PROOF)).toBe('proof-1');
    // The contract has no request body here.
    expect(bodyOf(request) ?? {}).toEqual({});
    await press('已记录，关闭', result);
    await closed('新的初始密码');
    await settle();
    nowhere(PASSWORD);
    expect(printed.join('\n')).not.toContain(PASSWORD);
    expect(server.sent(REGENERATE)).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-ADMIN#8] 本人已改过密码或已绑定（20902）：重新读取账号、不自动重发，不显示密码，上一次生成的也不再出现',
  async () => {
    const server = await openFreshAccount();
    const conflict = refused(409, 20902, { resource: 'admin_account' });
    server.queue(REGENERATE, regenerated, conflict);
    await askForPassword();
    await verify();
    await press('已记录，关闭', await dialog('新的初始密码'));
    await closed('新的初始密码');
    await askForPassword();
    await verify();
    await waitFor(() => expect(server.sent(REGENERATE)).toHaveLength(2));
    const answered = server.log.indexOf(server.sent(REGENERATE)[1]!);
    const readAgain = () =>
      server.log.slice(answered).some(({ key }) => key.startsWith(`GET ${ADMINS}`));
    await waitFor(() => expect(readAgain(), 'the account is read again').toBe(true));
    await settle();
    expect(dialogs('新的初始密码')).toEqual([]);
    nowhere(PASSWORD);
    expect(server.sent(REGENERATE)).toHaveLength(2);
  },
  FLOW_TIMEOUT,
);

// ---- 本人验证手机号（BR-ID-34 严格级；adminSetMyVerifyPhone）----
it(
  '[AC-F1-10n-PHONE#1] 顶栏账号菜单打开本人验证手机号：先发短信码，过动态码后才 PUT /me/verify-phone，只带手机号与验证码',
  async () => {
    const phone = '13900000002';
    const url = '/admin/v1/me/verify-phone';
    const server = createServer(
      { permissions: ['content.pool'], verifyPhone: '138****5678' },
      { [`POST ${url}/sms-codes`]: ok({ resend_after_sec: 60, expires_in_sec: 300 }) },
    );
    server.queue(
      `PUT ${url}`,
      ok({ verify_phone_masked: '139****0002', verify_phone_set_at: '2026-11-05T15:31:00+08:00' }),
    );
    await open(server, '/');
    await press('运营小狸', document.querySelector('header')!);
    await pick('更换验证手机号');
    const modal = await dialog('更换验证手机号');
    expect(text(modal)).toContain('138****5678');
    await type(modal, '新手机号', phone);
    await press('获取验证码', modal);
    await waitFor(() => expect(server.sent(`POST ${url}/sms-codes`)).toHaveLength(1));
    expect(bodyOf(server.sent(`POST ${url}/sms-codes`)[0])).toEqual({ phone });
    const code = field(modal, '短信验证码', 'input');
    await waitFor(() => expect(code.disabled).toBe(false));
    await act(async () => {
      fireEvent.change(code, { target: { value: '246810' } });
    });
    await press('验证并保存', modal);
    await dialog(STEP_UP_TITLE);
    expect(server.sent(`PUT ${url}`)).toEqual([]);
    await verify();
    await closed('更换验证手机号');
    expect(server.writes().map(({ key }) => key)).toEqual([
      `POST ${url}/sms-codes`,
      STEP_UP,
      `PUT ${url}`,
    ]);
    const [request] = server.sent(`PUT ${url}`);
    expect(bodyOf(request)).toEqual({ phone, code: '246810' });
    expect(request!.headers.get(PROOF)).toBe('proof-1');
    nowhere(phone);
  },
  FLOW_TIMEOUT,
);

// ---- 个人信息副本（BR-ID-40；adminDownloadUserDataExport）----
const USER = detail();
const COPIES = `/admin/v1/users/${USER.user_id}/data-exports`;
const COPY = {
  export_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5d02',
  user_id: USER.user_id,
  delivery: 'wecom_session',
  status: 'ready',
  requested_by: ADMIN_ID,
  requested_by_name: '运营小狸',
  created_at: '2026-11-05T15:00:00+08:00',
  due_at: '2026-11-24T00:00:00+08:00',
  retry_of: null,
  generated_at: '2026-11-05T15:03:00+08:00',
  delivered_at: null,
  expires_at: '2026-11-06T15:03:00+08:00',
  failure_reason: null,
};
async function openCopies(...permissions: readonly string[]) {
  const server = createServer(
    { permissions: ['user.list', 'user.lookup', 'user.data_export', ...permissions] },
    {
      'GET /admin/v1/users': ok(pageOf()),
      [`GET /admin/v1/users/${USER.user_id}`]: ok(USER),
      [`GET ${COPIES}`]: ok(pageOf(COPY)),
    },
  );
  await open(server, `/users?user_id=${USER.user_id}`);
  await press('个人信息副本');
  const drawer = await dialog('个人信息副本');
  await seen('2026-11-05 15:00', drawer);
  return { server, drawer };
}

it(
  '[AC-F1-10n-COPY#1] 没有 pii.reveal_phone：能看登记记录，没有下载入口，不发写请求',
  async () => {
    const { server, drawer } = await openCopies();
    expect(text(drawer)).toContain('运营小狸');
    expect(actions(/下载/, drawer)).toEqual([]);
    await settle();
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-COPY#2] 首次下载只带空对象、确认后才发；密码只显示这一次，关闭后页面、地址与存储里都没有',
  async () => {
    const { server, drawer } = await openCopies('pii.reveal_phone');
    const download = `POST ${COPIES}/${COPY.export_id}/download`;
    server.queue(
      download,
      ok({
        url: 'https://exports.example.test/copy.zip',
        url_expires_at: '2026-11-05T15:40:00+08:00',
        password: COPY_PASSWORD,
        status: 'delivered',
        expires_at: COPY.expires_at,
      }),
    );
    server.queue(
      `GET ${COPIES}`,
      ok(pageOf({ ...COPY, status: 'delivered', delivered_at: '2026-11-05T15:30:00+08:00' })),
    );
    await press(/^下载/, drawer);
    const modal = await dialog('下载个人信息副本');
    expect(server.writes()).toEqual([]);
    await press('生成文件和密码', modal);
    await seen(COPY_PASSWORD);
    expect(server.writes().map(({ key }) => key)).toEqual([download]);
    expect(bodyOf(server.sent(download)[0])).toEqual({});
    await press('已记录，关闭');
    await waitFor(() => expect(text()).not.toContain(COPY_PASSWORD));
    await settle();
    nowhere(COPY_PASSWORD);
    expect(dialogs('个人信息副本已就绪')).toEqual([]);
    expect(server.writes()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

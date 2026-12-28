// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { act } from 'react';
import { expect, it } from 'vitest';
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import { detail } from '../admin-users/fixtures.ts';
import {
  ADMIN_ID,
  FLOW_TIMEOUT,
  OTHER_ADMIN_ID,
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
  only,
  open,
  pageOf,
  press,
  seen,
  settle,
  text,
  type,
  verify,
  type Server,
} from './helpers.ts';

// ---- 后台账号（BR-ID-34、BR-ID-43；adminCreateAdmin 等）----
type Account = Schema<'AdminAccount'>;
const ADMINS = '/admin/v1/admins';
const PASSWORD = 'example-initial-password';
const COPY_PASSWORD = 'example-one-time-password';
const OWNER = { isSuper: true };
const account = (over: Partial<Account> = {}): Account => ({
  admin_id: OTHER_ADMIN_ID,
  username: 'cs.xiaoli',
  display_name: '客服小狸',
  is_super: false,
  status: 'active',
  totp_bound: true,
  verify_phone_masked: null,
  locked_until: null,
  permissions: ['order.view', 'user.lookup'],
  created_at: '2026-10-12T10:00:00+08:00',
  row_version: 4,
  ...over,
});
const ONE = `${ADMINS}/${OTHER_ADMIN_ID}`;
async function openAdmins(): Promise<Server> {
  const server = createServer(OWNER, {
    [`GET ${ADMINS}`]: ok(pageOf(account())),
    [`GET ${ONE}`]: ok(account()),
  });
  await open(server, '/admins');
  await seen('cs.xiaoli', main());
  return server;
}
/** First red of ADMIN#2, #3 and #5: `only` expects one link of that name in the list. */
async function openAccount(username = 'cs.xiaoli'): Promise<HTMLElement> {
  const links = () => within(main()).queryAllByRole('link', { name: username });
  await click(await only(links, `link ${username}`));
  return dialog(`账号 ${username}`);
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
    const box = (code: string) =>
      waitFor(() => {
        const found = [
          ...document.querySelectorAll<HTMLInputElement>('.ant-modal input[type="checkbox"]'),
        ].filter((node) => text(node.closest('label')!).includes(code));
        expect(found, `permission ${code}`).toHaveLength(1);
        return found[0]!;
      });
    expect((await box('fund.view')).checked).toBe(true);
    await click(await box('order.claim'));
    await click(await box('user.lookup'));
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
  '[AC-F1-10n-ADMIN#5] 超管账号的抽屉：看别的超管只能重置动态码（写原因、先过动态码），看自己没有任何写入口',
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
    const entries = (drawer: HTMLElement) =>
      actions(/^(?!关闭|Close)./, drawer).map((node) => text(node));
    const own = await openAccount('ops-yi');
    expect(entries(own)).toEqual([]);
    await click(own.querySelector('.ant-drawer-close')!);
    await closed('账号 ops-yi');
    const drawer = await openAccount('super.two');
    expect(entries(drawer)).toEqual(['重置动态码']);
    await press('重置动态码', drawer);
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

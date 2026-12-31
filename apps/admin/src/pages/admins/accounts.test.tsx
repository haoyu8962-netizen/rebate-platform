// @vitest-environment jsdom
// 账号抽屉的写操作与验证手机号对话框：入口显隐、二次验证、初始密码只显示一次、冲突与结果未知。
import { admin_permission } from '@couli/contracts-ts';
import { Refine } from '@refinedev/core';
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDataProvider } from '../../providers/data/index.ts';
import { adminsTexts } from '../../texts/admins.ts';
import { twoFactorTexts } from '../../texts/two-factor.ts';
import { usersTexts } from '../../texts/users.ts';
import { AdminsPage, MyVerifyPhoneDialog } from './index.ts';
import { permissionChange, permissionGroups, permissionName } from './model.ts';

configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 30_000 });

const t = adminsTexts;
const ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01';
const PASSWORD = 'example-initial-password';
const STEP_UP = 'POST /admin/v1/auth/step-up';
const LIST = 'GET /admin/v1/admins';
const CREATE = 'POST /admin/v1/admins';
const ONE = `GET /admin/v1/admins/${ID}`;
const PHONE = '13900000002';
const MASKED = '139****0002';

const account = (over: Record<string, unknown> = {}) => ({
  admin_id: ID,
  username: 'cs.xiaoli',
  display_name: '客服小狸',
  is_super: false,
  status: 'active',
  totp_bound: false,
  verify_phone_masked: null,
  locked_until: null,
  permissions: [],
  created_at: '2026-10-05T10:00:00+08:00',
  ...over,
});
const page = (...items: unknown[]) => ({ items, page: 1, page_size: 20, total: items.length });

interface Call {
  readonly key: string;
  readonly body: unknown;
  readonly stepUp: string | null;
}
interface Refusal {
  readonly code: number;
  readonly data?: unknown;
  readonly status: number;
}
type Answer = { readonly data: unknown } | Refusal | 'offline';

let calls: Call[];
let answers: Record<string, Answer | Answer[]>;
const sent = (key: string): Call[] => calls.filter((call) => call.key === key);

beforeEach(() => {
  calls = [];
  answers = { [LIST]: { data: page(account()) } };
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(element: ReactElement): void {
  const fetch: typeof globalThis.fetch = (input, init) => {
    const request = new Request(input, init);
    const key = `${request.method} ${new URL(request.url).pathname}`;
    return request.text().then((text) => {
      calls.push({
        key,
        body: text === '' ? undefined : (JSON.parse(text) as unknown),
        stepUp: request.headers.get('x-step-up-token'),
      });
      const set = answers[key];
      const answer = Array.isArray(set) ? set.shift() : set;
      if (answer === undefined || answer === 'offline') throw new TypeError('offline');
      const refused = 'code' in answer;
      return new Response(
        JSON.stringify({
          code: refused ? answer.code : 0,
          msg: '',
          data: answer.data ?? null,
          trace_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b',
        }),
        {
          status: refused ? answer.status : 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    });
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
}

// jsdom 不结束动画：提交过的按钮还留着 antd 的加载图标，名称前面多一个「loading」。
const press = (name: string | RegExp) =>
  fireEvent.click(
    screen.getByRole('button', {
      name: (actual) => {
        const shown = actual.replace(/^loading\s*/, '');
        return typeof name === 'string' ? shown === name : name.test(shown);
      },
    }),
  );
const fill = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const token = (value: string): Answer => ({ data: { step_up_token: value } });

async function openAccount(username = 'cs.xiaoli'): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('link', { name: username }));
  return screen.findByRole('dialog', { name: t.account.title(username) });
}

const fromMore = (name: string) => {
  press(t.account.more);
  fireEvent.click(screen.getByRole('menuitem', { name }));
};
/** jsdom 不结束离场动画：上一个账号的菜单还留在页面上。 */
const cleanupMenus = () => {
  for (const menu of screen.queryAllByRole('menu')) menu.remove();
};

/** 按标签文字找勾选框：几十个勾选框逐个算无障碍名称，在慢的机器上要二十多秒。 */
const findBox = (label: RegExp) =>
  screen.findByLabelText<HTMLInputElement>(label, { selector: 'input[type="checkbox"]' });

/** 填动态码（对话框里唯一的 6 位输入框之外，短信验证码框已被盖住）。 */
async function verify(code: string): Promise<void> {
  const input = await screen.findByLabelText(/动态码|动态验证码/, { selector: 'input' });
  fireEvent.change(input, { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: /^验\s*证$|^确认|^验证并/ }));
}

it('[F1-10m-ACCOUNT-UNIT#11] 点账号打开抽屉，不再请求；写操作随账号状态变化，本人是超管时没有写操作', async () => {
  answers[LIST] = {
    data: page(
      account(),
      account({
        admin_id: 'a2',
        username: 'bound',
        totp_bound: true,
        verify_phone_masked: MASKED,
        status: 'disabled',
      }),
      account({ admin_id: 'a3', username: 'owner', is_super: true, totp_bound: true }),
    ),
  };
  mount(<AdminsPage selfId="a3" />);
  const actionsOf = async (username: string) => {
    const drawer = await openAccount(username);
    const buttons = within(drawer)
      .getAllByRole('button')
      .map((button) => button.textContent)
      .filter((name) => name !== '');
    if (buttons.length > 0) press(t.account.more);
    const items = screen.queryAllByRole('menuitem').map((item) => item.textContent);
    fireEvent.click(within(drawer).getByRole('button', { name: /close/i }));
    cleanupMenus();
    return [...buttons, ...items];
  };
  const shown = [
    t.permissionsEdit.action,
    t.rename.action,
    twoFactorTexts.action.disable,
    t.account.more,
  ];
  expect(await actionsOf('cs.xiaoli')).toEqual([
    ...shown,
    t.phone.addAction,
    t.initialPassword.action,
    t.disable.action,
  ]);
  expect(await actionsOf('bound')).toEqual([
    ...shown,
    t.phone.changeAction,
    t.totpReset.action,
    t.enable.action,
  ]);
  expect(await actionsOf('owner')).toEqual([]);
  expect(calls).toHaveLength(1);
});

it('[F1-10m-ACCOUNT-UNIT#12] 修改名称：去首尾空白后一次 PUT，抽屉直接显示返回的名称', async () => {
  const url = `PUT /admin/v1/admins/${ID}/display-name`;
  answers[url] = { data: account({ display_name: '客服阿狸' }) };
  mount(<AdminsPage />);
  const drawer = await openAccount();
  press(t.rename.action);
  fill(t.rename.label, '   ');
  press(/^保\s*存$/);
  expect(screen.getByText(t.rename.invalid(32))).toBeTruthy();
  fill(t.rename.label, ' 客服阿狸 ');
  press(/^保\s*存$/);
  expect(await within(drawer).findByText('客服阿狸')).toBeTruthy();
  expect(sent(url)).toEqual([{ key: url, body: { display_name: '客服阿狸' }, stepUp: null }]);
  expect(sent(LIST)).toHaveLength(1);
});

it('[F1-10m-ACCOUNT-UNIT#13] 初始密码：凭证失效要重新验证后再发；密码只显示一次，关闭后页面、地址与存储里都没有', async () => {
  const url = `POST /admin/v1/admins/${ID}/initial-password`;
  answers[STEP_UP] = [token('token-1'), token('token-2')];
  answers[url] = [
    { code: 10003, data: { tier: 'strict' }, status: 401 },
    { data: { account: account(), initial_password: PASSWORD } },
  ];
  mount(<AdminsPage />);
  await openAccount();
  fromMore(t.initialPassword.action);
  expect(screen.getByText(t.initialPassword.warning)).toBeTruthy();
  expect(sent(url)).toHaveLength(0);
  press(t.initialPassword.submit);
  await verify('123456');
  expect(await screen.findByText(t.account.stepUpAgain)).toBeTruthy();
  await verify('654321');
  expect(await screen.findByText(PASSWORD)).toBeTruthy();
  expect(screen.getByText(t.initialPassword.once)).toBeTruthy();
  expect(sent(url)).toEqual([
    { key: url, body: undefined, stepUp: 'token-1' },
    { key: url, body: undefined, stepUp: 'token-2' },
  ]);
  press(t.initialPassword.close);
  await waitFor(() => expect(screen.queryByText(PASSWORD)).toBeNull());
  expect(document.documentElement.outerHTML).not.toContain(PASSWORD);
  expect(window.location.href).not.toContain(PASSWORD);
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(PASSWORD);
});

it('[F1-10m-ACCOUNT-UNIT#14] 初始密码：20902 关闭并重读账号；结果未知先重读、不自动重发，说明可能已失效', async () => {
  const url = `POST /admin/v1/admins/${ID}/initial-password`;
  answers[STEP_UP] = [token('token-1'), token('token-2')];
  answers[url] = [{ code: 20902, data: { resource: 'admin_account' }, status: 409 }, 'offline'];
  answers[ONE] = { data: account() };
  mount(<AdminsPage />);
  await openAccount();
  fromMore(t.initialPassword.action);
  press(t.initialPassword.submit);
  await verify('123456');
  expect(await screen.findByText(t.initialPassword.notAllowed)).toBeTruthy();
  await waitFor(() => expect(sent(ONE)).toHaveLength(1));
  fromMore(t.initialPassword.action);
  press(t.initialPassword.submit);
  await verify('654321');
  expect(await screen.findByText(t.account.reread(t.initialPassword.now))).toBeTruthy();
  expect(sent(ONE)).toHaveLength(2);
  expect(screen.queryByRole('button', { name: t.initialPassword.submit })).toBeNull();
  expect(sent(url)).toHaveLength(2);
});

it('[F1-10m-ACCOUNT-UNIT#15] 超管代改验证手机号：先发短信，带原因提交且不要动态码；改号后旧验证码作废', async () => {
  const send = `POST /admin/v1/admins/${ID}/verify-phone/sms-codes`;
  const url = `PUT /admin/v1/admins/${ID}/verify-phone`;
  answers[send] = [
    { code: 20001, data: { fields: ['phone'] }, status: 400 },
    { data: { resend_after_sec: 60, expires_in_sec: 300 } },
  ];
  answers[url] = { data: account({ verify_phone_masked: MASKED }) };
  mount(<AdminsPage />);
  const drawer = await openAccount();
  fromMore(t.phone.addAction);
  fill(t.phone.phoneLabel, '13900000001');
  press(t.phone.send);
  expect(await screen.findByText(t.phone.phoneSame)).toBeTruthy();
  fill(t.phone.phoneLabel, PHONE);
  press(t.phone.send);
  expect(await screen.findByText(t.phone.sent)).toBeTruthy();
  const resend = screen.getByRole<HTMLButtonElement>('button', { name: /秒后可重新获取/ });
  expect(resend.disabled).toBe(true);
  fill(t.phone.codeLabel, '246810');
  press(/^保\s*存$/);
  expect(screen.getByText(usersTexts.relations.reasonEmpty)).toBeTruthy();
  expect(sent(url)).toHaveLength(0);
  fill(usersTexts.relations.reasonLabel, '本人换号，已当面核实');
  press(/^保\s*存$/);
  expect(await within(drawer).findByText(MASKED)).toBeTruthy();
  expect(sent(send).map((call) => call.body)).toEqual([{ phone: '13900000001' }, { phone: PHONE }]);
  expect(sent(url)).toEqual([
    {
      key: url,
      body: { phone: PHONE, code: '246810', reason: '本人换号，已当面核实' },
      stepUp: null,
    },
  ]);
  expect(sent(STEP_UP)).toHaveLength(0);
});

it('[F1-10m-ACCOUNT-UNIT#16] 本人更换：要动态码；短信验证码填错时沿用未消耗的凭证，不再弹动态码', async () => {
  const send = 'POST /admin/v1/me/verify-phone/sms-codes';
  const url = 'PUT /admin/v1/me/verify-phone';
  answers[send] = { data: { resend_after_sec: 60, expires_in_sec: 300 } };
  answers[STEP_UP] = token('token-1');
  answers[url] = [
    { code: 20002, status: 400 },
    { data: { verify_phone_masked: MASKED, verify_phone_set_at: '2026-10-05T10:00:00+08:00' } },
  ];
  const onChanged = vi.fn();
  const onClose = vi.fn();
  mount(
    <MyVerifyPhoneDialog
      currentMasked="138****5678"
      onClose={onClose}
      onChanged={onChanged}
      onStale={() => {}}
    />,
  );
  expect(screen.queryByLabelText(usersTexts.relations.reasonLabel)).toBeNull();
  fill(t.phone.phoneLabel, PHONE);
  press(t.phone.send);
  await screen.findByText(t.phone.sent);
  fill(t.phone.codeLabel, '111111');
  press(t.phone.submitVerified);
  await verify('123456');
  expect(await screen.findByText(t.phone.codeWrong)).toBeTruthy();
  fill(t.phone.codeLabel, '246810');
  press(t.phone.submitVerified);
  await waitFor(() => expect(onChanged).toHaveBeenCalledWith(MASKED));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(sent(STEP_UP)).toHaveLength(1);
  expect(sent(url)).toEqual([
    { key: url, body: { phone: PHONE, code: '111111' }, stepUp: 'token-1' },
    { key: url, body: { phone: PHONE, code: '246810' }, stepUp: 'token-1' },
  ]);
});

it('[F1-10m-ACCOUNT-UNIT#17] 换手机号后要重新获取验证码；短信结果未知时仍可填写收到的验证码', async () => {
  const send = 'POST /admin/v1/me/verify-phone/sms-codes';
  answers[send] = [{ data: { resend_after_sec: 0, expires_in_sec: 300 } }, 'offline'];
  mount(
    <MyVerifyPhoneDialog
      currentMasked={null}
      onClose={() => {}}
      onChanged={() => {}}
      onStale={() => {}}
    />,
  );
  const code = () => screen.getByLabelText<HTMLInputElement>(t.phone.codeLabel);
  fill(t.phone.phoneLabel, PHONE);
  press(t.phone.send);
  await screen.findByText(t.phone.sent);
  fill(t.phone.codeLabel, '111111');
  fill(t.phone.phoneLabel, '13900000003');
  expect(code().value).toBe('');
  expect(code().disabled).toBe(true);
  press(t.phone.submitVerified);
  expect(screen.getByText(t.phone.codeMissing)).toBeTruthy();
  press(t.phone.send);
  expect(await screen.findByText(t.phone.sendMaybe)).toBeTruthy();
  expect(code().disabled).toBe(false);
  expect(sent(send)).toHaveLength(2);
});

it('[F1-10m-ACCOUNT-UNIT#18] 新建账号：登录名被占用写在输入框旁；成功后密码只显示一次，关闭后打开新账号', async () => {
  answers[CREATE] = [
    { code: 20001, data: { fields: ['username'] }, status: 400 },
    { data: { account: account({ username: 'cs.new' }), initial_password: PASSWORD } },
  ];
  mount(<AdminsPage />);
  await screen.findByRole('link', { name: 'cs.xiaoli' });
  press(t.create.action);
  press(t.create.submit);
  expect(screen.getByText(t.create.usernameInvalid(64))).toBeTruthy();
  expect(screen.getByText(t.rename.invalid(32))).toBeTruthy();
  expect(sent(CREATE)).toHaveLength(0);
  fill(t.create.username, ' cs.new ');
  fill(t.create.displayName, '客服小狸');
  press(t.create.submit);
  expect(await screen.findByText(t.create.usernameTaken)).toBeTruthy();
  press(t.create.submit);
  expect(await screen.findByText(PASSWORD)).toBeTruthy();
  expect(sent(CREATE)[1]).toEqual({
    key: CREATE,
    body: { username: 'cs.new', display_name: '客服小狸' },
    stepUp: null,
  });
  press(t.initialPassword.close);
  expect(await screen.findByRole('dialog', { name: t.account.title('cs.new') })).toBeTruthy();
  expect(document.documentElement.outerHTML).not.toContain(PASSWORD);
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(PASSWORD);
});

it('[F1-10m-ACCOUNT-UNIT#19] 新建结果未知：不重发，按登录名查列表；查到可打开该账号，查不到只能关闭', async () => {
  answers[CREATE] = 'offline';
  mount(<AdminsPage />);
  await screen.findByRole('link', { name: 'cs.xiaoli' });
  press(t.create.action);
  fill(t.create.username, 'cs.missing');
  fill(t.create.displayName, '客服');
  press(t.create.submit);
  expect(await screen.findByText(t.create.absent)).toBeTruthy();
  expect(screen.queryByRole('button', { name: t.create.submit })).toBeNull();
  expect(screen.queryByRole('button', { name: t.create.openFound })).toBeNull();
  press(usersTexts.relations.close);
  press(t.create.action);
  fill(t.create.username, 'cs.xiaoli');
  fill(t.create.displayName, '客服');
  press(t.create.submit);
  expect(await screen.findByText(t.create.found)).toBeTruthy();
  press(t.create.openFound);
  expect(await screen.findByRole('dialog', { name: t.account.title('cs.xiaoli') })).toBeTruthy();
  expect(sent(CREATE)).toHaveLength(2);
});

it('[F1-10m-ACCOUNT-UNIT#20] 停用要原因、启用没有请求体，都不要动态码；停用结果未知时先重读再说明', async () => {
  const disable = `POST /admin/v1/admins/${ID}/disable`;
  const enable = `POST /admin/v1/admins/${ID}/enable`;
  answers[disable] = 'offline';
  answers[ONE] = { data: account({ status: 'disabled' }) };
  answers[enable] = { data: account() };
  mount(<AdminsPage />);
  const drawer = await openAccount();
  fromMore(t.disable.action);
  press(t.disable.submit);
  expect(screen.getByText(usersTexts.relations.reasonEmpty)).toBeTruthy();
  fill(usersTexts.relations.reasonLabel, '已离职');
  press(t.disable.submit);
  expect(await screen.findByText(t.account.reread(t.statusNow('disabled')))).toBeTruthy();
  expect(within(drawer).getByText(t.status.disabled)).toBeTruthy();
  expect(sent(disable)).toEqual([{ key: disable, body: { reason: '已离职' }, stepUp: null }]);
  press(usersTexts.relations.close);
  fromMore(t.enable.action);
  press(t.enable.submit);
  expect(await within(drawer).findByText(t.status.active)).toBeTruthy();
  expect(sent(enable)).toEqual([{ key: enable, body: undefined, stepUp: null }]);
  expect(sent(STEP_UP)).toHaveLength(0);
});

it('[F1-10m-ACCOUNT-UNIT#21] 重置动态码：原因与动态码都要，成功后抽屉显示未绑定', async () => {
  const url = `POST /admin/v1/admins/${ID}/totp/reset`;
  answers[LIST] = { data: page(account({ totp_bound: true })) };
  answers[STEP_UP] = token('token-1');
  answers[url] = { data: account({ totp_bound: false }) };
  mount(<AdminsPage />);
  const drawer = await openAccount();
  fromMore(t.totpReset.action);
  fill(usersTexts.relations.reasonLabel, '当面核实');
  press(t.totpReset.submit);
  await verify('123456');
  expect(await within(drawer).findByText(t.totp.unbound)).toBeTruthy();
  expect(sent(url)).toEqual([{ key: url, body: { reason: '当面核实' }, stepUp: 'token-1' }]);
});

it('[F1-10m-ACCOUNT-UNIT#22] 调整权限点：以打开时读到的最新账号为准，提交整组与 row_version；20902 不覆盖别人的改动', async () => {
  const url = `PUT /admin/v1/admins/${ID}/permissions`;
  answers[ONE] = [
    { data: account({ permissions: ['user.lookup', 'export'], row_version: 7 }) },
    { data: account({ permissions: ['user.lookup'], row_version: 8 }) },
  ];
  answers[STEP_UP] = token('token-1');
  answers[url] = { code: 20902, data: { resource: 'admin_account' }, status: 409 };
  mount(<AdminsPage />);
  await openAccount();
  press(t.permissionsEdit.action);
  const box = (point: string) => findBox(new RegExp(`\\b${point}$`));
  // 列表里的 permissions 是空的：勾选以重新读到的为准。
  expect((await box('user\\.lookup')).checked).toBe(true);
  press(t.permissionsEdit.submit);
  expect(screen.getByText(t.permissionsEdit.unchanged)).toBeTruthy();
  fireEvent.click(await box('risk\\.freeze'));
  fireEvent.click(await box('export'));
  expect(screen.getByText(t.permissionsEdit.added([permissionName('risk.freeze')]))).toBeTruthy();
  expect(screen.getByText(t.permissionsEdit.removed([permissionName('export')]))).toBeTruthy();
  press(t.permissionsEdit.submit);
  await verify('123456');
  expect(await screen.findByText(t.account.changed)).toBeTruthy();
  expect(sent(url)).toEqual([
    {
      key: url,
      body: { permissions: ['user.lookup', 'risk.freeze'], expected_row_version: 7 },
      stepUp: 'token-1',
    },
  ]);
  await waitFor(() => expect(sent(ONE)).toHaveLength(2));
});

it('[F1-10m-ACCOUNT-UNIT#23] 调整权限点结果未知：重读后说明与本次提交是否一致，勾选锁定、不重发', async () => {
  const url = `PUT /admin/v1/admins/${ID}/permissions`;
  answers[ONE] = [
    { data: account({ row_version: 1 }) },
    { data: account({ permissions: ['risk.freeze'], row_version: 2 }) },
  ];
  answers[STEP_UP] = token('token-1');
  answers[url] = 'offline';
  mount(<AdminsPage />);
  await openAccount();
  press(t.permissionsEdit.action);
  const box = await findBox(/risk\.freeze$/);
  fireEvent.click(box);
  press(t.permissionsEdit.submit);
  await verify('123456');
  expect(await screen.findByText(t.account.reread(t.permissionsEdit.now(1, true)))).toBeTruthy();
  expect(box.disabled).toBe(true);
  expect(screen.queryByRole('button', { name: t.permissionsEdit.submit })).toBeNull();
  expect(sent(url)).toHaveLength(1);
});

it('[F1-10m-ACCOUNT-UNIT#24] 契约的每个权限点恰好在一组里且有中文名；不认识的照样保留', () => {
  const grouped = permissionGroups([]).flatMap(({ points }) => points);
  expect([...grouped].sort()).toEqual([...admin_permission].sort());
  expect(grouped.filter((point) => permissionName(point) === point)).toEqual([]);
  expect(permissionGroups(['future.point']).at(-1)).toEqual({
    title: t.permissionsEdit.otherGroup,
    points: ['future.point'],
  });
  expect(permissionChange(['a', 'b'], new Set(['b', 'c']))).toEqual({
    added: ['c'],
    removed: ['a'],
  });
});

it('[F1-10m-REVIEW-UNIT#3] 另一位超管的验证器丢失：能给对方重置动态码，没绑定过的不给', async () => {
  answers[LIST] = {
    data: page(
      account({ admin_id: 'a2', username: 'owner', is_super: true, totp_bound: true }),
      account({ admin_id: 'a3', username: 'fresh', is_super: true }),
    ),
  };
  mount(<AdminsPage selfId="a1" />);
  const names = (drawer: HTMLElement) =>
    within(drawer)
      .getAllByRole('button')
      .map((one) => one.textContent)
      .filter((name) => name !== '');
  const owner = await openAccount('owner');
  expect(names(owner)).toEqual([twoFactorTexts.action.disable, t.totpReset.action]);
  fireEvent.click(within(owner).getByRole('button', { name: /close/i }));
  expect(names(await openAccount('fresh'))).toEqual([twoFactorTexts.action.disable]);
});

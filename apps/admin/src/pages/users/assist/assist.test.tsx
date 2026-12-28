// @vitest-environment jsdom
// 用户详情「基本信息」的四个入口：按权限出现、请求体、服务端拒绝、结果未知后不能再发。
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
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAccessControl } from '../../../providers/access-control/index.ts';
import { createDataProvider } from '../../../providers/data/index.ts';
import { usersTexts } from '../../../texts/users.ts';
import type { UserDetail } from '../model.ts';
import { AssistEntries } from './AssistEntries.tsx';
import { copyStatusName, maskMobile, mobileOf, nicknameLength } from './model.ts';

configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 30_000 });

const t = usersTexts.assist;
const UID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6a01';
const DEVICE = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7b01';
const BASE = `/admin/v1/users/${UID}`;
const USER = {
  user_id: UID,
  nickname: '小凑',
  phone_masked: '138****5678',
} as unknown as UserDetail;

interface Call {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly body: unknown;
}
type Answer = { code: number; data?: unknown; status?: number } | 'offline';

let calls: Call[];
let answers: Record<string, Answer | Answer[]>;

const ok = (data: unknown): Answer => ({ code: 0, data });
const writes = (): Call[] => calls.filter((call) => call.method !== 'GET');

beforeEach(() => {
  calls = [];
  answers = {};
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

const CLOCK = { now: () => Date.now() };

function mount(
  permissions: readonly string[] = [],
  isSuper = permissions.length === 0,
  clock = CLOCK,
) {
  const onUserChange = vi.fn();
  const fetch: typeof globalThis.fetch = (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const key = `${request.method} ${url.pathname}`;
    return request.text().then((text) => {
      calls.push({
        method: request.method,
        path: url.pathname,
        search: url.search,
        body: text === '' ? undefined : (JSON.parse(text) as unknown),
      });
      const set = answers[key];
      const answer = Array.isArray(set) ? set.shift() : set;
      if (answer === undefined || answer === 'offline') throw new TypeError('offline');
      return new Response(
        JSON.stringify({
          code: answer.code,
          msg: '',
          data: answer.data ?? null,
          trace_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b',
        }),
        { status: answer.status ?? 200, headers: { 'content-type': 'application/json' } },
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
        <AssistEntries
          user={USER}
          access={createAccessControl({ isSuper, permissions })}
          clock={clock}
          onUserChange={onUserChange}
        />
      </Refine>
    </MemoryRouter>,
  );
  return { onUserChange };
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
const REASON = '用户来电，已核实本人';

it('[F1-10m-ACCOUNT-UNIT#1] 入口只按权限点出现；打开前不发请求、不渲染对话框', () => {
  const names = () => screen.queryAllByRole('button').map((button) => button.textContent);
  mount(['user.lookup'], false);
  expect(names()).toEqual([]);
  cleanup();
  mount(['user.phone_change'], false);
  expect(names()).toEqual([t.entries.profile, t.entries.devices]);
  cleanup();
  mount(['user.realname_fix'], false);
  expect(names()).toEqual([t.entries.realname]);
  cleanup();
  mount(['user.data_export'], false);
  expect(names()).toEqual([t.entries.copies]);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(calls).toEqual([]);
});

it('[F1-10m-ACCOUNT-UNIT#2] 编辑会员信息：两项都空不进入核对；只改手机号时只发手机号与原因，核对写明会退出登录', async () => {
  const saved = { ...USER, phone_masked: '139****0002' };
  answers[`PATCH ${BASE}/profile`] = ok({ ...saved, changed_fields: ['phone'] });
  const { onUserChange } = mount();
  press(t.entries.profile);
  fill(usersTexts.relations.reasonLabel, REASON);
  press(t.profile.next);
  expect(screen.getByText(t.profile.nothing)).toBeTruthy();
  fill(t.profile.phoneLabel, '+86 139-0000-0002');
  press(t.profile.next);
  expect(screen.getByText(t.profile.phoneWarning)).toBeTruthy();
  expect(screen.getByText('139****0002')).toBeTruthy();
  expect(screen.queryByText('13900000002')).toBeNull();
  press(t.profile.showPhone);
  expect(screen.getByText('13900000002')).toBeTruthy();
  expect(calls).toEqual([]);
  press(t.profile.submit);
  await waitFor(() => expect(onUserChange).toHaveBeenCalledTimes(1));
  expect(writes()).toEqual([
    {
      method: 'PATCH',
      path: `${BASE}/profile`,
      search: '',
      body: { phone: '13900000002', reason: REASON },
    },
  ]);
  // changed_fields 是这次保存的结果，不进用户详情。
  expect(onUserChange).toHaveBeenCalledWith(saved);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('[F1-10m-ACCOUNT-UNIT#3] 编辑会员信息：只改昵称不提退出登录；敏感昵称与手机号占用写回对应输入框', async () => {
  answers[`PATCH ${BASE}/profile`] = [
    { code: 20001, data: { fields: ['nickname'], reason: 'nickname_sensitive' }, status: 400 },
    { code: 30411, status: 409 },
  ];
  mount();
  press(t.entries.profile);
  fill(t.profile.nicknameLabel, '新昵称');
  fill(usersTexts.relations.reasonLabel, REASON);
  press(t.profile.next);
  expect(screen.queryByText(t.profile.phoneWarning)).toBeNull();
  expect(screen.getByText(t.profile.unchanged)).toBeTruthy();
  press(t.profile.submit);
  expect(await screen.findByText(t.profile.nicknameSensitive)).toBeTruthy();
  expect(writes()[0]?.body).toEqual({ nickname: '新昵称', reason: REASON });
  fill(t.profile.phoneLabel, '13900000002');
  press(t.profile.next);
  press(t.profile.submit);
  expect(await screen.findByText(t.profile.phoneTaken)).toBeTruthy();
  expect((screen.getByLabelText(t.profile.phoneLabel) as HTMLInputElement).value).toBe(
    '13900000002',
  );
});

it('[F1-10m-ACCOUNT-UNIT#4] 结果未知：不自动重发，内容锁定且没有提交按钮，关闭后重新读取详情', async () => {
  answers[`PATCH ${BASE}/profile`] = 'offline';
  answers[`GET ${BASE}`] = ok({ ...USER, nickname: '新昵称' });
  const { onUserChange } = mount();
  press(t.entries.profile);
  fill(t.profile.nicknameLabel, '新昵称');
  fill(usersTexts.relations.reasonLabel, REASON);
  press(t.profile.next);
  press(t.profile.submit);
  expect(await screen.findByText(t.unknown)).toBeTruthy();
  expect(screen.queryByRole('button', { name: t.profile.submit })).toBeNull();
  expect(screen.queryByRole('button', { name: t.profile.back })).toBeNull();
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: usersTexts.relations.close }),
  );
  await waitFor(() => expect(onUserChange).toHaveBeenCalledTimes(1));
  expect(writes()).toHaveLength(1);
});

it('[F1-10m-ACCOUNT-UNIT#5] 实名更正：本地先查 18 位证件号；供应商不可用是明确失败，内容保留可再提交', async () => {
  answers[`POST ${BASE}/realname-correction`] = [
    { code: 50301, status: 503 },
    { code: 30419, data: { reason: 'withdrawal_in_progress' }, status: 409 },
    ok({ user_id: UID, realname_status: 'verified', masked_name: '**三', masked_id_no: '1*X' }),
  ];
  answers[`GET ${BASE}`] = ok(USER);
  const { onUserChange } = mount();
  press(t.entries.realname);
  expect(screen.getByText(t.realname.warning)).toBeTruthy();
  fill(t.realname.nameLabel, ' 张三三 ');
  fill(t.realname.idLabel, '123');
  fill(usersTexts.relations.reasonLabel, REASON);
  press(t.realname.submit);
  expect(screen.getByText(t.realname.idInvalid)).toBeTruthy();
  expect(calls).toEqual([]);
  // 不是真实证件号：校验位由服务端判。
  fill(t.realname.idLabel, '11010119900101000X');
  press(t.realname.submit);
  expect(await screen.findByText(t.realname.codes[50301]!)).toBeTruthy();
  press(t.realname.submit);
  expect(await screen.findByText(t.realname.refusals['withdrawal_in_progress']!)).toBeTruthy();
  press(t.realname.submit);
  await waitFor(() => expect(onUserChange).toHaveBeenCalledTimes(1));
  expect(writes()).toHaveLength(3);
  expect(writes()[2]).toEqual({
    method: 'POST',
    path: `${BASE}/realname-correction`,
    search: '',
    body: { name: '张三三', id_no: '11010119900101000X', reason: REASON },
  });
  // 再次打开是空表单。
  press(t.entries.realname);
  expect((screen.getByLabelText(t.realname.nameLabel) as HTMLInputElement).value).toBe('');
});

it('[F1-10m-ACCOUNT-UNIT#6] 登录设备：打开才读；只有未加验的设备能记录，成功后重读列表', async () => {
  const device = (id: string, reverified: unknown) => ({
    device_id: id,
    platform: 'ios',
    app_version: '1.2.0',
    created_at: '2026-10-01T10:00:00+08:00',
    last_seen_at: '2026-10-02T10:00:00+08:00',
    reverified,
  });
  answers[`GET ${BASE}/devices`] = ok({
    items: [
      device(DEVICE, null),
      device('0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7b02', {
        source: 'self',
        created_at: '2026-10-02T10:00:00+08:00',
      }),
    ],
    page: 1,
    page_size: 10,
    total: 2,
  });
  answers[`POST ${BASE}/reverified-devices`] = [
    { code: 30419, data: { reason: 'reverify_not_pending' }, status: 409 },
    ok({ user_id: UID, device_id: DEVICE, source: 'admin', created: true }),
  ];
  mount(['user.phone_change'], false);
  press(t.entries.devices);
  expect(await screen.findByText(t.devices.reverified.self)).toBeTruthy();
  expect(calls[0]?.search).toBe('?page=1&page_size=10');
  expect(screen.getAllByRole('button', { name: new RegExp(`^${t.devices.add}`) })).toHaveLength(1);
  press(t.devices.addName(DEVICE));
  fill(usersTexts.relations.reasonLabel, REASON);
  press(t.devices.submit);
  expect(await screen.findByText(t.devices.notPending)).toBeTruthy();
  press(t.devices.submit);
  await waitFor(() => expect(calls.filter((call) => call.method === 'GET')).toHaveLength(2));
  expect(writes()[1]?.body).toEqual({ device_id: DEVICE, reason: REASON });
});

it('[F1-10m-ACCOUNT-UNIT#7] 个人信息副本：显示状态、失败原因与超期；两问没有默认值，选过才登记', async () => {
  const copy = (over: Record<string, unknown>) => ({
    export_id: 'e1',
    user_id: UID,
    delivery: 'in_app_sms',
    status: 'expired',
    requested_by: 'a1',
    requested_by_name: '客服小狸',
    created_at: '2025-10-01T10:00:00+08:00',
    due_at: '2025-10-22T23:59:59+08:00',
    retry_of: null,
    generated_at: null,
    delivered_at: null,
    expires_at: '2025-10-02T10:00:00+08:00',
    failure_reason: null,
    ...over,
  });
  answers[`GET ${BASE}/data-exports`] = ok({
    items: [
      copy({}),
      copy({
        export_id: 'e2',
        status: 'failed',
        failure_reason: '文件未能生成',
        due_at: '2999-01-01T00:00:00+08:00',
      }),
    ],
    page: 1,
    page_size: 10,
    total: 2,
  });
  answers[`POST ${BASE}/data-exports`] = [
    { code: 30419, data: { reason: 'delivery_undecided' }, status: 409 },
    ok({ ...copy({ status: 'pending' }), reused: true }),
  ];
  mount(['user.data_export'], false);
  press(t.entries.copies);
  expect(await screen.findByText(copyStatusName('expired'))).toBeTruthy();
  expect(screen.getByText(copyStatusName('failed'))).toBeTruthy();
  expect(screen.getByText('文件未能生成')).toBeTruthy();
  expect(screen.getAllByText(t.copies.overdue)).toHaveLength(1);
  press(t.copies.register);
  fill(usersTexts.relations.reasonLabel, REASON);
  press(t.copies.submit);
  expect(screen.getAllByText(t.copies.choose)).toHaveLength(2);
  expect(writes()).toEqual([]);
  const pick = (group: string, option: string) =>
    fireEvent.click(within(screen.getByLabelText(group)).getByRole('radio', { name: option }));
  pick(t.copies.appLoginLabel, t.copies.yes);
  pick(t.copies.phoneSmsLabel, t.copies.no);
  press(t.copies.submit);
  expect(await screen.findByText(t.copies.undecided)).toBeTruthy();
  pick(t.copies.phoneSmsLabel, t.copies.yes);
  press(t.copies.submit);
  expect(await screen.findByText(t.copies.reused)).toBeTruthy();
  expect(writes().map((call) => call.body)).toEqual([
    { reason: REASON, app_login_ok: true, phone_sms_ok: false },
    { reason: REASON, app_login_ok: true, phone_sms_ok: true },
  ]);
});

it('[F1-10m-ACCOUNT-UNIT#8] 手机号规范化与昵称字数同服务端口径', () => {
  expect(mobileOf(' +86 139 0000-0002 ')).toBe('13900000002');
  expect(mobileOf('１３９００００0002')).toBe('13900000002');
  expect(mobileOf('12900000002')).toBeUndefined();
  expect(mobileOf('1390000000')).toBeUndefined();
  expect(maskMobile('13900000002')).toBe('139****0002');
  expect(nicknameLength(' 👨\u200D👩\u200D👧小狸 ')).toBe(3);
});

const WECOM = {
  export_id: 'e1',
  user_id: UID,
  delivery: 'wecom_session',
  status: 'ready',
  requested_by: 'a1',
  requested_by_name: '客服小狸',
  created_at: '2026-10-05T10:00:00+08:00',
  due_at: '2999-01-01T00:00:00+08:00',
  retry_of: null,
  generated_at: '2026-10-05T11:00:00+08:00',
  delivered_at: null,
  expires_at: '2999-01-01T00:00:00+08:00',
  failure_reason: null,
};
const FILE_URL = 'https://files.example.test/copy.zip?sig=demo';
const FILE_PASSWORD = 'example-one-time-password';
const download = (password: string | null): Answer =>
  ok({
    url: FILE_URL,
    url_expires_at: '2999-01-01T00:00:00+08:00',
    password,
    status: 'delivered',
    expires_at: WECOM.expires_at,
  });

it('[F1-10m-ACCOUNT-UNIT#9] 下载入口只给企微交付、已生成且未过期的副本，还要持查看完整手机号的权限', async () => {
  answers[`GET ${BASE}/data-exports`] = ok({
    items: [
      WECOM,
      { ...WECOM, export_id: 'e2', delivery: 'in_app_sms' },
      { ...WECOM, export_id: 'e3', status: 'running', expires_at: null },
      { ...WECOM, export_id: 'e4', expires_at: '2025-01-01T00:00:00+08:00' },
    ],
    page: 1,
    page_size: 10,
    total: 4,
  });
  const entries = () => screen.queryAllByRole('button', { name: /^下载 / });
  mount(['user.data_export'], false);
  press(t.entries.copies);
  await screen.findByText(copyStatusName('running'));
  expect(entries()).toHaveLength(0);
  cleanup();
  mount(['user.data_export', 'pii.reveal_phone'], false);
  press(t.entries.copies);
  await screen.findByText(copyStatusName('running'));
  expect(entries()).toHaveLength(1);
});

it('[F1-10m-ACCOUNT-UNIT#10] 下载：首次给密码且只显示一次；之后只给链接，密码丢了才重新生成；结果未知不重发', async () => {
  const url = `POST ${BASE}/data-exports/e1/download`;
  const list = (status: string) =>
    ok({ items: [{ ...WECOM, status }], page: 1, page_size: 10, total: 1 });
  answers[`GET ${BASE}/data-exports`] = [
    list('ready'),
    list('delivered'),
    list('delivered'),
    list('delivered'),
    list('delivered'),
  ];
  answers[url] = [
    download(FILE_PASSWORD),
    download(null),
    'offline',
    { code: 30417, data: { status: 'expired' }, status: 409 },
  ];
  const d = t.copies.download;
  mount();
  press(t.entries.copies);
  const open = async () => fireEvent.click(await screen.findByRole('button', { name: /^下载 / }));
  await open();
  expect(screen.getByText(d.firstNote)).toBeTruthy();
  expect(writes()).toHaveLength(0);
  press(d.first);
  expect(await screen.findByText(FILE_PASSWORD)).toBeTruthy();
  const link = screen.getByRole('link', { name: d.open });
  expect(link.getAttribute('href')).toBe(FILE_URL);
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  press(d.closeOnce);
  expect(document.documentElement.outerHTML).not.toContain(FILE_PASSWORD);
  expect(document.documentElement.outerHTML).not.toContain(FILE_URL);
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(FILE_PASSWORD);
  await screen.findByText(copyStatusName('delivered'));
  await open();
  press(d.again);
  expect(await screen.findByText(d.passwordKept)).toBeTruthy();
  press(d.close);
  await open();
  press(d.regenerate);
  expect(await screen.findByText(d.unknown)).toBeTruthy();
  expect(screen.queryByRole('button', { name: d.regenerate })).toBeNull();
  press(usersTexts.relations.close);
  await open();
  press(d.again);
  expect(await screen.findByText(d.gone(copyStatusName('expired')))).toBeTruthy();
  expect(writes().map((call) => [call.path, call.body])).toEqual([
    [`${BASE}/data-exports/e1/download`, {}],
    [`${BASE}/data-exports/e1/download`, {}],
    [`${BASE}/data-exports/e1/download`, { regenerate: true }],
    [`${BASE}/data-exports/e1/download`, {}],
  ]);
});

it('[F1-10n-REVIEW-UNIT#7] 副本开着抽屉时到期：按注入的时钟到点收起下载入口；定时器没到时点下载也不打开', async () => {
  const start = Date.parse('2026-10-06T10:00:00+08:00');
  let now = start;
  const clock = { now: () => now };
  const until = (ms: number) => new Date(start + ms).toISOString();
  answers[`GET ${BASE}/data-exports`] = ok({
    items: [
      { ...WECOM, due_at: until(400), expires_at: until(400) },
      { ...WECOM, export_id: 'e2', expires_at: until(3_600_000) },
    ],
    page: 1,
    page_size: 10,
    total: 2,
  });
  const entries = () => screen.queryAllByRole('button', { name: /^下载 / });
  mount([], true, clock);
  press(t.entries.copies);
  await waitFor(() => expect(entries()).toHaveLength(2));
  expect(screen.queryByText(t.copies.overdue)).toBeNull();
  // 没有重新读取，也没有别的操作：到时自己收起。
  now = start + 400;
  await waitFor(() => expect(entries()).toHaveLength(1));
  expect(screen.getByText(t.copies.overdue)).toBeTruthy();
  // 电脑休眠：时钟过了到期时刻，定时器还没响。
  now = start + 3_600_000;
  fireEvent.click(entries()[0]!);
  await waitFor(() => expect(entries()).toHaveLength(0));
  expect(screen.queryByRole('button', { name: t.copies.download.first })).toBeNull();
  expect(calls).toHaveLength(1);
});

it('[F1-10n-REVIEW-UNIT#8] 下载对话框开着时到期：不发下载请求，说明已过期并重读列表', async () => {
  let now = Date.parse('2026-10-06T10:00:00+08:00');
  const expires = new Date(now + 3_600_000).toISOString();
  answers[`GET ${BASE}/data-exports`] = ok({
    items: [{ ...WECOM, expires_at: expires }],
    page: 1,
    page_size: 10,
    total: 1,
  });
  mount([], true, { now: () => now });
  press(t.entries.copies);
  fireEvent.click(await screen.findByRole('button', { name: /^下载 / }));
  now += 3_600_000;
  press(t.copies.download.first);
  expect(await screen.findByText(t.copies.download.gone(copyStatusName('expired')))).toBeTruthy();
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(writes()).toEqual([]);
});

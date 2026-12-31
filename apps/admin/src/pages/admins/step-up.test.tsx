// 后台账号四个对话框的二次验证（BR-ID-34），经真实外壳（账号信息来自 /admin/v1/me/permissions）：
// 默认动态码；登记了验证手机号的可当次改用短信；服务端告知免验证时直接提交、不带凭证。
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { adminsTexts as t } from '../../texts/admins.ts';
import { stepUpTexts } from '../../texts/step-up.ts';
import { usersTexts } from '../../texts/users.ts';

vi.setConfig({ testTimeout: 60_000 });
configure({ asyncUtilTimeout: 10_000 });

const ID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b02';
const NOW = '2026-11-05T15:30:00+08:00';
const MASKED = '138****5678';
const ONE = `/admin/v1/admins/${ID}`;
const STEP_UP = 'POST /admin/v1/auth/step-up';
const SMS = 'POST /admin/v1/auth/step-up/sms-codes';
const ACCOUNT = {
  admin_id: ID,
  username: 'cs.xiaoli',
  display_name: '客服小狸',
  is_super: false,
  status: 'active',
  totp_bound: false,
  verify_phone_masked: null,
  locked_until: null,
  permissions: ['user.lookup'],
  created_at: '2026-10-05T10:00:00+08:00',
  row_version: 1,
};

interface Call {
  readonly key: string;
  readonly body: unknown;
  readonly proof: string | null;
}
interface Refusal {
  readonly code: number;
  readonly status: number;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

async function open(
  me: Record<string, unknown>,
  over: Record<string, unknown> = {},
  refusals: Record<string, (Refusal | undefined)[]> = {},
) {
  const calls: Call[] = [];
  const account = { ...ACCOUNT, ...over };
  const known: Record<string, unknown> = {
    'GET /admin/v1/me/permissions': {
      admin_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01',
      username: 'ops-yi',
      display_name: '运营小狸',
      is_super: true,
      verify_phone_masked: null,
      permissions: [],
      ...me,
    },
    'GET /admin/v1/admins': { items: [account], page: 1, page_size: 20, total: 1 },
    [`GET ${ONE}`]: account,
    [STEP_UP]: { step_up_token: 'proof-1' },
    [SMS]: { resend_after_sec: 60, expires_in_sec: 300 },
    [`PUT ${ONE}/permissions`]: account,
    [`POST ${ONE}/initial-password`]: { account, initial_password: 'example-initial-password' },
    [`POST ${ONE}/totp/reset`]: account,
    'POST /admin/v1/me/verify-phone/sms-codes': { resend_after_sec: 60, expires_in_sec: 300 },
    'PUT /admin/v1/me/verify-phone': { verify_phone_masked: '139****0002' },
  };
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(
      new URL(input instanceof Request ? input.url : String(input), 'https://admin.example.test'),
      init,
    );
    const key = `${request.method} ${new URL(request.url).pathname}`;
    const text = await request.text();
    calls.push({
      key,
      body: text === '' ? undefined : (JSON.parse(text) as unknown),
      proof: request.headers.get('x-step-up-token'),
    });
    const refused = refusals[key]?.shift();
    return Response.json(
      {
        code: refused?.code ?? 0,
        msg: '',
        data: refused ? null : (known[key] ?? null),
        trace_id: 't',
      },
      { status: refused?.status ?? 200 },
    );
  });
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const now = Date.parse(NOW);
  window.sessionStorage.setItem(
    'couli.admin.session',
    JSON.stringify({
      admin_token: 'example-admin-token',
      expires_at: new Date(now + 8 * 3_600_000).toISOString(),
      idle_timeout_sec: 1800,
      last_active_at: new Date(now).toISOString(),
    }),
  );
  window.history.replaceState(null, '', '/admins');
  await act(async () => {
    render(
      createAdminShell({
        router: 'browser',
        clock: { now: () => now },
        permissionsProvider: () => Promise.reject(new Error('the guard reads the permissions')),
        account: { username: '', displayName: '' },
        environment: 'test',
        onLogout: () => undefined,
      }),
    );
  });
  await screen.findByRole('link', { name: 'cs.xiaoli' });
  const sent = (key: string) => calls.filter((call) => call.key === key);
  return { sent };
}

/** antd 在测试环境里给每个弹窗同一个标题 id，按可访问名称分不清叠着的两层：按标题文字找。 */
const titled = (title: string): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('.ant-modal-title')]
    .filter((node) => node.textContent === title)
    .map((node) => node.closest<HTMLElement>('.ant-modal')!);
async function dialogOf(title: string): Promise<HTMLElement> {
  await waitFor(() => expect(titled(title)).toHaveLength(1));
  return titled(title)[0]!;
}

const named = (name: string) =>
  screen.getByRole('button', {
    name: (actual) => actual.replace(/^loading\s*/, '').replace(/\s/g, '') === name,
  });
async function press(name: string): Promise<void> {
  const button = await waitFor(() => named(name));
  await act(async () => {
    fireEvent.click(button);
  });
}
async function fill(label: string, value: string): Promise<void> {
  const input = await screen.findByLabelText(label, { selector: 'input, textarea' });
  await act(async () => {
    fireEvent.change(input, { target: { value } });
  });
}
async function openAccount(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole('link', { name: 'cs.xiaoli' }));
  });
}
async function menuItem(name: string): Promise<void> {
  const item = await screen.findByRole('menuitem', { name });
  await act(async () => {
    fireEvent.click(item);
  });
}

interface Case {
  readonly name: string;
  readonly write: string;
  readonly over?: Record<string, unknown>;
  readonly submit: () => Promise<void>;
}
const CASES: readonly Case[] = [
  {
    name: '调整权限点',
    write: `PUT ${ONE}/permissions`,
    submit: async () => {
      await openAccount();
      await press(t.permissionsEdit.action);
      const box = await screen.findByRole('checkbox', { name: /order\.view/ });
      await act(async () => {
        fireEvent.click(box);
      });
      await press(t.permissionsEdit.submit);
    },
  },
  {
    name: '重新生成初始密码',
    write: `POST ${ONE}/initial-password`,
    submit: async () => {
      await openAccount();
      await press(t.account.more);
      await menuItem(t.initialPassword.action);
      await press(t.initialPassword.submit);
    },
  },
  {
    name: '重置动态码',
    write: `POST ${ONE}/totp/reset`,
    over: { totp_bound: true },
    submit: async () => {
      await openAccount();
      await press(t.account.more);
      await menuItem(t.totpReset.action);
      await fill(usersTexts.relations.reasonLabel, '当面核实');
      await press(t.totpReset.submit);
    },
  },
  {
    name: '本人换验证手机号',
    write: 'PUT /admin/v1/me/verify-phone',
    submit: async () => {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /运营小狸/ }));
      });
      const entry = await screen.findByRole('menuitem', { name: /验证手机号/ });
      await act(async () => {
        fireEvent.click(entry);
      });
      await fill(t.phone.phoneLabel, '13900000002');
      await press(t.phone.send);
      await screen.findByText(t.phone.sent);
      await fill(t.phone.codeLabel, '246810');
      await press(t.phone.submitVerified);
    },
  },
];

for (const { name, write, over, submit } of CASES) {
  it(`[F1-10n-REVIEW-UNIT#1] ${name}：登记了验证手机号时可改用短信，按短信验证后提交`, async () => {
    const { sent } = await open({ verify_phone_masked: MASKED }, over);
    await submit();
    await dialogOf(stepUpTexts.totp.title);
    expect(sent(SMS)).toEqual([]);
    await press(stepUpTexts.useSms);
    const dialog = await dialogOf(stepUpTexts.sms.title);
    expect(sent(SMS)).toHaveLength(1);
    expect(dialog.textContent).toContain(MASKED);
    // 这几项不动余额，也不是只能用短信。
    expect(dialog.textContent).not.toContain(stepUpTexts.smsExplanation);
    await fill(stepUpTexts.sms.label, '654321');
    await press(stepUpTexts.submit);
    await waitFor(() => expect(sent(write)).toHaveLength(1));
    expect(sent(STEP_UP).map(({ body }) => body)).toEqual([{ tier: 'sms', code: '654321' }]);
    expect(sent(write)[0]!.proof).toBe('proof-1');
  });

  it(`[F1-10n-REVIEW-UNIT#2] ${name}：服务端告知免验证时直接提交，不弹验证、不带凭证`, async () => {
    const { sent } = await open({ step_up_waived: true, two_factor_off: true }, over);
    await submit();
    await waitFor(() => expect(sent(write)).toHaveLength(1));
    expect(sent(write)[0]!.proof).toBeNull();
    expect(sent(STEP_UP)).toEqual([]);
    expect(titled(stepUpTexts.totp.title)).toEqual([]);
  });
}

it('[F1-10n-REVIEW-UNIT#9] 没登记验证手机号时只有动态码；免验证仍被要求验证时照常弹出', async () => {
  const permissions = CASES[0]!;
  const { sent } = await open(
    { step_up_waived: true },
    {},
    { [permissions.write]: [{ code: 10003, status: 403 }] },
  );
  await permissions.submit();
  await dialogOf(stepUpTexts.totp.title);
  expect(screen.queryByText(stepUpTexts.useSms)).toBeNull();
  await fill(stepUpTexts.totp.label, '123456');
  await press(stepUpTexts.submit);
  await waitFor(() => expect(sent(permissions.write)).toHaveLength(2));
  expect(sent(permissions.write).map(({ proof }) => proof)).toEqual([null, 'proof-1']);
  expect(sent(STEP_UP).map(({ body }) => body)).toEqual([{ tier: 'totp', code: '123456' }]);
});

it('[F1-10n-REVIEW-UNIT#10] 短信没发出时留在动态码并说明；改回动态码后再切短信遇限频，收到的那条仍可填', async () => {
  const permissions = CASES[0]!;
  const { sent } = await open(
    { verify_phone_masked: MASKED },
    {},
    { [SMS]: [{ code: 50001, status: 500 }, undefined, { code: 42901, status: 429 }] },
  );
  await permissions.submit();
  await press(stepUpTexts.useSms);
  await screen.findByText(stepUpTexts.errors.generic);
  expect(titled(stepUpTexts.totp.title)).toHaveLength(1);
  await press(stepUpTexts.useSms);
  await dialogOf(stepUpTexts.sms.title);
  await press(stepUpTexts.useTotp);
  await dialogOf(stepUpTexts.totp.title);
  await press(stepUpTexts.useSms);
  await dialogOf(stepUpTexts.sms.title);
  expect(sent(SMS)).toHaveLength(3);
  await fill(stepUpTexts.sms.label, '654321');
  await press(stepUpTexts.submit);
  await waitFor(() => expect(sent(permissions.write)).toHaveLength(1));
  expect(sent(STEP_UP).map(({ body }) => body)).toEqual([{ tier: 'sms', code: '654321' }]);
});

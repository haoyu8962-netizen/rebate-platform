// The own account through the whole shell (its own guard, a stubbed fetch): the menu of the
// name opens the drawer, a change signs out and the login page says why; the waiver reaches the pages' dialogs.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useEffect, useState } from 'react';
import { useDataProvider } from '@refinedev/core';
import { StepUpModal } from '../components/step-up/index.ts';
import { createAdminShell, type AdminEnvironment } from '../shell.ts';
import { loginText } from '../texts/login.ts';
import { shellTexts } from '../texts/shell.ts';
import { stepUpTexts } from '../texts/step-up.ts';
import { twoFactorTexts as t } from '../texts/two-factor.ts';

vi.setConfig({ testTimeout: 30_000 });

const START = window.location.pathname;
const SESSION_KEY = 'couli.admin.session';

type Answer = () => Response | Promise<Response>;
const ok = (data: unknown) => Response.json({ code: 0, msg: '', data, trace_id: 't' });
const refused = (status: number, code: number, data?: unknown) =>
  Response.json(
    { code, msg: '', ...(data === undefined ? {} : { data }), trace_id: 't' },
    { status },
  );

let me: Record<string, unknown>;
let calls: { path: string; token: string | null; body: string }[];
let answers: Map<string, Answer[]>;
const waivedPassed = vi.fn();
/** A read of the page through the console's own data provider. */
let probe: (() => Promise<unknown>) | undefined;

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  me = {
    admin_id: 'a',
    username: 'ops-yi',
    display_name: '运营乙',
    is_super: true,
    verify_phone_masked: null,
    permissions: [],
  };
  calls = [];
  answers = new Map();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    calls.push({
      path,
      token: request.headers.get('X-Step-Up-Token'),
      body: await request.text(),
    });
    const queued = answers.get(path)?.shift();
    if (queued !== undefined) return queued();
    return path === '/admin/v1/me/permissions' ? ok(me) : ok({});
  });
  window.sessionStorage.setItem(
    SESSION_KEY,
    JSON.stringify({
      admin_token: 'example-admin-token',
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      idle_timeout_sec: 1800,
      last_active_at: new Date().toISOString(),
    }),
  );
  window.history.replaceState(null, '', '/dashboard');
});
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', START);
  waivedPassed.mockReset();
  vi.unstubAllGlobals();
});

function Page() {
  const [open, setOpen] = useState(false);
  const getProvider = useDataProvider();
  useEffect(() => {
    probe = () => getProvider().getList({ resource: 'admins' });
  }, [getProvider]);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        write
      </button>
      <StepUpModal
        open={open}
        tier="totp"
        operation="op"
        onSubmit={async () => ({ ok: false, code: 0 })}
        onClose={() => setOpen(false)}
        onVerified={(token) => {
          setOpen(false);
          waivedPassed(token);
        }}
      />
    </>
  );
}

function mount(environment: AdminEnvironment = 'test') {
  render(
    createAdminShell({
      permissionsProvider: async () => ({ isSuper: false, permissions: [] }),
      account: { username: '', displayName: '' },
      environment,
      router: 'browser',
      onLogout: () => {},
      renderPage: () => <Page />,
    }),
  );
}

async function press(name: string, scope: HTMLElement = document.body) {
  await act(async () => {
    fireEvent.click(within(scope).getByRole('button', { name }));
  });
}

/** The dialog over the drawer: antd gives both titles one id under test, so not by name. */
async function dialogOver(title: string): Promise<HTMLElement> {
  return waitFor(() => {
    const dialog = document.querySelector<HTMLElement>('.ant-modal');
    expect(dialog?.querySelector('.ant-modal-title')?.textContent).toBe(title);
    return dialog!;
  });
}

/** 「我的账号」 in the menu of the name in the top bar. */
async function openMine(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: /运营乙/ }));
  fireEvent.click(await screen.findByRole('menuitem', { name: t.account.title }));
}

async function openConfirm(action: 'disable' | 'enable', environment?: AdminEnvironment) {
  mount(environment);
  await openMine();
  const drawer = await screen.findByRole('dialog', { name: t.account.title });
  expect(within(drawer).getByText(action === 'disable' ? t.state.on : t.state.off)).toBeTruthy();
  await press(t.action[action], drawer);
  return dialogOver(t.action[action]);
}
const sent = (path: string) => calls.filter((call) => call.path === path);

it('关闭自己的两步验证：先提交、10003 后验证动态码再发一次，成功后退出并在登录页说明', async () => {
  const URL_OFF = '/admin/v1/me/two-factor/disable';
  answers.set(URL_OFF, [() => refused(403, 10003, { tier: 'strict' })]);
  answers.set('/admin/v1/auth/step-up', [() => ok({ step_up_token: 'token-1' })]);
  const dialog = await openConfirm('disable');
  await press(t.action.disable, dialog);
  const code = await dialogOver(stepUpTexts.totp.title);
  fireEvent.change(within(code).getByRole('textbox'), { target: { value: '123456' } });
  await press(stepUpTexts.submit, code);
  expect(await screen.findByText(t.account.done.disable)).toBeTruthy();
  expect(sent(URL_OFF)).toEqual([
    { path: URL_OFF, token: null, body: '' },
    { path: URL_OFF, token: 'token-1', body: '' },
  ]);
  expect(window.sessionStorage.getItem(SESSION_KEY)).toBeNull();
  expect(sent('/admin/v1/auth/logout')).toHaveLength(0);
});

const SMS_CODES = '/admin/v1/auth/step-up/sms-codes';
const PHONE = '138****5678';

/** Submits the own switch and answers it with 10003: the code dialog. */
async function askedForCode(): Promise<HTMLElement> {
  answers.set('/admin/v1/me/two-factor/disable', [() => refused(403, 10003, { tier: 'strict' })]);
  const dialog = await openConfirm('disable');
  await press(t.action.disable, dialog);
  return dialogOver(stepUpTexts.totp.title);
}

it('登记过验证手机号：可改用短信，先发码、按短信验证后只再提交一次', async () => {
  me['verify_phone_masked'] = PHONE;
  answers.set('/admin/v1/auth/step-up', [() => ok({ step_up_token: 'token-sms' })]);
  await press(stepUpTexts.useSms, await askedForCode());
  const dialog = await dialogOver(stepUpTexts.sms.title);
  expect(sent(SMS_CODES)).toHaveLength(1);
  expect(within(dialog).getByText(PHONE)).toBeTruthy();
  expect(dialog.textContent).not.toContain(stepUpTexts.smsExplanation);
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '654321' } });
  await press(stepUpTexts.submit, dialog);
  expect(await screen.findByText(t.account.done.disable)).toBeTruthy();
  expect(sent('/admin/v1/auth/step-up').map((call) => JSON.parse(call.body) as unknown)).toEqual([
    { tier: 'sms', code: '654321' },
  ]);
  expect(sent('/admin/v1/me/two-factor/disable').map((call) => call.token)).toEqual([
    null,
    'token-sms',
  ]);
});

it('来回切换验证方式：一分钟内不重复发码，输入清空，不提交开关', async () => {
  me['verify_phone_masked'] = PHONE;
  await press(stepUpTexts.useSms, await askedForCode());
  const sms = await dialogOver(stepUpTexts.sms.title);
  fireEvent.change(within(sms).getByRole('textbox'), { target: { value: '12' } });
  await press(stepUpTexts.useTotp, sms);
  const totp = await dialogOver(stepUpTexts.totp.title);
  expect(within(totp).getByRole<HTMLInputElement>('textbox').value).toBe('');
  await press(stepUpTexts.useSms, totp);
  await dialogOver(stepUpTexts.sms.title);
  expect(sent(SMS_CODES)).toHaveLength(1);
  expect(sent('/admin/v1/me/two-factor/disable')).toHaveLength(1);
});

it('切回短信：重发倒计时接着原来那条短信算，不从 60 秒重来', async () => {
  me['verify_phone_masked'] = PHONE;
  const clock = vi.spyOn(performance, 'now').mockReturnValue(1_000_000);
  try {
    await press(stepUpTexts.useSms, await askedForCode());
    const sms = await dialogOver(stepUpTexts.sms.title);
    within(sms).getByRole('button', { name: stepUpTexts.resendCountdown(60) });
    clock.mockReturnValue(1_055_000);
    await press(stepUpTexts.useTotp, sms);
    await press(stepUpTexts.useSms, await dialogOver(stepUpTexts.totp.title));
    const again = await dialogOver(stepUpTexts.sms.title);
    within(again).getByRole('button', { name: stepUpTexts.resendCountdown(5) });
    expect(sent(SMS_CODES)).toHaveLength(1);
  } finally {
    clock.mockRestore();
  }
});

for (const [status, code, text] of [
  [429, 42901, stepUpTexts.errors.frequent],
  [500, 50000, stepUpTexts.errors.generic],
] as const) {
  it(`短信没发出（${code}）：留在动态码、说明原因，仍可输动态码`, async () => {
    me['verify_phone_masked'] = PHONE;
    answers.set(SMS_CODES, [() => refused(status, code)]);
    const dialog = await askedForCode();
    await press(stepUpTexts.useSms, dialog);
    expect(within(dialog).getByText(text)).toBeTruthy();
    expect(dialog.querySelector('.ant-modal-title')?.textContent).toBe(stepUpTexts.totp.title);
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '123456' } });
    const submit = within(dialog).getByRole<HTMLButtonElement>('button', {
      name: stepUpTexts.submit,
    });
    expect(submit.disabled).toBe(false);
  });
}

it('发码途中取消再打开：迟到的回答不改新弹窗的验证方式', async () => {
  me['verify_phone_masked'] = PHONE;
  let answer: (response: Response) => void = () => {};
  answers.set(SMS_CODES, [
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  ]);
  const dialog = await askedForCode();
  await press(stepUpTexts.useSms, dialog);
  await press(stepUpTexts.cancel, dialog);
  answers.set('/admin/v1/me/two-factor/disable', [() => refused(403, 10003, { tier: 'strict' })]);
  await press(t.action.disable, await dialogOver(t.action.disable));
  await dialogOver(stepUpTexts.totp.title);
  await act(async () => answer(ok({ resend_after_sec: 60, expires_in_sec: 300 })));
  await dialogOver(stepUpTexts.totp.title);
});

it('抽屉写明账号与验证手机号', async () => {
  me['verify_phone_masked'] = PHONE;
  mount();
  await openMine();
  const drawer = await screen.findByRole('dialog', { name: t.account.title });
  expect(within(drawer).getByText('ops-yi')).toBeTruthy();
  expect(within(drawer).getByText(PHONE)).toBeTruthy();
});

it('没有登记验证手机号：只有动态码，没有改用短信', async () => {
  const dialog = await askedForCode();
  expect(within(dialog).queryByRole('button', { name: stepUpTexts.useSms })).toBeNull();
});

it('开启两步验证不问动态码，成功后退出并在登录页说明', async () => {
  me['two_factor_off'] = true;
  const dialog = await openConfirm('enable');
  expect(within(dialog).getByText(t.account.consequence.enable)).toBeTruthy();
  await press(t.action.enable, dialog);
  expect(await screen.findByText(t.account.done.enable)).toBeTruthy();
});

it('构建产物（环境 production）照样给关闭按钮；50301 提示生产环境暂不支持，什么都不改', async () => {
  answers.set('/admin/v1/me/two-factor/disable', [() => refused(503, 50301)]);
  const dialog = await openConfirm('disable', 'production');
  await press(t.action.disable, dialog);
  expect(within(dialog).getByText(t.error.production)).toBeTruthy();
  expect(window.sessionStorage.getItem(SESSION_KEY)).not.toBeNull();
  await press(t.cancel, dialog);
  expect(screen.getByText(t.state.on)).toBeTruthy();
  expect(sent('/admin/v1/me/two-factor/disable')).toHaveLength(1);
});

it('结果未知时【刷新核对】重新读本账号；读不到就留着提示', async () => {
  answers.set('/admin/v1/me/two-factor/disable', [() => refused(500, 50000)]);
  const dialog = await openConfirm('disable');
  await press(t.action.disable, dialog);
  answers.set('/admin/v1/me/permissions', [() => refused(500, 50000)]);
  await press(t.check, dialog);
  await waitFor(() => expect(dialog.textContent).toContain(t.error.checkFailed));
  me['two_factor_off'] = true;
  await press(t.check, dialog);
  const drawer = await screen.findByRole('dialog', { name: t.account.title });
  await waitFor(() => expect(within(drawer).getByText(t.state.off)).toBeTruthy());
  expect(document.querySelector('.ant-modal')).toBeNull();
  expect(sent('/admin/v1/me/two-factor/disable')).toHaveLength(1);
});

/** Submits the own switch, ends the session by another request's 10001, then hands back `answer`. */
async function endedBeforeAnswer(): Promise<() => Promise<void>> {
  let answer: (response: Response) => void = () => {};
  answers.set('/admin/v1/me/two-factor/disable', [
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  ]);
  const dialog = await openConfirm('disable');
  await press(t.action.disable, dialog);
  answers.set('/admin/v1/admins', [() => refused(401, 10001)]);
  await act(async () => {
    void probe!().catch(() => {});
  });
  await waitFor(() => expect(window.sessionStorage.getItem(SESSION_KEY)).toBeNull());
  return () => act(async () => answer(ok({})));
}

it('本人切换的成功回答晚于会话结束：登录页仍说明已关闭', async () => {
  const answer = await endedBeforeAnswer();
  expect(screen.queryByText(t.account.done.disable)).toBeNull();
  await answer();
  expect(await screen.findByText(t.account.done.disable)).toBeTruthy();
  expect(sent('/admin/v1/auth/logout')).toHaveLength(0);
});

it('成功回答到达时已重新登录：不退出新的会话', async () => {
  const answer = await endedBeforeAnswer();
  answers.set('/admin/v1/auth/login', [
    () => ok({ next: 'session', login_ticket: 'ticket-1', ticket_expires_at: 'x' }),
  ]);
  answers.set('/admin/v1/auth/session', [
    () =>
      ok({
        admin_token: 'example-admin-token-next',
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        idle_timeout_sec: 1800,
      }),
  ]);
  fireEvent.change(screen.getByLabelText(loginText('credentials.username')), {
    target: { value: 'ops-yi' },
  });
  fireEvent.change(screen.getByLabelText(loginText('credentials.password')), {
    target: { value: 'example' },
  });
  await press(loginText('next'));
  await screen.findByRole('button', { name: /运营乙/ });
  await answer();
  expect(window.sessionStorage.getItem(SESSION_KEY)).toContain('example-admin-token-next');
  expect(screen.getByRole('button', { name: /运营乙/ })).toBeTruthy();
  expect(sent('/admin/v1/auth/logout')).toHaveLength(0);
});

it('开启后重新登录、绑完验证器停在进入后台时登录失效：登录页说新的原因，不再说已开启', async () => {
  me['two_factor_off'] = true;
  answers.set('/admin/v1/auth/login', [
    () => ok({ next: 'bind_totp', login_ticket: 'ticket-1', ticket_expires_at: 'x' }),
  ]);
  answers.set('/admin/v1/auth/totp/secret', [
    () => ok({ totp_secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/x?secret=JBSWY3DP' }),
  ]);
  answers.set('/admin/v1/auth/totp/bind', [
    () =>
      ok({
        admin_token: 'example-admin-token-next',
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        idle_timeout_sec: 1800,
      }),
  ]);
  await press(t.action.enable, await openConfirm('enable'));
  expect(await screen.findByText(t.account.done.enable)).toBeTruthy();
  for (const [key, value] of [
    ['credentials.username', 'ops-yi'],
    ['credentials.password', 'example'],
  ] as const)
    fireEvent.change(screen.getByLabelText(loginText(key)), { target: { value } });
  await press(loginText('next'));
  await screen.findByText('JBSW Y3DP EHPK 3PXP');
  fireEvent.change(screen.getByRole('textbox', { name: loginText('bind.label') }), {
    target: { value: '123456' },
  });
  await press(loginText('bind.submit'));
  await screen.findByRole('button', { name: loginText('done.enter') });
  answers.set('/admin/v1/admins', [() => refused(401, 10001)]);
  await act(async () => {
    await probe!().catch(() => {});
  });
  expect(await screen.findByText(loginText('signed_out.invalid'))).toBeTruthy();
  expect(screen.queryByText(t.account.done.enable)).toBeNull();
});

for (const waived of [true, false]) {
  it(`step_up_waived ${waived ? '时页面的验证弹窗只要确认，不要动态码' : '缺省时照常弹出验证'}`, async () => {
    if (waived) me['step_up_waived'] = true;
    mount();
    await screen.findByRole('button', { name: /运营乙/ });
    await press('write');
    if (waived) {
      const dialog = screen.getByRole('dialog', { name: stepUpTexts.waived.title });
      expect(waivedPassed).not.toHaveBeenCalled();
      await press(stepUpTexts.waived.submit, dialog);
      expect(waivedPassed.mock.calls).toEqual([['']]);
    } else {
      expect(screen.getByRole('dialog', { name: stepUpTexts.totp.title })).toBeTruthy();
      expect(waivedPassed).not.toHaveBeenCalled();
    }
  });
}

it('没有自己的登录守卫（预览）时账号名是纯文字', async () => {
  render(
    createAdminShell({
      permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
      account: { username: 'super.admin', displayName: '超管' },
      environment: 'development',
      onLogout: () => {},
      renderPage: () => null,
    }),
  );
  expect(await screen.findByText('超管')).toBeTruthy();
  await screen.findByRole('button', { name: shellTexts.logout });
  expect(screen.queryByRole('button', { name: '超管' })).toBeNull();
});

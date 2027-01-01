// @vitest-environment jsdom
import { act, render, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createAdminShell } from '../../../../apps/admin/src/shell.ts';
import { NOW, SESSION } from '../admin-auth/fixtures.ts';
import { installMediaQuery } from '../admin-auth-qr/helpers.ts';
import { KEY, PERMISSIONS, operator } from '../admin-two-factor-optional/helpers.ts';
import {
  PENDING_JD_ID,
  PID,
  VERIFY,
  activateUrl,
  createServer,
  ok,
  screenshot,
} from '../admin-union-pids/fixtures.ts';
import {
  FLOW_TIMEOUT,
  LABEL,
  STEP_UP_TITLE,
  assertWrite,
  chooseFile,
  click,
  dialog,
  fill,
  fillTime,
  mount,
  openActivate,
  settle,
  stepUpOpen,
  textbox,
} from '../admin-union-pids/helpers.ts';
import { allowActivation } from './activation-fixture.ts';
import { activationParts, requireSudo, submitActivation } from './activation.ts';
import { inputs, switches, verificationDialog } from './factors.ts';

it(
  '[AC-F1-08czr#1] 启用收到 10003 后取消验证，不重发，保留时间、原因和截图供本人再次提交',
  async () => {
    const { server } = await mount();
    const path = activateUrl(PENDING_JD_ID);
    const release = server.hold('POST', path, requireSudo);
    const form = await openActivate(PID.pendingJd);
    await fillTime(textbox(form, LABEL.confirmedAt), '2026-10-22 09:30:00');
    await chooseFile(form, screenshot('hjy.png', 'image/png', 2048));
    await fill(textbox(form, LABEL.reason), '花卷云已忽略');
    const time = textbox(form, LABEL.confirmedAt).value;
    const original = await activationParts(await submitActivation(server, form, path));
    release();
    await waitFor(() => expect(stepUpOpen()).toBe(true), { timeout: 2000 });
    const modal = await dialog(STEP_UP_TITLE);
    expect(server.requests('POST', path)).toHaveLength(1);
    await click(within(modal).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(stepUpOpen()).toBe(false), { timeout: 2000 });
    await settle();
    const resumed = await dialog(/启用/);
    expect(textbox(resumed, LABEL.confirmedAt).value).toBe(time);
    expect(textbox(resumed, LABEL.reason).value).toBe('花卷云已忽略');
    expect(server.requests('POST', VERIFY)).toEqual([]);
    expect(server.requests('POST', path)).toHaveLength(1);

    // 不再选文件，直接提交，核对截图内容。
    allowActivation(server, PENDING_JD_ID);
    const again = await submitActivation(server, resumed, path, { submitted: 1 });
    expect(await activationParts(again)).toEqual(original);
    expect(server.requests('POST', path)).toHaveLength(2);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czr#33] 启用推广位收到 10003，只开短信时自动发一次码，带凭证原样重发截图和表单',
  async () => {
    const server = createServer();
    const path = activateUrl(PENDING_JD_ID);
    const sms = VERIFY + '/sms-codes';
    const proof = 'example-activation-sms-proof';
    server.once('GET', PERMISSIONS, () =>
      ok({ ...operator(false), totp_unbound: true, verify_phone_masked: '138****5678' }),
    );
    server.once('POST', sms, () => ok({ resend_after_sec: 60, expires_in_sec: 300 }));
    server.once('POST', VERIFY, () =>
      ok({ step_up_token: proof, tier: 'sms', expire_at: '2099-01-01T00:00:00Z' }),
    );
    const release = server.hold('POST', path, requireSudo);
    allowActivation(server, PENDING_JD_ID);

    // 通过本人权限加载验证方式，直接用推广位夹具接收原始 FormData。
    installMediaQuery();
    vi.stubGlobal('fetch', server.fetch);
    window.history.replaceState(null, '', '/unions');
    window.sessionStorage.setItem(
      KEY,
      JSON.stringify({ ...SESSION, last_active_at: new Date(NOW).toISOString() }),
    );
    await act(async () => {
      render(
        createAdminShell({
          router: 'browser',
          environment: 'test',
          account: { username: 'ops-yi', displayName: '运营' },
          permissionsProvider: async () => ({ isSuper: false, permissions: [] }),
          onLogout: vi.fn(),
          clock: { now: () => NOW },
        }),
      );
    });

    const form = await openActivate(PID.pendingJd);
    expect(server.requests('GET', PERMISSIONS).length).toBeGreaterThan(0);
    await fillTime(textbox(form, LABEL.confirmedAt), '2026-10-05 09:30:00');
    await chooseFile(form, screenshot('hjy.png', 'image/png', 2048));
    await fill(textbox(form, LABEL.reason), '花卷云已忽略');
    const original = await submitActivation(server, form, path)
      .then(activationParts)
      .finally(release);
    expect(original).toMatchObject({ version: '0', reason: '花卷云已忽略', name: 'hjy.png' });

    const posts = () => server.requests('POST').map((call) => call.path);
    await waitFor(() => expect(stepUpOpen()).toBe(true), { timeout: 1800 });
    await waitFor(() => expect(posts()).toEqual([path, sms]), { timeout: 1800 });
    expect(inputs('totp')).toHaveLength(0);
    expect(switches('totp')).toHaveLength(0);
    const codes = inputs('sms');
    expect(codes).toHaveLength(1);
    await fill(codes[0]!, '654321');
    await click(within(verificationDialog()).getByRole('button', { name: '验证并继续' }));
    await waitFor(() => expect(posts()).toEqual([path, sms, VERIFY, path]), { timeout: 1800 });
    await settle();
    const verification = server.requests('POST', VERIFY)[0]!;
    expect(verification.body).toMatchObject({ tier: 'sms', code: '654321' });
    const body = verification.body as { method?: string; tier: string };
    expect(body.method ?? body.tier).toBe('sms');
    const replay = server.requests('POST', path)[1]!;
    assertWrite(replay, proof);
    expect(await activationParts(replay)).toStrictEqual(original);
    expect(posts()).toEqual([path, sms, VERIFY, path]);
  },
  FLOW_TIMEOUT,
);

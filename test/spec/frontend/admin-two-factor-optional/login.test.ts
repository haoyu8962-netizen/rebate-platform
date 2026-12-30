// @vitest-environment jsdom
import { act } from 'react';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { CREDENTIALS, SESSION, TITLES, stepData } from '../admin-auth/fixtures.ts';
import {
  EXCHANGE,
  KEY,
  LOGIN,
  PERMISSIONS,
  TICKET,
  USER,
  banner,
  button,
  error,
  expectNoVerification,
  fill,
  mount,
  ok,
  otp,
  press,
  unmount,
  visible,
  type App,
} from './helpers.ts';

const PASSWORD = '/admin/v1/auth/password';

async function credentials() {
  await fill(await visible(() => screen.queryByLabelText(/^账号/), '账号'), USER.username);
  await fill(await visible(() => screen.queryByLabelText(/^密码/), '密码'), CREDENTIALS.password);
}

function loginCalls(app: App) {
  return app.calls.filter((call) => call.path.startsWith('/admin/v1/auth/'));
}

async function enter(app: App, afterChange = false) {
  await press('下一步');
  await waitFor(() => expect(app.at(EXCHANGE)).toHaveLength(1));
  await banner(USER.username);
  expect(window.location.pathname).not.toBe('/login');
  expect(window.sessionStorage.getItem(KEY) ?? '').toContain(SESSION.admin_token);
  const steps = afterChange ? [LOGIN, PASSWORD, EXCHANGE] : [LOGIN, EXCHANGE];
  expect(loginCalls(app).map((call) => call.path)).toEqual(steps);
  expect(app.at(EXCHANGE)[0]?.method).toBe('POST');
  expect(app.at(EXCHANGE)[0]?.body).toStrictEqual({ login_ticket: TICKET.login_ticket });
  expectNoVerification(app);
}

it('[AC-F1-08czm#1] 密码后直接换登录只提交一次凭证，要求动态码时仍停在第二步', async () => {
  const app = await mount('/login', () => undefined);
  await credentials();
  await enter(app);
  unmount();

  const other = await mount('/login', ({ path }) => {
    if (path === LOGIN) return ok(stepData('totp'));
    if (path === PERMISSIONS) return ok(USER);
    return undefined;
  });
  await credentials();
  await press('下一步');
  await visible(otp, '第二步动态码');
  expect(window.location.pathname).toBe('/login');
  expect(other.at(EXCHANGE)).toEqual([]);
  expect(window.sessionStorage.getItem(KEY)).toBeNull();
});

it('[AC-F1-08czm#2] 初始密码必须先改，之后用改密返回的新凭证进入后台，无需绑定', async () => {
  const initial = stepData('change_password');
  const app = await mount('/login', ({ path }) => {
    if (path === LOGIN) return ok(initial);
    if (path === PASSWORD) return ok(TICKET);
    return undefined;
  });
  await credentials();
  await press('下一步');
  const input = await visible(() => screen.queryByLabelText(/^新密码/), TITLES.change_password);
  expect(app.at(EXCHANGE)).toEqual([]);
  expect(window.sessionStorage.getItem(KEY)).toBeNull();
  const value = 'example-new-password';
  await fill(input, value);
  await fill(await visible(() => screen.queryByLabelText(/^再次输入/), '再次输入'), value);
  await enter(app, true);
  expect(app.at(PASSWORD)[0]?.body).toEqual({
    login_ticket: initial.login_ticket,
    new_password: value,
  });
});

async function refused(code: number, data: unknown, message: RegExp) {
  const app = await mount('/login', ({ path }) => {
    if (path === EXCHANGE) return error(code === 10009 ? 403 : 401, code, data);
    return undefined;
  });
  await credentials();
  await press('下一步');
  await waitFor(() => expect(screen.queryByRole('alert')?.textContent ?? '').toMatch(message));
  expect(screen.queryByRole('heading', { name: TITLES.credentials })).not.toBeNull();
  expect(window.location.pathname).toBe('/login');
  expect(window.sessionStorage.getItem(KEY)).toBeNull();
  expect(app.at(PERMISSIONS)).toEqual([]);
  expectNoVerification(app);
  expect(loginCalls(app).map((call) => call.path)).toEqual([LOGIN, EXCHANGE]);
  expect(app.at(EXCHANGE)[0]?.body).toStrictEqual({ login_ticket: TICKET.login_ticket });
}

it('[AC-F1-08czm#3] 换登录时凭证过期或账号锁定，说明原因并回到第一步，不重发', async () => {
  await refused(10001, { reason: 'login_ticket_expired' }, /过期.*重新登录/);
  unmount();
  await refused(10009, { locked_until: '2026-10-07T10:30:00+08:00' }, /锁定/);
});

it('[AC-F1-08czm#4] 连点下一步，账号密码与换登录各提交一次', async () => {
  const app = await mount('/login', () => undefined);
  await credentials();
  const next = await button('下一步');
  await act(async () => {
    fireEvent.click(next);
    fireEvent.click(next);
  });
  await waitFor(() => expect(app.at(EXCHANGE)).toHaveLength(1));
  await banner(USER.username);
  expect(app.at(LOGIN).map((call) => call.method)).toEqual(['POST']);
  expect(app.at(EXCHANGE).map((call) => call.method)).toEqual(['POST']);
});

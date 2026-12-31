import { screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';
import {
  PERMISSIONS,
  VERIFY,
  challenge,
  click,
  error,
  expectNoVerification,
  expectStableWrites,
  fill,
  mount,
  ok,
  operator,
  press,
  queryDialog,
  unmount,
  type Reply,
} from '../admin-two-factor-optional/helpers.ts';

const SMS = VERIFY + '/sms-codes';
const SHORT = { timeout: 1800 };
const PROOF = 'example-proof-from-current-verification';
const CODE = { sms: '654321', totp: '123456' };

export interface Operation {
  route: string;
  path: string;
  method?: 'POST' | 'PUT';
  tier: 'none' | 'sudo' | 'strict';
  replayKey?: 'required' | 'absent';
  reply: Reply;
  prepare?: () => Promise<void>;
  open: () => Promise<HTMLElement | void>;
  submit?: string | RegExp;
}

type Mode = '短信账号' | '默认动态码' | '改用短信' | '改回动态码';

export function inputs(method: 'sms' | 'totp') {
  const name = method === 'sms' ? /^(?:短信)?验证码$/ : /动态码/;
  return screen.queryAllByRole('textbox', { name });
}

export function verificationDialog() {
  const boxes = screen
    .queryAllByRole('dialog')
    .filter((box) => within(box).queryByRole('button', { name: '验证并继续' }));
  expect(boxes, '验证弹窗').toHaveLength(1);
  return boxes[0]!;
}

export function switches(method: 'sms' | 'totp') {
  const name = method === 'sms' ? /短信/ : /动态码|验证器/;
  const modal = within(verificationDialog());
  return (['button', 'link', 'tab', 'radio'] as const).flatMap((role) =>
    modal.queryAllByRole(role, { name }),
  );
}

async function changeTo(method: 'sms' | 'totp') {
  const choices = switches(method);
  expect(choices, '可切换验证方式').toHaveLength(1);
  await click(choices[0]!);
  await waitFor(() => expect(inputs(method)).toHaveLength(1), SHORT);
}

async function run(action: Operation, mode: Mode) {
  const smsOnly = mode === '短信账号';
  const method = smsOnly || mode === '改用短信' ? 'sms' : 'totp';
  const permissions = {
    ...operator(false),
    verify_phone_masked: '138****5678',
    ...(smsOnly ? { totp_unbound: true } : {}),
  };
  let challenged = false;
  const pending = action.replayKey ? Promise.withResolvers<void>() : undefined;
  const app = await mount(action.route, (call) => {
    if (call.path === PERMISSIONS) return ok(permissions);
    if (call.path === SMS) return ok({ resend_after_sec: 60, expires_in_sec: 300 });
    if (call.path === VERIFY) {
      return ok({ step_up_token: PROOF, tier: method, expire_at: '2099-01-01T00:00:00Z' });
    }
    // 有些入口先提交，服务端要求验证后再提交。只给第一次无凭证请求返回挑战。
    if (call.path === action.path && call.method === (action.method ?? 'POST')) {
      if (!call.token && action.tier !== 'none') {
        if (challenged) return error(403, 10403);
        challenged = true;
        const response = challenge(action.tier);
        return pending ? pending.promise.then(() => response) : response;
      }
    }
    return action.reply(call);
  });
  const writes = () =>
    app.calls.filter((call) => call.method !== 'GET' && !call.path.startsWith(VERIFY));
  await action.prepare?.();
  expect(app.verification()).toEqual([]);
  const form = await action.open();
  if (form) {
    expect(app.verification()).toEqual([]);
    await press(action.submit ?? '确认执行', form);
  }

  // 暂缓返回 10003，先确认第一次写入发生在弹窗和发码之前。
  if (pending) {
    try {
      await waitFor(() => expect(writes()).toHaveLength(1), SHORT);
      const first = writes()[0]!;
      expect(first).toMatchObject({
        method: action.method ?? 'POST',
        path: action.path,
        token: null,
      });
      const key = first.headers.get('Idempotency-Key');
      if (action.replayKey === 'required') expect(key ?? '').toMatch(/\S/);
      else expect(key).toBeNull();
      expectNoVerification(app);
      expect(inputs('totp')).toHaveLength(0);
      expect(inputs('sms')).toHaveLength(0);
      expect(queryDialog(/二次验证/)).toBeNull();
    } finally {
      pending.resolve();
    }
  }

  if (action.tier === 'none') {
    await waitFor(() => {
      const ready = writes().length || inputs('totp').length || inputs('sms').length;
      expect(ready || queryDialog('确认操作')).toBeTruthy();
    }, SHORT);
    const box = queryDialog('确认操作');
    if (box) await press('确认执行', box);
    await waitFor(() => {
      expect(writes().length || inputs('totp').length || inputs('sms').length).toBeTruthy();
    }, SHORT);
    if (writes().length) {
      await expectStableWrites(writes);
      expectNoVerification(app);
      expect(writes()[0]).toMatchObject({
        method: action.method ?? 'POST',
        path: action.path,
        token: null,
      });
      return writes()[0]!.body;
    }
  }

  await waitFor(() => {
    expect(inputs('sms').length + inputs('totp').length).toBe(1);
  }, SHORT);
  if (smsOnly) {
    expect(inputs('totp'), '未绑定验证器，不询问动态码').toHaveLength(0);
    expect(switches('totp')).toHaveLength(0);
    expect(inputs('sms')).toHaveLength(1);
  } else {
    expect(inputs('totp')).toHaveLength(1);
    expect(app.at(SMS)).toEqual([]);
    if (mode !== '默认动态码') await changeTo('sms');
  }
  const sends = mode === '默认动态码' ? [] : ['POST'];
  const sent = () => app.at(SMS).map((call) => call.method);
  await waitFor(() => expect(sent()).toEqual(sends), SHORT);
  if (mode === '改回动态码') await changeTo('totp');
  if (smsOnly) expect(switches('totp')).toHaveLength(0);
  expect(app.at(VERIFY)).toEqual([]);
  expect(writes().map((call) => call.token)).toEqual(challenged ? [null] : []);
  const initial = writes()[0];
  expect(inputs(method)).toHaveLength(1);
  await fill(inputs(method)[0]!, CODE[method]);
  await press('验证并继续', verificationDialog());
  await expectStableWrites(writes, initial ? 2 : 1);
  expect(sent()).toEqual(sends);
  expect(app.at(VERIFY)).toHaveLength(1);
  const verification = app.at(VERIFY)[0]!;
  expect(verification).toMatchObject({
    method: 'POST',
    body: { tier: method, code: CODE[method] },
  });
  // 契约允许同时传 method，服务端优先使用它。
  const body = verification.body as { method?: string; tier: string };
  expect(body.method ?? body.tier).toBe(method);
  const request = writes().at(-1)!;
  expect(request).toMatchObject({
    method: action.method ?? 'POST',
    path: action.path,
    token: PROOF,
  });
  expect(app.calls.indexOf(request)).toBeGreaterThan(app.calls.indexOf(verification));
  if (initial) {
    expect(request.url.href).toBe(initial.url.href);
    expect(request.body).toStrictEqual(initial.body);
    expect(request.headers.get('Idempotency-Key')).toBe(initial.headers.get('Idempotency-Key'));
  }
  return request.body;
}

export async function smsOnly(action: Operation, checkBound = false) {
  const body = await run(action, '短信账号');
  if (checkBound) {
    unmount();
    expect(await run(action, '默认动态码')).toStrictEqual(body);
  }
  return body;
}

export async function bothMethods(action: Operation) {
  const body = await run(action, '改用短信');
  unmount();
  expect(await run(action, '改回动态码')).toStrictEqual(body);
  return body;
}

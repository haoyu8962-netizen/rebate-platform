import { waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import {
  PERMISSIONS,
  VERIFY,
  button,
  cancelDialog,
  expectNoVerification,
  expectStableWrites,
  mount,
  ok,
  operator,
  press,
  queryDialog,
  unmount,
  type Reply,
} from '../admin-two-factor-optional/helpers.ts';
import { submitWithSudo } from './optional-union.ts';
import { SHORT } from './union-requests.ts';

interface FormCase {
  route: string;
  path: string;
  keyed: boolean;
  normalSubmit: RegExp;
  checkLabel?: boolean;
  reply: Reply;
  open: () => Promise<HTMLElement>;
  submit: RegExp;
}

// 原 compare 只导出两组一起跑的入口。这里保留自带表单的免验步骤和断言。
export async function compareUserSudo(test: FormCase) {
  const app = await mount(test.route, (call) => {
    if (call.path === PERMISSIONS) return ok(operator(true));
    return test.reply(call);
  });
  const writes = () =>
    app.calls.filter((call) => call.method !== 'GET' && !call.path.startsWith(VERIFY));
  const pending = () => {
    expectNoVerification(app);
    expect(writes()).toEqual([]);
  };
  async function open() {
    const box = await test.open();
    if (test.checkLabel) {
      const submit = await button(test.submit, box);
      expect(submit.textContent).not.toContain('验证');
    }
    return box;
  }
  const first = await open();
  expect(first).toBeDefined();
  pending();
  await cancelDialog(first);
  pending();
  const box = await open();
  pending();
  await press(test.submit, box);
  expectNoVerification(app);
  await waitFor(() => expect(queryDialog('确认操作')).toBeNull(), SHORT);
  await expectStableWrites(writes);
  const sent = writes()[0]!;
  expect(sent.path).toBe(test.path);
  expect(sent.method).toBe('POST');
  if (test.keyed !== false) expect(sent.headers.get('Idempotency-Key') ?? '').toMatch(/\S/);
  expect(sent.token).toBeNull();
  expectNoVerification(app);
  const waived = sent.body;
  unmount();

  const normal = await submitWithSudo({ ...test, method: 'POST', submit: test.normalSubmit });
  expect(waived).toStrictEqual(normal.body);
  return waived;
}

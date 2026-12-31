import { waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import {
  PASS,
  PERMISSIONS,
  VERIFY,
  challenge,
  click,
  dialog,
  expectNoVerification,
  expectStableWrites,
  mount,
  ok,
  operator,
  otp,
  press,
  queryDialog,
  tab,
  unmount,
  verify,
  type Reply,
} from '../admin-two-factor-optional/helpers.ts';
import { PIDS } from '../admin-union-pids/fixtures.ts';
import { SHORT } from './union-requests.ts';
import { ordinaryButton } from './union-submit.ts';

interface Action {
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  result: object;
  entry: string;
  title: string;
  fillForm?: (box: HTMLElement) => Promise<void>;
  submit: RegExp;
}

export async function compareSudo(
  action: Action,
  run: (action: Action, waived: boolean) => Promise<{ body: unknown; query: object }>,
  read: Reply,
) {
  const waived = await run(action, true);
  unmount();

  const pending = Promise.withResolvers<void>();
  const app = await mount('/unions', (call) => {
    if (call.path === PERMISSIONS) return ok(operator(false));
    if (call.method === 'GET') return read(call);
    if (call.method !== action.method || call.path !== action.path) return undefined;
    if (!call.token) return pending.promise.then(() => challenge('sudo'));
    return ok(action.result);
  });
  const writes = () =>
    app.calls.filter((call) => call.method !== 'GET' && !call.path.startsWith(VERIFY));
  if (action.path.startsWith(PIDS)) await tab(/^推广位$/);
  await press(action.entry);
  const box = await dialog(action.title);
  await action.fillForm?.(box);
  expectNoVerification(app);
  expect(writes()).toEqual([]);
  const { method, path } = action;
  try {
    await click(ordinaryButton(box, action.submit));
    await waitFor(() => expect(writes()).toHaveLength(1), SHORT);
    expectNoVerification(app);
    expect(queryDialog(/二次验证/)).toBeNull();
    expect(writes()[0]).toMatchObject({ method, path, token: null });
  } finally {
    pending.resolve();
  }
  await waitFor(() => expect(otp()).not.toBeNull(), SHORT);
  expect(writes()).toHaveLength(1);
  expect(app.verification()).toEqual([]);
  await verify(app);
  await expectStableWrites(writes, 2);
  const initial = writes()[0]!;
  const sent = writes()[1]!;
  expect(app.verification()).toHaveLength(1);
  expect(app.calls.indexOf(sent)).toBeGreaterThan(app.calls.indexOf(app.at(VERIFY)[0]!));
  expect(sent).toMatchObject({ method, path, token: PASS });
  expect(sent.url.href).toBe(initial.url.href);
  expect(sent.body).toStrictEqual(initial.body);
  for (const call of writes()) expect(call.headers.has('Idempotency-Key')).toBe(false);
  const query = Object.fromEntries(sent.url.searchParams);
  expect({ body: sent.body, query }).toStrictEqual(waived);
  return waived;
}

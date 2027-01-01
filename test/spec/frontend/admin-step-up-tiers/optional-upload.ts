import { waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import {
  VERIFY,
  expectNoVerification,
  expectStableWrites,
  press,
  queryDialog,
  type App,
} from '../admin-two-factor-optional/helpers.ts';

export async function submitUpload(app: App, form: HTMLElement, submit: RegExp) {
  const writes = () =>
    app.calls.filter((call) => call.method !== 'GET' && !call.path.startsWith(VERIFY));
  expectNoVerification(app);
  expect(writes()).toEqual([]);
  await press(submit, form);
  expectNoVerification(app);
  await waitFor(() => expect(writes()).toHaveLength(1), { timeout: 1500 });
  await expectStableWrites(writes);
  expectNoVerification(app);
  expect(queryDialog('确认操作')).toBeNull();
  const sent = writes()[0]!;
  expect(sent.token).toBeNull();
  expect(sent.headers.has('Idempotency-Key')).toBe(false);
  return sent;
}

import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import type { RequestLog } from '../admin-user-bindings/bindings-fixtures.ts';

const SHORT = { timeout: 1500 };

interface UserServer {
  readonly log: readonly RequestLog[];
  readonly pending: number;
}

export function expectNoVerification(server: UserServer, start = 0) {
  const name = /二次验证|动态码|短信验证码/;
  expect(screen.queryAllByRole('dialog', { name })).toHaveLength(0);
  expect(screen.queryAllByRole('alertdialog', { name })).toHaveLength(0);
  expect(screen.queryAllByRole('textbox', { name })).toHaveLength(0);
  const calls = server.log.slice(start);
  expect(calls.filter((call) => call.path.startsWith('/admin/v1/auth/step-up'))).toEqual([]);
  for (const call of calls) expect(call.headers.has('X-Step-Up-Token')).toBe(false);
}

// start 排除同一用例里先前已完成的写入（例如先解冻再冻结）。
export async function submitDirect(
  server: UserServer,
  start: number,
  submit: HTMLElement,
  method: 'POST' | 'PUT',
  path: string,
  options: { twice?: boolean; held?: boolean } = {},
) {
  const writes = () => server.log.slice(start).filter((call) => call.method !== 'GET');
  expect(writes()).toHaveLength(0);
  expectNoVerification(server, start);
  await act(async () => {
    fireEvent.click(submit);
    if (options.twice) fireEvent.click(submit);
  });
  expectNoVerification(server, start);
  await waitFor(() => expect(writes()).toHaveLength(1), SHORT);
  if (!options.held) await waitFor(() => expect(server.pending).toBe(0), SHORT);
  expectNoVerification(server, start);
  const sent = writes();
  expect(sent).toHaveLength(1);
  const write = sent[0]!;
  expect(write.method).toBe(method);
  expect(write.path).toBe(path);
  expect(write.query).toEqual({});
  expect(write.headers.has('Idempotency-Key'), 'no Idempotency-Key').toBe(false);
  return write;
}

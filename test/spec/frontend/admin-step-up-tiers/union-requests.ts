import { expect } from 'vitest';
import { TRACE } from '../admin-auth/fixtures.ts';
import type { Server as PidServer } from '../admin-union-pids/fixtures.ts';
import { VERIFY, type RequestLog, type Server } from '../admin-unions/fixtures.ts';

export type UnionServer = Server | PidServer;
export interface SudoServer {
  log: RequestLog[];
  once(method: string, path: string, reply: () => Promise<Response>): void;
}

export interface SudoOptions {
  submitted?: number;
  verified?: number;
  token?: string;
}

export const SHORT = { timeout: 1800 };

export function sudoRequired() {
  return Response.json(
    { code: 10003, msg: '', data: { tier: 'sudo' }, trace_id: TRACE },
    { status: 403 },
  );
}

export function assertToken(request: RequestLog, token: string | null) {
  expect(request.headers.get('Authorization')).toBe('Bearer example-admin-token');
  expect(request.headers.has('Idempotency-Key')).toBe(false);
  expect(request.headers.get('X-Step-Up-Token')).toBe(token);
}

// 暂不返回 10003，让浏览器和 jsdom 都能检查首次请求与弹窗的先后顺序。
export function holdSudo(
  server: SudoServer,
  method: string,
  path: string,
  { submitted = 0, verified = 0, token = `test-totp-${verified + 1}` }: SudoOptions = {},
) {
  const log: RequestLog[] = server.log;
  const writes = () => log.filter((r) => r.method !== 'GET' && !r.path.startsWith(VERIFY));
  const checks = () => log.filter((r) => r.path.startsWith(VERIFY));
  expect(writes()).toHaveLength(submitted);
  expect(checks()).toHaveLength(verified);
  const gate = Promise.withResolvers<void>();
  server.once(method, path, () => gate.promise.then(sudoRequired));
  const release = gate.resolve;

  function first() {
    expect(writes()).toHaveLength(submitted + 1);
    expect(checks()).toHaveLength(verified);
    const request = writes()[submitted]!;
    expect(request).toMatchObject({ method, path });
    assertToken(request, null);
    return request;
  }

  function replayed() {
    expect(writes()).toHaveLength(submitted + 2);
    expect(checks()).toHaveLength(verified + 1);
    const check = checks()[verified]!;
    expect(check).toMatchObject({
      method: 'POST',
      path: VERIFY,
      body: { tier: 'totp', code: '123456' },
    });
    const original = writes()[submitted]!;
    const replay = writes()[submitted + 1]!;
    expect(log.indexOf(check)).toBeGreaterThan(log.indexOf(original));
    expect(log.indexOf(replay)).toBeGreaterThan(log.indexOf(check));
    expect(replay).toMatchObject({ method, path });
    expect(replay.query).toStrictEqual(original.query);
    expect(replay.body).toStrictEqual(original.body);
    assertToken(original, null);
    assertToken(replay, token);
    return replay;
  }
  return { release, first, replayed };
}

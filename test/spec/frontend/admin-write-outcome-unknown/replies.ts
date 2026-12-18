import { act } from '@testing-library/react';
import { expect } from 'vitest';

export type Reply = () => Response | Promise<Response>;

export interface ReplyServer {
  readonly pending: number;
  once(method: string, path: string, reply: Reply): void;
}

export function refusal(status: number, code: number, data: unknown = {}): Response {
  return Response.json({ code, msg: 'fake reply', data, trace_id: 'fake-trace' }, { status });
}

export function badGateway(): Response {
  return new Response('<html>Fake gateway error</html>', { status: 502 });
}

export const unknownReplies = [
  ['网络中断', () => Promise.reject(new Error('fake network interruption'))],
  ['超时', () => Promise.reject(new DOMException('fake timeout', 'TimeoutError'))],
  ['残缺 JSON', () => new Response('{"code":', { status: 200 })],
  ['带外壳的 500', () => refusal(500, 50001)],
  ['不带外壳的 502', badGateway],
] as const;

/** The write has reached the fake server, but its answer is withheld until release. */
export function holdReply(server: ReplyServer, path: string, reply: Reply): () => void {
  const gate = Promise.withResolvers<void>();
  server.once('POST', path, async () => {
    await gate.promise;
    return reply();
  });
  return gate.resolve;
}

/** Wrap before mounting so the data provider captures the fetch that can hold normal replies. */
export function withHeldReplies<Server extends ReplyServer & { fetch: typeof globalThis.fetch }>(
  server: Server,
) {
  let next: { path: string; gate: Promise<void> } | undefined;
  let pending = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    const gate =
      next !== undefined && init?.method?.toUpperCase() === 'POST' && next.path === path
        ? next.gate
        : undefined;
    if (gate !== undefined) next = undefined;
    pending += 1;
    try {
      // Let the fixture record and process the request once. Count it as pending until delivery.
      const reply = await server.fetch(input, init);
      if (gate !== undefined) await gate;
      return reply;
    } finally {
      pending -= 1;
    }
  };
  return {
    ...server,
    fetch,
    get pending() {
      return pending;
    },
    holdNormalReply(path: string): () => void {
      const gate = Promise.withResolvers<void>();
      next = { path, gate: gate.promise };
      return gate.resolve;
    },
  };
}

/** Let any scheduled automatic resend run before checking the request count. */
export async function observe(): Promise<void> {
  await act(async () => {
    await new Promise<void>((done) => setTimeout(done, 300));
  });
}

export function assertUnknown(text: string): void {
  expect(text).toContain('结果未知');
  expect(text).not.toMatch(/操作未完成|失败|再点|重试/);
}

/** Let the frozen server apply the write, then replace its successful reply. */
export function loseSuccessfulReply(
  server: { fetch: typeof globalThis.fetch },
  path: string,
): void {
  const fetch = server.fetch;
  server.fetch = async (input, init) => {
    const reply = await fetch(input, init);
    const requestPath = new URL(input instanceof Request ? input.url : String(input)).pathname;
    if (init?.method === 'POST' && requestPath === path && reply.ok) return badGateway();
    return reply;
  };
}

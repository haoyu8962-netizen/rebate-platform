import {
  HOLDS,
  ID,
  TRACE_ID,
  VERIFY,
  closePath,
  conflict,
  createServer,
  denied,
  failure,
  ok,
  rejected,
  type RequestLog,
} from '../admin-recon/fixtures.ts';

export const CODE = '123987';
export const WRONG_CODE = '999888';
export const REASON = '测试账单已核对，无需处理';
export const TOKEN_HEADER = 'X-Step-Up-Token';

function stepUpRequired(): Response {
  return Response.json(
    { code: 10003, msg: '需要二次验证', data: { tier: 'sudo' }, trace_id: TRACE_ID },
    { status: 403 },
  );
}

/**
 * Reuse the frozen recon server's reads, close transaction and idempotency cache. The
 * authentication gate runs before that cache, including for a replay of a hold-releasing
 * close whose answer was lost. The tests control when the session window or a grant expires.
 */
export function createStepUpServer(options: { recentVerification?: boolean } = {}) {
  const base = createServer();
  const issued: string[] = [];
  const valid = new Set<string>();
  const rawWrites: { path: string; body: BodyInit | null | undefined }[] = [];
  const effects: { id: string; released: number }[] = [];
  const gates = new Map<string, Promise<void>>();
  let recentVerification = options.recentVerification === true;
  let expireNextGrant = false;
  let loseNextReply = false;
  let nextAuthorizedError: 20902 | 10403 | undefined;
  let pending = 0;

  function verify(request: RequestLog): Response {
    if (request.headers.get('Authorization') !== 'Bearer example-admin-token') return denied();
    if (
      typeof request.body !== 'object' ||
      request.body === null ||
      !('tier' in request.body) ||
      request.body.tier !== 'totp' ||
      !('code' in request.body)
    ) {
      return rejected(['tier', 'code']);
    }
    if (request.body.code !== CODE) return failure(20002, undefined, '验证码错误');
    const token = `test-recon-step-up-${issued.length + 1}`;
    issued.push(token);
    valid.add(token);
    return ok({ step_up_token: token, tier: 'totp', expire_at: '2026-10-30T10:05:00+08:00' });
  }

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    const post = init?.method?.toUpperCase() === 'POST';
    const id = post ? Object.values(ID).find((value) => path === closePath(value)) : undefined;
    const grant = new Headers(init?.headers).get(TOKEN_HEADER);
    const gate = post ? gates.get(path) : undefined;
    if (gate !== undefined) gates.delete(path);
    let usedGrant: string | undefined;
    if (post && path === VERIFY) base.once('POST', VERIFY, verify);
    const previous = id === undefined ? undefined : base.item(id).status;
    const holds = id === undefined ? 0 : base.holdsOf(id);
    if (id !== undefined) {
      rawWrites.push({ path, body: init?.body });
      // Keep the original sudo classification even when a lost answer has already released
      // the holds. Only the server decides whether a new verification is needed.
      if ((HOLDS[id] ?? 0) > 0 && (!recentVerification || grant !== null)) {
        if (grant === null || !valid.has(grant)) {
          base.once('POST', path, stepUpRequired);
        } else if (expireNextGrant) {
          expireNextGrant = false;
          valid.delete(grant);
          base.once('POST', path, stepUpRequired);
        } else {
          // Reserve it synchronously so concurrent writes cannot both use it.
          valid.delete(grant);
          usedGrant = grant;
          if (nextAuthorizedError === 20902) {
            base.setStatus(id, 'adjusted');
            base.once('POST', path, conflict);
          } else if (nextAuthorizedError === 10403) {
            base.once('POST', path, denied);
          }
          nextAuthorizedError = undefined;
        }
      }
    }

    pending += 1;
    try {
      const response = await base.fetch(input, init);
      if (id !== undefined && response.ok) {
        if (previous !== 'closed' && base.item(id).status === 'closed') {
          effects.push({ id, released: holds - base.holdsOf(id) });
        }
        if (loseNextReply) {
          loseNextReply = false;
          // The transaction and its cached result already exist; only the reply is lost.
          throw new Error('test close response lost');
        }
      } else if (usedGrant !== undefined) {
        valid.add(usedGrant);
      }
      // Hold the response to exercise UI requests in flight without timers or sockets.
      if (gate !== undefined) await gate;
      return response;
    } finally {
      pending -= 1;
    }
  };

  return {
    ...base,
    fetch,
    get pending() {
      return pending;
    },
    issued,
    rawWrites,
    effects,
    verifies: () => base.requests('POST', VERIFY),
    expireWindow() {
      recentVerification = false;
      valid.clear();
    },
    expireNextToken() {
      expireNextGrant = true;
    },
    loseNextCloseReply() {
      loseNextReply = true;
    },
    failNextAuthorizedClose(code: 20902 | 10403) {
      nextAuthorizedError = code;
    },
    holdReply(path: string) {
      const gate = Promise.withResolvers<void>();
      gates.set(path, gate.promise);
      return gate.resolve;
    },
  };
}

export type StepUpServer = ReturnType<typeof createStepUpServer>;

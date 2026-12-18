import {
  OTP,
  SMS_CODES,
  VERIFY,
  failure,
  rejected,
  type RequestLog,
} from '../admin-adjustment-create/fixtures.ts';

export const TOTP = '123456';
export const WRONG_TOTP = '111111';
export const PHONE_NOTICE = '这项操作需要短信验证，请先登记验证手机号';

export interface PageRequest extends RequestLog {
  readonly raw: string;
}

/** Adapt the frozen SMS-only fixture at its fetch boundary. Only log actual page requests. */
export function withTotp<S extends { fetch: typeof globalThis.fetch; pending: number }>(
  inner: S,
  pendingReadPath?: string,
) {
  const log: PageRequest[] = [];
  const tokens: string[] = [];
  let pending = 0;
  let refuse = false;
  let lose = false;
  let pendingRead: Response | undefined;
  let replayPendingRead = false;

  const missing = () => failure(10003, { reason: 'verify_phone_missing' }, PHONE_NOTICE);
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const raw = typeof init?.body === 'string' ? init.body : '';
    const request: PageRequest = {
      method: (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase(),
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: new Headers(init?.headers),
      body: raw === '' ? undefined : (JSON.parse(raw) as unknown),
      raw,
    };
    log.push(request);
    pending += 1;
    try {
      if (request.method === 'POST' && request.path === SMS_CODES) return missing();
      if (request.method === 'POST' && request.path === VERIFY) {
        const body = request.body as { tier?: string; code?: string } | undefined;
        if (body?.tier === 'sms') return missing();
        if (body?.tier !== 'totp') return rejected(['tier']);
        if (body.code !== TOTP) return failure(20002, undefined, '验证码错误');
        const response = await inner.fetch(input, {
          ...init,
          body: JSON.stringify({ tier: 'sms', code: OTP }),
        });
        const envelope = (await response.json()) as {
          code: number;
          data: { tier: string; step_up_token: string };
        };
        if (envelope.code === 0) {
          tokens.push(envelope.data.step_up_token);
          envelope.data.tier = 'totp';
        }
        return Response.json(envelope, { status: response.status });
      }

      const candidateRead =
        request.method === 'GET' &&
        request.path === pendingReadPath &&
        request.query['page_size'] !== '1';
      // A read immediately after a lost approval response may still show PENDING. Give that
      // read the previous snapshot once, while the write fixture retains its committed result.
      if (candidateRead && replayPendingRead && pendingRead !== undefined) {
        replayPendingRead = false;
        return pendingRead.clone();
      }
      if (request.method === 'POST' && refuse) {
        refuse = false;
        return failure(10003, { tier: 'strict' }, '需要二次验证');
      }
      const response = await inner.fetch(input, init);
      if (candidateRead) pendingRead = response.clone();
      if (request.method === 'POST' && lose) {
        lose = false;
        const envelope = (await response.clone().json()) as { code: number };
        if (envelope.code === 0) {
          replayPendingRead = true;
          throw new TypeError('Failed to fetch');
        }
      }
      return response;
    } finally {
      pending -= 1;
    }
  };

  const server = {
    ...inner,
    log,
    fetch,
    get pending() {
      return pending;
    },
  };
  return {
    server,
    tokens,
    sends: () => log.filter((r) => r.method === 'POST' && r.path === SMS_CODES),
    verifications: () => log.filter((r) => r.method === 'POST' && r.path === VERIFY),
    writes: () =>
      log.filter((r) => r.method === 'POST' && r.path !== SMS_CODES && r.path !== VERIFY),
    refuseNextWrite() {
      refuse = true;
    },
    loseNextWrite() {
      lose = true;
    },
  };
}

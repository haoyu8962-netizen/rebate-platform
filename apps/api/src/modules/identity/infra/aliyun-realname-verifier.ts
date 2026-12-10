// Aliyun two-element real-name verification (规划/08 BR-ID-25 细则「供应商」, D10-2636 ①; task B1-13o)
// behind the RealnameVerifierPort: action Id2MetaVerify, API version 2019-03-07 of the cloudauth
// OpenAPI. https://api.alibabacloud.com/document/Cloudauth/2019-03-07/Id2MetaVerify
//
// createAliyunRealnameVerifier(deps).verify(input):
//   - One POST to https://cloudauth.aliyuncs.com/ with an x-www-form-urlencoded body ParamType=normal,
//     IdentifyNum, UserName; the URL carries no query string (the name and the ID number never go
//     into a URL). Headers come from platform's createAliyunAcs3Signer over the exact body sent
//     (Clock and nonce injected), x-acs-action Id2MetaVerify, x-acs-version 2019-03-07.
//   - The request sets redirect: 'error', so the body only ever goes to that fixed endpoint; a
//     redirect (the transport's rejection, a 3xx, or a response that reports it was redirected) is
//     unavailable.
//   - One deadline (`timeoutMs`, default 5000 ms) covers signing, the request and reading the body;
//     reaching it aborts the request and answers timeout.
//   - The HTTP status is classified as soon as the response headers arrive: not 2xx → unavailable at
//     once, the body is cancelled and the request aborted (never waited for). Only a 2xx body is
//     read, within what is left of the deadline.
//   - HTTP 2xx, a JSON body whose Code is the string "200" and ResultObject.BizCode "1" → match,
//     "2" → mismatch, both with provider 'aliyun-id2meta'. Anything else (a body that is not JSON,
//     another or a missing Code / BizCode, a rejected transport or body) → unavailable.
//   - One log line per call with flat fields only: outcome, the stage that decided it, HTTP status,
//     Code and BizCode when they are short digit strings, elapsed milliseconds. Never the name, the
//     ID number, a credential, the response body or an error.
//
// createConfiguredAliyunRealnameVerifier: this adapter in staging / prod when loadConfig kept the
// AccessKey pair (aliyunRealname), else null. createConfiguredRealnameVerifier: that adapter, else
// createRealnameVerifier of the environment (the fake in local / test, null in staging / prod).
import { randomUUID } from 'node:crypto';
import type { AliyunCredentials, AppConfig, Clock, RootLogger } from '../../platform/index.ts';
import { createAliyunAcs3Signer } from '../../platform/index.ts';
import type {
  RealnameVerificationInput,
  RealnameVerificationResult,
  RealnameVerifierPort,
} from '../ports/realname-verifier.ts';
import { createRealnameVerifier } from './fake-realname-verifier.ts';

export interface AliyunRealnameFetchInit {
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly signal: AbortSignal;
  /** Never follow a redirect: the form carries the name and the ID number. */
  readonly redirect: 'error';
}

export interface AliyunRealnameResponse {
  readonly status: number;
  /** True when the transport followed a redirect (WHATWG Response.redirected). */
  readonly redirected?: boolean;
  /** The body stream, cancelled unread when the status already decides the call. */
  readonly body?: { cancel(): Promise<void> } | null;
  text(): Promise<string>;
}

export type AliyunRealnameFetch = (
  url: string,
  init: AliyunRealnameFetchInit,
) => Promise<AliyunRealnameResponse>;

export interface AliyunRealnameVerifierDeps {
  readonly credentials: AliyunCredentials;
  readonly fetch: AliyunRealnameFetch;
  readonly clock: Clock;
  readonly nonce: () => string;
  readonly logger: RootLogger;
  readonly timeoutMs?: number;
}

/** realname.provider of the rows the Aliyun adapter verifies. */
export const ALIYUN_REALNAME_PROVIDER = 'aliyun-id2meta';
/** The adapter's own deadline (signing, request and body), in milliseconds. */
export const ALIYUN_REALNAME_DEFAULT_TIMEOUT_MS = 5000;
/** The fixed message of the adapter's one log line per call. */
export const ALIYUN_REALNAME_LOG_EVENT = 'identity_realname_aliyun_call';

const ENDPOINT = 'https://cloudauth.aliyuncs.com/';
const ACTION = 'Id2MetaVerify';
const VERSION = '2019-03-07';
const CONTENT_TYPE = 'application/x-www-form-urlencoded';
const SUCCESS_CODE = '200';
const BIZ_MATCH = '1';
const BIZ_MISMATCH = '2';
/** Only short digit strings of Code / BizCode reach the log (a vendor could echo anything). */
const LOGGABLE_CODE = /^[0-9]{1,4}$/u;

type Stage =
  'sign' | 'transport' | 'redirect' | 'http' | 'body' | 'code' | 'biz_code' | 'answer' | 'deadline';

interface Exchange {
  readonly outcome: 'match' | 'mismatch' | 'unavailable';
  readonly stage: Stage;
  readonly status?: number;
  readonly code?: string;
  readonly bizCode?: string;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function field(value: unknown, name: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return (value as Record<string, unknown>)[name];
}

function loggable(value: string | undefined): string | null {
  return value !== undefined && LOGGABLE_CODE.test(value) ? value : null;
}

function ids(code: string | undefined): { readonly code?: string } {
  return code === undefined ? {} : { code };
}

function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

/** Best-effort: stop reading a body nobody will look at (the request is aborted as well). */
function discard(response: AliyunRealnameResponse): void {
  try {
    response.body?.cancel().catch(() => undefined);
  } catch {
    // A body that cannot be cancelled is left to the abort.
  }
}

/** Maps one 2xx body; only Code "200" with BizCode "1" / "2" is a definite vendor answer. */
function classify(status: number, text: string): Exchange {
  const reply = parseJson(text);
  if (reply === undefined) return { outcome: 'unavailable', stage: 'body', status };
  const rawCode = field(reply, 'Code');
  const code = typeof rawCode === 'string' ? rawCode : undefined;
  if (code !== SUCCESS_CODE) return { outcome: 'unavailable', stage: 'code', status, ...ids(code) };
  const rawBiz = field(field(reply, 'ResultObject'), 'BizCode');
  const bizCode = typeof rawBiz === 'string' ? rawBiz : undefined;
  const known = { status, code, ...(bizCode === undefined ? {} : { bizCode }) };
  if (bizCode === BIZ_MATCH) return { outcome: 'match', stage: 'answer', ...known };
  if (bizCode === BIZ_MISMATCH) return { outcome: 'mismatch', stage: 'answer', ...known };
  return { outcome: 'unavailable', stage: 'biz_code', ...known };
}

export function createAliyunRealnameVerifier(
  deps: AliyunRealnameVerifierDeps,
): RealnameVerifierPort {
  const sign = createAliyunAcs3Signer({ clock: deps.clock, nonce: deps.nonce });
  const timeoutMs = deps.timeoutMs ?? ALIYUN_REALNAME_DEFAULT_TIMEOUT_MS;

  /** Never rejects: every failure becomes unavailable with the stage it happened at. */
  async function exchange(
    input: RealnameVerificationInput,
    controller: AbortController,
  ): Promise<Exchange> {
    const signal = controller.signal;
    const body = new URLSearchParams([
      ['ParamType', 'normal'],
      ['IdentifyNum', input.id_no],
      ['UserName', input.name],
    ]).toString();
    let headers: Readonly<Record<string, string>>;
    try {
      const signed = await sign(
        {
          endpoint: ENDPOINT,
          method: 'POST',
          headers: { 'content-type': CONTENT_TYPE },
          body,
          action: ACTION,
          version: VERSION,
        },
        deps.credentials,
        signal,
      );
      headers = { 'content-type': CONTENT_TYPE, ...signed };
    } catch {
      return { outcome: 'unavailable', stage: 'sign' };
    }
    let response: AliyunRealnameResponse;
    try {
      response = await deps.fetch(ENDPOINT, {
        method: 'POST',
        headers,
        body,
        signal,
        redirect: 'error',
      });
    } catch {
      // The transport error is dropped on purpose: it may echo the request.
      return { outcome: 'unavailable', stage: 'transport' };
    }
    const status = response.status;
    const early: Stage | null =
      response.redirected === true ? 'redirect' : isSuccess(status) ? null : 'http';
    if (early !== null) {
      discard(response);
      controller.abort();
      return { outcome: 'unavailable', stage: early, status };
    }
    let text: string;
    try {
      text = await response.text();
    } catch {
      return { outcome: 'unavailable', stage: 'body', status };
    }
    return classify(status, text);
  }

  return Object.freeze({
    verify: async (input: RealnameVerificationInput): Promise<RealnameVerificationResult> => {
      const started = deps.clock.now().getTime();
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<Exchange>((resolve) => {
        timer = setTimeout(() => {
          resolve({ outcome: 'unavailable', stage: 'deadline' });
          controller.abort();
        }, timeoutMs);
      });
      let settled: Exchange;
      try {
        settled = await Promise.race([exchange(input, controller), deadline]);
      } finally {
        clearTimeout(timer);
      }
      const timedOut = settled.stage === 'deadline';
      const outcome = timedOut ? 'timeout' : settled.outcome;
      const fields = {
        outcome,
        stage: settled.stage,
        http_status: settled.status ?? null,
        code: loggable(settled.code),
        biz_code: loggable(settled.bizCode),
        elapsed_ms: deps.clock.now().getTime() - started,
      };
      if (outcome === 'match' || outcome === 'mismatch') {
        deps.logger.info(fields, ALIYUN_REALNAME_LOG_EVENT);
        return { outcome, provider: ALIYUN_REALNAME_PROVIDER };
      }
      deps.logger.warn(fields, ALIYUN_REALNAME_LOG_EVENT);
      return { outcome };
    },
  });
}

export interface ConfiguredRealnameVerifierDeps {
  readonly clock: Clock;
  readonly logger: RootLogger;
  /** The transport; the global fetch (looked up on every call) when absent. */
  readonly fetch?: AliyunRealnameFetch;
  /** The signature nonce; a random UUID per request when absent. */
  readonly nonce?: () => string;
}

/**
 * The Aliyun adapter when the entry runs in staging / prod and loadConfig kept the AccessKey pair;
 * else null.
 */
export function createConfiguredAliyunRealnameVerifier(
  config: Pick<AppConfig, 'appEnv' | 'aliyunRealname'>,
  deps: ConfiguredRealnameVerifierDeps,
): RealnameVerifierPort | null {
  const live = config.appEnv === 'staging' || config.appEnv === 'prod';
  const credentials = config.aliyunRealname?.credentials;
  if (!live || credentials === undefined) return null;
  return createAliyunRealnameVerifier({
    credentials,
    fetch: deps.fetch ?? ((url, init) => globalThis.fetch(url, init)),
    clock: deps.clock,
    nonce: deps.nonce ?? randomUUID,
    logger: deps.logger,
  });
}

/**
 * The two-element vendor of an entry: the Aliyun adapter when configured (above), else
 * createRealnameVerifier (local / test fake; staging / prod null → 50301).
 */
export function createConfiguredRealnameVerifier(
  config: Pick<AppConfig, 'appEnv' | 'aliyunRealname'>,
  deps: ConfiguredRealnameVerifierDeps,
): RealnameVerifierPort | null {
  return (
    createConfiguredAliyunRealnameVerifier(config, deps) ?? createRealnameVerifier(config.appEnv)
  );
}

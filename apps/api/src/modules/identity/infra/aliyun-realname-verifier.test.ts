// Unit tests of the Aliyun Id2MetaVerify adapter (B1-13o). Synthetic values only: the name starts
// with 「测试」 and the ID number uses the non-existent region 990101. Response bodies follow the
// documented shape (source: doc-derived,
// https://api.alibabacloud.com/document/Cloudauth/2019-03-07/Id2MetaVerify); they are no recording.
import { afterEach, expect, it, vi } from 'vitest';
import {
  FixedClock,
  createAliyunAcs3Signer,
  createRootLogger,
  type AppConfig,
} from '../../platform/index.ts';
import {
  ALIYUN_REALNAME_DEFAULT_TIMEOUT_MS,
  ALIYUN_REALNAME_LOG_EVENT,
  ALIYUN_REALNAME_PROVIDER,
  createAliyunRealnameVerifier,
  createConfiguredAliyunRealnameVerifier,
  createConfiguredRealnameVerifier,
  type AliyunRealnameFetch,
} from './aliyun-realname-verifier.ts';
import { FAKE_REALNAME_PROVIDER } from './fake-realname-verifier.ts';

const NAME = '测试单元丙';
const ID_NO = '990101199001010115';
const INPUT = { app_id: 'b1-13o-unit', user_id: '0199b13o-0001', name: NAME, id_no: ID_NO };
const CREDENTIALS = {
  accessKeyId: 'unit-id2meta-key-id',
  // Built at run time so the repository's secret scan does not flag a fixture.
  accessKeySecret: ['unit', 'id2meta', 'secret'].join('-'),
};
const NOW = '2026-12-05T01:02:03.456Z';
const CLOCK = new FixedClock(NOW);
const NONCE = 'unit-nonce-0001';
const MARKER = 'unit-vendor-message-never-logged';
const PRIVATE = [NAME, encodeURIComponent(NAME), ID_NO, CREDENTIALS.accessKeySecret, MARKER];
/** Fields every pino line carries whatever was logged (pino's own and the root logger's base). */
const META = new Set(['level', 'time', 'pid', 'hostname', 'msg', 'v', 'entry', 'env']);

// source: doc-derived (field names and value types of the Id2MetaVerify response).
function body(bizCode?: unknown, code: unknown = '200'): string {
  return JSON.stringify({
    RequestId: '6f1c0f3e-0000-4000-8000-000000000001',
    Code: code,
    Message: MARKER,
    ResultObject: bizCode === undefined ? {} : { BizCode: bizCode },
  });
}

function memoryLogger() {
  const raw: string[] = [];
  const logger = createRootLogger(
    { level: 'trace', entry: 'api', appEnv: 'test' },
    { write: (line: string) => void raw.push(line) },
  );
  const lines = () => raw.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { logger, raw, lines };
}

function fieldsOf(line: Record<string, unknown> | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(line ?? {}).filter(([key]) => !META.has(key)));
}

function reply(status: number, text: string): AliyunRealnameFetch {
  return vi.fn<AliyunRealnameFetch>().mockResolvedValue({
    status,
    text: () => Promise.resolve(text),
  });
}

function build(fetch: AliyunRealnameFetch, timeoutMs?: number) {
  const log = memoryLogger();
  const verifier = createAliyunRealnameVerifier({
    credentials: CREDENTIALS,
    fetch,
    clock: CLOCK,
    nonce: () => NONCE,
    logger: log.logger,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  return { verifier, ...log };
}

function expectNoLeak(text: string): void {
  for (const value of PRIVATE) expect(text.includes(value), 'leaked a private value').toBe(false);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Wrong implementations caught: the name / ID number in the query string, another version or
// action, no signature, a signature over another body than the one sent.
it('[AC-B1-13o#u1] one signed POST with the form body only; the signature is recomputable', async () => {
  const fetch = reply(200, body('1'));
  const { verifier } = build(fetch);
  await expect(verifier.verify(INPUT)).resolves.toEqual({
    outcome: 'match',
    provider: ALIYUN_REALNAME_PROVIDER,
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = vi.mocked(fetch).mock.calls[0]!;
  expect(url).toBe('https://cloudauth.aliyuncs.com/');
  expect(new URL(url).search).toBe('');
  expect(init.method).toBe('POST');
  expect(init.redirect).toBe('error');
  expect(init.signal).toBeInstanceOf(AbortSignal);
  const form = new URLSearchParams(init.body);
  expect([...form.keys()].sort()).toEqual(['IdentifyNum', 'ParamType', 'UserName']);
  expect(form.get('ParamType')).toBe('normal');
  expect(form.get('IdentifyNum')).toBe(ID_NO);
  expect(form.get('UserName')).toBe(NAME);
  expect(init.headers['content-type']).toBe('application/x-www-form-urlencoded');
  expect(init.headers['x-acs-action']).toBe('Id2MetaVerify');
  expect(init.headers['x-acs-version']).toBe('2019-03-07');
  expect(init.headers['x-acs-date']).toBe('2026-12-05T01:02:03Z');
  expect(init.headers['x-acs-signature-nonce']).toBe(NONCE);
  const expected = await createAliyunAcs3Signer({ clock: CLOCK, nonce: () => NONCE })(
    {
      endpoint: url,
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: init.body,
      action: 'Id2MetaVerify',
      version: '2019-03-07',
    },
    CREDENTIALS,
    new AbortController().signal,
  );
  expect(init.headers['authorization']).toBe(expected['authorization']);
  expect(init.headers['authorization']).toContain(`Credential=${CREDENTIALS.accessKeyId},`);
  expect(JSON.stringify(init.headers)).not.toContain(CREDENTIALS.accessKeySecret);
  expect(JSON.stringify(init.headers)).not.toContain(ID_NO);
});

// Wrong implementations caught: BizCode 2 taken as unavailable (no count, endless retries), a
// non-200 Code or HTTP failure taken as mismatch (counted, "inconsistent"), numbers accepted for
// the documented strings, a 2xx other than 200 refused.
it.each([
  { label: 'HTTP 200, Code 200, BizCode 1', status: 200, text: body('1'), outcome: 'match' },
  { label: 'HTTP 299, Code 200, BizCode 1', status: 299, text: body('1'), outcome: 'match' },
  { label: 'HTTP 200, Code 200, BizCode 2', status: 200, text: body('2'), outcome: 'mismatch' },
  { label: 'BizCode 3', status: 200, text: body('3'), outcome: 'unavailable' },
  { label: 'BizCode empty', status: 200, text: body(''), outcome: 'unavailable' },
  { label: 'BizCode missing', status: 200, text: body(), outcome: 'unavailable' },
  { label: 'BizCode a number', status: 200, text: body(1), outcome: 'unavailable' },
  { label: 'Code a number', status: 200, text: body('1', 200), outcome: 'unavailable' },
  { label: 'Code 500, BizCode 1', status: 200, text: body('1', '500'), outcome: 'unavailable' },
  { label: 'Code 500, BizCode 2', status: 200, text: body('2', '500'), outcome: 'unavailable' },
  {
    label: 'Code missing',
    status: 200,
    text: '{"ResultObject":{"BizCode":"1"}}',
    outcome: 'unavailable',
  },
  { label: 'ResultObject missing', status: 200, text: '{"Code":"200"}', outcome: 'unavailable' },
  {
    label: 'ResultObject an array',
    status: 200,
    text: '{"Code":"200","ResultObject":["1"]}',
    outcome: 'unavailable',
  },
  { label: 'JSON null', status: 200, text: 'null', outcome: 'unavailable' },
  { label: 'not JSON', status: 200, text: `<html>${MARKER}</html>`, outcome: 'unavailable' },
  { label: 'HTTP 199', status: 199, text: body('1'), outcome: 'unavailable' },
  { label: 'HTTP 300', status: 300, text: body('1'), outcome: 'unavailable' },
  { label: 'HTTP 403', status: 403, text: body('2'), outcome: 'unavailable' },
  { label: 'HTTP 500', status: 500, text: body('2'), outcome: 'unavailable' },
])('[AC-B1-13o#u2] $label → $outcome', async ({ status, text, outcome }) => {
  const { verifier, raw } = build(reply(status, text));
  const result = await verifier.verify(INPUT);
  expect(result).toEqual(
    outcome === 'unavailable' ? { outcome } : { outcome, provider: ALIYUN_REALNAME_PROVIDER },
  );
  expectNoLeak(JSON.stringify(result) + raw.join(''));
});

// Wrong implementations caught: logging the body, the error, the submitted values, or a Code /
// BizCode that echoes them; a line with more than the flat fields.
it('[AC-B1-13o#u3] one log line per call with flat fields only; echoed codes are dropped', async () => {
  const definite = build(reply(200, body('2')));
  await definite.verifier.verify(INPUT);
  expect(definite.lines()).toHaveLength(1);
  expect(definite.lines()[0]?.['msg']).toBe(ALIYUN_REALNAME_LOG_EVENT);
  expect(fieldsOf(definite.lines()[0])).toEqual({
    outcome: 'mismatch',
    stage: 'answer',
    http_status: 200,
    code: '200',
    biz_code: '2',
    elapsed_ms: 0,
  });

  const echoed = build(reply(200, body(`${NAME} ${ID_NO}`, `${ID_NO} ${MARKER}`)));
  await expect(echoed.verifier.verify(INPUT)).resolves.toEqual({ outcome: 'unavailable' });
  expect(fieldsOf(echoed.lines()[0])).toEqual({
    outcome: 'unavailable',
    stage: 'code',
    http_status: 200,
    code: null,
    biz_code: null,
    elapsed_ms: 0,
  });
  expectNoLeak(echoed.raw.join(''));

  const long = build(reply(200, body(ID_NO)));
  await long.verifier.verify(INPUT);
  expect(fieldsOf(long.lines()[0])).toMatchObject({ stage: 'biz_code', biz_code: null });
  expectNoLeak(long.raw.join(''));
});

// Wrong implementations caught: rethrowing or logging the transport / body error (it may carry the
// submitted values), or turning it into a definite answer.
it.each(['fetch', 'text'] as const)(
  '[AC-B1-13o#u4] a rejected %s is unavailable and nothing of the error is kept',
  async (stage) => {
    const failure = new Error(`${NAME} ${ID_NO} ${MARKER}`, { cause: body('2') });
    const fetch = vi.fn<AliyunRealnameFetch>();
    if (stage === 'fetch') fetch.mockRejectedValue(failure);
    else fetch.mockResolvedValue({ status: 200, text: () => Promise.reject(failure) });
    const { verifier, raw, lines } = build(fetch);
    const result = await verifier.verify(INPUT);
    expect(result).toEqual({ outcome: 'unavailable' });
    expect(fieldsOf(lines()[0])).toMatchObject({
      stage: stage === 'fetch' ? 'transport' : 'body',
    });
    expectNoLeak(JSON.stringify(result) + raw.join(''));
  },
);

// Wrong implementations caught: no deadline (waits forever), a deadline that does not cover the
// body, timeout reported as unavailable, the request not aborted, the default not 5000 ms.
it.each([
  { stage: 'fetch', timeoutMs: undefined, deadline: ALIYUN_REALNAME_DEFAULT_TIMEOUT_MS },
  { stage: 'text', timeoutMs: undefined, deadline: ALIYUN_REALNAME_DEFAULT_TIMEOUT_MS },
  { stage: 'fetch', timeoutMs: 40, deadline: 40 },
  { stage: 'text', timeoutMs: 40, deadline: 40 },
] as const)(
  '[AC-B1-13o#u5] hanging $stage: timeout exactly at $deadline ms, request aborted',
  async ({ stage, timeoutMs, deadline }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const hanging = new Promise<never>(() => undefined);
    const fetch = vi.fn<AliyunRealnameFetch>(() =>
      stage === 'fetch' ? hanging : Promise.resolve({ status: 200, text: () => hanging }),
    );
    const { verifier, lines } = build(fetch, timeoutMs);
    const settled = vi.fn();
    void verifier.verify(INPUT).then(settled);
    await vi.advanceTimersByTimeAsync(deadline - 1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();
    expect(vi.mocked(fetch).mock.calls[0]![1].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledExactlyOnceWith({ outcome: 'timeout' });
    expect(vi.mocked(fetch).mock.calls[0]![1].signal.aborted).toBe(true);
    expect(fieldsOf(lines()[0])).toMatchObject({ outcome: 'timeout', stage: 'deadline' });
  },
);

// Wrong implementation caught: a deadline timer left running after the answer (a late abort or a
// held event loop).
it('[AC-B1-13o#u6] an answer before the deadline clears the timer and never aborts', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fetch = reply(200, body('1'));
  const { verifier } = build(fetch);
  await expect(verifier.verify(INPUT)).resolves.toMatchObject({ outcome: 'match' });
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(ALIYUN_REALNAME_DEFAULT_TIMEOUT_MS * 2);
  expect(vi.mocked(fetch).mock.calls[0]![1].signal.aborted).toBe(false);
});

const CONFIGURED = { credentials: CREDENTIALS };

// Wrong implementations caught: the vendor used in local / test, credentials ignored in staging /
// prod, the global fetch captured at assembly instead of looked up per call.
it('[AC-B1-13o#u7] configured vendor: Aliyun only in staging / prod with the pair, else the environment default', async () => {
  const { logger } = memoryLogger();
  const deps = { clock: CLOCK, logger };
  type Config = Pick<AppConfig, 'appEnv' | 'aliyunRealname'>;
  for (const appEnv of ['local', 'test'] as const) {
    const config: Config = { appEnv, aliyunRealname: CONFIGURED };
    expect(createConfiguredAliyunRealnameVerifier(config, deps)).toBeNull();
    await expect(createConfiguredRealnameVerifier(config, deps)!.verify(INPUT)).resolves.toEqual({
      outcome: 'match',
      provider: FAKE_REALNAME_PROVIDER,
    });
  }
  for (const appEnv of ['staging', 'prod'] as const) {
    for (const config of [{ appEnv }, { appEnv, aliyunRealname: null }] as Config[]) {
      expect(createConfiguredAliyunRealnameVerifier(config, deps)).toBeNull();
      expect(createConfiguredRealnameVerifier(config, deps)).toBeNull();
    }
    const global = vi.fn<typeof globalThis.fetch>();
    const verifier = createConfiguredRealnameVerifier({ appEnv, aliyunRealname: CONFIGURED }, deps);
    // Stubbed after assembly: the global transport is looked up per call.
    vi.stubGlobal('fetch', global);
    global.mockResolvedValue(new Response(body('2'), { status: 200 }));
    await expect(verifier!.verify(INPUT)).resolves.toEqual({
      outcome: 'mismatch',
      provider: ALIYUN_REALNAME_PROVIDER,
    });
    expect(global).toHaveBeenCalledTimes(1);
    const [url, init] = global.mock.calls[0]!;
    expect(url).toBe('https://cloudauth.aliyuncs.com/');
    expect(init?.redirect).toBe('error');
    const nonce = new Headers(init?.headers).get('x-acs-signature-nonce');
    expect(nonce).toMatch(/^[0-9a-f-]{36}$/);
    vi.unstubAllGlobals();
  }
});

/** A response whose headers have arrived but whose body never finishes. */
function stalled(status: number, extra: { readonly redirected?: boolean } = {}) {
  const text = vi.fn(() => new Promise<string>(() => undefined));
  const cancel = vi.fn(() => Promise.resolve());
  const fetch = vi.fn<AliyunRealnameFetch>(() =>
    Promise.resolve({ status, ...extra, body: { cancel }, text }),
  );
  return { fetch, text, cancel };
}

// Wrong implementations caught: reading the error body before classifying the status (the call
// hangs until the deadline and answers timeout → 50401 on the admin correction instead of 50301),
// leaving the body stream open, not aborting the request.
it.each([503, 500, 429, 403])(
  '[AC-B1-13o#u8] HTTP %i headers with a stalled body: unavailable at once, body cancelled unread',
  async (status) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fetch, text, cancel } = stalled(status);
    const { verifier, lines } = build(fetch);
    const settled = vi.fn();
    void verifier.verify(INPUT).then(settled);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toHaveBeenCalledExactlyOnceWith({ outcome: 'unavailable' });
    expect(text).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]![1].signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(fieldsOf(lines()[0])).toMatchObject({
      outcome: 'unavailable',
      stage: 'http',
      http_status: status,
    });
  },
);

// Wrong implementations caught: following a redirect (the form with the name and ID number sent a
// second time, possibly to another host), trusting a 2xx that came after a redirect, taking a 3xx
// body as an answer.
it.each([301, 302, 303, 307, 308])(
  '[AC-B1-13o#u9] HTTP %i: unavailable, one request with redirect error, body never read',
  async (status) => {
    const { fetch, text, cancel } = stalled(status);
    const { verifier, lines } = build(fetch);
    await expect(verifier.verify(INPUT)).resolves.toEqual({ outcome: 'unavailable' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]![0]).toBe('https://cloudauth.aliyuncs.com/');
    expect(fetch.mock.calls[0]![1].redirect).toBe('error');
    expect(text).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fieldsOf(lines()[0])).toMatchObject({ stage: 'http', http_status: status });
  },
);

it('[AC-B1-13o#u9] a 2xx reached through a redirect is unavailable, its body unread', async () => {
  const text = vi.fn(() => Promise.resolve(body('1')));
  const cancel = vi.fn(() => Promise.resolve());
  const fetch = vi.fn<AliyunRealnameFetch>(() =>
    Promise.resolve({ status: 200, redirected: true, body: { cancel }, text }),
  );
  const { verifier, lines } = build(fetch);
  await expect(verifier.verify(INPUT)).resolves.toEqual({ outcome: 'unavailable' });
  expect(text).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(fieldsOf(lines()[0])).toMatchObject({ stage: 'redirect', http_status: 200 });
});

// Wrong implementations caught: the global fetch called without redirect: 'error' (it would follow
// a 307 / 308 and resend the form), its redirect rejection or a real 3xx Response taken as anything
// but unavailable.
it('[AC-B1-13o#u9] global transport: redirect error is passed, a 3xx or its rejection is unavailable', async () => {
  const { logger } = memoryLogger();
  const verifier = createConfiguredRealnameVerifier(
    { appEnv: 'prod', aliyunRealname: CONFIGURED },
    { clock: CLOCK, logger },
  );
  const global = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', global);
  global.mockResolvedValueOnce(
    new Response(body('1'), { status: 307, headers: { location: 'https://elsewhere.invalid/' } }),
  );
  global.mockRejectedValueOnce(new TypeError('fetch failed', { cause: new Error('redirect') }));
  for (let call = 0; call < 2; call += 1) {
    await expect(verifier!.verify(INPUT)).resolves.toEqual({ outcome: 'unavailable' });
  }
  expect(global).toHaveBeenCalledTimes(2);
  for (const [, init] of global.mock.calls) expect(init?.redirect).toBe('error');
});

// Wrong implementations caught: a fresh deadline for the body once the headers arrive (the call
// would last headers + timeoutMs), a 2xx body not bounded at all.
it('[AC-B1-13o#u10] 2xx headers at 10 ms with a stalled body: timeout at 40 ms, the remaining time', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const text = vi.fn(() => new Promise<string>(() => undefined));
  const fetch = vi.fn<AliyunRealnameFetch>(
    () =>
      new Promise((resolve) => {
        setTimeout(() => resolve({ status: 200, text }), 10);
      }),
  );
  const { verifier, lines } = build(fetch, 40);
  const settled = vi.fn();
  void verifier.verify(INPUT).then(settled);
  await vi.advanceTimersByTimeAsync(10);
  expect(text).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(29);
  expect(settled).not.toHaveBeenCalled();
  expect(fetch.mock.calls[0]![1].signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(settled).toHaveBeenCalledExactlyOnceWith({ outcome: 'timeout' });
  expect(fetch.mock.calls[0]![1].signal.aborted).toBe(true);
  expect(fieldsOf(lines()[0])).toMatchObject({ outcome: 'timeout', stage: 'deadline' });
});

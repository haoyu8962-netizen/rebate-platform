import { inspect } from 'node:util';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createAliyunRealnameVerifier,
  type AliyunRealnameFetch,
} from '../../../../apps/api/src/modules/identity/infra/aliyun-realname-verifier.ts';
import { createAliyunAcs3Signer } from '../../../../apps/api/src/modules/platform/aliyun/acs3.ts';
import { FixedClock } from '../../../../apps/api/src/modules/platform/clock/index.ts';
import { expectNoLeak, memoryLogger } from '../staging-test-realname/kit.ts';
import {
  CREDENTIALS,
  DEFAULT_TIMEOUT_MS,
  IDENTITY,
  NOW,
  PROVIDER,
  RESPONSE_MARKER,
  controlDeadline,
  vendorBody,
} from './fixtures.ts';

const INPUT = {
  app_id: 'b1-13o-fixture',
  user_id: '019a0000-0000-7000-8000-000000000013',
  ...IDENTITY,
};
const NONCE = 'fixture-acs3-nonce';
const CLOCK = new FixedClock(NOW);
const PRIVATE = [
  INPUT.name,
  INPUT.id_no,
  CREDENTIALS.accessKeySecret,
  RESPONSE_MARKER,
  encodeURIComponent(INPUT.name),
];

beforeEach(() => {
  vi.stubGlobal('fetch', () => Promise.reject(new Error('Use the injected fixture transport')));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function adapter(fetch: AliyunRealnameFetch, timeoutMs?: number) {
  const { logger, lines } = memoryLogger();
  const verifier = createAliyunRealnameVerifier({
    credentials: CREDENTIALS,
    fetch,
    clock: CLOCK,
    nonce: () => NONCE,
    logger,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  return { verifier, lines };
}

it('[AC-B1-13o#1] POST 按实际发出的正文签名，错实现会把姓名证件号放进查询串、换 API 版本或跳过签名', async () => {
  const raw = vendorBody('1');
  const fetch = vi.fn<AliyunRealnameFetch>().mockResolvedValue({
    status: 201,
    text: () => Promise.resolve(raw),
  });
  const { verifier, lines } = adapter(fetch);
  const result = await verifier.verify(INPUT);
  expect(result).toEqual({ outcome: 'match', provider: PROVIDER });
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, request] = fetch.mock.calls[0]!;
  const target = new URL(url);
  expect(target.origin).toBe('https://cloudauth.aliyuncs.com');
  expect(target.pathname).toBe('/');
  expect(target.username + target.password + target.hash).toBe('');
  expect(request.method).toBe('POST');
  expectNoLeak(decodeURIComponent(target.search), [INPUT.name, INPUT.id_no]);
  expect(target.searchParams.has('UserName')).toBe(false);
  expect(target.searchParams.has('IdentifyNum')).toBe(false);
  const headers = new Headers(request.headers);
  expect(headers.get('content-type')).toMatch(/^application\/x-www-form-urlencoded(?:;|$)/i);
  const body = new URLSearchParams(request.body);
  expect(body.getAll('UserName')).toEqual([INPUT.name]);
  expect(body.getAll('IdentifyNum')).toEqual([INPUT.id_no]);
  expect([...body.getAll('ParamType'), ...target.searchParams.getAll('ParamType')]).toEqual([
    'normal',
  ]);
  expect(headers.get('x-acs-date')).toBe('2026-12-05T01:02:03Z');
  expect(headers.get('x-acs-signature-nonce')).toBe(NONCE);
  const sign = createAliyunAcs3Signer({ clock: CLOCK, nonce: () => NONCE });
  const expectedHeaders = await sign(
    {
      endpoint: url,
      method: 'POST',
      headers: Object.fromEntries(headers),
      body: request.body,
      action: 'Id2MetaVerify',
      version: '2019-03-07',
    },
    CREDENTIALS,
    new AbortController().signal,
  );
  for (const [key, value] of Object.entries(expectedHeaders)) expect(headers.get(key)).toBe(value);
  expectNoLeak(JSON.stringify([...headers]), [CREDENTIALS.accessKeySecret]);
  expectNoLeak(inspect(result) + lines.join(''), [...PRIVATE, raw]);
});

it.each([
  { label: '明确不一致', status: 200, raw: vendorBody('2'), outcome: 'mismatch' },
  { label: '服务 Code 非 200', status: 200, raw: vendorBody('2', '500'), outcome: 'unavailable' },
  {
    label: '服务 Code 非 200 且 BizCode 一致',
    status: 200,
    raw: vendorBody('1', '500'),
    outcome: 'unavailable',
  },
  {
    label: '服务 Code 不是数字串且 BizCode 一致',
    status: 200,
    raw: vendorBody('1', '200-invalid'),
    outcome: 'unavailable',
  },
  { label: 'BizCode 其他值', status: 200, raw: vendorBody('3'), outcome: 'unavailable' },
  { label: 'BizCode 缺失', status: 200, raw: vendorBody(), outcome: 'unavailable' },
  { label: 'HTTP 非 2xx', status: 429, raw: vendorBody('1'), outcome: 'unavailable' },
  { label: '上游 HTTP 504', status: 504, raw: vendorBody('1'), outcome: 'unavailable' },
  {
    label: '正文不是 JSON',
    status: 200,
    raw: `<html>${RESPONSE_MARKER}</html>`,
    outcome: 'unavailable',
  },
  {
    label: '异常 Code 回显敏感值',
    status: 200,
    raw: vendorBody('2', PRIVATE.join(' ')),
    outcome: 'unavailable',
  },
  {
    label: '异常 BizCode 回显敏感值',
    status: 200,
    raw: vendorBody(PRIVATE.join(' ')),
    outcome: 'unavailable',
  },
])(
  '[AC-B1-13o#2] $label 按确定性映射，错实现会错误计次或回显上游报文',
  async ({ status, raw, outcome }) => {
    const fetch = vi.fn<AliyunRealnameFetch>().mockResolvedValue({
      status,
      text: () => Promise.resolve(raw),
    });
    const { verifier, lines } = adapter(fetch);
    const result = await verifier.verify(INPUT);
    expect(result).toEqual(outcome === 'mismatch' ? { outcome, provider: PROVIDER } : { outcome });
    expect(fetch).toHaveBeenCalledTimes(1);
    expectNoLeak(inspect(result) + lines.join(''), [...PRIVATE, raw]);
  },
);

it.each(['fetch', 'body'] as const)(
  '[AC-B1-13o#3] %s 抛出的上游异常归 unavailable，错实现会透传含敏感值的错误或原因',
  async (stage) => {
    const reason = new Error(PRIVATE.join(' '), { cause: vendorBody('2') });
    const fetch = vi.fn<AliyunRealnameFetch>();
    if (stage === 'fetch') fetch.mockRejectedValue(reason);
    else fetch.mockResolvedValue({ status: 200, text: () => Promise.reject(reason) });
    const { verifier, lines } = adapter(fetch);
    const result = await verifier.verify(INPUT);
    expect(result).toEqual({ outcome: 'unavailable' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expectNoLeak(inspect(result) + lines.join(''), PRIVATE);
  },
);

it.each([
  { stage: 'fetch', timeoutMs: undefined, deadline: DEFAULT_TIMEOUT_MS },
  { stage: 'body', timeoutMs: 30, deadline: 30 },
] as const)(
  '[AC-B1-13o#4] $stage 卡在 $deadline 毫秒截止，错实现会无限等待正文或将超时当作服务异常',
  async ({ stage, timeoutMs, deadline }) => {
    const restore = controlDeadline();
    try {
      const hanging = new Promise<never>(() => undefined);
      const text = vi.fn(() => hanging);
      const fetch = vi.fn<AliyunRealnameFetch>(() =>
        stage === 'fetch' ? hanging : Promise.resolve({ status: 200, text }),
      );
      const { verifier, lines } = adapter(fetch, timeoutMs);
      const settled = vi.fn();
      const failure = vi.fn();
      void verifier.verify(INPUT).then(settled, failure);
      await vi.advanceTimersByTimeAsync(deadline - 1);
      expect(fetch).toHaveBeenCalledTimes(1);
      if (stage === 'body') expect(text).toHaveBeenCalledTimes(1);
      expect(settled).not.toHaveBeenCalled();
      expect(failure).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toHaveBeenCalledExactlyOnceWith({ outcome: 'timeout' });
      expect(failure).not.toHaveBeenCalled();
      expect(fetch.mock.calls[0]?.[1].signal.aborted).toBe(true);
      expectNoLeak(inspect(settled.mock.calls) + lines.join(''), PRIVATE);
    } finally {
      restore();
    }
  },
);

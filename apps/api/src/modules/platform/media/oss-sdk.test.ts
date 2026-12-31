// The real ali-oss with only its transport replaced: what a request looks like, and how an answer is
// read. No network.
import { createRequire } from 'node:module';
import { afterEach, expect, it, vi } from 'vitest';
import {
  deletePrivateOssObject,
  getPrivateOssObject,
  putOssObject,
  putPrivateOssObject,
  signPrivateOssUrl,
} from './oss-sdk.ts';

interface Transport {
  request(
    url: string,
    params: {
      readonly method: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly content: Buffer;
    },
  ): Promise<{
    readonly status: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly data: Buffer;
    readonly res: unknown;
  }>;
}

const nodeRequire = createRequire(import.meta.url);
const transport = createRequire(nodeRequire.resolve('ali-oss'))('urllib') as Transport;

const CONFIG = {
  region: 'cn-shanghai',
  bucket: 'unit-media',
  endpoint: 'oss-cn-shanghai.aliyuncs.com',
  cname: false,
  accessKeyFile: '/unused',
};
const CREDENTIAL = { accessKeyId: 'unit-id', accessKeySecret: 'unit-secret' };
const OBJECT = { key: 'p/abc.png', bytes: new Uint8Array([1, 2, 3]), contentType: 'image/png' };

function answer(status: number, xml = '') {
  const headers = { 'x-oss-request-id': 'unit' };
  return vi
    .spyOn(transport, 'request')
    .mockResolvedValue({ status, headers, data: Buffer.from(xml), res: { status, headers } });
}

afterEach(() => vi.restoreAllMocks());

it('[AC-B1-30b] signs one PUT with V4 over https and forbids overwriting', async () => {
  const sent = answer(200);
  await expect(putOssObject(CONFIG, CREDENTIAL, OBJECT)).resolves.toBe('stored');
  expect(sent).toHaveBeenCalledTimes(1);
  const [url, params] = sent.mock.calls[0] ?? [];
  expect(url).toBe('https://unit-media.oss-cn-shanghai.aliyuncs.com/p/abc.png');
  expect(params?.method).toBe('PUT');
  expect(params?.content).toEqual(Buffer.from([1, 2, 3]));
  const headers = Object.fromEntries(
    Object.entries(params?.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
  );
  expect(headers).toMatchObject({
    'content-type': 'image/png',
    'cache-control': 'public, max-age=31536000, immutable',
    'x-oss-forbid-overwrite': 'true',
  });
  expect(headers['authorization']).toMatch(
    /^OSS4-HMAC-SHA256 Credential=unit-id\/\d{8}\/cn-shanghai\/oss\/aliyun_v4_request/,
  );
});

it('[AC-B1-30b] a domain bound to the bucket is used as it is', async () => {
  const sent = answer(200);
  await putOssObject(
    { ...CONFIG, endpoint: 'media.example.invalid', cname: true },
    CREDENTIAL,
    OBJECT,
  );
  expect(sent.mock.calls[0]?.[0]).toBe('https://media.example.invalid/p/abc.png');
});

it('[AC-B1-30b] an object already there counts as stored; any other refusal is passed on', async () => {
  answer(409, '<Error><Code>FileAlreadyExists</Code><Message>m</Message></Error>');
  await expect(putOssObject(CONFIG, CREDENTIAL, OBJECT)).resolves.toBe('exists');
  answer(400, '<Error><Code>PublicEndpointForbidden</Code><Message>m</Message></Error>');
  await expect(putOssObject(CONFIG, CREDENTIAL, OBJECT)).rejects.toMatchObject({
    code: 'PublicEndpointForbidden',
  });
});

const KEY = 'exports/couli/e-1.csv';

it('[AC-B1-30e] a private object is stored as a download no cache keeps, and may be replaced', async () => {
  const sent = answer(200);
  await putPrivateOssObject(CONFIG, CREDENTIAL, {
    key: KEY,
    bytes: new Uint8Array([1, 2]),
    contentType: 'text/csv',
  });
  const headers = Object.fromEntries(
    Object.entries(sent.mock.calls[0]?.[1].headers ?? {}).map(([name, value]) => [
      name.toLowerCase(),
      value,
    ]),
  );
  expect(headers).toMatchObject({
    'content-type': 'text/csv',
    'cache-control': 'private, no-store',
    'content-disposition': 'attachment',
  });
  expect(headers).not.toHaveProperty('x-oss-forbid-overwrite');
  expect(headers).not.toHaveProperty('x-oss-object-acl');
});

it('[AC-B1-30e] get gives the bytes, null for a missing object only', async () => {
  answer(200, 'a,b');
  await expect(getPrivateOssObject(CONFIG, CREDENTIAL, KEY)).resolves.toEqual(
    new TextEncoder().encode('a,b'),
  );
  answer(404, '<Error><Code>NoSuchKey</Code><Message>m</Message></Error>');
  await expect(getPrivateOssObject(CONFIG, CREDENTIAL, KEY)).resolves.toBeNull();
  answer(404, '<Error><Code>NoSuchBucket</Code><Message>m</Message></Error>');
  await expect(getPrivateOssObject(CONFIG, CREDENTIAL, KEY)).rejects.toMatchObject({
    code: 'NoSuchBucket',
  });
  answer(403, '<Error><Code>AccessDenied</Code><Message>m</Message></Error>');
  await expect(getPrivateOssObject(CONFIG, CREDENTIAL, KEY)).rejects.toMatchObject({
    code: 'AccessDenied',
  });
});

it('[AC-B1-30e] delete sends one DELETE and passes a refusal on', async () => {
  const sent = answer(204);
  await deletePrivateOssObject(CONFIG, CREDENTIAL, KEY);
  expect(sent.mock.calls[0]?.[0]).toBe(`https://unit-media.oss-cn-shanghai.aliyuncs.com/${KEY}`);
  expect(sent.mock.calls[0]?.[1].method).toBe('DELETE');
  answer(403, '<Error><Code>AccessDenied</Code><Message>m</Message></Error>');
  await expect(deletePrivateOssObject(CONFIG, CREDENTIAL, KEY)).rejects.toMatchObject({
    code: 'AccessDenied',
  });
});

it('[AC-B1-30e] a link is https, V4-signed for the given seconds, and needs no request', async () => {
  const sent = answer(200);
  const url = new URL(await signPrivateOssUrl(CONFIG, CREDENTIAL, KEY, 300));
  expect(sent).not.toHaveBeenCalled();
  expect(url.origin + url.pathname).toBe(`https://unit-media.oss-cn-shanghai.aliyuncs.com/${KEY}`);
  expect(url.searchParams.get('x-oss-expires')).toBe('300');
  expect(url.searchParams.get('x-oss-signature-version')).toBe('OSS4-HMAC-SHA256');
  expect(url.searchParams.get('x-oss-signature')).toMatch(/^[0-9a-f]{64}$/);
  expect(url.href).not.toContain(CREDENTIAL.accessKeySecret);
});

// The real ali-oss with only its transport replaced: what a request looks like, and how an answer is
// read. No network.
import { createRequire } from 'node:module';
import { afterEach, expect, it, vi } from 'vitest';
import { putOssObject } from './oss-sdk.ts';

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

import { createHash, createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { afterEach, expect, it, vi } from 'vitest';
import {
  deletePrivateOssObject,
  getPrivateOssObject,
  putPrivateOssObject,
  signPrivateOssUrl,
} from '../../../../apps/api/src/modules/platform/media/oss-sdk.ts';

// 与公开媒体的 SDK 单测一样，只替换 SDK 的传输层，所有响应都来自本文件。
interface Request {
  method: string;
  headers: Record<string, string>;
  content?: Buffer;
}
const requireApi = createRequire(new URL('../../../../apps/api/package.json', import.meta.url));
const transport = createRequire(requireApi.resolve('ali-oss'))('urllib') as {
  request(url: string, params: Request): Promise<unknown>;
};
const oss = {
  region: 'cn-shanghai',
  endpoint: 'oss-cn-shanghai.aliyuncs.com',
  cname: false,
  bucket: 'spec-private',
  accessKeyFile: '/unused',
};
const credential = { accessKeyId: 'spec-id', accessKeySecret: 'spec-secret' };
const key = 'exports/brand_a/file.csv';
const custom = { ...oss, cname: true, endpoint: 'files.example.invalid' };
const domains = [
  { config: oss, url: `https://${oss.bucket}.${oss.endpoint}/${key}` },
  { config: custom, url: `https://${custom.endpoint}/${key}` },
];
const bytes = Buffer.from([99, 0, 255, 1, 99]).subarray(1, 4);

function response(status: number, data = Buffer.alloc(0)) {
  const headers = { 'x-oss-request-id': 'spec' };
  return { status, headers, data, res: { status, headers } };
}

function failure(code: string, status = 404) {
  const xml = `<Error><Code>${code}</Code><Message>spec</Message></Error>`;
  return response(status, Buffer.from(xml));
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each(domains)('[AC-B1-30e#7] PUT 私有附件可覆盖，禁缓存 $url', async ({ config, url }) => {
  const sent = vi.spyOn(transport, 'request').mockResolvedValue(response(200));
  const object = { key, bytes, contentType: 'text/csv' };
  await putPrivateOssObject(config, credential, object);
  expect(sent).toHaveBeenCalledTimes(1);
  const [target, params] = sent.mock.calls[0]!;
  expect(target).toBe(url);
  expect(params.method).toBe('PUT');
  expect(params.content).toEqual(Buffer.from([0, 255, 1]));
  const headers = Object.fromEntries(
    Object.entries(params.headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
  expect(headers).toMatchObject({
    'content-type': 'text/csv',
    'cache-control': 'private, no-store',
    'content-disposition': 'attachment',
  });
  expect(headers['x-oss-object-acl']).toBeUndefined();
  expect(headers['x-oss-forbid-overwrite']).not.toBe('true');
  sent.mockResolvedValue(failure('FileAlreadyExists', 409));
  await expect(putPrivateOssObject(config, credential, object)).rejects.toMatchObject({
    code: 'FileAlreadyExists',
  });
});

it.each(domains)('[AC-B1-30e#8] GET 仅 NoSuchKey 返回空 $url', async ({ config, url }) => {
  const sent = vi.spyOn(transport, 'request').mockResolvedValue(response(200, bytes));
  const get = () => getPrivateOssObject(config, credential, key);
  const result = await get();
  expect(result).toBeInstanceOf(Uint8Array);
  expect(Array.from(result!)).toEqual([0, 255, 1]);
  expect(sent).toHaveBeenCalledWith(url, expect.objectContaining({ method: 'GET' }));
  sent.mockResolvedValue(failure('NoSuchKey'));
  await expect(get()).resolves.toBeNull();
  for (const [code, status] of [
    ['NoSuchBucket', 404],
    ['AccessDenied', 403],
  ] as const) {
    sent.mockResolvedValue(failure(code, status));
    await expect(get()).rejects.toMatchObject({ code, status, message: 'spec' });
  }
});

it.each(domains)('[AC-B1-30e#9] DELETE 仅对缺失对象幂等 $url', async ({ config, url }) => {
  const sent = vi.spyOn(transport, 'request').mockResolvedValue(response(204));
  const remove = () => deletePrivateOssObject(config, credential, key);
  await remove();
  expect(sent).toHaveBeenCalledWith(url, expect.objectContaining({ method: 'DELETE' }));
  sent.mockResolvedValue(failure('NoSuchKey'));
  await expect(remove()).resolves.toBeUndefined();
  sent.mockResolvedValue(failure('NoSuchBucket'));
  await expect(remove()).rejects.toMatchObject({ code: 'NoSuchBucket' });
  sent.mockResolvedValue(failure('AccessDenied', 403));
  await expect(remove()).rejects.toMatchObject({ code: 'AccessDenied' });
});

// 两个域名都签同一个桶内路径。此样例没有签名请求头，查询值只需转义凭据里的斜杠。
function expectedGetSignature(signed: URL, timestamp: string) {
  const scope = [timestamp.slice(0, 8), oss.region, 'oss', 'aliyun_v4_request'];
  const query = new URLSearchParams(signed.search);
  query.delete('x-oss-signature');
  query.sort();
  const request = ['GET', `/${oss.bucket}/${key}`, query.toString(), '', '', 'UNSIGNED-PAYLOAD'];
  const hash = createHash('sha256').update(request.join('\n')).digest('hex');
  const message = ['OSS4-HMAC-SHA256', timestamp, scope.join('/'), hash].join('\n');
  let signingKey: Buffer = Buffer.from(`aliyun_v4${credential.accessKeySecret}`);
  for (const part of scope) {
    signingKey = createHmac('sha256', signingKey).update(part).digest();
  }
  return createHmac('sha256', signingKey).update(message).digest('hex');
}

it('[AC-B1-30e#10] 本地签发 HTTPS V4 下载链接，保留对象路径、秒数和绑定域名', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2031-10-19T00:00:00Z'));
  const timestamp = '20311019T000000Z';
  const sent = vi.spyOn(transport, 'request').mockRejectedValue(new Error('unexpected request'));
  for (const { config, url } of domains) {
    const signed = new URL(await signPrivateOssUrl(config, credential, key, 137));
    expect(signed.origin + signed.pathname).toBe(url);
    expect(signed.searchParams.get('x-oss-date')).toBe(timestamp);
    expect(signed.searchParams.get('x-oss-signature-version')).toBe('OSS4-HMAC-SHA256');
    expect(signed.searchParams.get('x-oss-expires')).toBe('137');
    expect(signed.searchParams.get('x-oss-credential')).toBe(
      'spec-id/20311019/cn-shanghai/oss/aliyun_v4_request',
    );
    const expected = expectedGetSignature(signed, timestamp);
    expect(signed.searchParams.get('x-oss-signature')).toBe(expected);
    expect(signed.href).not.toContain(credential.accessKeySecret);
  }
  expect(sent).not.toHaveBeenCalled();
});

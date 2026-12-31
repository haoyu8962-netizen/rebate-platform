import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, it, onTestFinished, vi } from 'vitest';
import { FixedClock } from '../../../../apps/api/src/modules/platform/clock/index.ts';
import { loadConfig, type AppEnv } from '../../../../apps/api/src/modules/platform/config/index.ts';
import {
  createMediaStore,
  MEDIA_STORE,
  MediaStoreUnavailableError,
  MemoryMediaStore,
  type MediaPutInput,
  type MediaStore,
} from '../../../../apps/api/src/modules/platform/media/index.ts';
import { BASE_URL, PNG, SVG, digest, memoryLogger } from '../media/kit.ts';

const putOssObject = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<'stored' | 'exists'>>(),
);
vi.mock('../../../../apps/api/src/modules/platform/media/oss-sdk.ts', () => ({ putOssObject }));

// 保留真实文件读写，观察参数校验失败时是否提前打开了凭据。
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  const observed = { open: vi.fn(fs.open), readFile: vi.fn(fs.readFile) };
  return { ...fs, ...observed, default: { ...fs, ...observed } };
});

const input = { bytes: SVG, sha256: digest(SVG), contentType: 'image/svg+xml' } as const;
const key = `media/${input.sha256}.svg`;
const url = `${BASE_URL}/${input.sha256}.svg`;
const credential = { accessKeyId: 'synthetic-media-id', accessKeySecret: 'synthetic-media-secret' };
const document = JSON.stringify({
  access_key_id: credential.accessKeyId,
  access_key_secret: credential.accessKeySecret,
});

function setup(contents: string | null = document) {
  putOssObject.mockReset().mockResolvedValue('stored');
  const base = fileURLToPath(new URL('../../../../.tmp/', import.meta.url));
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, 'spec-media-oss-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const accessKeyFile = join(dir, 'private-media-key.json');
  if (contents !== null) writeFileSync(accessKeyFile, contents);
  return {
    region: 'cn-shanghai',
    bucket: 'media-test',
    endpoint: 'upload.example.invalid',
    cname: true,
    accessKeyFile,
  };
}

const createStore = createMediaStore as (
  env: AppEnv,
  baseUrl: string | undefined,
  logger: ReturnType<typeof memoryLogger>['logger'],
  oss?: ReturnType<typeof setup>,
) => MediaStore;

// 旧适配器拒绝写入时让断言直接展示实际错误与预期 URL，其他异常照常抛出。
async function putResult(store: MediaStore, image: MediaPutInput = input) {
  try {
    return await store.put(image);
  } catch (error) {
    if (error instanceof MediaStoreUnavailableError) return error;
    throw error;
  }
}

it('[AC-B1-30b#7] staging 和 prod 上传原字节，返回地址的路径就是对象名', async () => {
  const oss = setup();
  const root = 'https://cdn.example.invalid';
  const png = { bytes: PNG, sha256: digest(PNG), contentType: 'image/png' } as const;
  for (const appEnv of ['staging', 'prod'] as const) {
    const { logger } = memoryLogger(appEnv);
    for (const [base, image, name] of [
      [root, png, `${png.sha256}.png`],
      [`${BASE_URL}/icons///`, input, `media/icons/${input.sha256}.svg`],
    ] as const) {
      putOssObject.mockClear();
      const store = createStore(appEnv, base, logger, oss);
      expect(await putResult(store, image)).toEqual({ url: `${root}/${name}` });
      expect(putOssObject).toHaveBeenCalledExactlyOnceWith(oss, credential, {
        key: name,
        bytes: image.bytes,
        contentType: image.contentType,
      });
    }
  }
});

it('[AC-B1-30b#8] 接受 4096 字节文件，每次写入重读凭据，同名对象已存在也成功', async () => {
  const oss = setup(document.padEnd(4096));
  const store = createStore('prod', BASE_URL, memoryLogger('prod').logger, oss);
  expect(await putResult(store)).toEqual({ url });
  const next = { accessKeyId: 'rotated-id', accessKeySecret: 'rotated-secret' };
  writeFileSync(
    oss.accessKeyFile,
    JSON.stringify({ access_key_id: next.accessKeyId, access_key_secret: next.accessKeySecret }),
  );
  putOssObject.mockResolvedValueOnce('exists');
  expect(await putResult(store)).toEqual({ url });
  const object = { key, bytes: SVG, contentType: input.contentType };
  expect(putOssObject.mock.calls).toEqual([
    [oss, credential, object],
    [oss, next, object],
  ]);
});

async function expectFailure(
  oss: ReturnType<typeof setup>,
  reason: 'credential' | 'upload',
  code?: string,
) {
  const { logger, lines } = memoryLogger('staging');
  const store = createStore('staging', BASE_URL, logger, oss);
  const error = await store.put(input).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(MediaStoreUnavailableError);
  expect(error).not.toHaveProperty('cause');
  expect(lines).toHaveLength(1);
  const fields = JSON.parse(lines[0]!) as Record<string, unknown>;
  for (const name of ['time', 'pid', 'entry', 'env', 'msg']) delete fields[name];
  expect(fields).toStrictEqual({
    level: 40,
    event: 'media_store_put_failed',
    sha256: input.sha256,
    reason,
    ...(code === undefined ? {} : { code }),
  });
  for (const marker of [
    credential.accessKeyId,
    credential.accessKeySecret,
    'private-media-key.json',
    'spec-media-oss-',
    'media-private-marker',
    Buffer.from(SVG).toString('base64'),
    Buffer.from(SVG).toString('hex'),
    SVG.join(','),
    'sdk-private-detail',
  ]) {
    expect(lines.join('') + String(error)).not.toContain(marker);
  }
}

it('[AC-B1-30b#9] 凭据不可用时只记一次 credential 警告，不上传、不泄露原文', async () => {
  const oss = setup(null);
  await expectFailure(oss, 'credential');
  for (const invalid of [
    'synthetic-media-secret {',
    'null',
    JSON.stringify({ access_key_id: credential.accessKeyId }),
    JSON.stringify({ access_key_secret: credential.accessKeySecret }),
    JSON.stringify({ access_key_id: '  ', access_key_secret: credential.accessKeySecret }),
    JSON.stringify({ access_key_id: credential.accessKeyId, access_key_secret: '\t' }),
    JSON.stringify({ access_key_id: 123, access_key_secret: credential.accessKeySecret }),
    JSON.stringify({ access_key_id: credential.accessKeyId, access_key_secret: false }),
    // 两个中文字符在 UTF-8 下多占 4 字节，文件恰好 4097 字节。
    document.replace('synthetic', '合成').padEnd(4093),
  ]) {
    writeFileSync(oss.accessKeyFile, invalid);
    await expectFailure(oss, 'credential');
  }
  expect(putOssObject).not.toHaveBeenCalled();
});

it('[AC-B1-30b#10] 上传失败仅附带 1 至 64 个英文字母组成的 SDK 错误码', async () => {
  const oss = setup();
  const codes = ['AccessDenied', 'X', 'A'.repeat(64), 'B'.repeat(65), 'Bad-1', '', 403, undefined];
  for (const code of codes) {
    const raw = new Error(`sdk-private-detail ${credential.accessKeySecret} ${oss.accessKeyFile}`);
    putOssObject.mockRejectedValueOnce(Object.assign(raw, { code }));
    const safe = typeof code === 'string' && /^[A-Za-z]{1,64}$/.test(code);
    await expectFailure(oss, 'upload', safe ? code : undefined);
  }
  expect(putOssObject).toHaveBeenCalledTimes(codes.length);
});

it('[AC-B1-30b#11] 摘要不符、格式或类型错误时先拒绝参数，不读凭据也不上传', async () => {
  const oss = setup();
  const { logger, lines } = memoryLogger('staging');
  const store = createStore('staging', BASE_URL, logger, oss);
  for (const invalid of [
    { ...input, sha256: digest(PNG) },
    { ...input, sha256: input.sha256.toUpperCase() },
    { ...input, contentType: 'image/gif' },
  ]) {
    const error = await store.put(invalid as MediaPutInput).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(MediaStoreUnavailableError);
  }
  const calls = [...vi.mocked(open).mock.calls, ...vi.mocked(readFile).mock.calls];
  expect(calls.map(([path]) => path)).not.toContain(oss.accessKeyFile);
  expect(putOssObject).not.toHaveBeenCalled();
  expect(lines).toEqual([]);
  expect(await putResult(store)).toEqual({ url });
});

it('[AC-B1-30b#12] 本地仍用内存，云端缺地址或缺 OSS 时仍按请求失败，配齐才上传', async () => {
  const oss = setup();
  for (const env of ['local', 'test'] as const) {
    const store = createStore(env, BASE_URL, memoryLogger(env).logger, oss);
    expect(store).toBeInstanceOf(MemoryMediaStore);
    await expect(store.put(input)).resolves.toEqual({ url });
  }
  for (const env of ['staging', 'prod'] as const) {
    const { logger } = memoryLogger(env);
    for (const store of [
      createStore(env, BASE_URL, logger),
      createStore(env, undefined, logger, oss),
      createStore(env, '', logger, oss),
    ]) {
      await expect(store.put(input)).rejects.toBeInstanceOf(MediaStoreUnavailableError);
    }
  }
  expect(putOssObject).not.toHaveBeenCalled();
  const configured = createStore('prod', BASE_URL, memoryLogger('prod').logger, oss);
  expect(await putResult(configured)).toEqual({ url });
  expect(putOssObject).toHaveBeenCalledTimes(1);
});

interface TestContext {
  get(token: typeof MEDIA_STORE): MediaStore;
  close(): Promise<void>;
}

it('[AC-B1-30b#13] staging 后台从 PlatformModule 取得的 MEDIA_STORE 使用传入的 OSS 配置', async () => {
  const mediaOss = setup();
  const api = new URL('../../../../apps/api/', import.meta.url);
  const platform = (await import(new URL('src/modules/platform/index.ts', api).href)) as {
    PlatformModule: { forRoot(options: object): unknown };
  };
  const requireApi = createRequire(new URL('package.json', api));
  const testing = (await import(pathToFileURL(requireApi.resolve('@nestjs/testing')).href)) as {
    Test: { createTestingModule(options: object): { compile(): Promise<TestContext> } };
  };
  const module = platform.PlatformModule.forRoot({
    entry: 'admin',
    config: {
      ...loadConfig({ APP_ENV: 'test' }),
      appEnv: 'staging',
      keyring: null,
      mediaPublicBaseUrl: BASE_URL,
      mediaOss,
    },
    logger: memoryLogger('staging').logger,
    clock: new FixedClock('2026-10-10T00:00:00Z'),
  });
  const context = await testing.Test.createTestingModule({ imports: [module] }).compile();
  onTestFinished(() => context.close());
  expect(await putResult(context.get(MEDIA_STORE))).toEqual({ url });
  expect(putOssObject).toHaveBeenCalledExactlyOnceWith(mediaOss, credential, {
    key,
    bytes: SVG,
    contentType: input.contentType,
  });
});

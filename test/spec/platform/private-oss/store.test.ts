import { expect, it, vi } from 'vitest';
import {
  copy,
  credential,
  csv,
  get,
  link,
  put,
  reads,
  remove,
  screenshot,
  setup,
  sheet,
  sign,
  unavailable,
} from './kit.ts';
import type { AppEnv } from '../../../../apps/api/src/modules/platform/config/index.ts';
import {
  createExportStore,
  type ExportStore,
  ExportStoreUnavailableError,
  MemoryExportStore,
} from '../../../../apps/api/src/modules/platform/export-store/index.ts';
import {
  createImportStore,
  ImportStoreUnavailableError,
  MemoryImportStore,
} from '../../../../apps/api/src/modules/platform/import-store/index.ts';
import {
  HjyIgnoreEvidenceStore,
  HjyIgnoreEvidenceStoreUnavailableError,
} from '../../../../apps/api/src/modules/union/infra/hjy-ignore-evidence-store.ts';
import { EXPIRES, fixture } from '../export-store/kit.ts';

function stores(appEnv: AppEnv, oss?: ReturnType<typeof setup>) {
  const options = { ...fixture(appEnv), ...(oss === undefined ? {} : { oss }) };
  return {
    ...options,
    exports: createExportStore(options),
    imports: createImportStore(options),
    evidence: new HjyIgnoreEvidenceStore(options),
  };
}

it.each(['staging', 'prod'] as const)(
  '[AC-B1-30e#14] %s 后台 CSV 和两种个人副本原样写入 exports，删除沿用同一对象名',
  async (env) => {
    const oss = setup();
    const store = stores(env, oss).exports;
    for (const file of [csv, copy, { ...copy, contentType: 'application/octet-stream' } as const]) {
      const key = `exports/${file.key}`;
      put.mockClear();
      remove.mockClear();
      expect(await store.put(file).catch(unavailable)).toBeUndefined();
      expect(put).toHaveBeenCalledExactlyOnceWith(oss, credential, { ...file, key });
      await store.delete(file.key);
      expect(remove).toHaveBeenCalledExactlyOnceWith(oss, credential, key);
    }
  },
);

it('[AC-B1-30e#15] 链接以当前时钟向下取整到秒，截止时刻返回副本，忽略内存签名配置', async () => {
  const oss = setup();
  const { exports: store, clock, lines, signingKey } = stores('prod', oss);
  const expiresAt = new Date(EXPIRES);
  for (const [key, elapsed, remaining] of [
    [csv.key, 0, 300],
    [copy.key, 1, 299],
    [copy.key, 299000, 1],
  ] as const) {
    clock.set(new Date(expiresAt.getTime() - 300000 + elapsed));
    sign.mockClear();
    const result = await store.signedUrl({ key, expiresAt }).catch(unavailable);
    expect(result).toStrictEqual({ url: link, expiresAt });
    if (result instanceof Error) throw result;
    expect(result.expiresAt).not.toBe(expiresAt);
    expect(sign).toHaveBeenCalledExactlyOnceWith(oss, credential, `exports/${key}`, remaining);
  }
  expect(lines.join('')).not.toContain('spec-private-signature');
  expect(lines.join('')).not.toContain(signingKey);
});

it('[AC-B1-30e#16] 已到期或只剩不到一秒时拒绝签名，不读凭据', async () => {
  const oss = setup();
  const { exports: store, clock } = stores('staging', oss);
  for (const delta of [-1, 0, 1, 999]) {
    const expiresAt = new Date(clock.now().getTime() + delta);
    const error = await store.signedUrl({ key: copy.key, expiresAt }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RangeError);
  }
  expect(reads(oss.accessKeyFile)).toBe(0);
  expect(sign).not.toHaveBeenCalled();
});

it.each(['staging', 'prod'] as const)(
  '[AC-B1-30e#17] %s 导入使用 imports，上传与读取可以分属两个实例，缺失才返回 null',
  async (env) => {
    const oss = setup();
    const admin = stores(env, oss).imports;
    const worker = stores(env, oss).imports;
    const key = `imports/${sheet.key}`;
    expect(await admin.put(sheet).catch(unavailable)).toBeUndefined();
    expect(put).toHaveBeenCalledExactlyOnceWith(oss, credential, { ...sheet, key });
    await expect(worker.get(sheet.key)).resolves.toEqual(sheet.bytes);
    expect(get).toHaveBeenCalledExactlyOnceWith(oss, credential, key);
    await worker.delete(sheet.key);
    expect(remove).toHaveBeenCalledExactlyOnceWith(oss, credential, key);
    get.mockResolvedValueOnce(null);
    await expect(worker.get(sheet.key)).resolves.toBeNull();
  },
);

it.each(['staging', 'prod'] as const)(
  '[AC-B1-30e#18] %s 忽略名单截图只写入 evidence，不提供本地回读',
  async (env) => {
    const oss = setup();
    const store = stores(env, oss).evidence;
    const jpeg = {
      key: screenshot.key.replace('.png', '.jpg'),
      bytes: new Uint8Array([255, 216, 255, 217]),
      contentType: 'image/jpeg',
    } as const;
    for (const file of [screenshot, jpeg]) {
      put.mockClear();
      expect(await store.put(file).catch(unavailable)).toBeUndefined();
      expect(put).toHaveBeenCalledExactlyOnceWith(oss, credential, {
        ...file,
        key: `evidence/${file.key}`,
      });
      expect(store.get(file.key)).toBeUndefined();
    }
  },
);

it('[AC-B1-30e#19] 三种存储先校验键、类型与字节，参数错误一律不读凭据、不请求', async () => {
  const oss = setup();
  const { exports: out, imports, evidence } = stores('staging', oss);
  const badKey = '../exports/file.csv';
  const bytes = 'invalid' as unknown as Uint8Array;
  const expiresAt = new Date(EXPIRES);
  for (const call of [
    () => out.put({ ...csv, key: badKey }),
    () => out.put({ ...copy, contentType: 'text/csv' }),
    () => out.put({ ...csv, contentType: 'application/zip' }),
    () => out.put({ ...csv, bytes }),
    () => out.delete(badKey),
    () => out.signedUrl({ key: badKey, expiresAt }),
    () => out.signedUrl({ key: csv.key, expiresAt: new Date(NaN) }),
    () => imports.put({ ...sheet, key: badKey }),
    () => imports.put({ ...sheet, contentType: 'text/csv' as never }),
    () => imports.put({ ...sheet, bytes }),
    () => imports.get(badKey),
    () => imports.delete(badKey),
    () => evidence.put({ ...screenshot, key: badKey }),
    () => evidence.put({ ...screenshot, contentType: 'image/gif' as never }),
    () => evidence.put({ ...screenshot, bytes }),
  ]) {
    const error = await call().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TypeError);
  }
  expect(reads(oss.accessKeyFile)).toBe(0);
  for (const method of [put, get, sign, remove]) expect(method).not.toHaveBeenCalled();
  expect(await out.put(csv).catch(unavailable)).toBeUndefined();
  expect(put).toHaveBeenCalledOnce();
});

it('[AC-B1-30e#20] 读写和删除失败都抛对应的存储不可用错误', async () => {
  const oss = setup();
  const { exports: out, imports, evidence, lines } = stores('prod', oss);
  const failure = Object.assign(new Error('raw-sdk-detail'), { code: 'AccessDenied' });
  for (const method of [put, get, sign, remove]) method.mockRejectedValue(failure);
  const signing = { key: copy.key, expiresAt: new Date(EXPIRES) };
  for (const [call, expected, operation, key] of [
    [() => out.delete(copy.key), ExportStoreUnavailableError, 'delete', `exports/${copy.key}`],
    [() => out.put(csv), ExportStoreUnavailableError, 'put', `exports/${csv.key}`],
    [() => out.signedUrl(signing), ExportStoreUnavailableError, 'sign', `exports/${copy.key}`],
    [() => imports.put(sheet), ImportStoreUnavailableError, 'put', `imports/${sheet.key}`],
    [() => imports.get(sheet.key), ImportStoreUnavailableError, 'get', `imports/${sheet.key}`],
    [
      () => imports.delete(sheet.key),
      ImportStoreUnavailableError,
      'delete',
      `imports/${sheet.key}`,
    ],
    [
      () => evidence.put(screenshot),
      HjyIgnoreEvidenceStoreUnavailableError,
      'put',
      `evidence/${screenshot.key}`,
    ],
  ] as const) {
    const error = await call().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(expected);
    expect(error).not.toHaveProperty('cause');
    expect(lines.join('') + String(error)).not.toContain('raw-sdk-detail');
    const warnings = lines
      .splice(0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry['level'] === 40);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      event: 'private_files_failed',
      operation,
      key,
      reason: 'request',
    });
  }
});

it('[AC-B1-30e#21] 本地和测试忽略 OSS，云端缺配置仍按原行为拒绝，显式配置才读文件', async () => {
  const oss = setup();
  for (const env of ['local', 'test'] as const) {
    const { exports: out, imports, evidence } = stores(env, oss);
    expect(out).toBeInstanceOf(MemoryExportStore);
    expect(imports).toBeInstanceOf(MemoryImportStore);
    await out.put(copy);
    await imports.put(sheet);
    await expect(imports.get(sheet.key)).resolves.toEqual(sheet.bytes);
    await evidence.put(screenshot);
    expect(evidence.get(screenshot.key)?.bytes).toEqual(screenshot.bytes);
  }
  for (const env of ['staging', 'prod'] as const) {
    const { exports: out, imports, evidence } = stores(env);
    await expect(out.put(copy)).rejects.toBeInstanceOf(ExportStoreUnavailableError);
    await expect(imports.get(sheet.key)).rejects.toBeInstanceOf(ImportStoreUnavailableError);
    await expect(evidence.put(screenshot)).rejects.toBeInstanceOf(
      HjyIgnoreEvidenceStoreUnavailableError,
    );
    await expect(out.delete(copy.key)).resolves.toBeUndefined();
    await expect(imports.delete(sheet.key)).resolves.toBeUndefined();
  }
  expect(reads(oss.accessKeyFile)).toBe(0);
  for (const method of [put, get, sign, remove]) expect(method).not.toHaveBeenCalled();
  expect(await stores('prod', oss).imports.get(sheet.key).catch(unavailable)).toEqual(sheet.bytes);
  expect(get).toHaveBeenCalledOnce();
});

it('[AC-B1-30e#26] 凭据不可用时，三类存储经全局错误处理返回 HTTP 500 和 50001', async () => {
  const oss = setup(null);
  const { exports: out, imports, evidence, logger } = stores('staging', oss);
  const { GlobalErrorFilter } = (await import(
    new URL('../../../../apps/api/src/modules/platform/http/global-errors.ts', import.meta.url).href
  )) as {
    GlobalErrorFilter: new (
      adapter: object,
      root: typeof logger,
    ) => { catch(error: unknown, host: object): void };
  };
  const request = { id: 'private-files-trace' };
  const response = {};
  for (const [call, expected] of [
    [() => out.delete(copy.key), ExportStoreUnavailableError],
    [() => imports.get(sheet.key), ImportStoreUnavailableError],
    [() => evidence.put(screenshot), HjyIgnoreEvidenceStoreUnavailableError],
  ] as const) {
    const error = await call().catch(unavailable);
    expect(error).toBeInstanceOf(expected);
    const reply = vi.fn();
    const adapter = { reply, isHeadersSent: () => false, end: vi.fn() };
    new GlobalErrorFilter(adapter, logger).catch(error, {
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
      getArgByIndex: (index: number) => [request, response][index],
    });
    expect(reply).toHaveBeenCalledExactlyOnceWith(
      response,
      expect.objectContaining({ code: 50001, trace_id: request.id }),
      500,
    );
    expect(JSON.stringify(reply.mock.calls)).not.toContain('synthetic-key.json');
  }
  for (const method of [put, get, remove]) expect(method).not.toHaveBeenCalled();
});

it.each([
  { elapsed: 2101, remaining: 297 },
  { elapsed: 299000, remaining: 1 },
  { elapsed: 299001, remaining: 0 },
  { elapsed: 300000, remaining: 0 },
])(
  '[AC-B1-30e#27] 读凭据耗时 $elapsed 毫秒，签名前按剩余时间取整，不足一秒拒签',
  async ({ elapsed, remaining }) => {
    const oss = setup();
    const { exports: store, clock } = stores('prod', oss);
    const start = clock.now().getTime();
    // 以凭据文件的首次 open/readFile 为分界，不依赖校验过程中读钟的次数。
    vi.spyOn(clock, 'now').mockImplementation(
      () => new Date(start + (reads(oss.accessKeyFile) > 0 ? elapsed : 0)),
    );
    const expiresAt = new Date(EXPIRES);
    const result = await store.signedUrl({ key: copy.key, expiresAt }).catch((e: unknown) => e);
    expect(reads(oss.accessKeyFile)).toBe(1);
    if (remaining === 0) {
      expect(result).toBeInstanceOf(RangeError);
      expect(sign).not.toHaveBeenCalled();
    } else {
      expect(result).toStrictEqual({ url: link, expiresAt });
      const key = `exports/${copy.key}`;
      expect(sign).toHaveBeenCalledExactlyOnceWith(oss, credential, key, remaining);
    }
  },
);

function readable(store: ExportStore) {
  const out = store as ExportStore & { read(key: string): Promise<Uint8Array | null> };
  expect(out.read).toBeTypeOf('function');
  return out;
}

it.each(['staging', 'prod'] as const)(
  '[AC-B1-30e#28] %s 从 exports 原样读回导出和副本，区分缺失与存储不可用',
  async (env) => {
    const oss = setup();
    const store = readable(stores(env, oss).exports);
    for (const file of [csv, copy]) {
      get.mockClear().mockResolvedValueOnce(file.bytes);
      await expect(store.read(file.key)).resolves.toEqual(file.bytes);
      expect(get).toHaveBeenCalledExactlyOnceWith(oss, credential, `exports/${file.key}`);
    }
    get.mockResolvedValueOnce(null);
    await expect(store.read(copy.key)).resolves.toBeNull();
    get.mockRejectedValueOnce(new Error('request failed'));
    await expect(store.read(copy.key)).rejects.toBeInstanceOf(ExportStoreUnavailableError);
  },
);

it('[AC-B1-30e#29] 只有 OSS 导出存储提供 read，键不合法时不读凭据、不请求', async () => {
  const oss = setup();
  for (const env of ['local', 'test'] as const) {
    expect(stores(env, oss).exports).not.toHaveProperty('read');
  }
  for (const env of ['staging', 'prod'] as const) {
    expect(stores(env).exports).not.toHaveProperty('read');
  }
  const store = readable(stores('prod', oss).exports);
  for (const key of ['../exports/file.csv', `exports/${copy.key}`, sheet.key]) {
    await expect(store.read(key)).rejects.toBeInstanceOf(TypeError);
  }
  expect(reads(oss.accessKeyFile)).toBe(0);
  expect(get).not.toHaveBeenCalled();
});

it('[AC-B1-30e#30] 企业微信交付经导出存储读取密封副本，文件缺失时抛错', async () => {
  const oss = setup();
  const store = readable(stores('staging', oss).exports);
  const read = vi.spyOn(store, 'read');
  const source = new URL(
    '../../../../apps/api/src/modules/identity/infra/personal-data-copies.ts',
    import.meta.url,
  );
  const { createDataCopyFileReader } = (await import(source.href)) as {
    createDataCopyFileReader(store: ExportStore): { read(key: string): Promise<Uint8Array> };
  };
  const reader = createDataCopyFileReader(store);
  get.mockResolvedValueOnce(copy.bytes).mockResolvedValueOnce(null);
  await expect(reader.read(copy.key)).resolves.toEqual(copy.bytes);
  expect(read).toHaveBeenCalledExactlyOnceWith(copy.key);
  read.mockClear();
  await expect(reader.read(copy.key)).rejects.toThrow();
  expect(read).toHaveBeenCalledExactlyOnceWith(copy.key);
});

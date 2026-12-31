import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { Clock } from '../clock/index.ts';
import type { RootLogger } from '../logging/index.ts';
import * as sdk from '../media/oss-sdk.ts';
import { createExportStore, ExportStoreUnavailableError } from './index.ts';

vi.mock('../media/oss-sdk.ts');

const KEY = 'data-copies/couli/0199f000-1234-7000-8000-000000000001/run-1.zip';

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'export-oss-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const accessKeyFile = join(dir, 'key.json');
  writeFileSync(accessKeyFile, '{"access_key_id":"unit-id","access_key_secret":"unit-secret"}');
  let now = Date.parse('2026-12-31T00:00:00.000Z');
  const store = createExportStore({
    appEnv: 'staging',
    baseUrl: undefined,
    signingKey: undefined,
    clock: { now: () => new Date(now) } as Clock,
    logger: { warn: () => undefined, debug: () => undefined } as unknown as RootLogger,
    oss: {
      region: 'cn-shanghai',
      bucket: 'unit-private',
      endpoint: 'oss-cn-shanghai.aliyuncs.com',
      cname: false,
      accessKeyFile,
    },
  });
  const expiresAt = new Date(now + 5_000);
  // Time passes while the SDK loads, that is after the first check of expiresAt.
  const loadingTakes = (ms: number) =>
    vi.mocked(sdk.loadOssSdk).mockImplementation(() => {
      now += ms;
      return Promise.resolve(undefined as never);
    });
  vi.mocked(sdk.signPrivateOssUrl).mockReset().mockResolvedValue('https://unit.invalid/x');
  return { store, expiresAt, loadingTakes };
}

it('[AC-B1-30e] the seconds of a link are counted when it is signed, not when it was asked for', async () => {
  const f = fixture();
  f.loadingTakes(1_200);
  await f.store.signedUrl({ key: KEY, expiresAt: f.expiresAt });
  expect(vi.mocked(sdk.signPrivateOssUrl).mock.calls[0]?.[3]).toBe(3);
});

it('[AC-B1-30e] nothing is signed when the time ran out meanwhile', async () => {
  const f = fixture();
  f.loadingTakes(4_500);
  await expect(f.store.signedUrl({ key: KEY, expiresAt: f.expiresAt })).rejects.toBeInstanceOf(
    RangeError,
  );
  expect(sdk.signPrivateOssUrl).not.toHaveBeenCalled();
});

it('[AC-B1-30e] read asks the bucket under exports/ and checks the key first', async () => {
  const f = fixture();
  const get = vi.mocked(sdk.getPrivateOssObject).mockReset().mockResolvedValue(null);
  await expect(f.store.read?.(KEY)).resolves.toBeNull();
  expect(get.mock.calls[0]?.[2]).toBe(`exports/${KEY}`);
  await expect(f.store.read?.('../x')).rejects.toBeInstanceOf(TypeError);
  get.mockRejectedValue(new Error('down'));
  await expect(f.store.read?.(KEY)).rejects.toBeInstanceOf(ExportStoreUnavailableError);
});

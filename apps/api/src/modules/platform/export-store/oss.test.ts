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
  // Time passes inside each signature, the seconds of which were counted before it.
  const signingTakes = (...steps: number[]) =>
    vi
      .mocked(sdk.signPrivateOssUrl)
      .mockReset()
      .mockImplementation((_oss, _credential, _key, seconds) => {
        now += steps.shift() ?? 0;
        return Promise.resolve(`https://unit.invalid/x?seconds=${seconds}`);
      });
  return { store, expiresAt, signingTakes };
}

it('[AC-B1-30e] a link that took too long to sign is signed again for the time left', async () => {
  const f = fixture();
  f.signingTakes(1_200);
  const { url } = await f.store.signedUrl({ key: KEY, expiresAt: f.expiresAt });
  expect(url).toBe('https://unit.invalid/x?seconds=3');
  expect(sdk.signPrivateOssUrl).toHaveBeenCalledTimes(2);
});

it('[AC-B1-30e] no link is given when the time ran out while signing', async () => {
  const f = fixture();
  f.signingTakes(4_500);
  await expect(f.store.signedUrl({ key: KEY, expiresAt: f.expiresAt })).rejects.toBeInstanceOf(
    RangeError,
  );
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

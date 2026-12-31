import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onTestFinished, vi } from 'vitest';
import * as sdk from '../../../../apps/api/src/modules/platform/media/oss-sdk.ts';
import { ExportStoreUnavailableError } from '../../../../apps/api/src/modules/platform/export-store/index.ts';
import { ImportStoreUnavailableError } from '../../../../apps/api/src/modules/platform/import-store/index.ts';
import { HjyIgnoreEvidenceStoreUnavailableError } from '../../../../apps/api/src/modules/union/infra/hjy-ignore-evidence-store.ts';
import { CSV, KEY } from '../export-store/kit.ts';
import { PNG } from '../media/kit.ts';

vi.mock('../../../../apps/api/src/modules/platform/media/oss-sdk.ts');
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  const observed = { open: vi.fn(fs.open), readFile: vi.fn(fs.readFile) };
  return { ...fs, ...observed, default: { ...fs, ...observed } };
});

export const put = vi.mocked(sdk.putPrivateOssObject);
export const get = vi.mocked(sdk.getPrivateOssObject);
export const remove = vi.mocked(sdk.deletePrivateOssObject);
export const sign = vi.mocked(sdk.signPrivateOssUrl);
export const link = 'https://files.example.invalid/hidden?signature=spec-private-signature';
export const credential = {
  accessKeyId: 'synthetic-oss-id',
  accessKeySecret: 'synthetic-oss-secret',
};
export const document = JSON.stringify({
  access_key_id: credential.accessKeyId,
  access_key_secret: credential.accessKeySecret,
});

const id = '0199f000-1234-7000-8000-000000000001';
export const csv = { key: KEY, bytes: CSV, contentType: 'text/csv' } as const;
export const copy = {
  key: `data-copies/brand_a/${id}/run-2.zip`,
  bytes: new Uint8Array([80, 75, 0, 255]),
  contentType: 'application/zip',
} as const;
export const sheet = {
  key: `brand_a/${id}.xlsx`,
  bytes: new Uint8Array([80, 75, 3, 4, 127]),
  contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const;
export const screenshot = {
  key: `union-pids/${id}/0199f000-1234-7000-8000-000000000002.png`,
  bytes: PNG,
  contentType: 'image/png',
} as const;

export function setup(contents: string | null = document) {
  put.mockReset().mockResolvedValue(undefined);
  get.mockReset().mockResolvedValue(sheet.bytes);
  remove.mockReset().mockResolvedValue(undefined);
  sign.mockReset().mockResolvedValue(link);
  const base = fileURLToPath(new URL('../../../../.tmp/', import.meta.url));
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, 'spec-private-oss-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const accessKeyFile = join(dir, 'synthetic-key.json');
  if (contents !== null) writeFileSync(accessKeyFile, contents);
  return {
    region: 'cn-shanghai',
    bucket: 'private-files',
    endpoint: 'files.example.invalid',
    cname: true,
    accessKeyFile,
  };
}

export function reads(file: string) {
  return [...vi.mocked(open).mock.calls, ...vi.mocked(readFile).mock.calls].filter(
    ([path]) => path === file,
  ).length;
}

// 旧适配器的不可用错误作为实际值参与断言，其他异常保持原样。
export function unavailable(error: unknown) {
  if (
    error instanceof ExportStoreUnavailableError ||
    error instanceof ImportStoreUnavailableError ||
    error instanceof HjyIgnoreEvidenceStoreUnavailableError
  ) {
    return error;
  }
  throw error;
}

import { expect, it } from 'vitest';
import type { ExportStore } from '../../platform/index.ts';
import { createDataCopyFileReader } from './personal-data-copies.ts';

const KEY = 'data-copies/couli/0199f000-1234-7000-8000-000000000001/run-1.zip';

function store(read?: ExportStore['read']): ExportStore {
  const unused = () => Promise.reject(new Error('unused'));
  return {
    put: unused,
    signedUrl: unused,
    delete: unused,
    ...(read === undefined ? {} : { read }),
  };
}

it('[AC-B1-30e] a sealed copy in the private bucket is read back for its delivery', async () => {
  const bytes = new Uint8Array([1, 0, 255]);
  const asked: string[] = [];
  const reader = createDataCopyFileReader(
    store((key) => {
      asked.push(key);
      return Promise.resolve(bytes);
    }),
  );
  await expect(reader.read(KEY)).resolves.toEqual(bytes);
  expect(asked).toEqual([KEY]);
});

it('[AC-B1-30e] a missing file, a failing store and a store without reads all throw', async () => {
  await expect(
    createDataCopyFileReader(store(() => Promise.resolve(null))).read(KEY),
  ).rejects.toThrow('missing');
  const failure = new Error('bucket');
  await expect(
    createDataCopyFileReader(store(() => Promise.reject(failure))).read(KEY),
  ).rejects.toBe(failure);
  await expect(createDataCopyFileReader(store()).read(KEY)).rejects.toThrow('cannot read');
});

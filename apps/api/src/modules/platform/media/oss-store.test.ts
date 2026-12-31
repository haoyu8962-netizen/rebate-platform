// The object key of a base URL whose path needs encoding: the real SDK encodes the key once, so the
// request goes to the very URL that is returned. Only the transport is replaced.
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createRootLogger } from '../logging/index.ts';
import { createMediaStore } from './index.ts';

const nodeRequire = createRequire(import.meta.url);
const transport = createRequire(nodeRequire.resolve('ali-oss'))('urllib') as {
  request(url: string): Promise<unknown>;
};

it('[AC-B1-30b] uploads to the returned URL when the base path is not ASCII', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'media-oss-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const accessKeyFile = join(dir, 'key.json');
  writeFileSync(accessKeyFile, '{"access_key_id":"unit-id","access_key_secret":"unit-secret"}');
  const sent = vi
    .spyOn(transport, 'request')
    .mockResolvedValue({ status: 200, headers: {}, data: Buffer.alloc(0), res: {} });
  onTestFinished(() => sent.mockRestore());
  const bytes = new Uint8Array([1, 2, 3]);
  const store = createMediaStore(
    'staging',
    'https://media.example.invalid/图片',
    createRootLogger({ level: 'silent', entry: 'admin', appEnv: 'staging' }),
    {
      region: 'cn-shanghai',
      bucket: 'unit-media',
      endpoint: 'media.example.invalid',
      cname: true,
      accessKeyFile,
    },
  );
  const { url } = await store.put({
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes,
    contentType: 'image/png',
  });
  expect(sent.mock.calls[0]?.[0]).toBe(new URL(url).href);
});

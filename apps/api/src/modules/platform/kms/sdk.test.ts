import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createKmsSdkClient } from './sdk.ts';

// The real packages only: building the client loads them and sends nothing.
it('[AC-B1-30a-U#1] the real SDK and credentials load and give the three calls', async () => {
  const client = await createKmsSdkClient({
    regionId: 'cn-hangzhou',
    endpoint: 'kms-vpc.cn-hangzhou.aliyuncs.com',
    keyId: 'key-unit',
    ramRole: 'role-unit',
  });
  expect(typeof client.getSecretValue).toBe('function');
  expect(typeof client.encrypt).toBe('function');
  expect(typeof client.decrypt).toBe('function');
});

it('[AC-B1-30d-U#10] an access key file gives the three calls with the real packages, no request sent', async () => {
  const root = join(process.cwd(), '.tmp');
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, 'kms-sdk-'));
  const refuse = (): never => {
    throw new Error('no request in a unit test');
  };
  const requests = [
    vi.spyOn(http, 'request').mockImplementation(refuse),
    vi.spyOn(https, 'request').mockImplementation(refuse),
  ];
  try {
    const accessKeyFile = join(directory, 'credential.json');
    writeFileSync(
      accessKeyFile,
      JSON.stringify({ access_key_id: 'unit-id', access_key_secret: 'unit-value' }),
    );
    const client = await createKmsSdkClient({
      regionId: 'cn-hangzhou',
      endpoint: 'kms-vpc.cn-hangzhou.aliyuncs.com',
      keyId: 'key-unit',
      ramRole: '',
      accessKeyFile,
    });
    expect(typeof client.getSecretValue).toBe('function');
    expect(typeof client.encrypt).toBe('function');
    expect(typeof client.decrypt).toBe('function');
    for (const request of requests) expect(request).not.toHaveBeenCalled();
  } finally {
    for (const request of requests) request.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});

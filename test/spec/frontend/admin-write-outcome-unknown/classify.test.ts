import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import {
  AdminApiError,
  LOCAL_ERROR_CODES,
  type AdminApiErrorDetails,
} from '../../../../apps/admin/src/providers/data/index.ts';

const MODULE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../apps/admin/src/providers/data/write-outcome.ts',
);

async function loadClassifier(): Promise<(cause: unknown) => boolean> {
  expect(existsSync(MODULE), 'write-outcome.ts exists').toBe(true);
  const loaded: unknown = await import(/* @vite-ignore */ pathToFileURL(MODULE).href);
  const exports = (loaded ?? {}) as Record<string, unknown>;
  expect(typeof exports['writeOutcomeUnknown']).toBe('function');
  return exports['writeOutcomeUnknown'] as (cause: unknown) => boolean;
}

function error(
  kind: AdminApiErrorDetails['kind'],
  code: number,
  httpStatus: number,
): AdminApiError {
  return new AdminApiError({ kind, code, httpStatus, msg: 'fake reply', data: null });
}

it('[AC-F1-08co-FN#1] 写操作的结果未知', async () => {
  const classify = await loadClassifier();
  const causes = [
    error('network', LOCAL_ERROR_CODES.network, 0),
    error('parse', LOCAL_ERROR_CODES.parse, 200),
    error('parse', LOCAL_ERROR_CODES.parse, 502),
    error('http', LOCAL_ERROR_CODES.http, 202),
    error('http', LOCAL_ERROR_CODES.http, 404),
    error('api', 50001, 500),
    error('api', 50001, 502),
    error('api', 50001, 503),
    error('api', 20001, 502),
    error('api', 10403, 503),
    new Error('x'),
    undefined,
  ];
  for (const cause of causes) expect(classify(cause)).toBe(true);
});

it('[AC-F1-08co-FN#2] 带业务码且 HTTP 小于 500 是明确拒绝', async () => {
  const classify = await loadClassifier();
  for (const [code, status] of [
    [20001, 400],
    [20901, 409],
    [20902, 409],
    [40901, 409],
    [10403, 403],
    [10003, 403],
    [10001, 401],
    [42901, 429],
  ] as const) {
    expect(classify(error('api', code, status)), `HTTP ${status}, code ${code}`).toBe(false);
  }
});

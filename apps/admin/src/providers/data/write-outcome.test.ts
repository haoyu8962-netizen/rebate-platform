import { expect, it } from 'vitest';
import {
  AdminApiError,
  LOCAL_ERROR_CODES,
  LOCAL_MESSAGES,
  type AdminApiErrorDetails,
} from './index.ts';
import { writeOutcomeUnknown } from './write-outcome.ts';

function error(
  kind: AdminApiErrorDetails['kind'],
  code: number,
  httpStatus: number,
  msg = 'test reply',
): AdminApiError {
  return new AdminApiError({ kind, code, httpStatus, msg, data: null });
}

it('[AC-F1-08co-UNIT#1] 不是 AdminApiError 的异常算结果未知', () => {
  expect(writeOutcomeUnknown(new Error('test'))).toBe(true);
  expect(writeOutcomeUnknown(new TypeError('Failed to fetch'))).toBe(true);
  expect(writeOutcomeUnknown(undefined)).toBe(true);
  expect(writeOutcomeUnknown('test')).toBe(true);
});

it('[AC-F1-08co-UNIT#2] 网络中断、读不成外壳、外壳 code=0 但 HTTP 不是 200 都算结果未知', () => {
  expect(writeOutcomeUnknown(error('network', LOCAL_ERROR_CODES.network, 0))).toBe(true);
  expect(writeOutcomeUnknown(error('parse', LOCAL_ERROR_CODES.parse, 200))).toBe(true);
  expect(writeOutcomeUnknown(error('parse', LOCAL_ERROR_CODES.parse, 502))).toBe(true);
  expect(writeOutcomeUnknown(error('http', LOCAL_ERROR_CODES.http, 202))).toBe(true);
  expect(writeOutcomeUnknown(error('http', LOCAL_ERROR_CODES.http, 404))).toBe(true);
});

it('[AC-F1-08co-UNIT#3] 带外壳的回复以 HTTP 500 为界：500 起算结果未知，499 及以下是明确拒绝', () => {
  expect(writeOutcomeUnknown(error('api', 50001, 500))).toBe(true);
  expect(writeOutcomeUnknown(error('api', 50001, 503))).toBe(true);
  // Whatever the code: the status alone decides.
  expect(writeOutcomeUnknown(error('api', 20001, 502))).toBe(true);
  expect(writeOutcomeUnknown(error('api', 50001, 499))).toBe(false);
  expect(writeOutcomeUnknown(error('api', 20001, 400))).toBe(false);
  expect(writeOutcomeUnknown(error('api', 20902, 409))).toBe(false);
  expect(writeOutcomeUnknown(error('api', 10403, 403))).toBe(false);
  expect(writeOutcomeUnknown(error('api', 10003, 403))).toBe(false);
  expect(writeOutcomeUnknown(error('api', 42901, 429))).toBe(false);
});

it('[AC-F1-08co-UNIT#4] 发出前就被拒的请求不算结果未知，数据层包起来的意外异常算', () => {
  expect(
    writeOutcomeUnknown(
      error('request', LOCAL_ERROR_CODES.request, 0, LOCAL_MESSAGES.addressOutsidePrefix),
    ),
  ).toBe(false);
  expect(
    writeOutcomeUnknown(error('request', LOCAL_ERROR_CODES.request, 0, LOCAL_MESSAGES.unexpected)),
  ).toBe(true);
});

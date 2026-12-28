import { expect, it } from 'vitest';
import { AdminApiError } from '../../providers/data/index.ts';
import { UnreadableAnswer } from './model.ts';
import {
  draftEndingOf,
  hasExpired,
  publishCheckFailure,
  publishCheckOf,
  publishFailureOf,
  timeLeft,
} from './outcome.ts';

const api = (code: number, data: unknown = null, httpStatus = 400): AdminApiError =>
  new AdminApiError({ kind: 'api', code, msg: '', httpStatus, data });

it.each([
  ['没有回应', new Error('offline'), { kind: 'unknown' }],
  ['回答读不出', new UnreadableAnswer(), { kind: 'unknown' }],
  ['服务端错误', api(50001, null, 500), { kind: 'unknown' }],
  ['服务端错误码但 HTTP 200', api(50001, null, 200), { kind: 'unknown' }],
  ['基准已变', api(20902, { reason: 'base_version_changed' }), { kind: 'baseChanged' }],
  ['试算过期', api(20902, { reason: 'trial_expired' }), { kind: 'trial', lapse: 'expired' }],
  [
    '样本变化',
    api(20902, { reason: 'trial_sample_changed' }),
    { kind: 'trial', lapse: 'sampleChanged' },
  ],
  ['试算号不属于草稿', api(20001, { fields: ['trial_id'] }), { kind: 'trial', lapse: 'mismatch' }],
  [
    '内容不再合格',
    api(20001, { fields: ['effective_from'], reason: 'commission_rule_invalid' }),
    { kind: 'invalid' },
  ],
  ['状态已变', api(20902), { kind: 'draft', ending: 'stateChanged' }],
  ['已删除', api(20001, { fields: ['rule_version_id'] }), { kind: 'draft', ending: 'gone' }],
  ['没有权限', api(10403), { kind: 'draft', ending: 'forbidden' }],
  ['太频繁', api(42901, null, 429), { kind: 'refused' }],
] as const)('[F1-08cl-UNIT#5] 发布没有成功：%s', (_case, cause, failure) => {
  expect(publishFailureOf(cause)).toEqual(failure);
});

it('[F1-08cl-UNIT#6] 结果未知后只按版本自己的状态判断；读不到就仍是未知', () => {
  expect(publishCheckOf('published')).toBe('published');
  expect(publishCheckOf('draft')).toBe('notPublished');
  expect(publishCheckOf('revoked')).toBe('revoked');
  expect(publishCheckFailure(api(20001, { fields: ['rule_version_id'] }))).toBe('gone');
  expect(publishCheckFailure(new Error('offline'))).toBe('unknown');
  expect(publishCheckFailure(api(50001, null, 500))).toBe('unknown');
});

it('[F1-08cl-UNIT#7] 基准已变、试算作废都不算草稿失效', () => {
  expect(draftEndingOf(api(20902, { reason: 'base_version_changed' }))).toBeUndefined();
  expect(draftEndingOf(api(20902, { reason: 'trial_expired' }))).toBeUndefined();
  expect(draftEndingOf(api(20902, { reason: 'something_new' }))).toBe('stateChanged');
  expect(draftEndingOf(new Error('offline'))).toBeUndefined();
});

it('[F1-08cl-UNIT#8] 剩余时间按秒进位，到点即过期', () => {
  const at = '2026-03-24T00:10:00+08:00';
  const end = Date.parse(at);
  expect(timeLeft(at, end - 600_000)).toBe('10:00');
  expect(timeLeft(at, end - 59_001)).toBe('01:00');
  expect(timeLeft(at, end + 5_000)).toBe('00:00');
  expect(hasExpired(at, end - 1)).toBe(false);
  expect(hasExpired(at, end)).toBe(true);
});

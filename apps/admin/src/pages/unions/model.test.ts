import { expect, it } from 'vitest';
import {
  attentionFirst,
  needsAttention,
  outcomeUnknown,
  refusalType,
  type UnionAccount,
} from './model.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { unionsTexts as t } from '../../texts/unions.ts';

function account(id: string, auth_status: string, last_probe_ok: boolean | null): UnionAccount {
  return { union_account_id: id, auth_status, last_probe_ok } as UnionAccount;
}

it('[AC-ADMUI-SY7-UNIT#1] 授权不正常或探测失效的账号算要处理并排在前面，其余保持原顺序', () => {
  const rows = [
    account('ok', 'active', true),
    account('unprobed', 'active', null),
    account('expiring', 'expiring', true),
    account('probe-failed', 'active', false),
    account('expired', 'expired', false),
  ];
  expect(rows.map(needsAttention)).toEqual([false, false, true, true, true]);
  expect(attentionFirst(rows).map((row) => row.union_account_id)).toEqual([
    'expiring',
    'probe-failed',
    'expired',
    'ok',
    'unprobed',
  ]);
});

it('[AC-ADMUI-SY7-UNIT#2] 结果未知用警告色，明确被拒绝用错误色', () => {
  expect(refusalType(t.networkUnknown)).toBe('warning');
  expect(refusalType(t.failed)).toBe('error');
});

it('[AC-ADMUI-SY7-UNIT#3] 写请求断网或服务端 5xx 算结果未知，明确拒绝不算', () => {
  const api = (code: number, httpStatus: number) =>
    new AdminApiError({ kind: 'api', code, msg: '', data: null, httpStatus });
  expect(outcomeUnknown(new TypeError('offline'))).toBe(true);
  expect(outcomeUnknown(api(50000, 500))).toBe(true);
  expect(outcomeUnknown(api(20001, 200))).toBe(false);
  expect(outcomeUnknown(api(10403, 200))).toBe(false);
});

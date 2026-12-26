// 后台体验（e-bills）单元测试：导出记录的页签、来源页面、发起日期与页码的地址还原（X-1）。
import { expect, it } from 'vitest';
import { AdminApiError } from '../../providers/data/index.ts';
import { expiresSoon, listStart, outcomeUnknown, type ExportRow } from './model.ts';

it('[AC-ADMUX-X-1-UNIT#6] 导出记录：地址里的页签、来源页面、日期区间与页码原样还原', () => {
  expect(
    listStart({
      status: 'failed',
      resource: 'audit_logs',
      from: '2026-10-01',
      to: '2026-10-19',
      page: '2',
    }),
  ).toEqual({
    status: 'failed',
    resource: 'audit_logs',
    from: '2026-10-01',
    to: '2026-10-19',
    page: 2,
  });
});

it('[AC-ADMUX-X-1-UNIT#7] 导出记录：未知页签与来源、写错或颠倒的日期不认', () => {
  expect(listStart({ status: 'lost', resource: 'nope', from: '2026-13-01', page: 'x' })).toEqual({
    status: 'all',
    resource: 'all',
    from: undefined,
    to: undefined,
    page: 1,
  });
  expect(listStart({ from: '2026-10-19', to: '2026-10-01' })).toMatchObject({
    from: undefined,
    to: undefined,
  });
});

it('[AC-ADMUI-SY6-UNIT#1] 只有还能下载、且不足三小时就过期的任务才算即将过期', () => {
  const now = Date.parse('2026-10-20T10:00:00+08:00');
  const row = (status: 'done' | 'failed', expires_at: string | null) =>
    ({ status, expires_at }) as ExportRow;
  expect(expiresSoon(row('done', '2026-10-20T12:59:59+08:00'), now)).toBe(true);
  expect(expiresSoon(row('done', '2026-10-20T13:00:00+08:00'), now)).toBe(false);
  expect(expiresSoon(row('done', '2026-10-20T10:00:00+08:00'), now)).toBe(false);
  expect(expiresSoon(row('done', null), now)).toBe(false);
  expect(expiresSoon(row('failed', '2026-10-20T12:00:00+08:00'), now)).toBe(false);
});

it('[AC-ADMUI-SY6-UNIT#2] 重试断网或服务端 5xx 算结果未知，明确拒绝不算', () => {
  const api = (code: number, httpStatus: number) =>
    new AdminApiError({ kind: 'api', code, msg: '', data: null, httpStatus });
  expect(outcomeUnknown(new TypeError('offline'))).toBe(true);
  expect(outcomeUnknown(api(50000, 500))).toBe(true);
  expect(outcomeUnknown(api(20001, 200))).toBe(false);
  expect(outcomeUnknown(api(10403, 200))).toBe(false);
});

// 后台体验（e-bills）单元测试：导出记录的页签、来源页面、发起日期与页码的地址还原（X-1）。
import { expect, it } from 'vitest';
import { listStart } from './model.ts';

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

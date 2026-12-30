// F1-08czb UNIT#2: the return-target dot-segment check does not catch a.b, .hidden and the like;
// added to the repo by F1-08czd.
import { expect, it } from 'vitest';
import { returnTargetOf } from './App.tsx';
import { createAccessControl } from './providers/access-control/index.ts';
import { selectAdminMenuGroups } from './resources/index.ts';

function back(
  pathname: string,
  search = '',
  account: { isSuper: boolean; permissions: string[] } = { isSuper: true, permissions: [] },
): string | undefined {
  return returnTargetOf(
    { pathname, search },
    selectAdminMenuGroups(account),
    createAccessControl(account),
  );
}

it('[AC-F1-08czb-UNIT#2] returnTargetOf refuses any `.` or `..` segment, plain or %2e-encoded in any case', () => {
  for (const pathname of [
    '/.',
    '/..',
    '/audit-logs/.',
    '/audit-logs/..',
    '/audit-logs/./example',
    '/audit-logs/../ledger',
    '/audit-logs/%2e',
    '/audit-logs/%2E',
    '/audit-logs/%2e%2e',
    '/audit-logs/%2E%2e',
    '/audit-logs/.%2E',
    '/audit-logs/%2e./example',
    '/ledger/%2E%2E/withdrawals',
  ])
    expect(back(pathname), pathname).toBeUndefined();
});

it('[AC-F1-08czb-UNIT#2] a dot inside a segment is not a dot segment: judged as before', () => {
  expect(back('/audit-logs/a.b')).toBe('/audit-logs/a.b');
  expect(back('/audit-logs/.hidden')).toBe('/audit-logs/.hidden');
  // Two segments are no audit record: judged by the menu, exactly as without the dot.
  expect(back('/audit-logs/x/.hidden')).toBe(back('/audit-logs/x/hidden'));
  expect(back('/audit-logs/...')).toBe('/audit-logs/...');
  expect(back('/audit-logs/%2e%2e%2e')).toBe('/audit-logs/%2e%2e%2e');
  expect(back('/ledger', '?q=..')).toBe('/ledger?q=..');
  // The other refusals stay.
  expect(back('/audit-logs/a\\b')).toBeUndefined();
  expect(back('//ledger')).toBeUndefined();
  expect(back('/ledger:x')).toBeUndefined();
});

it('[F1-10m-REVIEW-UNIT#6] 只有补差权限的账号登录后不回到账单详情（读不了），列表可以', () => {
  const account = { isSuper: false, permissions: ['fund.settle_adjust'] };
  expect(back('/settle-bills/0199a3b4', '', account)).toBeUndefined();
  expect(back('/settle-bills', '', account)).toBe('/settle-bills');
});

it('[F1-10m-REVIEW-UNIT#10] 只有 order.claim 的账号登录后可以回到维权/违规导入，不能回到订单查询', () => {
  const account = { isSuper: false, permissions: ['order.claim'] };
  expect(back('/orders', '?view=rights-imports', account)).toBe('/orders?view=rights-imports');
  expect(back('/orders', '', account)).toBeUndefined();
  const viewer = { isSuper: false, permissions: ['risk.blocklist'] };
  expect(back('/orders', '?view=rights-imports', viewer)).toBeUndefined();
});

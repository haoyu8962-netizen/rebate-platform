// 后台体验（e-bills）单元测试：操作日志已查询条件（按原样）与页码的地址读写（X-1）。
import { expect, it } from 'vitest';
import { EMPTY_DRAFT, addressOf, listStart } from './model.ts';

const PERMISSIONS = ['risk.ban', 'export'];

it('[AC-ADMUX-X-1-UNIT#8] 操作日志：已查询的条件按原样写进地址，空白与第 1 页不写', () => {
  expect(addressOf({ ...EMPTY_DRAFT, targetType: ' user ', from: '2026-10-19' }, 1)).toEqual({
    actor: undefined,
    target_type: 'user',
    target_id: undefined,
    permission: undefined,
    from: '2026-10-19',
    to: undefined,
    page: undefined,
  });
  expect(addressOf(EMPTY_DRAFT, 3).page).toBe('3');
});

it('[AC-ADMUX-X-1-UNIT#9] 操作日志：地址里的条件还原为草稿与查询条件；时间写错或权限点未知时整组不认', () => {
  const start = listStart(
    { target_type: 'custom', permission: 'risk.ban', from: '2026-10-19', page: '2' },
    PERMISSIONS,
  );
  expect(start.draft).toEqual({
    ...EMPTY_DRAFT,
    targetType: 'custom',
    permission: 'risk.ban',
    from: '2026-10-19',
  });
  expect(start.filters).toEqual({
    target_type: 'custom',
    permission: 'risk.ban',
    from: '2026-10-19T00:00:00+08:00',
  });
  expect(start.page).toBe(2);
  expect(listStart({ from: '昨天' }, PERMISSIONS)).toEqual({
    draft: EMPTY_DRAFT,
    filters: {},
    page: 1,
  });
  expect(listStart({ permission: 'made.up' }, PERMISSIONS).filters).toEqual({});
});

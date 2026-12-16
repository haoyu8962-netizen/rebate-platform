import { expect, it } from 'vitest';
import { detailUserIdOf, listSearchOf } from './model.ts';

const UID = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c01';

it('[AC-ADMUX-B-1-UNIT#1] 详情地址只认 UID：手机号、带 @ 的值和空值都不当用户详情', () => {
  expect(detailUserIdOf(`?user_id=${UID}&page=2`)).toBe(UID);
  expect(detailUserIdOf('?user_id=13800005678')).toBeUndefined();
  expect(detailUserIdOf('?user_id=8613800005678')).toBeUndefined();
  expect(detailUserIdOf('?user_id=a%40b.com')).toBeUndefined();
  expect(detailUserIdOf('?user_id=')).toBeUndefined();
  expect(detailUserIdOf('?page=2')).toBeUndefined();
});

it('[AC-ADMUX-B-1-UNIT#2] 列表地址只写非默认的风控筛选和页码，详情地址在前面加 user_id', () => {
  expect(listSearchOf({ page: 1, risk: 'all' })).toBe('');
  expect(listSearchOf({ page: 2, risk: 'normal' })).toBe('?risk_state=normal&page=2');
  expect(listSearchOf({ page: 3, risk: 'all' }, UID)).toBe(`?user_id=${UID}&page=3`);
});

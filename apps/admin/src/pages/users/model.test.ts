import { expect, it, vi } from 'vitest';
import { AdminApiError } from '../../providers/data/index.ts';
import { usersTexts } from '../../texts/users.ts';
import {
  RISK_STATES,
  detailUserIdOf,
  listSearchOf,
  nextHanded,
  pageOf,
  revealErrorText,
  riskLabel,
  type UserDetail,
} from './model.ts';
import { failureOf } from './relations/parts.tsx';

// BR-TEXT-25: risk state names are compared with the console dictionary's default file itself.
const loaded = import.meta.glob<{ readonly texts: Readonly<Record<string, string>> }>(
  '../../../../../contracts/texts.admin.default.json',
  { eager: true, import: 'default' },
);
const dictionary: Readonly<Record<string, string>> = Object.values(loaded)[0]?.texts ?? {};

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

it('[AC-ADMUX-S2-2-UNIT#1] 查找命中带来的详情只用于第一次进入的条目，换到别的条目即丢弃，回来重新读', () => {
  const detail = { user_id: UID } as UserDetail;
  const fresh = { userId: UID, detail };
  // Before the detail entry is shown (still on the list): kept as it is.
  expect(nextHanded(fresh, undefined, 'list')).toBe(fresh);
  // The first detail entry of that user binds it.
  const bound = nextHanded(fresh, UID, 'B');
  expect(bound).toEqual({ userId: UID, detail, key: 'B' });
  // While that entry is shown: unchanged (same object, no state update).
  expect(nextHanded(bound, UID, 'B')).toBe(bound);
  // Back to the list: dropped; forward to B again then has nothing handed (the detail is read).
  expect(nextHanded(bound, undefined, 'list')).toBeUndefined();
  // Another detail entry of the same user (a later opening) does not use it either.
  expect(nextHanded(bound, UID, 'C')).toBeUndefined();
  expect(nextHanded(undefined, UID, 'B')).toBeUndefined();
});

it('[AC-F1-08czi-UNIT#1] 风控状态名取后台字典，字典里没有的状态编码照原样显示、不是空白', () => {
  for (const state of RISK_STATES) {
    const name = dictionary[`admin_dict.risk_state.${state}`];
    expect(name, state).toBeTruthy();
    expect(riskLabel(state)).toBe(name);
  }
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(riskLabel('under_review')).toBe('under_review');
  } finally {
    warn.mockRestore();
  }
});

it('地址里的页码只认不小于 1 的整数，其余都是第 1 页', () => {
  expect(pageOf('3')).toBe(3);
  for (const value of [undefined, '', '0', '-1', '1.5', 'x']) expect(pageOf(value)).toBe(1);
});

it('写操作断网或 5xx 提示结果未知，服务端明确拒绝仍提示原来的失败', () => {
  const error = (kind: 'network' | 'http' | 'api', code: number, httpStatus: number) =>
    new AdminApiError({ kind, code, httpStatus, msg: '', data: null });
  const r = usersTexts.relations;
  for (const cause of [error('network', 0, 0), error('http', 0, 502), error('api', 50000, 500)]) {
    expect(failureOf(cause)).toEqual({ unknown: true, text: r.unknown });
    expect(revealErrorText(cause)).toBe(usersTexts.reveal.unknown);
  }
  expect(failureOf(error('api', 10403, 403))).toEqual({ unknown: false, text: r.forbidden });
  expect(failureOf(error('api', 20001, 400))).toEqual({ unknown: false, text: r.failed });
  expect(revealErrorText(error('api', 10403, 403))).toBe(usersTexts.reveal.forbidden);
});

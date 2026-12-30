import { expect, it } from 'vitest';
import { searchDefaultWordSaveCheck } from './search-default-word-save-check.ts';

const KEY = 'search.default_word';
const refused = (value: unknown) =>
  searchDefaultWordSaveCheck().refusals(new Map(), new Map([[KEY, value]]));

it.each(['洗衣液', '词'.repeat(20), '😀'.repeat(20), null])(
  '[AC-B1-36#u11] 默认词 %j 可存（null 即清空，长度按码点）',
  (value) => {
    expect(refused(value)).toEqual([]);
  },
);

it.each(['', '   ', '　', '词'.repeat(21), '全网最低', 1])(
  '[AC-B1-36#u12] 默认词 %j 拒绝',
  (value) => {
    expect(refused(value)).toEqual([KEY]);
  },
);

it('[AC-B1-36#u13] 没写默认词的保存不受影响', () => {
  expect(searchDefaultWordSaveCheck().refusals(new Map([[KEY, '全网最低']]), new Map())).toEqual(
    [],
  );
});

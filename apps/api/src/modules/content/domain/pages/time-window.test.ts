import { expect, it } from 'vitest';
import { sectionAt } from './time-window.ts';

const at = (clock: string) => `2026-11-11T${clock}+08:00`;
const NOW = new Date(at('12:00:00'));
const grid = (items: unknown[], extra: object = {}) => ({
  id: 'g',
  type: 'icon_grid',
  data_source: { kind: 'static', items },
  ...extra,
});

it.each([
  ['没有起止', {}, true],
  ['正好到开始时刻', { start_at: at('12:00:00') }, true],
  ['还没到开始时刻', { start_at: at('12:00:01') }, false],
  ['结束前一秒', { end_at: at('12:00:01') }, true],
  ['正好到结束时刻', { end_at: at('12:00:00') }, false],
  ['开始时刻读不懂', { start_at: 'soon' }, false],
  ['结束时刻不是字符串', { end_at: 1 }, false],
])('[AC-B1-36#u1] 区间左闭右开，section 与条目同一口径：%s', (_label, range, live) => {
  const section = grid([{ title: 'a' }], range);
  expect(sectionAt(section, NOW)).toEqual(live ? section : null);
  const items = [{ title: 'keep' }, { title: 'timed', ...range }];
  expect(sectionAt(grid(items), NOW)).toEqual(grid(live ? items : [items[0]]));
});

it('[AC-B1-36#u2] 条目全部不在区间内时不下发该 section；本来就没有条目的照发', () => {
  const past = { title: 'a', end_at: at('11:00:00') };
  expect(sectionAt(grid([past, past]), NOW)).toBeNull();
  const popup = { ...grid([]), type: 'popup' };
  expect(sectionAt(popup, NOW)).toEqual(popup);
});

it('[AC-B1-36#u3] 静态公告条按 props.items 逐条过滤', () => {
  const notice = (items: unknown[]) => ({
    id: 'n',
    type: 'notice_bar',
    props: { items, interval_ms: 3000 },
    data_source: { kind: 'static' },
  });
  const items = [{ text: 'old', end_at: at('11:00:00') }, { text: 'now' }];
  expect(sectionAt(notice(items), NOW)).toEqual(notice([items[1]]));
  expect(sectionAt(notice([items[0]]), NOW)).toBeNull();
});

it('[AC-B1-36#u4] 徽标到期只去掉徽标、条目保留，且不改传入的对象', () => {
  const items = [
    { title: 'a', badge: { kind: 'dot', expire_at: at('12:00:00') } },
    { title: 'b', badge: { kind: 'dot', expire_at: at('12:00:01') } },
  ];
  const section = grid(items);
  const before = structuredClone(section);
  expect(sectionAt(section, NOW)).toEqual(grid([{ title: 'a' }, items[1]]));
  expect(section).toEqual(before);
});

it.each([
  ['还差 100 微秒到开始', { start_at: at('12:00:00.000100') }, false],
  ['还差 100 微秒到结束', { end_at: at('12:00:00.0001') }, true],
  ['开始时刻早 1 微秒', { start_at: at('11:59:59.999999') }, true],
  ['结束时刻早 1 微秒', { end_at: at('11:59:59.999999') }, false],
])('[AC-B1-36#u31] 下发过滤按微秒比较：%s', (_label, range, live) => {
  const section = grid([{ title: 'a' }], range);
  expect(sectionAt(section, NOW)).toEqual(live ? section : null);
});

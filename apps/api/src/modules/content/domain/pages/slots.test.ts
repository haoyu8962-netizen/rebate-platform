import { expect, it } from 'vitest';
import { slotFields, type SlotRules } from './slots.ts';

const at = (day: number) => `2026-11-${String(day).padStart(2, '0')}T00:00:00+08:00`;
const RULES: SlotRules = { textAllowed: (text) => text !== '禁', targets: null };
const ITEM = 'sections.0.data_source.items.0';
const page = (section: object, item: object = {}) => [
  { id: 's', type: 'icon_grid', ...section, data_source: { kind: 'static', items: [item] } },
];

it.each([
  ['section 起止颠倒', { start_at: at(3), end_at: at(2) }, {}, ['sections.0.end_at']],
  ['section 起止相等', { start_at: at(3), end_at: at(3) }, {}, ['sections.0.end_at']],
  ['条目起止颠倒', {}, { start_at: at(3), end_at: at(2) }, [`${ITEM}.end_at`]],
  ['条目早于 section', { start_at: at(3) }, { start_at: at(2) }, [`${ITEM}.start_at`]],
  ['条目晚于 section', { end_at: at(5) }, { end_at: at(6) }, [`${ITEM}.end_at`]],
  ['只填开始，已在 section 结束后', { end_at: at(5) }, { start_at: at(5) }, [`${ITEM}.start_at`]],
  ['只填结束，还在 section 开始前', { start_at: at(3) }, { end_at: at(3) }, [`${ITEM}.end_at`]],
  [
    'section 自己颠倒时条目不重复报',
    { start_at: at(9), end_at: at(1) },
    { end_at: at(4) },
    ['sections.0.end_at'],
  ],
  ['时刻读不懂', { start_at: 'soon' }, {}, ['sections.0.start_at']],
])('[AC-B1-36#u5] 起止时间：%s', (_label, section, item, fields) => {
  expect(slotFields(page(section, item), RULES)).toEqual(fields);
});

it('[AC-B1-36#u6] 条目区间等于或落在 section 区间内、缺一端沿用 section 的，放行', () => {
  const range = { start_at: at(1), end_at: at(9) };
  for (const item of [{}, range, { start_at: at(2) }, { end_at: at(8) }]) {
    expect(slotFields(page(range, item), RULES)).toEqual([]);
  }
});

it('[AC-B1-36#u7] 徽标文字含禁用词定位 badge.text', () => {
  expect(slotFields(page({}, { badge: { kind: 'text', text: '禁' } }), RULES)).toEqual([
    `${ITEM}.badge.text`,
  ]);
  expect(slotFields(page({}, { badge: { kind: 'text', text: '新' } }), RULES)).toEqual([]);
});

const TARGETS: SlotRules = {
  ...RULES,
  targets: {
    routes: {
      inApp: (route) => route !== 'InviteLink',
      fits: (_route, params) => params?.['bad'] === undefined,
    },
    webPageAllowed: (url) => url === 'https://h5.test/a',
    iconMatches: (url, sha256) => url.includes(sha256),
  },
};

it.each([
  ['非 in_app 路由', { route: 'InviteLink' }],
  ['参数不合', { route: 'Help', params: { bad: 1 } }],
  ['WebPage 不在白名单', { route: 'WebPage', params: { url: 'https://other.test/' } }],
  ['WebPage 缺 url', { route: 'WebPage' }],
])('[AC-B1-36#u8] 跳转目标 %s：条目与「更多」都定位到跳转字段，首页不加这条', (_label, target) => {
  const sections = page({ props: { more_action: target } }, { action: target });
  expect(slotFields(sections, TARGETS)).toEqual(['sections.0.props.more_action', `${ITEM}.action`]);
  expect(slotFields(sections, RULES)).toEqual([]);
});

it('[AC-B1-36#u9] 图标地址与摘要对不上定位 icon；合格的跳转与图标放行', () => {
  const action = { route: 'WebPage', params: { url: 'https://h5.test/a' } };
  const icon = (sha256: string) => ({ url: 'https://m.test/aa.png', sha256 });
  expect(slotFields(page({}, { action, icon: icon('bb') }), TARGETS)).toEqual([`${ITEM}.icon`]);
  expect(slotFields(page({}, { action, icon: icon('aa') }), TARGETS)).toEqual([]);
});

it('[AC-B1-36#u10] 形状不对的内容留给 schema 报，不抛错', () => {
  for (const value of [null, 'x', [null], [{ data_source: { items: [null, 1] } }]]) {
    expect(slotFields(value, TARGETS)).toEqual([]);
  }
});

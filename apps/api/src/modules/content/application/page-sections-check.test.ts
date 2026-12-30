import { expect, it } from 'vitest';
import { mediaUrlOf } from '../../platform/index.ts';
import {
  mergeFields,
  sectionEnvelopeFields,
  shapeIssueFields,
} from '../domain/pages/admin-sections.ts';
import { homeSectionsSchema } from '../infra/home-schema.ts';
import { createPageSectionsCheck } from './page-sections-check.ts';

const check = createPageSectionsCheck(homeSectionsSchema());
const ACTION = 'sections.0.data_source.items.0.action';
const banner = (id = 'banner_a', action: object = { route: 'Help' }) => ({
  id,
  type: 'banner',
  version: 1,
  data_source: { kind: 'static', items: [{ action }] },
});

it('[AC-F1-09f] shape errors become dotted paths; if-wrappers dropped, required / additional named', () => {
  expect(
    shapeIssueFields([
      { keyword: 'pattern', instancePath: '/sections/0/id', params: {} },
      { keyword: 'if', instancePath: '/sections/0', params: { failingKeyword: 'then' } },
      { keyword: 'required', instancePath: '/sections/1', params: { missingProperty: 'id' } },
      {
        keyword: 'additionalProperties',
        instancePath: '/sections/2/data_source',
        params: { additionalProperty: 'platforms' },
      },
      { keyword: 'oneOf', instancePath: '/sections/3', params: { passingSchemas: null } },
      { keyword: 'contains', instancePath: '/sections', params: {} },
      { keyword: 'type', instancePath: '/sections/4/a~1b', params: {} },
    ]),
  ).toEqual([
    'sections.0.id',
    'sections.1.id',
    'sections.2.data_source.platforms',
    'sections',
    'sections.4.a/b',
  ]);
});

it('[AC-F1-09f] duplicate ids and unregistered types are named; merge keeps first occurrence', () => {
  expect(
    sectionEnvelopeFields(
      [{ id: 'a', type: 'banner' }, { id: 'a', type: 'mystery' }, null],
      new Set(['banner']),
    ),
  ).toEqual(['sections.1.id', 'sections.1.type']);
  expect(sectionEnvelopeFields('x', new Set())).toEqual(['sections']);
  expect(mergeFields(['a', 'b'], ['b', 'c'], ['a'])).toEqual(['a', 'b', 'c']);
});

it('[AC-F1-09f] a registered banner with a plain route passes both validators', () => {
  expect(check([banner()], true)).toEqual([]);
  expect(check([], true)).toEqual([]);
  expect(check([banner('w', { route: 'Withdraw' })], true)).toEqual([]);
});

it('[AC-F1-09f] shape and business errors are merged, each path once', () => {
  const fields = check([banner('bad.id', { route: 'Withdraw', params: 42 })], true);
  expect(fields).toEqual(expect.arrayContaining(['sections.0.id', `${ACTION}.params`]));
  expect(new Set(fields).size).toBe(fields.length);
});

it('[AC-F1-09f] business-only errors stay exact (funds route params, unknown route)', () => {
  expect(check([banner('f', { route: 'Withdraw', params: { from: 'home' } })], true)).toEqual([
    `${ACTION}.params`,
  ]);
  expect(check([banner('u', { route: 'MissingSyntheticRoute' })], true)).toEqual([
    `${ACTION}.route`,
  ]);
});

it('[AC-F1-09f] home-schema-only rules: missing id, two popups, duplicate id, unknown type', () => {
  expect(check([{ type: 'banner', version: 1 }], true)).toContain('sections.0.id');
  expect(
    check(
      [
        { ...banner('one'), type: 'popup' },
        { ...banner('two'), type: 'popup' },
      ],
      true,
    ),
  ).toContain('sections');
  expect(check([banner('dup'), banner('dup')], true)).toEqual(['sections.1.id']);
  expect(check([{ id: 'x', type: 'mystery_card', version: 1 }], true)).toEqual(['sections.0.type']);
});

const SHA = 'a'.repeat(64);
const MEDIA = 'https://media.example.test';
const slotCheck = createPageSectionsCheck(homeSectionsSchema(), MEDIA);
const slotPage = (
  key: string,
  bridgeOrigins?: unknown,
  h5BaseUrl: unknown = 'https://h5.test/m',
) => ({
  key,
  h5BaseUrl,
  bridgeOrigins,
});
const web = (url: string) => ({ route: 'WebPage', params: { url } });
const more = (action: object, icon = mediaUrlOf(MEDIA, SHA, 'png')) => [
  {
    id: 'more_services',
    type: 'icon_grid',
    version: 1,
    props: { columns: 4 },
    data_source: {
      kind: 'static',
      items: [{ title: '说明', icon: { url: icon, sha256: SHA }, action }],
    },
  },
];
const top = (action: object) => [
  {
    id: 'search_top',
    type: 'banner',
    version: 1,
    props: { height_ratio: 0.25 },
    data_source: { kind: 'static', items: [{ image: 'https://example.com/a.png', action }] },
  },
];

it('[AC-B1-36#u18] me / search 按各自的准入定义校验，不能互换，空页可存', () => {
  expect(slotCheck(more({ route: 'Help' }), true, slotPage('me'))).toEqual([]);
  expect(slotCheck(top({ route: 'Help' }), true, slotPage('search'))).toEqual([]);
  expect(slotCheck(more({ route: 'Help' }), true, slotPage('search'))).not.toEqual([]);
  expect(slotCheck(top({ route: 'Help' }), true, slotPage('me'))).not.toEqual([]);
  expect(slotCheck([], true, slotPage('me'))).toEqual([]);
});

it.each([{ route: 'Wallet' }, { route: 'ExternalPage', params: { url: 'https://a.test/' } }])(
  '[AC-B1-36#u19] 核心入口与外链 %j 在 me 上拒绝，首页原检查不变',
  (action) => {
    expect(slotCheck(more(action), true, slotPage('me'))).not.toEqual([]);
    expect(slotCheck([banner('b', action)], true)).toEqual([]);
  },
);

it('[AC-B1-36#u20] WebPage 只放行白名单来源；白名单没配或不可用只认 h5_base_url，它也不可用就全拒', () => {
  const both = { origins: ['https://h5.test', 'https://act.test'] };
  const allowed = (url: string, page: ReturnType<typeof slotPage>) => {
    const fields = slotCheck(top(web(url)), true, page);
    if (fields.length > 0) expect(fields).toContain(ACTION);
    return fields.length === 0;
  };
  expect(allowed('https://act.test/a', slotPage('search', both))).toBe(true);
  expect(allowed('https://h5.test/a', slotPage('search'))).toBe(true);
  expect(allowed('https://act.test/a', slotPage('search'))).toBe(false);
  expect(allowed('https://act.test/a', slotPage('search', { origins: ['*'] }))).toBe(false);
  expect(allowed('https://h5.test.evil.test/', slotPage('search', both))).toBe(false);
  expect(allowed('https://h5.test@evil.test/', slotPage('search', both))).toBe(false);
  expect(allowed('https://h5 .test/a', slotPage('search', both))).toBe(false);
  expect(allowed('https://h5.test/a', slotPage('search', both, null))).toBe(false);
});

it('[AC-B1-36#u21] 图标地址必须是摘要对应的媒体地址；徽标禁用词各页都拒', () => {
  const other = `https://other.example.test/${SHA}.png`;
  expect(slotCheck(more({ route: 'Help' }, other), true, slotPage('me'))).toEqual([
    'sections.0.data_source.items.0.icon',
  ]);
  const badge = { badge: { kind: 'text', text: '返现' }, image: 'https://example.com/a.png' };
  const grid = {
    ...banner('grid'),
    type: 'icon_grid',
    data_source: { kind: 'static', items: [{ ...badge, title: 'a', action: { route: 'Help' } }] },
  };
  expect(slotCheck([grid], true)).toContain('sections.0.data_source.items.0.badge.text');
});

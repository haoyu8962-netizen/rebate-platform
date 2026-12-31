// What the forms change in the sections, and what they leave as it is.
import { expect, it } from 'vitest';
import routesText from '../../../../../../contracts/routes.json?raw';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import {
  firstAction,
  moved,
  placeAfterMove,
  renumber,
  stillRefused,
  withFirstAction,
  withItems,
  withKey,
  withProp,
  type Json,
} from './convert.ts';
import {
  SLOTS,
  blockingErrors,
  newSection,
  placeOfNew,
  positionOf,
  slotErrors,
  slotOf,
} from './slots.ts';
import { TARGET_ROUTES, targetErrors, type ParamRule } from './target.ts';

const t = homeConfigTexts.slots;
const slot = (kind: string) => SLOTS.find((one) => one.kind === kind)!;
const BANNER: Json = {
  id: 'hero',
  type: 'banner',
  version: 1,
  later: { kept: [1] },
  props: { height_ratio: 0.4, autoplay_ms: 4000 },
  data_source: {
    kind: 'static',
    other: true,
    items: [{ image: 'I', alt: 'a', extra: null, action: { route: 'Rules', more: 1 } }],
  },
};

it('[AC-F1-16a#1] 表单不认识的键原样保留，改一处只变一处', () => {
  expect(withProp(BANNER, 'autoplay_ms', 3000)).toEqual({
    ...BANNER,
    props: { height_ratio: 0.4, autoplay_ms: 3000 },
  });
  expect(withItems(BANNER, [])).toEqual({
    ...BANNER,
    data_source: { kind: 'static', other: true, items: [] },
  });
  const popup = { type: 'popup', data_source: { kind: 'static', items: [{ note: 1 }] } };
  const target = { route: 'Rules' };
  const filled = withFirstAction(popup, target);
  expect(filled['data_source']).toEqual({ kind: 'static', items: [{ note: 1, action: target }] });
  expect(withFirstAction(filled, undefined)).toEqual(popup);
});

it('[AC-F1-16a#2] 清空选填项删掉这个键，不写 null', () => {
  expect(withKey({ a: 1, b: 2 }, 'a', undefined)).toEqual({ b: 2 });
  expect(Object.keys(withKey({ a: 'x', b: 2 }, 'a', ''))).toEqual(['b']);
});

it('[AC-F1-16a#3] 移动、删除后，被拒绝的路径跟着区块走；新区块编号不重复、排在猜你喜欢之前', () => {
  expect(moved(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
  expect(moved(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
  const fields = ['sections.0.id', 'sections.12.props.image', 'body'];
  expect(renumber(fields, (at) => placeAfterMove(at, 0, 1))).toEqual([
    'sections.1.id',
    'sections.12.props.image',
    'body',
  ]);
  expect(renumber(fields, (at) => (at === 0 ? undefined : at - 1))).toEqual([
    'sections.11.props.image',
    'body',
  ]);
  const page = [{ id: 'banner_2', type: 'banner' }, { id: 'banner_1' }, { type: 'feed_infinite' }];
  expect(newSection(slot('banner'), page)).toMatchObject({ id: 'banner_3', ad_label: '推广' });
  expect(newSection(slot('services'), [])['id']).toBe('more_services');
  expect(placeOfNew(page)).toBe(2);
});

it('[AC-F1-16a#4] 20001 的路径说成中文位置，并标到对应的条目；改过的值不再标', () => {
  expect(positionOf('sections.0.data_source.items.1.title', 'home', [BANNER])).toBe(
    '（第 1 个区块 首页轮播 · 第 2 条 · 名称）',
  );
  expect(positionOf('expected_revision', 'home', [BANNER])).toBe('');
  const items = [{ title: 'a' }, { title: 'b' }];
  const read = withItems(BANNER, items);
  const swapped = withItems(BANNER, [{ title: 'b' }, { title: 'c' }]);
  const paths = ['data_source.items.0.title', 'data_source.items.1.title'];
  expect(stillRefused(paths, read, swapped, [1, 0], 'x')).toEqual({
    'data_source.items.0.title': 'x',
  });
});

it('[AC-F1-16a#5] 填入前检查必填、徽标字数、条数、时间范围和跳转目标', () => {
  expect(slotErrors(slot('banner'), BANNER)).toEqual({});
  const late = withItems({ ...BANNER, end_at: '2026-12-02T00:00:00+08:00' }, [
    { start_at: '2026-12-03T00:00:00+08:00', action: { route: 'WebPage', params: { url: 'x' } } },
  ]);
  expect(slotErrors(slot('banner'), late)).toEqual({
    'data_source.items.0.start_at': t.errors.outside,
    'data_source.items.0.image': t.errors.image,
    'data_source.items.0.action.params.url': homeConfigTexts.target.errors.url,
  });
  const entry = { icon: 'builtin:x', title: '一二三四五六七', action: { route: 'Rules' } };
  const services = withItems(newSection(slot('services'), []), [
    { ...entry, badge: { kind: 'text', text: '太长了' } },
  ]);
  expect(slotErrors(slot('services'), services)).toEqual({
    'data_source.items.0.title': t.errors.titleLong(6),
    'data_source.items.0.badge.text': t.errors.badge,
  });
  expect(targetErrors({ route: 'ExternalPage' }, { allowExternal: false, required: true })).toEqual(
    { route: homeConfigTexts.target.errors.external },
  );
});

it('[AC-F1-16a#6] 表单认不出的区块只能用 JSON 改', () => {
  expect(slotOf('home', BANNER)?.kind).toBe('banner');
  expect(slotOf('custom:a', BANNER)?.kind).toBe('pageBanner');
  expect(slotOf('custom:A', BANNER)).toBeUndefined();
  expect(slotOf('search', BANNER)).toBeUndefined();
  expect(slotOf('home', { ...BANNER, data_source: { kind: 'pool' } })).toBeUndefined();
  const notice = { id: 'n', type: 'notice_bar' };
  expect(slotOf('home', { ...notice, data_source: { kind: 'api' } })?.kind).toBe('notice');
  expect(slotOf('home', { ...notice, data_source: { kind: 'static' } })).toBeUndefined();
});

it('[AC-F1-16a#25] 首页和搜索：契约允许、读到时就这样的内容不拦；新加的、改过的和「更多服务」照常检查', () => {
  const at = 'data_source.items';
  const web = { route: 'WebPage' };
  const read = withItems(BANNER, [{ alt: 'a' }, { image: 'I', action: web }]);
  expect(slotErrors(slot('banner'), read)).not.toEqual({});
  const [first, second] = (read['data_source'] as { items: Json[] }).items;
  const draft = withItems(read, [second, first, {}]);
  expect(blockingErrors(slot('banner'), draft, read, [1, 0, 2])).toEqual({
    [`${at}.2.image`]: t.errors.image,
    [`${at}.2.action.route`]: homeConfigTexts.target.errors.required,
  });
  const other = withItems(read, [first, { image: 'I', action: { route: 'ExternalPage' } }]);
  expect(blockingErrors(slot('banner'), other, read, [0, 1])).toEqual({
    [`${at}.1.action.params.url`]: homeConfigTexts.target.errors.param,
  });

  const popup = { type: 'popup', data_source: { kind: 'static', items: [] } };
  expect(blockingErrors(slot('popup'), popup, popup, [0])).toEqual({});
  const animated = withProp(popup, 'lottie', { url: 'L', sha256: 's' });
  expect(blockingErrors(slot('popup'), animated, popup, [0])).toEqual({
    'props.image': homeConfigTexts.popupAsset.needImage,
  });

  const services = withItems(newSection(slot('services'), []), [
    { icon: 'x', action: { route: 'Rules' } },
  ]);
  expect(blockingErrors(slot('services'), services, services, [0])).toEqual({
    [`${at}.0.title`]: t.errors.title,
  });
});

it('[AC-F1-16a#26] 名称只在「更多服务」必填，首页金刚区新加的也可以没有', () => {
  const items = [{ icon: 'x', action: { route: 'Rules' } }];
  const errorsIn = (kind: string) =>
    slotErrors(slot(kind), withItems(newSection(slot(kind), []), items));
  expect(errorsIn('icons')).toEqual({});
  expect(errorsIn('services')).toEqual({ 'data_source.items.0.title': t.errors.title });
});

// What the server refuses on saving is checked even when it was read that way and not touched.
const AT = 'data_source.items.0';
const RULES = { route: 'Rules' };
const day = (n: number) => `2026-12-0${n}T00:00:00+08:00`;
const unchanged = (kind: string, section: Json) =>
  blockingErrors(slot(kind), section, section, [0]);

it('[AC-F1-16a#28] 读到时就有动画没有静态图：没动过也照拦', () => {
  const popup = withProp(newSection(slot('popup'), []), 'lottie', { url: 'L', sha256: 's' });
  expect(unchanged('popup', popup)).toEqual({
    'props.image': homeConfigTexts.popupAsset.needImage,
  });
});

it('[AC-F1-16a#29] 搜索置顶图读到时就跳 App 外的页面：没动过也照拦', () => {
  const action = { route: 'ExternalPage', params: { url: 'https://a.example' } };
  const banner = withItems(newSection(slot('searchBanner'), []), [{ image: 'I', action }]);
  expect(unchanged('searchBanner', banner)).toEqual({
    [`${AT}.action.route`]: homeConfigTexts.target.errors.external,
  });
});

it('[AC-F1-16a#30] 首页金刚区读到时徽标就有 3 个字：没动过也照拦', () => {
  const grid = withItems(newSection(slot('icons'), []), [
    { icon: 'x', action: RULES, badge: { kind: 'text', text: '三个字' } },
  ]);
  expect(unchanged('icons', grid)).toEqual({ [`${AT}.badge.text`]: t.errors.badge });
});

it('[AC-F1-16a#31] 读到时起止时间就颠倒：没动过照拦，只改开始时间、改完仍颠倒也照拦', () => {
  const late = { ...BANNER, start_at: day(5), end_at: day(2) };
  expect(unchanged('banner', late)).toEqual({ end_at: t.errors.order });
  const moved = { ...late, start_at: day(4) };
  expect(blockingErrors(slot('banner'), moved, late, [0])).toEqual({ end_at: t.errors.order });

  const item = { image: 'I', action: RULES, start_at: day(5), end_at: day(2) };
  const read = withItems(BANNER, [item]);
  const draft = withItems(BANNER, [{ ...item, start_at: day(4) }]);
  const wanted = { [`${AT}.end_at`]: t.errors.order };
  expect(unchanged('banner', read)).toEqual(wanted);
  expect(blockingErrors(slot('banner'), draft, read, [0])).toEqual(wanted);
});

it('[AC-F1-16a#32] 读到时条目时间就超出区块时间：没动过照拦，只改区块时间、改完仍超出也照拦', () => {
  const item = { image: 'I', action: RULES, start_at: day(1), end_at: day(9) };
  const read = withItems({ ...BANNER, start_at: day(3), end_at: day(6) }, [item]);
  const wanted = {
    [`${AT}.start_at`]: t.errors.outside,
    [`${AT}.end_at`]: t.errors.outside,
  };
  expect(unchanged('banner', read)).toEqual(wanted);
  const draft = { ...read, start_at: day(2), end_at: day(7) };
  expect(blockingErrors(slot('banner'), draft, read, [0])).toEqual(wanted);
});

it('[AC-F1-16a#33] 搜索置顶图读到时网页缺网址、网址不是 https、商品缺参数：没动过也照拦', () => {
  const errors = homeConfigTexts.target.errors;
  const cases: readonly (readonly [Json, Json])[] = [
    [{ route: 'WebPage' }, { url: errors.param }],
    [{ route: 'WebPage', params: { url: 'http://a.example' } }, { url: errors.url }],
    [{ route: 'ProductDetail', params: { platform: 'jd' } }, { product_key: errors.param }],
  ];
  for (const [action, params] of cases) {
    const banner = withItems(newSection(slot('searchBanner'), []), [{ image: 'I', action }]);
    expect(unchanged('searchBanner', banner)).toEqual(
      Object.fromEntries(
        Object.entries(params).map(([key, text]) => [`${AT}.action.params.${key}`, text]),
      ),
    );
  }
});

it('[AC-F1-16a#34] 首页读到时外部网页网址不合格、页面代号为空、弹窗时段写错：没动过也照拦', () => {
  const errors = homeConfigTexts.target.errors;
  const home = (action: Json) => unchanged('banner', withItems(BANNER, [{ image: 'I', action }]));
  expect(home({ route: 'ExternalPage' })).toEqual({ [`${AT}.action.params.url`]: errors.param });
  expect(home({ route: 'ExternalPage', params: { url: 'http://a.example' } })).toEqual({
    [`${AT}.action.params.url`]: errors.url,
  });
  expect(home({ route: '' })).toEqual({ [`${AT}.action.route`]: errors.required });
  const popup = withProp(newSection(slot('popup'), []), 'image', 'I');
  expect(unchanged('popup', withProp(popup, 'time_window', ['9:00', '22:00']))).toEqual({
    'props.time_window': t.errors.window,
  });
});

it('[AC-F1-16a#35] 契约允许的缺项，读到时就有、没动过都不拦；新建时照查', () => {
  const cases: readonly (readonly [string, Json])[] = [
    ['banner', withItems(BANNER, [])],
    ['banner', withItems(BANNER, [{ alt: 'a' }])],
    ['banner', withItems(BANNER, [{ image: 'I', action: { route: 'ProductDetail' } }])],
    ['icons', withItems(newSection(slot('icons'), []), [{ title: 'a' }])],
    ['searchBanner', withItems(newSection(slot('searchBanner'), []), [{ alt: 'a' }])],
    ['popup', { type: 'popup', data_source: { kind: 'static', items: [] } }],
    ['popup', withProp(newSection(slot('popup'), []), 'time_window', ['22:00', '09:00'])],
  ];
  for (const [kind, section] of cases) {
    expect(slotErrors(slot(kind), section)).not.toEqual({});
    expect(unchanged(kind, section)).toEqual({});
  }
});

interface ParamsSchema {
  readonly properties: Readonly<Record<string, Json>>;
  readonly required: readonly string[];
}
const ROUTES = (
  JSON.parse(routesText) as { readonly routes: Readonly<Record<string, { params: ParamsSchema }>> }
).routes;

/**
 * The rule the form must have for a parameter of routes.json: every limit when it has a field, the
 * type alone when it has none. A type, or a limit on a field, that the rules do not know throws.
 */
function ruleOf(schema: Json, required: boolean, jsonOnly: boolean): ParamRule {
  const { type, description, additionalProperties, minLength, maxLength, enum: values } = schema;
  void description;
  void additionalProperties;
  if (type !== 'string' && type !== 'object') throw new Error(`routes.json: type ${String(type)}`);
  if (jsonOnly) return { ...(type === 'object' ? { object: true } : {}), jsonOnly };
  for (const key of Object.keys(schema))
    if (!/^(type|description|additionalProperties|minLength|maxLength|enum|pattern)$/.test(key))
      throw new Error(`routes.json: ${key} is not checked by the form`);
  if (schema['pattern'] !== undefined && schema['pattern'] !== '^https://')
    throw new Error(`routes.json: pattern ${String(schema['pattern'])}`);
  return {
    ...(required ? { required: true } : {}),
    ...(type === 'object' ? { object: true } : {}),
    ...(minLength === undefined ? {} : { min: minLength as number }),
    ...(maxLength === undefined ? {} : { max: maxLength as number }),
    ...(values === undefined ? {} : { values: values as string[] }),
    ...(schema['pattern'] === undefined ? {} : { address: true }),
  };
}

it('[AC-F1-16a#36] 可选页面的参数与 contracts/routes.json 一个不差：有输入框的比对全部限制，没有输入框的只比对类型', () => {
  for (const [route, rules] of Object.entries(TARGET_ROUTES)) {
    const { properties, required } = ROUTES[route]!.params;
    const wanted = Object.fromEntries(
      Object.entries(properties).map(([key, schema]) => [
        key,
        ruleOf(schema, required.includes(key), rules[key]?.jsonOnly === true),
      ]),
    );
    expect(rules, route).toEqual(wanted);
  }
});

const LINK = homeConfigTexts.target.errors;
const WEB = 'https://a.example/';
/** Targets that routes.json and the form refuse, with the parameter and what the form says. */
const REFUSED_PARAMS: readonly (readonly [string, Json, string, string])[] = [
  ['ProductDetail', { platform: 'jd', product_key: '12' }, 'product_key', LINK.short(3)],
  [
    'ProductDetail',
    { platform: 'jd', product_key: 'x'.repeat(129) },
    'product_key',
    LINK.long(128),
  ],
  ['ProductDetail', { platform: 'amazon', product_key: '123' }, 'platform', LINK.choice],
  ['ProductDetail', { platform: 'jd', product_key: 123 }, 'product_key', LINK.shape],
  ['ProductDetail', { platform: 'jd', product_key: '123', item_ref: 7 }, 'item_ref', LINK.shape],
  ['Search', { q: '字'.repeat(101) }, 'q', LINK.long(100)],
  ['Search', { platform: 'amazon' }, 'platform', LINK.choice],
  ['Help', { article_id: '' }, 'article_id', LINK.param],
  ['Notice', { article_id: 7 }, 'article_id', LINK.shape],
  ['WebPage', { url: WEB + 'x'.repeat(2048) }, 'url', LINK.long(2048)],
  ['InviteBackfill', { source: 7 }, 'source', LINK.shape],
  ['AgentChat', { context: 'x' }, 'context', LINK.shape],
  ['Rules', { tab: 'a' }, 'tab', LINK.unknown],
];

it('[AC-F1-16a#37] 搜索置顶图和「更多服务」：有输入框的参数不合契约、没有输入框的参数类型不对，新增和读到时就有都拦', () => {
  const entry = { image: 'I', icon: 'x', title: '一' };
  for (const kind of ['searchBanner', 'services'])
    for (const [route, params, key, text] of REFUSED_PARAMS) {
      const section = withItems(newSection(slot(kind), []), [
        { ...entry, action: { route, params } },
      ]);
      const wanted = { [`${AT}.action.params.${key}`]: text };
      expect(slotErrors(slot(kind), section), `${kind} ${route} ${key}`).toEqual(wanted);
      expect(unchanged(kind, section), `${kind} ${route} ${key}`).toEqual(wanted);
    }
});

it('[AC-F1-16a#38] 首页：同样的参数新增和改过的照查，读到时就有、没动过的不拦', () => {
  const banner = (action: Json) => withItems(BANNER, [{ image: 'I', action }]);
  const good = banner({ route: 'Rules' });
  for (const [route, params, key, text] of REFUSED_PARAMS) {
    const bad = banner({ route, params });
    const wanted = { [`${AT}.action.params.${key}`]: text };
    expect(slotErrors(slot('banner'), bad), `${route} ${key}`).toEqual(wanted);
    expect(blockingErrors(slot('banner'), bad, good, [0]), `${route} ${key}`).toEqual(wanted);
    expect(unchanged('banner', bad), `${route} ${key}`).toEqual({});
  }
  // The save check of home reads the address of ExternalPage, not its length or the other keys.
  const outside = (params: Json) => banner({ route: 'ExternalPage', params });
  for (const params of [
    { url: WEB + 'x'.repeat(2048) },
    { url: WEB, title: '字'.repeat(21) },
    { url: WEB, nav_style: 7 },
  ]) {
    expect(slotErrors(slot('banner'), outside(params))).not.toEqual({});
    expect(unchanged('banner', outside(params))).toEqual({});
  }
});

it('[AC-F1-16a#39] 有输入框的参数刚好在契约限制上的不拦；长度按字数算，网址路径里可以有空格', () => {
  const check = (route: string, params: Json) =>
    targetErrors({ route, params }, { allowExternal: true, required: true });
  const fine: readonly (readonly [string, Json])[] = [
    ['ProductDetail', { platform: 'suning', product_key: '123', item_ref: 'r' }],
    ['ProductDetail', { platform: 'jd', product_key: '𠮷'.repeat(128) }],
    ['Search', { q: '' }],
    ['Help', { article_id: 'a' }],
    ['WebPage', { url: `${WEB}a b` }],
    ['ExternalPage', { url: 'https://a.example?x=1', title: '字'.repeat(20), nav_style: 'dark' }],
    ['InviteBackfill', { source: 'me' }],
    ['AgentChat', { context: {} }],
  ];
  for (const [route, params] of fine) expect(check(route, params), route).toEqual({});
  expect(check('WebPage', { url: 'https://a.example b' })).toEqual({ 'params.url': LINK.url });
  expect(
    targetErrors({ route: 'Rules', params: [] }, { allowExternal: true, required: true }),
  ).toEqual({ params: LINK.shape });
});

it('[AC-F1-16a#40] 弹窗有多个条目时清空跳转：第一条留在原位，后面条目的跳转不顶上来', () => {
  const popup = (items: readonly unknown[]) => withItems(newSection(slot('popup'), []), items);
  const me = { action: { route: 'Me' } };
  const cleared = withFirstAction(popup([{ action: { route: 'Home' } }, me]), undefined);
  expect(cleared).toEqual(popup([{}, me]));
  expect(firstAction(cleared)).toBeUndefined();
  expect(withFirstAction(cleared, { route: 'Rules' })).toEqual(
    popup([{ action: { route: 'Rules' } }, me]),
  );
  expect(withFirstAction(popup([{ action: { route: 'Home' } }]), undefined)).toEqual(popup([]));
});

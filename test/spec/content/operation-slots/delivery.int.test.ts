// B1-36 §9 第 4、5、6、7 条（读取部分）：GET /v1/pages/{me,search,home,custom:*} 按时刻下发
// （BR-TEXT-28 / 29；契约 getPage）。
// 只取离边界至少 1 秒的时刻，不写恰在边界上的期望值。内容缓存 60 秒：过滤按每次请求的时钟做，
// 不能跟着缓存走。首页反例绕过保存入口直接种已发布版本。
import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { publish, save } from '../pages-admin/kit.ts';
import {
  H5_ORIGIN,
  HOUR,
  SECOND,
  accepted,
  cst,
  deviceFor,
  idsOf,
  itemsOf,
  meItem,
  meSection,
  notServed,
  picture,
  poolCard,
  reader,
  searchBanner,
  searchScroll,
  seedGray,
  seedPublished,
  served,
  setup,
  site,
  staticCard,
  titlesOf,
  web,
} from './kit.ts';

const h = useHarness();
const PAST = { start_at: cst(-2 * HOUR), end_at: cst(-HOUR) };
const CURRENT = { start_at: cst(-HOUR), end_at: cst(HOUR) };
const FUTURE = { start_at: cst(HOUR), end_at: cst(2 * HOUR) };
/** 离 NOW 不到一分钟的时刻：在同一份缓存的有效期里跨过去。 */
const SOON = cst(30 * SECOND);

it('[AC-B1-36#4] 条目只在自己的起止区间内下发：已结束、未开始的不下发，区间内、只写一端且已满足的、不限时的照常；首页金刚区同样过滤', async () => {
  // BR-TEXT-29；契约 getPage「Sections and static data source items …」；§9 第 4 条。
  const items = [
    ['已结束', PAST],
    ['区间内', CURRENT],
    ['未开始', FUTURE],
    ['不限时', {}],
    ['已开始', { start_at: PAST.start_at }],
    ['还没开始', { start_at: FUTURE.start_at }],
    ['没到期', { end_at: FUTURE.end_at }],
    ['到期了', { end_at: PAST.end_at }],
  ] as const;
  const expected = ['区间内', '不限时', '已开始', '没到期'];
  const s = await site(h);
  const icons = items.map(([title, range]) => picture({ title, ...range }));
  await seedPublished(h, s, 'home', [staticCard('icon_grid', 'icons', icons)]);
  const api = await reader(h);
  expect(titlesOf(await served(api, s.appId, 'home'))).toEqual(expected);

  const grid = items.map(([title, range]) => meItem({ title, ...range }));
  await seedPublished(h, s, 'me', [meSection(grid)]);
  expect(titlesOf(await served(api, s.appId, 'me'))).toEqual(expected);
});

it('[AC-B1-36#4] section 不在自己的区间内就整张不下发；公告条条目按原有起止字段过滤，区间内的照旧下发', async () => {
  // BR-TEXT-29 与「notice_bar 原有字段照旧」；§9 第 4 条。
  const s = await site(h);
  const notice = (id: string, patch: object) => ({
    item_id: id,
    content_version: 1,
    text: '客服时间调整',
    target: null,
    closable: true,
    ...patch,
  });
  const bar = {
    id: 'notice',
    type: 'notice_bar',
    version: 1,
    props: {
      items: [
        notice('ended', PAST),
        notice('running', CURRENT),
        notice('open_ended', { start_at: PAST.start_at, end_at: null }),
      ],
    },
    data_source: { kind: 'static' },
  };
  await seedPublished(h, s, 'home', [
    poolCard('ended', PAST),
    staticCard('banner', 'not_yet', [picture()], FUTURE),
    poolCard('running', CURRENT),
    bar,
    poolCard('always'),
  ]);
  const page = await served(await reader(h), s.appId, 'home');
  expect(idsOf(page)).toEqual(['running', 'notice', 'always']);
  const delivered = page.sections[1] as unknown as { props: { items: { item_id: string }[] } };
  expect(delivered.props.items.map((item) => item.item_id)).toEqual(['running', 'open_ended']);
});

it('[AC-B1-36#4] 同一份缓存跨过时刻：没到开始的 me 条目这次没有、到点后的下一次请求就有，到了结束的下一次请求就没有；search 的 section 同样', async () => {
  // 过滤按每次请求的服务端时钟，不随 60 秒内容缓存；§9 第 4 条；§12 第 6 条。
  const s = await site(h);
  await seedPublished(h, s, 'me', [
    meSection([
      meItem({ title: '常驻' }),
      meItem({ title: '即将开始', start_at: SOON }),
      meItem({ title: '即将结束', end_at: SOON }),
    ]),
  ]);
  await seedPublished(h, s, 'search', [searchBanner([picture()], { start_at: SOON })]);
  const api = await reader(h);
  expect(titlesOf(await served(api, s.appId, 'me'))).toEqual(['常驻', '即将结束']);
  expect(idsOf(await served(api, s.appId, 'search'))).toEqual([]);
  api.clock.advanceMs(35 * SECOND);
  expect(titlesOf(await served(api, s.appId, 'me'))).toEqual(['常驻', '即将开始']);
  expect(idsOf(await served(api, s.appId, 'search'))).toEqual(['search_top']);
});

it('[AC-B1-36#4] 在区间内但人群条件或 min_app_version 不符的 section 仍不下发，区间外而条件相符的也不下发；两者都满足才下发', async () => {
  // 时刻过滤与原有的人群、版本过滤同时成立；§12 第 6 条。
  const s = await site(h);
  const guest = { condition: { login: 'no' } };
  const old = { min_app_version: { ios: '1.0.0' } };
  await seedPublished(h, s, 'home', [
    poolCard('members_only', { ...CURRENT, condition: { login: 'yes' } }),
    poolCard('newer_app', { ...CURRENT, min_app_version: { ios: '9.0.0' } }),
    poolCard('ended', { ...PAST, ...guest, ...old }),
    poolCard('fits', { ...CURRENT, ...guest, ...old }),
  ]);
  const api = await reader(h);
  expect(idsOf(await served(api, s.appId, 'home'))).toEqual(['fits']);

  const members = { ...CURRENT, condition: { login: 'yes' } };
  await seedPublished(h, s, 'me', [meSection([meItem()], members)]);
  const newer = { ...CURRENT, min_app_version: { ios: '9.0.0' } };
  await seedPublished(h, s, 'search', [searchBanner([picture()], newer)]);
  expect((await served(api, s.appId, 'me')).sections).toEqual([]);
  expect((await served(api, s.appId, 'search')).sections).toEqual([]);
});

it('[AC-B1-36#4] section 只写一端：只有结束且已过的、只有开始且没到的整张不下发，还没结束的与已经开始的照常；首页各类卡片、me 与 search 的两种置顶卡同样', async () => {
  // BR-TEXT-29 起止时间第 2 项；契约 getPage「sent only while the server clock is inside」；§13 第 3 条。
  const ended = { end_at: PAST.end_at };
  const pending = { start_at: FUTURE.start_at };
  const open = { end_at: FUTURE.end_at };
  const started = { start_at: PAST.start_at };
  const s = await site(h);
  await seedPublished(h, s, 'home', [
    poolCard('goods_ended', ended),
    staticCard('banner', 'banner_ended', [picture()], ended),
    staticCard('icon_grid', 'icons_ended', [picture()], ended),
    staticCard('activity_entry', 'entry_ended', [picture()], ended),
    staticCard('popup', 'popup_ended', [picture()], ended),
    poolCard('goods_pending', pending),
    poolCard('goods_open', open),
    staticCard('banner', 'banner_started', [picture()], started),
  ]);
  const api = await reader(h);
  expect(idsOf(await served(api, s.appId, 'home'))).toEqual(['goods_open', 'banner_started']);

  const slots = [
    { key: 'me', build: (own: object) => meSection([meItem()], own) },
    { key: 'search', build: (own: object) => searchBanner([picture()], own) },
    { key: 'search', build: (own: object) => searchScroll({ title: '今日好价' }, own) },
  ];
  const ranges = [
    { name: '只有结束且已过', own: ended, count: 0 },
    { name: '只有开始且没到', own: pending, count: 0 },
    { name: '只有结束且没到', own: open, count: 1 },
    { name: '只有开始且已到', own: started, count: 1 },
  ];
  for (const { key, build } of slots) {
    for (const { name, own, count } of ranges) {
      const each = await site(h);
      await seedPublished(h, each, key, [build(own)]);
      const page = await served(api, each.appId, key);
      expect(page.sections, `${key} ${name}`).toHaveLength(count);
    }
  }
});

it('[AC-B1-36#4] 有效与过期、未开始的条目混在一起时只下发有效的那些：首页 banner、活动入口、带条目的弹窗与 search 横幅都一样', async () => {
  // BR-TEXT-29 起止时间第 2 项；契约 getPage；§13 第 3 条后半。
  const s = await site(h);
  const items = [
    picture({ title: '已结束', ...PAST }),
    picture({ title: '到期了', end_at: PAST.end_at }),
    picture({ title: '进行中', ...CURRENT }),
    picture({ title: '没开始', start_at: FUTURE.start_at }),
    picture({ title: '不限时' }),
  ];
  const kept = ['进行中', '不限时'];
  const types = ['banner', 'activity_entry', 'popup'] as const;
  await seedPublished(
    h,
    s,
    'home',
    types.map((type) => staticCard(type, type, items)),
  );
  const api = await reader(h);
  const home = await served(api, s.appId, 'home');
  expect(idsOf(home)).toEqual([...types]);
  for (const [index, type] of types.entries()) expect(titlesOf(home, index), type).toEqual(kept);

  await seedPublished(h, s, 'search', [searchBanner(items)]);
  const search = await served(api, s.appId, 'search');
  expect(idsOf(search)).toEqual(['search_top']);
  expect(titlesOf(search)).toEqual(kept);
});

it('[AC-B1-36#4] 灰度中的 me 与 search：命中的设备拿灰度版本，不命中或不带设备号的拿全量版本，两边都按时刻过滤条目、section 与徽标', async () => {
  // BR-TEXT-29 起止时间第 3 项「与灰度……并列」；契约 getPage 的 Rollout；§13 第 4 条。
  const s = await site(h);
  const percent = 30;
  const hit = deviceFor(s.appId, percent, true);
  const miss = deviceFor(s.appId, percent, false);
  const stale = { kind: 'dot', expire_at: PAST.end_at };
  await seedGray(h, s, 'me', {
    percent,
    full: [
      meSection([
        meItem({ title: '全量常驻', badge: stale }),
        meItem({ title: '全量结束', ...PAST }),
        meItem({ title: '全量将到', start_at: SOON }),
      ]),
    ],
    gray: [
      meSection([
        meItem({ title: '灰度结束', end_at: PAST.end_at }),
        meItem({ title: '灰度常驻', badge: stale }),
        meItem({ title: '灰度未到', ...FUTURE }),
        meItem({ title: '灰度将到', start_at: SOON }),
      ]),
    ],
  });
  const live = picture({ title: '全量有效' });
  await seedGray(h, s, 'search', {
    percent,
    full: [searchBanner([live, picture({ title: '全量过期', ...PAST })])],
    gray: [searchBanner([picture({ title: '灰度横幅' })], PAST)],
  });
  const api = await reader(h);

  const grayMe = await served(api, s.appId, 'me', hit);
  expect(grayMe.version).toBe(2);
  expect(itemsOf(grayMe)).toEqual([meItem({ title: '灰度常驻' })]);
  const graySearch = await served(api, s.appId, 'search', hit);
  expect(graySearch).toMatchObject({ version: 2, sections: [] });
  for (const device of [miss, undefined]) {
    const fullMe = await served(api, s.appId, 'me', device);
    expect(fullMe.version).toBe(1);
    expect(itemsOf(fullMe)).toEqual([meItem({ title: '全量常驻' })]);
    const fullSearch = await served(api, s.appId, 'search', device);
    expect(fullSearch.version).toBe(1);
    expect(itemsOf(fullSearch)).toEqual([live]);
  }

  api.clock.advanceMs(35 * SECOND);
  expect(titlesOf(await served(api, s.appId, 'me', hit))).toEqual(['灰度常驻', '灰度将到']);
  expect(titlesOf(await served(api, s.appId, 'me', miss))).toEqual(['全量常驻', '全量将到']);
});

it('[AC-B1-36#5] banner、金刚区、活动入口、静态公告条与配置了条目的弹窗，条目全被滤掉后整张不下发；items 为空数组的纯展示弹窗在自身区间内照常下发、区间外不下发', async () => {
  // 契约 getPage「A section whose rendering depends on its items …」；§9 第 5 条。
  const s = await site(h);
  const gone = [picture(PAST), picture(FUTURE)];
  const props = { image: 'https://example.com/img/popup.png' };
  const ended = {
    item_id: 'notice_1',
    content_version: 1,
    text: '已结束的公告',
    target: null,
    closable: true,
    ...PAST,
  };
  await seedPublished(h, s, 'home', [
    staticCard('banner', 'banner', gone),
    staticCard('icon_grid', 'icons', gone),
    staticCard('activity_entry', 'activity', gone),
    {
      id: 'notice',
      type: 'notice_bar',
      version: 1,
      props: { items: [ended] },
      data_source: { kind: 'static' },
    },
    poolCard('daily'),
    staticCard('popup', 'popup', gone, { props }),
  ]);
  const show = (range: object) => staticCard('popup', 'popup', [], { props, ...range });
  await seedPublished(h, s, 'custom:show', [show(CURRENT)]);
  await seedPublished(h, s, 'custom:late', [show(PAST), poolCard('daily')]);
  const api = await reader(h);
  expect(idsOf(await served(api, s.appId, 'home'))).toEqual(['daily']);
  expect((await served(api, s.appId, 'custom:show')).sections).toEqual([show(CURRENT)]);
  expect(idsOf(await served(api, s.appId, 'custom:late'))).toEqual(['daily']);
});

it('[AC-B1-36#5] me 金刚区与 search 横幅的条目全到期后，下一次请求起整张不下发，页面仍是 200 与空的 sections', async () => {
  // 同上，运营位；§9 第 5 条；§12 第 7 条「横幅到期后整个 section 消失」。
  const s = await site(h);
  await seedPublished(h, s, 'me', [meSection([meItem({ end_at: SOON })])]);
  await seedPublished(h, s, 'search', [searchBanner([picture({ end_at: SOON })])]);
  const api = await reader(h);
  expect(idsOf(await served(api, s.appId, 'me'))).toEqual(['more_services']);
  expect(idsOf(await served(api, s.appId, 'search'))).toEqual(['search_top']);
  api.clock.advanceMs(35 * SECOND);
  for (const key of ['me', 'search']) {
    expect(await served(api, s.appId, key)).toMatchObject({ page_key: key, sections: [] });
  }
});

it('[AC-B1-36#6] 徽标到期后不再下发、条目照常；没到期与不限时的徽标原样下发，在同一份缓存里跨过到期时刻也生效', async () => {
  // BR-TEXT-29 徽标 expire_at；§9 第 6 条。
  const s = await site(h);
  const badges = [
    { kind: 'text', text: '新', expire_at: cst(-HOUR) },
    { kind: 'dot', expire_at: cst(-HOUR) },
    { kind: 'text', text: '热', expire_at: SOON },
    { kind: 'dot', expire_at: cst(HOUR) },
    { kind: 'dot' },
  ];
  const [, , soon, later, always] = badges;
  await seedPublished(h, s, 'home', [
    staticCard(
      'icon_grid',
      'icons',
      badges.map((badge) => picture({ badge })),
    ),
  ]);
  const api = await reader(h);
  const bare = picture();
  const withBadge = (badge: unknown) => picture({ badge });
  expect(itemsOf(await served(api, s.appId, 'home'))).toEqual([
    bare,
    bare,
    withBadge(soon),
    withBadge(later),
    withBadge(always),
  ]);

  await seedPublished(h, s, 'me', [meSection(badges.map((badge) => meItem({ badge })))]);
  const first = itemsOf(await served(api, s.appId, 'me'));
  expect(first.map((item) => item['badge'])).toEqual([undefined, undefined, soon, later, always]);
  expect(first[0]).toEqual(meItem());
  expect(first[0]).not.toHaveProperty('badge');
  api.clock.advanceMs(35 * SECOND);
  const second = itemsOf(await served(api, s.appId, 'me'));
  expect(second).toHaveLength(badges.length);
  expect(second[2]).toEqual(meItem());
  expect(second[2]).not.toHaveProperty('badge');
  expect(second[3]).toEqual(meItem({ badge: later }));
});

it('[AC-B1-36#7] me：没建过或只有草稿时 30701；发布后照存下的内容下发；再发布空版本就是 sections: []', async () => {
  // 契约 getPage 30701 与「an empty page is the fall-back」；§9 第 7 条。
  const f = await setup(h);
  await notServed(await reader(h), f.appId, 'me');
  const topic = meItem({ title: '双十一', action: web(`${H5_ORIGIN}/topic`), ...CURRENT });
  const badge = { kind: 'text', text: '新', expire_at: cst(24 * HOUR) };
  const sections = [meSection([meItem({ badge }), topic])];
  await save(f, 'me', 0, sections);
  await notServed(await reader(h), f.appId, 'me');
  await publish(f, 'me', 1, 1);
  expect(await served(await reader(h), f.appId, 'me')).toEqual({
    page_key: 'me',
    version: 1,
    ttl_sec: 300,
    sections,
  });
  await accepted(f, 'me', 2, []);
  expect(await served(await reader(h), f.appId, 'me')).toEqual({
    page_key: 'me',
    version: 2,
    ttl_sec: 300,
    sections: [],
  });
});

it('[AC-B1-36#7] search：没建过时 30701；发布横幅后带「推广」标识下发，后台没填标识也由服务端下发「推广」；换成商品条后带标题与「更多」下发', async () => {
  // 契约 getPage；BR-TEXT-28 细则「推广标识」、BR-TEXT-17（banner 下发「推广」）；golden
  // search-top-banner.json / search-top-products.json；§9 第 7 条；§12 第 7 条。
  const f = await setup(h);
  await notServed(await reader(h), f.appId, 'search');
  const labelled = searchBanner([picture(), picture(CURRENT)]);
  let revision = await accepted(f, 'search', 0, [labelled]);
  const first = await served(await reader(h), f.appId, 'search');
  expect(first).toEqual({ page_key: 'search', version: 1, ttl_sec: 300, sections: [labelled] });
  expect(first.sections[0]).toHaveProperty('ad_label', '推广');

  const { ad_label: label, ...unlabelled } = labelled;
  expect(label).toBe('推广');
  revision = await accepted(f, 'search', revision, [unlabelled]);
  expect((await served(await reader(h), f.appId, 'search')).sections).toEqual([labelled]);

  const more = { route: 'HotRankList', params: { platform: 'taobao' } };
  const strip = searchScroll({ title: '今日好价', more_action: more });
  await accepted(f, 'search', revision, [strip]);
  const last = await served(await reader(h), f.appId, 'search');
  expect(last).toMatchObject({ page_key: 'search', version: 3, sections: [strip] });
  expect(last.sections[0]).not.toHaveProperty('ad_label');
});

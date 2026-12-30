// B1-36 §9 第 3 条：「我的」「搜索」的跳转白名单（BR-TEXT-30；contracts/home-schema.json 的
// $defs/in_app_target 与 contracts/routes.json 的 entry、params）。
// 只能跳 entry 含 in_app 且参数合法的路由，或 WebPage + bridge_origins 内的 https 地址；data.fields
// 指向跳转字段。首页原有卡片不受这条约束。发布时按当时的白名单重新检查。
import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { publish, save, send, snapshot } from '../pages-admin/kit.ts';
import {
  H5_ORIGIN,
  HELP,
  SECOND,
  TOPICS_ORIGIN,
  accepted,
  external,
  meItem,
  meSection,
  picture,
  refusedAt,
  refusedBoth,
  searchBanner,
  searchScroll,
  setup,
  staticCard,
  web,
  type Bad,
  type Setup,
} from './kit.ts';

const h = useHarness();
const PARTNER = 'https://brand.example.com/act/1';

interface Slot {
  readonly slot: string;
  readonly key: 'me' | 'search';
  readonly path: string;
  readonly sections: (action: object) => object[];
}
const ME: Slot = {
  slot: 'me 的条目',
  key: 'me',
  path: 'sections.0.data_source.items.1.action',
  sections: (action) => [meSection([meItem(), meItem({ title: '活动', action })])],
};
const BANNER: Slot = {
  slot: 'search 横幅的第二条',
  key: 'search',
  path: 'sections.0.data_source.items.1.action',
  sections: (action) => [searchBanner([picture(), picture({ action })])],
};
const MORE: Slot = {
  slot: 'search 商品条的「更多」',
  key: 'search',
  path: 'sections.0.props.more_action',
  sections: (action) => [searchScroll({ title: '今日好价', more_action: action })],
};

/** 该被拒的跳转目标。 */
const REFUSED: readonly (readonly [string, object])[] = [
  ['外链页 ExternalPage', external(PARTNER)],
  ['ExternalPage 指向白名单内的地址', external(`${H5_ORIGIN}/topic`)],
  ['WebPage 指向名单外的站', web(PARTNER)],
  ['WebPage 用 http', web('http://h5.example.test/topic')],
  ['WebPage 主机名只是前缀相同', web('https://h5.example.test.evil.example.com/topic')],
  ['WebPage 换了端口', web('https://h5.example.test:8443/topic')],
  ['WebPage 借用户名伪装主机', web('https://h5.example.test@evil.example.com/topic')],
  ['WebPage 是白名单主机的子域', web('https://a.h5.example.test/topic')],
  ['WebPage 不带地址', { route: 'WebPage' }],
  ['没有 in_app 入口的 InviteLink', { route: 'InviteLink', params: { code: 'ABC123' } }],
  ['没登记的路由', { route: 'NoSuchPage' }],
  ['Search 的平台不在枚举里', { route: 'Search', params: { platform: 'nowhere' } }],
  ['ProductDetail 缺必填参数', { route: 'ProductDetail', params: { platform: 'jd' } }],
  ['Help 带没登记的参数', { route: 'Help', params: { from: 'me' } }],
];

/** 合法的站内目标。 */
const ALLOWED: readonly object[] = [
  HELP,
  { route: 'Help', params: { article_id: 'sign_in_guide' } },
  { route: 'HotRankList', params: { platform: 'jd' } },
  { route: 'Search', params: { q: '洗衣液', platform: 'jd' } },
  { route: 'ProductDetail', params: { platform: 'jd', product_key: 'jd_demo_001' } },
  { route: 'Rules', params: {} },
  web(`${H5_ORIGIN}/topic/double11`),
  web(`${TOPICS_ORIGIN}/autumn?from=slot#top`),
];

it.each([ME, BANNER, MORE])(
  '[AC-B1-36#3] $slot：外链页、名单外或伪装的网页、无 in_app 入口、参数不合法，保存与发布都拒收并指向跳转字段；站内页与两个白名单 origin 可存可发布',
  async ({ key, path, sections }) => {
    // BR-TEXT-30；§9 第 3 条；§12 第 3、4 条。
    const f = await setup(h);
    const cases: Bad[] = REFUSED.map(([name, action]) => ({
      name,
      sections: sections(action),
      path,
    }));
    let revision = await refusedBoth(h, f, key, cases);
    for (const action of ALLOWED) revision = await accepted(f, key, revision, sections(action));
  },
);

it('[AC-B1-36#3] 同一外链、同一名单外网页：me 与 search 拒收，首页 banner 与商品条「更多」照旧可存可发布', async () => {
  // BR-TEXT-30「适用范围」；§9 第 3 条后半。
  const f = await setup(h);
  const targets = [external(PARTNER), web(PARTNER)];
  for (const slot of [ME, BANNER, MORE]) {
    for (const action of targets) {
      const body = { sections: slot.sections(action), expected_revision: 0 };
      const sent = await send(f, 'save', slot.key, body);
      await refusedAt(sent, { name: slot.slot, sections: [], path: slot.path });
    }
  }
  const links = targets.map((action) => picture({ action }));
  await accepted(f, 'home', 0, [
    staticCard('banner', 'banner_main', links),
    searchScroll({ title: '今日好价', more_action: external(PARTNER) }, { id: 'hot_scroll' }),
  ]);
});

it('[AC-B1-36#3] 没配 bridge_origins 时白名单就是 h5_base_url 的 origin：me 跳它可存可发布，跳别的站内域名拒收', async () => {
  // BR-TEXT-30「bridge_origins 内的 https 地址」；未设时按签发口径取 h5_base_url 的 origin。
  const f = await setup(h, null);
  const revision = await refusedBoth(h, f, 'me', [
    {
      name: '没进白名单的 origin',
      sections: ME.sections(web(`${TOPICS_ORIGIN}/autumn`)),
      path: ME.path,
    },
  ]);
  await accepted(f, 'me', revision, ME.sections(web(`${H5_ORIGIN}/topic`)));
});

/** 把白名单改成 origins，并拨过 60 秒（契约没有承诺改动即时生效）。 */
async function trustOnly(f: Setup, origins: readonly string[]) {
  await h.db
    .updateTable('config_items')
    .set({ value: JSON.stringify({ origins }), version: 2 })
    .where('app_id', '=', f.appId)
    .where('key', '=', 'bridge_origins')
    .execute();
  f.clock.advanceMs(120 * SECOND);
}

it.each([ME, BANNER, MORE])(
  '[AC-B1-36#3] $slot：保存之后把这个 origin 移出白名单，再发布就拒收，草稿与页面都不变；改回站内页后可发布',
  async ({ key, path, sections }) => {
    // BR-TEXT-30「发布时重新检查」；§9 第 3 条；§12 第 4 条。
    const f = await setup(h);
    const draft = await save(f, key, 0, sections(web(`${TOPICS_ORIGIN}/autumn`)));
    expect(draft).toMatchObject({ version: 1, status: 'draft' });
    await trustOnly(f, [H5_ORIGIN]);
    const before = await snapshot(h, f.appId);
    const body = { version: 1, gray_percent: 100, expected_revision: 1 };
    const sent = await send(f, 'publish', key, body);
    await refusedAt(sent, { name: '已移出白名单', sections: [], path });
    const after = await snapshot(h, f.appId);
    expect(after).toEqual(before);
    expect(after.versions.map((row) => row.status)).toEqual(['draft']);
    expect(after.pages.map((row) => row.current_version)).toEqual([null]);

    await save(f, key, 1, sections(web(`${H5_ORIGIN}/autumn`)));
    expect(await publish(f, key, 2, 2)).toMatchObject({ current_version: 2 });
  },
);

// B1-36 §9 第 1、2 条：准入表与核心入口（BR-TEXT-28 准入表、不可配清单；contracts/home-schema.json
// 的 $defs/admission_home、admission_me、admission_search、core_route）。
// 反例只按 admission_me / admission_search 的原文取；保存与发布两条路径都要拒收并且不留痕迹。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { fields, send } from '../pages-admin/kit.ts';
import {
  HELP,
  accepted,
  external,
  icon,
  itemsOf,
  meItem,
  meSection,
  picture,
  poolCard,
  reader,
  refusedBoth,
  searchBanner,
  searchScroll,
  served,
  setup,
  staticCard,
  web,
  H5_ORIGIN,
  type Bad,
} from './kit.ts';

const h = useHarness();
const ITEMS = 'sections.0.data_source.items';
const many = (count: number) =>
  Array.from({ length: count }, (_, index) => meItem({ title: `服务${index + 1}` }));

it('[AC-B1-36#1] me 只收一张 more_services 金刚区：多出的卡、表外类型、别的编号、5 列、13 项、图标不合约，保存与发布都拒收；12 项照常可存可发布', async () => {
  // BR-TEXT-28 准入表「我的」行；§9 第 1、2 条；§12 第 1、2 条。
  const f = await setup(h);
  const withoutIcon = { title: '常见问题', action: HELP };
  const cases: Bad[] = [
    {
      name: '再加一张 banner',
      sections: [meSection(), staticCard('banner', 'extra')],
      path: 'sections.1',
      orArray: true,
    },
    {
      name: '再加一张金刚区',
      sections: [meSection(), meSection([meItem()], { id: 'more_services_2' })],
      path: 'sections.1',
      orArray: true,
    },
    {
      name: '只放一张 banner',
      sections: [staticCard('banner', 'more_services')],
      path: 'sections.0',
    },
    { name: '只放一张商品卡', sections: [poolCard('more_services')], path: 'sections.0' },
    {
      name: '编号不是 more_services',
      sections: [meSection([meItem()], { id: 'icons' })],
      path: 'sections.0.id',
    },
    {
      name: '5 列',
      sections: [meSection([meItem()], { props: { columns: 5 } })],
      path: 'sections.0.props.columns',
    },
    {
      name: '数据源不是 static',
      sections: [
        meSection([], {
          data_source: { kind: 'product_pool', pool_id: 'pool_demo_hot', limit: 4 },
        }),
      ],
      path: 'sections.0.data_source',
    },
    { name: '没有条目', sections: [meSection([])], path: ITEMS },
    { name: '13 个合法条目', sections: [meSection(many(13))], path: ITEMS },
    {
      name: '名称 7 个字',
      sections: [meSection([meItem({ title: '一二三四五六七' })])],
      path: `${ITEMS}.0.title`,
    },
    { name: '没有图标', sections: [meSection([withoutIcon])], path: `${ITEMS}.0.icon` },
    {
      name: '图标只写地址',
      sections: [meSection([meItem({ icon: icon('help').url })])],
      path: `${ITEMS}.0.icon`,
    },
    {
      name: '图标文件名与摘要不一致',
      sections: [meSection([meItem({ icon: { url: icon('a').url, sha256: icon('b').sha256 } })])],
      path: `${ITEMS}.0.icon`,
    },
    {
      name: '图标之外再带一张图',
      sections: [meSection([meItem({ image: 'https://example.com/img/a.png' })])],
      path: `${ITEMS}.0.image`,
    },
  ];
  const revision = await refusedBoth(h, f, 'me', cases);
  await accepted(f, 'me', revision, [meSection(many(12))]);
});

it('[AC-B1-36#1] search 只收一张置顶卡：横幅与商品条并存、表外类型、别的编号、union_material、props 多余键，保存与发布都拒收；两种卡单独一张都可存可发布', async () => {
  // BR-TEXT-28 准入表「搜索」行；§9 第 1 条；§12 第 1 条。
  const f = await setup(h);
  const material = {
    data_source: {
      kind: 'union_material',
      channels: [{ platform: 'taobao', channel_id: 'demo_channel_1' }],
    },
  };
  const cases: Bad[] = [
    {
      name: '横幅与商品条并存',
      sections: [searchBanner(), searchScroll()],
      path: 'sections.1',
      orArray: true,
    },
    {
      name: '两张横幅',
      sections: [searchBanner(), searchBanner([picture()], { id: 'search_top_2' })],
      path: 'sections.1',
      orArray: true,
    },
    {
      name: '金刚区',
      sections: [staticCard('icon_grid', 'search_top')],
      path: 'sections.0',
    },
    { name: '商品宫格', sections: [poolCard('search_top')], path: 'sections.0' },
    {
      name: '横幅编号不是 search_top',
      sections: [searchBanner([picture()], { id: 'banner_main' })],
      path: 'sections.0.id',
    },
    {
      name: '商品条编号不是 search_top',
      sections: [searchScroll({}, { id: 'hot_scroll' })],
      path: 'sections.0.id',
    },
    {
      name: '商品条取联盟物料',
      sections: [searchScroll({ title: '今日好价' }, material)],
      path: 'sections.0.data_source',
    },
    {
      name: '商品条 props 多余键',
      sections: [searchScroll({ title: '今日好价', extra: true })],
      path: 'sections.0.props.extra',
    },
    {
      name: '商品条标题 21 个字',
      sections: [searchScroll({ title: '价'.repeat(21) })],
      path: 'sections.0.props.title',
    },
  ];
  let revision = await refusedBoth(h, f, 'search', cases);
  revision = await accepted(f, 'search', revision, [searchBanner()]);
  await accepted(f, 'search', revision, [searchScroll({ title: '今日好价', more_action: HELP })]);
});

it('[AC-B1-36#1] 表外 page_key 拒收而 me 收下；home 仍不收 float_button、splash 与第二个弹窗，其余卡片照旧；custom:* 收多个 banner 与接商品池的宫格', async () => {
  // BR-TEXT-28 准入表 home 行与「custom:* 现行校验不变」；§9 第 1 条。
  const f = await setup(h);
  for (const key of ['orders', 'me2', 'search_top', 'custom:']) {
    const body = { sections: [meSection()], expected_revision: 0 };
    await fields(await send(f, 'save', key, body), ['page_key']);
  }
  await accepted(f, 'me', 0, [meSection()]);

  const revision = await refusedBoth(h, f, 'home', [
    {
      name: '悬浮按钮',
      sections: [{ ...staticCard('banner', 'float'), type: 'float_button' }],
      path: 'sections.0.type',
    },
    {
      name: '开屏图',
      sections: [{ ...staticCard('banner', 'splash'), type: 'splash' }],
      path: 'sections.0.type',
    },
    {
      name: '两个弹窗',
      sections: [staticCard('popup', 'popup_a'), staticCard('popup', 'popup_b')],
      path: 'sections',
    },
  ]);
  const wide = staticCard('icon_grid', 'icons', [picture()], { props: { columns: 5 } });
  await accepted(f, 'home', revision, [
    staticCard('banner', 'banner_a'),
    staticCard('banner', 'banner_b'),
    wide,
    poolCard('daily'),
    staticCard('popup', 'popup'),
  ]);
  // 外链 banner 在首页照旧收；专题页不套「我的」「搜索」的个数限制，收多个站内 banner 与接商品池的宫格。
  const link = picture({ action: external('https://brand.example.com/act') });
  await accepted(f, 'home', revision + 2, [staticCard('banner', 'top', [link])]);
  const topic = picture({ action: web(`${H5_ORIGIN}/topic/autumn`) });
  await accepted(f, 'custom:autumn', 0, [
    staticCard('banner', 'top'),
    staticCard('banner', 'topic', [topic]),
    poolCard('daily'),
  ]);
});

/** contracts/home-schema.json $defs/core_route 的完整枚举，各带 routes.json 认可的参数。 */
const CORE: Readonly<Record<string, object>> = {
  OrderList: { scope: 'self' },
  OrderDetail: { order_id: 'o-1' },
  FindOrder: {},
  Wallet: {},
  Earnings: { platform: 'jd' },
  Ledger: {},
  Withdraw: {},
  WithdrawRecords: { withdrawal_id: 'w-1' },
  PayoutAccount: {},
  RealName: {},
  Reverify: {},
  ShareHub: {},
  InviteShare: {},
  Settings: {},
  PrivacyCenter: {},
  DeleteAccount: {},
  DataCopy: {},
  AuthManage: {},
  Agreement: { type: 'privacy' },
  LaborAgreement: {},
};
const coreTargets = Object.entries(CORE).map(([route, params]) => ({ route, params }));

function coreRoutesOfContract(): string[] {
  const file = new URL('../../../../contracts/home-schema.json', import.meta.url);
  const schema = JSON.parse(readFileSync(fileURLToPath(file), 'utf8')) as {
    $defs: { core_route: { enum: string[] } };
  };
  return schema.$defs.core_route.enum;
}

it('[AC-B1-36#2] me 的条目跳任一核心入口都拒收（保存与发布逐项）；首页金刚区链到同一批页面照旧可存可发布', async () => {
  // BR-TEXT-28 不可配清单；§9 第 2 条；§12 第 2 条：按 $defs/core_route 完整枚举逐项。
  expect(Object.keys(CORE).sort()).toEqual(coreRoutesOfContract().sort());
  const f = await setup(h);
  const cases = coreTargets.map((action) => ({
    name: action.route,
    // 第一项合法，核心入口在第二项：指到的是出错的那一项。
    sections: [meSection([meItem(), meItem({ title: '入口', action })])],
    path: `${ITEMS}.1.action`,
  }));
  const bare = { route: 'OrderList' };
  cases.push({
    name: 'OrderList 不带 params',
    sections: [meSection([meItem(), meItem({ title: '订单', action: bare })])],
    path: `${ITEMS}.1.action`,
  });
  await refusedBoth(h, f, 'me', cases);
  const entries = [...coreTargets, bare].map((action) => picture({ action }));
  await accepted(f, 'home', 0, [staticCard('icon_grid', 'icons', entries)]);
});

it('[AC-B1-36#2] search 的横幅条目与商品条「更多」跳任一核心入口都拒收（保存与发布逐项）；换成站内页就可存可发布', async () => {
  // BR-TEXT-28 不可配清单；§9 第 2、3 条；§12 第 2、4 条。
  const f = await setup(h);
  const cases = coreTargets.flatMap((action): Bad[] => [
    {
      name: `横幅第二条 ${action.route}`,
      sections: [searchBanner([picture(), picture({ action })])],
      path: `${ITEMS}.1.action`,
    },
    {
      name: `更多 ${action.route}`,
      sections: [searchScroll({ title: '今日好价', more_action: action })],
      path: 'sections.0.props.more_action',
    },
  ]);
  let revision = await refusedBoth(h, f, 'search', cases);
  const action = web(`${H5_ORIGIN}/topic/week`);
  revision = await accepted(f, 'search', revision, [searchBanner([picture({ action })])]);
  await accepted(f, 'search', revision, [searchScroll({ more_action: action })]);
});

it('[AC-B1-36#1] me 的条目缺名称、缺跳转、名称为空、字段类型不对或带没登记的键，保存与发布都拒收并指到该字段；名称 1 个字与 6 个字的可存可发布', async () => {
  // contracts/home-schema.json $defs/me_item（required、minLength、封闭）；§13 第 1 条。
  const f = await setup(h);
  const picked = icon('help');
  // 第一项合法，出错的是第二项。
  const bad = (name: string, item: object, field: string): Bad => ({
    name,
    sections: [meSection([meItem(), item])],
    path: `${ITEMS}.1.${field}`,
  });
  const revision = await refusedBoth(h, f, 'me', [
    bad('缺名称', { icon: picked, action: HELP }, 'title'),
    bad('缺跳转', { title: '常见问题', icon: picked }, 'action'),
    bad('名称为空', meItem({ title: '' }), 'title'),
    bad('名称是数字', meItem({ title: 5 }), 'title'),
    bad('跳转为空值', meItem({ action: null }), 'action'),
    bad('跳转没有路由', meItem({ action: { params: {} } }), 'action'),
    bad('多余键 subtitle', meItem({ subtitle: '新手必看' }), 'subtitle'),
    bad('多余键 url', meItem({ url: `${H5_ORIGIN}/topic` }), 'url'),
  ]);
  const items = [meItem({ title: '帮' }), meItem({ title: '一二三四五六' })];
  await accepted(f, 'me', revision, [meSection(items)]);
});

it('[AC-B1-36#1] search 商品条的标题为空或不是文字、「更多」不是跳转目标，保存与发布都拒收并指到该字段；不带标题、标题 1 个字与 20 个字的可存可发布', async () => {
  // $defs/slot_search_top 的 props（title 1–20 个字、more_action 为 in_app_target）；§13 第 1 条同类。
  const f = await setup(h);
  const title = '今日好价';
  const bad = (name: string, props: object, field: string): Bad => ({
    name,
    sections: [searchScroll(props)],
    path: `sections.0.props.${field}`,
  });
  let revision = await refusedBoth(h, f, 'search', [
    bad('标题为空', { title: '' }, 'title'),
    bad('标题是数字', { title: 5 }, 'title'),
    bad('「更多」为空值', { title, more_action: null }, 'more_action'),
    bad('「更多」没有路由', { title, more_action: { params: {} } }, 'more_action'),
  ]);
  for (const props of [{}, { title: '价' }, { title: '价'.repeat(20) }]) {
    revision = await accepted(f, 'search', revision, [searchScroll(props)]);
  }
});

it('[AC-B1-36#1] me 的图标只收配置素材域下的 PNG 或 SVG：摘要一致但在旧素材域、仿冒域名、http、别的格式、缺键或多键，保存与发布都拒收；PNG 与 SVG 可存可发布并原样下发', async () => {
  // BR-TEXT-30 图标；$defs/icon_asset「under the OSS media domain … (<sha256>.png or .svg)」；§13 第 5 条。
  const f = await setup(h);
  const picked = icon('help');
  const old = icon('help', 'png', 'https://old-media.slots.test/media/');
  const wrong: readonly (readonly [string, object])[] = [
    ['旧素材域的 PNG', old],
    ['旧素材域的 SVG', icon('help', 'svg', 'https://old-media.slots.test/media/')],
    ['只是前缀相同', icon('help', 'png', 'https://media.slots.test.evil.example.com/media/')],
    ['借用户名伪装', icon('help', 'png', 'https://media.slots.test@evil.example.com/media/')],
    ['素材域用 http', icon('help', 'png', 'http://media.slots.test/media/')],
    ['JPG', { ...picked, url: picked.url.replace(/png$/, 'jpg') }],
    ['SVG 文件名与摘要不一致', { ...icon('a', 'svg'), sha256: icon('b').sha256 }],
    ['缺摘要', { url: picked.url }],
    ['缺地址', { sha256: picked.sha256 }],
    ['多余键', { ...picked, alt: '帮助' }],
  ];
  const cases = wrong.map(([name, value]): Bad => ({
    name,
    sections: [meSection([meItem(), meItem({ icon: value })])],
    path: `${ITEMS}.1.icon`,
  }));
  const revision = await refusedBoth(h, f, 'me', cases);
  const items = [meItem(), meItem({ title: '矢量图', icon: icon('vector', 'svg') })];
  await accepted(f, 'me', revision, [meSection(items)]);
  expect(itemsOf(await served(await reader(h), f.appId, 'me'))).toEqual(items);

  // 首页金刚区的图标照旧可以是普通图片地址（$defs/icon_grid_item）。
  const plain = picture({ title: '旧图标', icon: old.url });
  await accepted(f, 'home', 0, [staticCard('icon_grid', 'icons', [plain])]);
});

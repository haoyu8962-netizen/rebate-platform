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
  meItem,
  meSection,
  picture,
  poolCard,
  refusedBoth,
  searchBanner,
  searchScroll,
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

it('[AC-B1-36#1] 表外 page_key 拒收而 me 收下；home 仍不收 float_button、splash 与第二个弹窗，其余卡片与 custom:* 的现行校验不变', async () => {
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
  // 专题页不套「我的」「搜索」的限制：多张卡、5 列、外链都照旧。
  const link = picture({ action: external('https://brand.example.com/act') });
  await accepted(f, 'custom:autumn', 0, [staticCard('banner', 'top', [link]), wide]);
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

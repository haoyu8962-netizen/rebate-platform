// B1-36 §9 第 6 条（保存与发布部分）：徽标（BR-TEXT-29 徽标；contracts/home-schema.json $defs/badge）。
// 只在 icon_grid 条目上；none / dot / text，text 1–2 个 Unicode 码点、过 BR-TEXT-13 禁用词；数字徽标
// 不可配。到期后的下发见 delivery.int.test.ts。
import { it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import {
  HOUR,
  accepted,
  cst,
  meItem,
  meSection,
  picture,
  refusedBoth,
  searchBanner,
  setup,
  staticCard,
  type Bad,
} from './kit.ts';

const h = useHarness();
const ITEMS = 'sections.0.data_source.items';
const text = (value: unknown) => ({ kind: 'text', text: value });

/** 形状、长度、数字徽标与禁用词的反例。 */
const REFUSED: readonly (readonly [string, unknown])[] = [
  ['旧写法：直接写字符串', '测试'],
  ['空值', null],
  ['没有 kind', { text: '新' }],
  ['kind 不在枚举里', { kind: 'number', value: 3 }],
  ['文字徽标没有文字', { kind: 'text' }],
  ['文字为空', text('')],
  ['三个汉字', text('限时抢')],
  ['三个表情（每个是一对代理项）', text('🎉🎁🎊')],
  ['基字加组合符再加一个字母，共三个码点', text('e\u0301x')],
  ['文字是数字类型', text(3)],
  ['红点带数量', { kind: 'dot', count: 5 }],
  ['红点带文字', { kind: 'dot', text: '新' }],
  ['none 带文字', { kind: 'none', text: '新' }],
  ['到期时刻不是 +08:00', { kind: 'dot', expire_at: '2026-11-30T15:59:59Z' }],
  ['禁用词「佣金」', text('佣金')],
  ['禁用词「返现」', text('返现')],
  ['禁用词「原价」', text('原价')],
];

/** 合法的徽标：两个表情是两个码点，基字加组合符也是两个码点。 */
const ALLOWED: readonly object[] = [
  { kind: 'none' },
  { kind: 'dot' },
  { kind: 'dot', expire_at: cst(24 * HOUR) },
  text('新'),
  text('特惠'),
  text('🎉🎁'),
  text('e\u0301'),
  { kind: 'text', text: '热', expire_at: cst(24 * HOUR) },
];

const GRIDS = [
  {
    grid: 'me 的金刚区',
    key: 'me',
    build: (badges: readonly unknown[]) => [
      meSection([meItem(), ...badges.map((badge) => meItem({ badge }))]),
    ],
  },
  {
    grid: '首页金刚区',
    key: 'home',
    build: (badges: readonly unknown[]) => [
      staticCard('icon_grid', 'icons', [picture(), ...badges.map((badge) => picture({ badge }))]),
    ],
  },
] as const;

it.each(GRIDS)(
  '[AC-B1-36#6] $grid：旧字符串、数字徽标、缺字或三个码点、禁用词等徽标，保存与发布都拒收并指到该条目的 badge；none、红点与 1–2 个码点的文字可存可发布',
  async ({ key, build }) => {
    // BR-TEXT-29 徽标、BR-TEXT-13；§9 第 6 条；§12 第 8 条。
    const f = await setup(h);
    const cases: Bad[] = REFUSED.map(([name, badge]) => ({
      name,
      sections: build([badge]),
      path: `${ITEMS}.1.badge`,
    }));
    const revision = await refusedBoth(h, f, key, cases);
    await accepted(f, key, revision, build(ALLOWED));
  },
);

it('[AC-B1-36#6] 徽标只在金刚区条目上：搜索横幅（含非主条目）、首页 banner、活动入口、弹窗的条目带徽标都拒收；去掉徽标就可存可发布', async () => {
  // BR-TEXT-29「徽标只在 icon_grid 条目」；§9 第 6 条；§12 第 8 条。
  const f = await setup(h);
  const dot = picture({ badge: { kind: 'dot' } });
  const revision = await refusedBoth(h, f, 'search', [
    { name: '横幅第一条', sections: [searchBanner([dot])], path: `${ITEMS}.0.badge` },
    {
      name: '横幅第二条（非主条目）',
      sections: [searchBanner([picture(), dot])],
      path: `${ITEMS}.1.badge`,
    },
    {
      name: '横幅条目写 none',
      sections: [searchBanner([picture({ badge: { kind: 'none' } })])],
      path: `${ITEMS}.0.badge`,
    },
  ]);
  const cards = ['banner', 'activity_entry', 'popup'] as const;
  const homeCases: Bad[] = cards.map((type) => ({
    name: `首页 ${type}`,
    sections: [staticCard(type, 'card', [picture(), dot])],
    path: `${ITEMS}.1.badge`,
  }));
  const homeRevision = await refusedBoth(h, f, 'home', homeCases);
  await accepted(f, 'search', revision, [searchBanner([picture(), picture()])]);
  await accepted(f, 'home', homeRevision, [
    ...cards.map((type) => staticCard(type, type, [picture(), picture()])),
    staticCard('icon_grid', 'icons', [dot]),
  ]);
});

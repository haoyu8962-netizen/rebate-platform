// B1-36 §9 第 4 条（保存与发布部分）：起止时刻（BR-TEXT-29、BR-TEXT-11；契约「an item's
// start_at..end_at inside its section's range and start before end」）。
// 条目区间超出 section 区间、开始晚于或等于结束、不是 +08:00 → 20001。读接口的过滤见
// delivery.int.test.ts。
import { it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import {
  HOUR,
  accepted,
  cst,
  meItem,
  meSection,
  picture,
  poolCard,
  refusedBoth,
  searchBanner,
  searchScroll,
  setup,
  staticCard,
  type Bad,
} from './kit.ts';

const h = useHarness();
const ITEM = 'sections.0.data_source.items.1';
const at = (hours: number) => cst(hours * HOUR);
/** 起止区间，单位小时（相对 NOW）；null = 不写这一端。 */
const range = (start: number | null, end: number | null) => ({
  ...(start === null ? {} : { start_at: at(start) }),
  ...(end === null ? {} : { end_at: at(end) }),
});

interface Slot {
  readonly slot: string;
  readonly key: 'me' | 'search' | 'home';
  /** 第一条不限时，第二条带 item；section 带 own。 */
  readonly build: (item: object, own?: object) => object[];
}
const SLOTS: readonly Slot[] = [
  {
    slot: 'me 金刚区',
    key: 'me',
    build: (item, own) => [meSection([meItem(), meItem({ title: '活动', ...item })], own)],
  },
  {
    slot: 'search 置顶横幅',
    key: 'search',
    build: (item, own) => [searchBanner([picture(), picture(item)], own)],
  },
  {
    slot: '首页 banner',
    key: 'home',
    build: (item, own) => [staticCard('banner', 'main', [picture(), picture(item)], own)],
  },
  {
    slot: '首页金刚区',
    key: 'home',
    build: (item, own) => [staticCard('icon_grid', 'icons', [picture(), picture(item)], own)],
  },
];

it.each(SLOTS)(
  '[AC-B1-36#4] $slot：条目区间超出 section 区间（含 section 只写一端）时保存与发布都拒收；在区间内、与 section 同区间或不写时刻的可存可发布',
  async ({ key, build }) => {
    // BR-TEXT-29；§9 第 4 条；§12 第 5 条。
    const f = await setup(h);
    const both = range(0, 10);
    const table: readonly (readonly [string, object, object])[] = [
      ['开始早于 section', range(-1, 5), both],
      ['结束晚于 section', range(5, 11), both],
      ['两端都超出', range(-1, 11), both],
      ['整段在 section 之前', range(-3, -2), both],
      ['整段在 section 之后', range(12, 13), both],
      ['section 只有开始：条目开始更早', range(-1, 5), range(0, null)],
      ['section 只有开始：条目整段在它之前', range(-3, -2), range(0, null)],
      ['section 只有结束：条目结束更晚', range(5, 11), range(null, 10)],
      ['section 只有结束：条目整段在它之后', range(11, 12), range(null, 10)],
    ];
    const cases: Bad[] = table.map(([name, item, own]) => ({
      name,
      sections: build(item, own),
      path: ITEM,
    }));
    let revision = await refusedBoth(h, f, key, cases);
    for (const [item, own] of [
      [range(2, 5), both],
      [both, both],
      [{}, both],
      [range(2, 5), range(0, null)],
      [range(2, 5), range(null, 10)],
      [range(-5, 50), {}],
    ] as const) {
      revision = await accepted(f, key, revision, build(item, own));
    }
  },
);

const ALL_SLOTS: readonly Slot[] = [
  ...SLOTS,
  {
    slot: '首页活动入口',
    key: 'home',
    build: (item, own) => [staticCard('activity_entry', 'act', [picture(), picture(item)], own)],
  },
  {
    slot: '首页弹窗',
    key: 'home',
    build: (item, own) => [staticCard('popup', 'popup', [picture(), picture(item)], own)],
  },
];

it.each(ALL_SLOTS)(
  '[AC-B1-36#4] $slot：条目只写一端而这一端落在 section 区间之外，保存与发布都拒收；只写一端且落在区间内或与 section 同一时刻的可存可发布',
  async ({ key, build }) => {
    // BR-TEXT-29「条目的区间不得超出所在 section 的区间」；§13 第 2 条。
    const f = await setup(h);
    const both = range(0, 10);
    const opened = range(0, null);
    const closing = range(null, 10);
    const table: readonly (readonly [string, object, object])[] = [
      ['只写开始：早于 section 开始', range(-1, null), both],
      ['只写开始：晚于 section 结束', range(12, null), both],
      ['只写结束：晚于 section 结束', range(null, 11), both],
      ['只写结束：早于 section 开始', range(null, -2), both],
      ['section 只有开始，条目开始更早', range(-1, null), opened],
      ['section 只有开始，条目结束在它之前', range(null, -2), opened],
      ['section 只有结束，条目结束更晚', range(null, 11), closing],
      ['section 只有结束，条目开始在它之后', range(12, null), closing],
    ];
    const cases: Bad[] = table.map(([name, item, own]) => ({
      name,
      sections: build(item, own),
      path: ITEM,
    }));
    let revision = await refusedBoth(h, f, key, cases);
    for (const [item, own] of [
      [range(2, null), both],
      [range(null, 5), both],
      [opened, both],
      [closing, both],
      [range(2, null), opened],
      [range(null, 5), opened],
      [range(2, null), closing],
      [range(null, 5), closing],
    ] as const) {
      revision = await accepted(f, key, revision, build(item, own));
    }
  },
);

it.each(SLOTS)(
  '[AC-B1-36#4] $slot：条目或 section 的 start_at 晚于或等于 end_at，保存与发布都拒收；早于就可存可发布',
  async ({ key, build }) => {
    // BR-TEXT-29；§9 第 4 条。
    const f = await setup(h);
    const cases: Bad[] = [
      { name: '条目开始晚于结束', sections: build(range(5, 4)), path: ITEM },
      { name: '条目开始等于结束', sections: build(range(5, 5)), path: ITEM },
      { name: 'section 开始晚于结束', sections: build({}, range(5, 4)), path: 'sections.0' },
      { name: 'section 开始等于结束', sections: build({}, range(5, 5)), path: 'sections.0' },
    ];
    const revision = await refusedBoth(h, f, key, cases);
    await accepted(f, key, revision, build(range(4, 5), range(4, 5)));
  },
);

it.each(SLOTS)(
  '[AC-B1-36#4] $slot：时刻只收 +08:00，用 Z、别的偏移或不带偏移都拒收；开始等于结束同样拒收',
  async ({ key, build }) => {
    // BR-TEXT-11；§9 第 4 条「须 +08:00」。末一份让首页两行在主干上也有反例。
    const f = await setup(h);
    const wrong = [
      ['Z', '2026-10-20T00:00:00Z'],
      ['+09:00', '2026-10-20T00:00:00+09:00'],
      ['+00:00', '2026-10-20T00:00:00+00:00'],
      ['不带偏移', '2026-10-20T00:00:00'],
      ['只有日期', '2026-10-20'],
    ] as const;
    const cases = wrong.flatMap(([name, value]): Bad[] => [
      { name: `条目 end_at ${name}`, sections: build({ end_at: value }), path: `${ITEM}.end_at` },
      {
        name: `section start_at ${name}`,
        sections: build({}, { start_at: value }),
        path: 'sections.0.start_at',
      },
    ]);
    cases.push({ name: '开始等于结束', sections: build(range(5, 5)), path: ITEM });
    const revision = await refusedBoth(h, f, key, cases);
    const end = '2026-10-20T00:00:00+08:00';
    await accepted(f, key, revision, build({ end_at: end }, { end_at: end }));
  },
);

it('[AC-B1-36#4] 活动入口、弹窗、商品卡与搜索商品条的区间同样要检查；公告条原有的起止字段照旧可存可发布', async () => {
  // BR-TEXT-29「section 与条目」；§9 第 4 条「notice_bar 原有字段照旧」。
  const f = await setup(h);
  const late = picture(range(5, 11));
  const own = range(0, 10);
  const revision = await refusedBoth(h, f, 'home', [
    {
      name: '活动入口条目超出',
      sections: [staticCard('activity_entry', 'activity', [picture(), late], own)],
      path: ITEM,
    },
    {
      name: '弹窗条目超出',
      sections: [staticCard('popup', 'popup', [picture(), late], own)],
      path: ITEM,
    },
    {
      name: '商品卡开始等于结束',
      sections: [poolCard('daily', range(5, 5))],
      path: 'sections.0',
    },
  ]);
  const slotRevision = await refusedBoth(h, f, 'search', [
    {
      name: '搜索商品条开始晚于结束',
      sections: [searchScroll({ title: '今日好价' }, range(6, 5))],
      path: 'sections.0',
    },
  ]);
  const notice = (patch: object) => ({
    item_id: 'notice_1',
    content_version: 1,
    text: '国庆期间客服时间调整',
    target: null,
    closable: true,
    start_at: '2026-10-01T00:00:00+08:00',
    end_at: null,
    ...patch,
  });
  const ending = { item_id: 'notice_2', closable: false, end_at: '2026-10-12T00:00:00+08:00' };
  await accepted(f, 'home', revision, [
    {
      id: 'notice',
      type: 'notice_bar',
      version: 1,
      props: { items: [notice({}), notice(ending)] },
      data_source: { kind: 'static' },
    },
    staticCard('activity_entry', 'activity', [picture(range(1, 9))], own),
    staticCard('popup', 'popup', [picture(range(1, 9))], own),
    poolCard('daily', own),
  ]);
  await accepted(f, 'search', slotRevision, [searchScroll({ title: '今日好价' }, own)]);
});

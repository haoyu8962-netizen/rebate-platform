// F1-18a：活动专题页 custom:<slug> 的保存与发布准入（08 BR-TEXT-28 准入表 `custom:<slug>` 行、BR-TEXT-30）
// 规则测试的公用夹具。建站点、种数据、保存、发布与快照都用 operation-slots、pages-admin 两份 kit，只读引用。
// data.fields 只断言「指到了该指的位置」，不断言有没有别的路径。
import { expect } from 'vitest';
import type { Harness } from '../../admin/auth/kit.ts';
import {
  H5_ORIGIN,
  SECOND,
  external,
  picture,
  poolCard,
  searchScroll,
  staticCard,
  web,
  type Setup,
} from '../operation-slots/kit.ts';
import { rejected, send, snapshot, type Sent } from '../pages-admin/kit.ts';

export const PAGE = 'custom:autumn_promo';
/** 合成的可选频道，用例文件里把频道白名单换成只有它。 */
export const CHANNEL = { platform: 'taobao', channel_id: 'sales_a' };
export const PARTNER = 'https://brand.example.com/act/1';

const UNION = { kind: 'union_material', channels: [CHANNEL] };

/** 一份该被拒的专题页内容，`path` 是 data.fields 要指到的位置（它本身或它之下）。 */
export interface Refusal {
  readonly name: string;
  readonly sections: object[];
  readonly path: string;
}

/** 合格的专题页：两个 banner（站内路由、站内 H5）与两个接商品池的宫格。 */
export const goodSections = (): object[] => [
  staticCard('banner', 'banner_top'),
  poolCard('grid_daily'),
  staticCard('banner', 'banner_topic', [picture({ action: web(`${H5_ORIGIN}/topic/autumn`) })]),
  poolCard('grid_hot', { data_source: { kind: 'product_pool', pool_id: 'pool_hot', limit: 6 } }),
];

/** 首页收得下、专题页不收的六种卡。 */
export const HOME_ONLY: readonly (readonly [string, object])[] = [
  ['popup', staticCard('popup', 'popup')],
  ['icon_grid', staticCard('icon_grid', 'icons', [picture()], { props: { columns: 4 } })],
  ['product_scroll', searchScroll({ title: '今日好价' }, { id: 'hot_scroll' })],
  ['notice_bar', { id: 'notice', type: 'notice_bar', version: 1, data_source: { kind: 'api' } }],
  ['activity_entry', staticCard('activity_entry', 'activity')],
  ['feed_infinite', { id: 'feed', type: 'feed_infinite', version: 1, data_source: UNION }],
];
export const unionGrid = (): object => poolCard('grid_union', { data_source: UNION });

/** 出错的卡放在一张合格 banner 之后，路径要指到第二张。 */
const second = (name: string, section: object, path = 'sections.1'): Refusal => ({
  name,
  sections: [staticCard('banner', 'banner_ok'), section],
  path,
});

export const TYPE_CASES: readonly Refusal[] = [
  ...HOME_ONLY.map(([type, section]) => second(type, section)),
  ...['float_button', 'splash', 'member_banner'].map((type) =>
    second(type, { ...staticCard('banner', 'extra'), type }),
  ),
];
export const GRID_CASE: Refusal = second(
  '宫格接 union_material',
  unionGrid(),
  'sections.1.data_source',
);

/** 跳转目标放在 banner 的第二个条目，第一个条目合格。 */
export const targetCase = (name: string, action: object): Refusal => ({
  name,
  sections: [staticCard('banner', 'banner_top', [picture(), picture({ action })])],
  path: 'sections.0.data_source.items.1.action',
});
export const TARGET_CASES: readonly Refusal[] = [
  targetCase('外链页 ExternalPage', external(PARTNER)),
  targetCase('ExternalPage 指向白名单内的地址', external(`${H5_ORIGIN}/topic`)),
  targetCase('核心入口 Wallet', { route: 'Wallet' }),
  targetCase('WebPage 用 http', web('http://h5.example.test/topic')),
  targetCase('WebPage 的来源不在 bridge_origins 里', web(PARTNER)),
  targetCase('没登记的路由', { route: 'NoSuchPage' }),
  targetCase('Search 的平台不在枚举里', { route: 'Search', params: { platform: 'nowhere' } }),
  targetCase('Help 带没登记的参数', { route: 'Help', params: { from: 'topic' } }),
  targetCase('没有 in_app 入口的 InviteLink', { route: 'InviteLink', params: { code: 'ABC123' } }),
];

/** 20001，且 data.fields 至少有一条等于 path 或在它之下。 */
export async function refusedAt(sent: Sent, bad: Refusal): Promise<void> {
  const label = `${sent.op}：${bad.name}`;
  expect(sent.response.statusCode, `${label} ${JSON.stringify(sent.response.json())}`).toBe(400);
  await rejected(sent, 20001);
  const { fields } = sent.response.json<{ data: { fields: string[] } }>().data;
  const hit = fields.some((field) => field === bad.path || field.startsWith(`${bad.path}.`));
  expect(hit, `${label}：fields 要指到 ${bad.path}，实际 ${fields.join('、')}`).toBe(true);
}

/** 每一份存到还没建过的专题页都被拒，页面、版本与操作日志都不变。 */
export async function refusedOnSave(h: Harness, f: Setup, cases: readonly Refusal[]) {
  const before = await snapshot(h, f.appId);
  for (const bad of cases) {
    f.clock.advanceMs(SECOND);
    const body = { sections: bad.sections, expected_revision: 0 };
    await refusedAt(await send(f, 'save', PAGE, body), bad);
    expect(await snapshot(h, f.appId), `${bad.name}：被拒的保存什么都没写`).toEqual(before);
  }
}

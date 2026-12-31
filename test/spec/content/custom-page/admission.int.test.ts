// F1-18a：专题页 custom:<slug> 的保存与发布（08 BR-TEXT-28 准入表 `custom:<slug>` 行、BR-TEXT-30「跳转目标」）。
// 只收 banner 与接商品池的 product_grid，跳转只许站内；不合 20001，什么都不写。
import { expect, it, vi } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import {
  H5_ORIGIN,
  HELP,
  HOUR,
  SECOND,
  TOPICS_ORIGIN,
  accepted,
  external,
  picture,
  poolCard,
  seedDrafts,
  setup,
  staticCard,
  web,
  type Setup,
} from '../operation-slots/kit.ts';
import { detail, save, send, snapshot, success } from '../pages-admin/kit.ts';
import { jobs } from '../pages-schedule/kit.ts';
import {
  GRID_CASE,
  HOME_ONLY,
  PAGE,
  PARTNER,
  TARGET_CASES,
  TYPE_CASES,
  goodSections,
  refusedAt,
  refusedOnSave,
  targetCase,
  unionGrid,
  type Refusal,
} from './kit.ts';

// 只替换频道白名单，用一个合成的可选频道：联盟物料在专题页被拒是因为准入，不是因为频道不可选。
vi.mock('../../../../apps/api/src/modules/platform/specs/material-channels.ts', () => ({
  getMaterialChannels: () => ({
    version: 'synthetic',
    channels: [
      {
        platform: 'taobao',
        channel_id: 'sales_a',
        name: '合成可选频道',
        sort_basis: 'sales',
        selectable: true,
        source: 'synthetic',
      },
    ],
  }),
}));

const h = useHarness();
const ALL_CASES: readonly Refusal[] = [...TYPE_CASES, GRID_CASE, ...TARGET_CASES];

it('[AC-F1-18a#7] 专题页保存：弹窗、金刚区、商品条、公告条、活动入口、信息流、悬浮按钮、开屏图、未登记的类型各自 20001 并指到那张卡，库与日志不变；多个 banner 与接商品池的宫格、空页可存可发布', async () => {
  const f = await setup(h);
  // 前六种在首页存得下，说明卡片本身没写错。
  await accepted(
    f,
    'home',
    0,
    HOME_ONLY.map(([, section]) => section),
  );
  await refusedOnSave(h, f, TYPE_CASES);
  const revision = await accepted(f, PAGE, 0, goodSections());
  await accepted(f, PAGE, revision, []);
});

it('[AC-F1-18a#8] 专题页的宫格接 union_material，保存 20001 并指到它的 data_source，库与日志不变；同一宫格在首页可存，换成 product_pool 在专题页可存可发布', async () => {
  const f = await setup(h);
  await accepted(f, 'home', 0, [unionGrid()]);
  await refusedOnSave(h, f, [GRID_CASE]);
  await accepted(f, PAGE, 0, [staticCard('banner', 'banner_ok'), poolCard('grid_union')]);
});

it('[AC-F1-18a#9] 专题页 banner 跳外链页、核心入口、http 或名单外的网页、没登记或没有站内入口的路由、参数不合契约，保存 20001 并指到该条目的跳转，库与日志不变；站内路由与两个白名单来源可存可发布', async () => {
  const f = await setup(h);
  await refusedOnSave(h, f, TARGET_CASES);
  let revision = 0;
  for (const action of [
    HELP,
    { route: 'Help', params: { article_id: 'sign_in_guide' } },
    { route: 'Search', params: { q: '洗衣液', platform: 'jd' } },
    web(`${H5_ORIGIN}/topic/double11`),
    web(`${TOPICS_ORIGIN}/autumn`),
  ]) {
    revision = await accepted(f, PAGE, revision, targetCase('站内目标', action).sections);
  }
});

it('[AC-F1-18a#10] 没有 bridge_origins 时专题页只认 h5_base_url 的来源：跳别的站内域名保存 20001，跳 h5_base_url 的来源可存可发布', async () => {
  const f = await setup(h, null);
  const topics = targetCase('不是 h5_base_url 的来源', web(`${TOPICS_ORIGIN}/autumn`));
  await refusedOnSave(h, f, [topics]);
  const topic = targetCase('h5_base_url 的来源', web(`${H5_ORIGIN}/autumn`));
  await accepted(f, PAGE, 0, topic.sections);
});

/** 绕过保存入口把每一份不合准入的内容种成草稿，逐个发布都被拒，草稿、页面、日志与队列都不变。 */
async function refusedOnPublish(f: Setup, schedule: boolean) {
  await seedDrafts(
    h,
    f,
    PAGE,
    ALL_CASES.map((bad) => bad.sections),
  );
  const before = await snapshot(h, f.appId);
  for (const [index, bad] of ALL_CASES.entries()) {
    f.clock.advanceMs(SECOND);
    const body = { version: index + 1, gray_percent: 100, expected_revision: 1 };
    const sent = await send(f, 'publish', PAGE, schedule ? { ...body, ...inOneHour(f) } : body);
    await refusedAt(sent, bad);
  }
  const after = await snapshot(h, f.appId);
  expect(after, '被拒的发布什么都没写').toEqual(before);
  expect(after.versions.map((row) => row.status)).toEqual(ALL_CASES.map(() => 'draft'));
  expect(await jobs(h, f.appId), '没有到点任务').toEqual([]);
  expect(await detail(f, PAGE)).toMatchObject({
    current_version: null,
    gray_version: null,
    revision: 1,
    scheduled: null,
  });
}

/** 一小时后，在契约允许的 30 天以内。 */
function inOneHour(f: Setup) {
  return { publish_at: new Date(f.clock.now().getTime() + HOUR).toISOString() };
}

it('[AC-F1-18a#11] 库里已有的不合准入的专题页草稿，发布时照样 20001 并指到同一位置，页面仍未发布、库与日志不变；再存一份合格的可以发布', async () => {
  const f = await setup(h);
  await refusedOnPublish(f, false);
  await accepted(f, PAGE, 1, goodSections());
});

it('[AC-F1-18a#12] 同样的旧草稿带合格的 publish_at 定时发布也 20001，不留下待发布的定时与到点任务；合格的草稿用同样的时间可以定时', async () => {
  const f = await setup(h);
  await refusedOnPublish(f, true);
  const draft = await save(f, PAGE, 1, goodSections());
  const body = { version: draft.version, gray_percent: 100, expected_revision: 2 };
  const page = await success(await send(f, 'publish', PAGE, { ...body, ...inOneHour(f) }));
  expect(page).toMatchObject({ current_version: null, scheduled: { version: draft.version } });
  expect(await jobs(h, f.appId)).toHaveLength(1);
});

it('[AC-F1-18a#13] 同一张外链 banner、同一张金刚区：专题页保存 20001，首页照旧可存可发布', async () => {
  // BR-TEXT-30「适用范围」：首页原有的类型照旧可用 ExternalPage。
  const f = await setup(h);
  const cases: Refusal[] = [
    {
      name: '外链 banner',
      sections: [staticCard('banner', 'link', [picture({ action: external(PARTNER) })])],
      path: 'sections.0.data_source.items.0.action',
    },
    { name: '金刚区', sections: [staticCard('icon_grid', 'icons')], path: 'sections.0' },
  ];
  await refusedOnSave(h, f, cases);
  let revision = 0;
  for (const { sections } of cases) revision = await accepted(f, 'home', revision, sections);
});

// F1-18a 第一轮评审补测：专题页 banner 的显式 null 标识（08 BR-TEXT-17、BR-TEXT-28）、条目起止时间
// （BR-TEXT-29「起止时间」第 1、2 项）、显式 bridge_origins 与发布时重新校验（BR-TEXT-30「跳转目标」）。
// 时刻只取离边界至少 1 小时的，不写恰在边界上的下发期望。
import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import {
  H5_ORIGIN,
  HOUR,
  SECOND,
  TOPICS_ORIGIN,
  accepted,
  cst,
  picture,
  poolCard,
  reader,
  seedPublished,
  served,
  setup,
  site,
  staticCard,
  web,
  type Setup,
} from '../operation-slots/kit.ts';
import { detail, save, send, snapshot } from '../pages-admin/kit.ts';
import { jobs } from '../pages-schedule/kit.ts';
import { PAGE, refusedAt, refusedOnSave, targetCase, type Refusal } from './kit.ts';

const h = useHarness();
const LABEL = { ad_label: '推广' };
/** 起止区间，单位小时（相对 NOW）。 */
const range = (start: number, end: number) => ({
  start_at: cst(start * HOUR),
  end_at: cst(end * HOUR),
});

it('[AC-F1-18a#18] 专题页 banner 的 ad_label 显式为 null，下发是「推广」，库里仍是 null', async () => {
  const s = await site(h);
  const blank = staticCard('banner', 'blank', [picture()], { ad_label: null });
  await seedPublished(h, s, PAGE, [blank]);
  const before = await snapshot(h, s.appId);
  expect(before.versions.map((row) => row.sections)).toEqual([[blank]]);

  const page = await served(await reader(h), s.appId, PAGE);
  expect(page.sections).toEqual([{ ...blank, ...LABEL }]);
  expect(await snapshot(h, s.appId), '读取不改库里的内容').toEqual(before);
});

it('[AC-F1-18a#19] 专题页 banner 的条目早于卡片开始或晚于卡片结束，保存 20001 并指到该条目，库与日志不变；与卡片同起止的可存可发布，下发带「推广」', async () => {
  const f = await setup(h);
  const own = range(-2, 2);
  const banner = (item: object) =>
    staticCard('banner', 'banner_top', [picture(), picture(item)], own);
  const path = 'sections.0.data_source.items.1';
  const cases: Refusal[] = [
    { name: '条目早于卡片开始', sections: [banner(range(-3, 1))], path },
    { name: '条目晚于卡片结束', sections: [banner(range(-1, 3))], path },
  ];
  await refusedOnSave(h, f, cases);

  const same = banner(own);
  await accepted(f, PAGE, 0, [same]);
  // 起止校验对各页本就一样；专题页补标识是这一条在主干上变红的地方。
  const page = await served(await reader(h), f.appId, PAGE);
  expect(page.sections).toEqual([{ ...same, ...LABEL }]);
});

it('[AC-F1-18a#20] 专题页 banner 里已结束、未开始的条目不下发，只留当前有效的那条，卡片仍带「推广」；条目都不在有效期的 banner 整张不下发', async () => {
  const s = await site(h);
  const ended = picture({ title: '已结束', ...range(-2, -1) });
  const running = picture({ title: '进行中', ...range(-1, 1) });
  const pending = picture({ title: '未开始', ...range(1, 2) });
  const grid = poolCard('daily');
  await seedPublished(h, s, PAGE, [
    staticCard('banner', 'mixed', [ended, pending, running]),
    staticCard('banner', 'gone', [ended, pending]),
    grid,
  ]);
  const before = await snapshot(h, s.appId);

  const page = await served(await reader(h), s.appId, PAGE);
  expect(page.sections).toEqual([{ ...staticCard('banner', 'mixed', [running]), ...LABEL }, grid]);
  expect(await snapshot(h, s.appId), '读取不改库里的内容').toEqual(before);
});

/** 把 bridge_origins 改成 origins，并拨过 60 秒（契约没有承诺改动即时生效）。 */
async function trustOnly(f: Setup, origins: readonly string[]) {
  await h.db
    .updateTable('config_items')
    .set({ value: JSON.stringify({ origins }), version: 2 })
    .where('app_id', '=', f.appId)
    .where('key', '=', 'bridge_origins')
    .execute();
  f.clock.advanceMs(120 * SECOND);
}

it('[AC-F1-18a#21] 名单缩成只剩 h5_base_url 的来源后，跳已移出的第二个来源的专题页 banner 新保存、旧草稿立即发布与定时发布都 20001 并指到该条目的跳转，库与日志不变、不留定时与到点任务，页面仍未发布；跳 h5_base_url 的来源可存可发布', async () => {
  const f = await setup(h, [H5_ORIGIN, TOPICS_ORIGIN]);
  const removed = targetCase('已移出名单的第二个来源', web(`${TOPICS_ORIGIN}/autumn`));
  const draft = await save(f, PAGE, 0, removed.sections);
  expect(draft).toMatchObject({ version: 1, status: 'draft' });

  await trustOnly(f, [H5_ORIGIN]);
  const before = await snapshot(h, f.appId);
  const body = { version: 1, gray_percent: 100, expected_revision: 1 };
  const publish_at = new Date(f.clock.now().getTime() + HOUR).toISOString();
  const attempts = [
    ['新保存', 'save', { sections: removed.sections, expected_revision: 1 }],
    ['立即发布', 'publish', body],
    ['定时发布', 'publish', { ...body, publish_at }],
  ] as const;
  for (const [name, op, payload] of attempts) {
    f.clock.advanceMs(SECOND);
    await refusedAt(await send(f, op, PAGE, payload), { ...removed, name });
    expect(await snapshot(h, f.appId), `${name}：被拒后什么都没写`).toEqual(before);
  }
  expect(await jobs(h, f.appId), '没有到点任务').toEqual([]);
  expect(await detail(f, PAGE)).toMatchObject({
    current_version: null,
    gray_version: null,
    revision: 1,
    scheduled: null,
  });

  const kept = targetCase('h5_base_url 的来源', web(`${H5_ORIGIN}/topic/autumn`));
  await accepted(f, PAGE, 1, kept.sections);
});

// F1-18a：GET /v1/pages/custom:<slug> 的推广标识（08 BR-TEXT-17；BR-TEXT-28 细则「推广标识」）与旧内容下发。
// 页面绕过保存入口直接种成已发布版本。
import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import {
  external,
  picture,
  poolCard,
  reader,
  seedPublished,
  served,
  site,
  staticCard,
} from '../operation-slots/kit.ts';
import { snapshot } from '../pages-admin/kit.ts';
import { PAGE, PARTNER } from './kit.ts';

const h = useHarness();
const LABEL = { ad_label: '推广' };

it('[AC-F1-18a#14] 专题页的 banner 没写 ad_label 或写了别的字，下发都是「推广」，库里的内容不变；同页的宫格不带 ad_label，首页没写标识的 banner 下发仍没有', async () => {
  const s = await site(h);
  const plain = staticCard('banner', 'plain');
  const reworded = staticCard('banner', 'reworded', [picture()], { ad_label: '广告' });
  const grid = poolCard('daily');
  await seedPublished(h, s, PAGE, [plain, reworded, grid]);
  await seedPublished(h, s, 'home', [plain, grid]);
  const before = await snapshot(h, s.appId);
  const api = await reader(h);

  const custom = await served(api, s.appId, PAGE);
  expect(custom.sections).toEqual([{ ...plain, ...LABEL }, { ...reworded, ...LABEL }, grid]);
  expect(custom.sections[2]).not.toHaveProperty('ad_label');

  const home = await served(api, s.appId, 'home');
  expect(home.sections).toEqual([plain, grid]);
  expect(home.sections[0]).not.toHaveProperty('ad_label');
  expect(await snapshot(h, s.appId), '读取不改库里的内容').toEqual(before);
});

it('[AC-F1-18a#15] 库里已发布的旧专题页（带外链 banner 与金刚区）照常下发、不报错，其中的 banner 同样补「推广」', async () => {
  const s = await site(h);
  const link = staticCard('banner', 'old_link', [picture({ action: external(PARTNER) })]);
  const icons = staticCard('icon_grid', 'old_icons');
  await seedPublished(h, s, PAGE, [link, icons]);
  const page = await served(await reader(h), s.appId, PAGE);
  expect(page).toMatchObject({ page_key: PAGE, version: 1 });
  expect(page.sections).toEqual([{ ...link, ...LABEL }, icons]);
});

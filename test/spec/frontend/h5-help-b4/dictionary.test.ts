// @vitest-environment jsdom
// 「没找到答案？」等四句取契约字典（design/specs/app-help.md §3；BR-TEXT-14 表 C「帮助中心·页面文字」）。
// 字典值与包内文字现在同字，只看默认文案分不出来，所以把这四个键换成试验值再看页面。
import { userEvent } from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { articles, BODY_TEXT, helpServer } from '../h5-help/fixtures.ts';
import { entry, mount } from '../h5-help/helpers.ts';
import { screen } from '../h5-b4-kit/dom.ts';

const trial = vi.hoisted(() => ({
  'help.no_answer.title': '字典试验甲：还有疑问？',
  'help.no_answer.desc': '字典试验乙：人工帮忙',
  'help.contact_cs': '字典试验丙：找客服',
  'help.article.more_help': '字典试验丁：继续找客服',
}));

vi.mock('../../../../apps/h5/src/shared/texts.ts', async (original) => {
  const source = await original<typeof import('../../../../apps/h5/src/shared/texts.ts')>();
  const values: Readonly<Record<string, string>> = trial;
  return {
    ...source,
    t: (key: string, params?: Readonly<Record<string, string>>) =>
      values[key] ?? source.t(key, params),
  };
});

it('[AC-F1-12b-HELP#23] 客服卡两句、【联系客服】和文章底部入口都取契约字典的值', async () => {
  mount(helpServer().api);
  await screen.findByText(articles[0]!.title);
  expect(screen.queryByText(trial['help.no_answer.title'])).not.toBeNull();
  expect(screen.queryByText(trial['help.no_answer.desc'])).not.toBeNull();
  expect(entry(trial['help.contact_cs'])).toBeTruthy();
  await userEvent.setup().click(entry(articles[0]!.title));
  await screen.findByText(BODY_TEXT);
  expect(entry(trial['help.article.more_help'])).toBeTruthy();
});

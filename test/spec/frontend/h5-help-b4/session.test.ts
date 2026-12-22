// @vitest-environment jsdom
// 课程进度在换页、登录和退出登录后的去留（design/specs/app-help.md §2「进度」）。
// 用真实 App 壳层与真实懒加载页面，只有原生桥与 HTTP 是假的（复用 ../h5-account-switch 的夹具）。
import { userEvent } from '@testing-library/user-event';
import type { UserEvent } from '@testing-library/user-event';
import { expect, it } from 'vitest';
import {
  mountShell,
  navigate,
  QUIET,
  switchBridge,
  switchServer,
} from '../h5-account-switch/switch-helpers.ts';
import { entry } from '../h5-help/helpers.ts';
import {
  BACK_HOME,
  backToGuide,
  directoryMain,
  isOn,
  LESSONS,
  MARK_NEXT,
  onLesson,
  openGuide,
  openLesson,
  progress,
  reachDirectory,
  settle,
} from './guide-kit.ts';
import { reply, sectionEntry, summaries } from './kit.ts';
import { screen } from '../h5-b4-kit/dom.ts';

/** 打开壳层里的帮助页，读完第 1 课，再打开第 4 课（没标已读）后回到课程目录。 */
async function readFirstLesson(): Promise<{
  native: ReturnType<typeof switchBridge>;
  user: UserEvent;
}> {
  const native = switchBridge();
  switchServer((request) =>
    new URL(request.url).pathname === '/v1/articles' ? reply(summaries()) : reply(null, 30701, 404),
  );
  await mountShell('/help');
  // 先确认帮助首页主体（常见问题列表）已经出来，再进新手课程。
  expect(await screen.findByText(summaries().items[0]!.title)).toBeTruthy();
  const user = userEvent.setup();
  await openGuide(user);
  await openLesson(user, LESSONS[0]);
  await user.click(entry(MARK_NEXT));
  await onLesson(LESSONS[1]);
  await backToGuide(user);
  await openLesson(user, LESSONS[3]);
  await backToGuide(user);
  expect(await progress()).toBe('已读1/5课');
  expect(directoryMain()).toBe('继续第4课');
  return { native, user };
}

it.each([
  { name: '游客登录后', loggedIn: true, read: '已读1/5课', main: '继续第2课' },
  { name: '退出登录后', loggedIn: false, read: '已读0/5课', main: '开始学习' },
])(
  '[AC-F1-12b-HELP#18] 「$name」课程进度为$read，「上次」回到默认，主按钮为【$main】',
  async ({ loggedIn, read, main }) => {
    const { native, user } = await readFirstLesson();
    await native.change(loggedIn);
    await settle();
    await reachDirectory(user);
    expect(await progress()).toBe(read);
    expect(directoryMain()).toBe(main);
  },
);

it('[AC-F1-12b-HELP#19] 切到别的 H5 页再回来：已读还在，所选分类和自查问题回到默认', async () => {
  const { user } = await readFirstLesson();
  await user.click(entry(BACK_HOME));
  await user.click(await screen.findByRole('button', { name: '返利失效' }));
  await user.click(sectionEntry('提现'));
  expect(isOn(entry('返利失效'))).toBe(true);
  expect(isOn(sectionEntry('提现'))).toBe(true);
  await navigate(QUIET);
  await screen.findByText('switch-quiet-page');
  await navigate('/help');
  // 「新手指南」卡的副标题在读过之后写「已读 N 课」。
  expect(await screen.findByText('已读 1 课')).toBeTruthy();
  expect(isOn(entry('全部'))).toBe(true);
  expect(isOn(sectionEntry('提现'))).toBe(false);
  expect(isOn(entry('订单未显示'))).toBe(true);
  expect(isOn(entry('返利失效'))).toBe(false);
});

it('[AC-F1-12b-HELP#31] 在别的 H5 页退出登录，再进帮助页时课程进度也已清空', async () => {
  const { native, user } = await readFirstLesson();
  await navigate(QUIET);
  await screen.findByText('switch-quiet-page');
  await native.change(false);
  await settle();
  await navigate('/help');
  await openGuide(user);
  expect(await progress()).toBe('已读0/5课');
  expect(directoryMain()).toBe('开始学习');
});

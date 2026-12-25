// @vitest-environment jsdom
// 新手课程目录、课时页与练习按钮（design/specs/app-help.md 第 1、2、4、5 节「第 4 批」）。
// 课程文字 08 无键，断言只用规格里写明的原文；桥目标与参数以 contracts/routes.json、bridge.schema.json 为准。
import { waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { BridgeError } from '@couli/bridge-sdk';
import { articles, BODY_TEXT, helpServer } from '../h5-help/fixtures.ts';
import { entry, mount } from '../h5-help/helpers.ts';
import {
  BACK_GUIDE,
  BACK_HOME,
  backToGuide,
  directoryMain,
  LESSONS,
  lessonRow,
  MARK_FINISH,
  MARK_NEXT,
  navigated,
  onLesson,
  openGuide,
  openLesson,
  ORDERS_BUTTON,
  ORDERS_PATH,
  pageScroll,
  PLATFORM_LESSONS,
  practiceBridge,
  progress,
  settle,
  tapDirectoryMain,
  type PracticeBridgeOptions,
} from './guide-kit.ts';
import { screen, within } from '../h5-b4-kit/dom.ts';

/** 打开帮助首页并进课程目录。 */
async function guide(options: PracticeBridgeOptions = {}) {
  const native = practiceBridge(options);
  mount(helpServer().api, { bridge: native.bridge });
  const user = userEvent.setup();
  await openGuide(user);
  return { native, user };
}

it('[AC-F1-12b-HELP#1] 没读过时课程目录写「已读 0 / 5 课」和【开始学习】，五课按 01～05 的顺序列出', async () => {
  await guide();
  expect(screen.getByRole('heading', { name: '第一单，怎么拿返利？' })).toBeTruthy();
  expect(await progress()).toBe('已读0/5课');
  expect(directoryMain()).toBe('开始学习');
  const rows = LESSONS.map((title) => lessonRow(title));
  rows.forEach((row, index) => {
    expect(within(row).getByText(`0${index + 1}`)).toBeTruthy();
    if (index > 0)
      expect(
        rows[index - 1]!.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
  });
});

it('[AC-F1-12b-HELP#2] 【继续第 N 课】先取最近打开、还没标已读的那一课，没有时取第一节没读过的课', async () => {
  const { user } = await guide();
  // 读完最后一课后没有「最近打开、还没标已读」的课：取第一节没读过的第 1 课。
  await openLesson(user, LESSONS[4]);
  await user.click(entry(MARK_FINISH));
  expect(await progress()).toBe('已读1/5课');
  expect(directoryMain()).toBe('继续第1课');
  // 打开第 4 课、没标已读就返回：取第 4 课，不取更靠前的第 1 课。
  await openLesson(user, LESSONS[3]);
  await backToGuide(user);
  expect(directoryMain()).toBe('继续第4课');
  await tapDirectoryMain(user);
  expect(await onLesson(LESSONS[3])).toBeTruthy();
});

it('[AC-F1-12b-HELP#3] 没读过的课给【标为已读，下一课】，读过的课给【下一课】且不重复计数', async () => {
  const { user } = await guide();
  await openLesson(user, LESSONS[0]);
  expect(screen.queryByRole('button', { name: '下一课' })).toBeNull();
  await user.click(entry(MARK_NEXT));
  await onLesson(LESSONS[1]);
  await backToGuide(user);
  expect(await progress()).toBe('已读1/5课');
  // 读过的行，序号换成「已读」。
  expect(within(lessonRow(LESSONS[0])).getByText('已读')).toBeTruthy();
  expect(within(lessonRow(LESSONS[0])).queryByText('01')).toBeNull();
  await openLesson(user, LESSONS[0]);
  expect(screen.queryByRole('button', { name: /标为已读/ })).toBeNull();
  await user.click(entry('下一课'));
  await onLesson(LESSONS[1]);
  await backToGuide(user);
  expect(await progress()).toBe('已读1/5课');
});

it('[AC-F1-12b-HELP#4] 最后一课没读过时给【标为已读，返回目录】，已读过再打开不给主按钮、只留【返回课程目录】', async () => {
  const { user } = await guide();
  await openLesson(user, LESSONS[4]);
  expect(screen.queryByRole('button', { name: /下一课/ })).toBeNull();
  await user.click(entry(MARK_FINISH));
  expect(await progress()).toBe('已读1/5课');
  await openLesson(user, LESSONS[4]);
  expect(entry(BACK_GUIDE)).toBeTruthy();
  expect(screen.queryAllByRole('button', { name: /标为已读|下一课|返回目录/ })).toEqual([]);
});

it('[AC-F1-12b-HELP#5] 读完中间这一课五课就全读完时，给【标为已读，返回目录】，目录改写「全部课程已读完」和【从头复习】', async () => {
  const { user } = await guide();
  await openLesson(user, LESSONS[0]);
  await user.click(entry(MARK_NEXT));
  await onLesson(LESSONS[1]);
  await user.click(entry(MARK_NEXT));
  await onLesson(LESSONS[2]);
  await backToGuide(user);
  await openLesson(user, LESSONS[3]);
  await user.click(entry(MARK_NEXT));
  await onLesson(LESSONS[4]);
  await user.click(entry(MARK_FINISH));
  expect(await progress()).toBe('已读4/5课');
  // 只剩第 3 课没读：它不是最后一课，也要返回目录。
  await openLesson(user, LESSONS[2]);
  expect(screen.queryByRole('button', { name: MARK_NEXT })).toBeNull();
  await user.click(entry(MARK_FINISH));
  expect(await progress()).toBe('已读5/5课');
  expect(screen.getByRole('heading', { name: '全部课程已读完' })).toBeTruthy();
  expect(directoryMain()).toBe('从头复习');
});

it('[AC-F1-12b-HELP#6] 只给最近打开、还没标已读的那一课：行尾显示「上次」，读屏名带「上次阅读」', async () => {
  const { user } = await guide();
  await openLesson(user, LESSONS[3]);
  await backToGuide(user);
  await openLesson(user, LESSONS[1]);
  await backToGuide(user);
  // 读屏名只有第 2 课带「上次阅读」；更早打开过、没标已读的第 4 课不带。
  expect(entry(/上次阅读/)).toBe(lessonRow(LESSONS[1]));
  const mark = within(lessonRow(LESSONS[1])).queryByText('上次', { exact: true });
  expect(mark, '第 2 课行尾须有看得见的「上次」').not.toBeNull();
  expect(
    within(lessonRow(LESSONS[1])).getByText(LESSONS[1]).compareDocumentPosition(mark!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).not.toBe(0);
  expect(screen.getAllByText('上次', { exact: true })).toHaveLength(1);
});

it.each([
  { lesson: 1, button: '试搜「牛奶」', target: { route: 'Search', params: { q: '牛奶' } } },
  { lesson: 2, button: '试搜「牛奶」', target: { route: 'Search', params: { q: '牛奶' } } },
  { lesson: 3, button: '试搜「牛奶」', target: { route: 'Search', params: { q: '牛奶' } } },
  { lesson: 4, button: ORDERS_BUTTON, target: { route: 'OrderList', params: { scope: 'self' } } },
  { lesson: 5, button: '查看余额流水', target: { route: 'Ledger', params: {} } },
])(
  '[AC-F1-12b-HELP#7] 第 $lesson 课的练习按钮【$button】经 nav.open 只打开写死的目标',
  async ({ lesson, button, target }) => {
    const { native, user } = await guide();
    await openLesson(user, LESSONS[lesson - 1]!);
    await user.click(entry(button));
    await navigated(native);
    expect(native.navTargets()).toEqual([target]);
  },
);

it.each<{ name: string; options: PracticeBridgeOptions }>([
  { name: 'App 没有 nav.open', options: { missing: ['nav.open'] } },
  { name: '不在 App 内', options: { inApp: false } },
])('[AC-F1-12b-HELP#8] $name 时不出练习按钮，只写操作路径', async ({ options }) => {
  const { native, user } = await guide(options);
  await openLesson(user, LESSONS[3]);
  expect(screen.getByText(ORDERS_PATH)).toBeTruthy();
  expect(screen.queryByRole('button', { name: ORDERS_BUTTON })).toBeNull();
  expect(native.navTargets()).toEqual([]);
});

it.each<{ name: string; nav: NonNullable<PracticeBridgeOptions['nav']> }>([
  { name: '桥调用失败', nav: () => Promise.reject(new BridgeError(90500, 'fixture failure')) },
  { name: '返回 opened=false', nav: () => Promise.resolve({ opened: false }) },
])(
  '[AC-F1-12b-HELP#9] nav.open $name：按钮保留，下面补操作路径，停在这一课且不自动重试',
  async ({ nav }) => {
    const { native, user } = await guide({ nav });
    await openLesson(user, LESSONS[3]);
    expect(entry(ORDERS_BUTTON)).toBeTruthy();
    expect(screen.queryByText(ORDERS_PATH)).toBeNull();
    await user.click(entry(ORDERS_BUTTON));
    expect(await screen.findByText(ORDERS_PATH)).toBeTruthy();
    await settle();
    expect(entry(ORDERS_BUTTON)).toBeTruthy();
    expect(screen.getByRole('heading', { name: LESSONS[3] })).toBeTruthy();
    expect(native.navTargets()).toHaveLength(1);
  },
);

const PRACTICE_TITLE = '分平台练习';

/** 课程目录「分平台练习」里出现的平台名。 */
function practicePlatforms(): string[] {
  return PLATFORM_LESSONS.map(({ name }) => name).filter(
    (name) => screen.queryAllByRole('button', { name: new RegExp(`^${name}`) }).length > 0,
  );
}

it.each([
  {
    name: '淘宝平台维护中、拼多多搜索关闭',
    features: {
      platform_status: { taobao: 'maintenance', jd: 'on', pdd: 'on' },
      search_status: { taobao: 'on', jd: 'on', pdd: 'off' },
    },
    shown: ['京东'],
  },
  {
    name: '京东缺搜索开关、拼多多缺平台状态',
    features: {
      platform_status: { taobao: 'on', jd: 'on' },
      search_status: { taobao: 'on', pdd: 'on' },
    },
    shown: ['淘宝'],
  },
])(
  '[AC-F1-12b-HELP#10] $name：分平台练习只显示两个开关都为 on 的平台',
  async ({ features, shown }) => {
    await guide({ features });
    await screen.findByRole('heading', { name: PRACTICE_TITLE });
    expect(practicePlatforms()).toEqual(shown);
  },
);

it.each<{ name: string; options: PracticeBridgeOptions; asked: boolean }>([
  { name: '不在 App 内', options: { inApp: false }, asked: false },
  { name: 'App 没有 app.getConfig', options: { missing: ['app.getConfig'] }, asked: false },
  {
    name: 'app.getConfig 调用失败',
    options: { configError: new BridgeError(90500, 'fixture failure') },
    asked: true,
  },
])('[AC-F1-12b-HELP#11] $name：整组分平台练习不显示，课程照常可读', async ({ options, asked }) => {
  const { native, user } = await guide(options);
  await settle();
  // 调用失败那一组须真的调过，不是还没去读。
  expect(native.calls('app.getConfig').length > 0).toBe(asked);
  expect(screen.queryByText(PRACTICE_TITLE)).toBeNull();
  expect(practicePlatforms()).toEqual([]);
  await openLesson(user, LESSONS[0]);
  expect(entry(MARK_NEXT)).toBeTruthy();
});

it.each(PLATFORM_LESSONS)(
  '[AC-F1-12b-HELP#12] 「$name」练习「$title」：搜索「$query」并带上平台，不给【标为已读】，不计进度也不影响「上次」',
  async ({ name, title, query, platform }) => {
    const { native, user } = await guide();
    await openLesson(user, LESSONS[2]);
    await backToGuide(user);
    await screen.findByRole('heading', { name: PRACTICE_TITLE });
    await user.click(entry(new RegExp(`^${name}`)));
    await onLesson(title);
    expect(screen.queryByRole('button', { name: /标为已读/ })).toBeNull();
    await user.click(entry(`试搜「${query}」`));
    await navigated(native);
    expect(native.navTargets()).toEqual([{ route: 'Search', params: { q: query, platform } }]);
    await backToGuide(user);
    expect(await progress()).toBe('已读0/5课');
    expect(directoryMain()).toBe('继续第3课');
  },
);

it('[AC-F1-12b-HELP#24] 进课时页焦点落在课名上，返回课程目录焦点回到刚才那一行', async () => {
  const { user } = await guide();
  await openLesson(user, LESSONS[3]);
  const title = screen.getByRole('heading', { name: LESSONS[3] });
  await waitFor(() => expect(document.activeElement).toBe(title));
  await backToGuide(user);
  await waitFor(() => expect(document.activeElement).toBe(lessonRow(LESSONS[3])));
});

it('[AC-F1-12b-HELP#25] 标为已读只记在页面内存：不写本机存储，也不为它发请求', async () => {
  const storage = vi.spyOn(Storage.prototype, 'setItem');
  const cookie = vi.spyOn(Document.prototype, 'cookie', 'set');
  const http = helpServer();
  mount(http.api, { bridge: practiceBridge().bridge });
  const user = userEvent.setup();
  await openGuide(user);
  await openLesson(user, LESSONS[0]);
  await user.click(entry(MARK_NEXT));
  await onLesson(LESSONS[1]);
  await backToGuide(user);
  expect(await progress()).toBe('已读1/5课');
  await settle();
  expect(storage).not.toHaveBeenCalled();
  expect(cookie).not.toHaveBeenCalled();
  expect(window.localStorage.length).toBe(0);
  expect(window.sessionStorage.length).toBe(0);
  // 只有常见问题列表的读请求，没有上报进度。
  expect(
    new Set(http.requests.map(({ method, url }) => `${method} ${new URL(url).pathname}`)),
  ).toEqual(new Set(['GET /v1/articles']));
});

it('[AC-F1-12b-HELP#26] 从帮助首页读文章再返回，停在原来的滚动位置', async () => {
  const page = pageScroll();
  mount(helpServer().api);
  await screen.findByText(articles[0]!.title);
  const user = userEvent.setup();
  page.top = 640;
  await user.click(entry(articles[0]!.title));
  await screen.findByText(BODY_TEXT);
  // 读文章时滚到别处，返回后不能沿用这个位置。
  page.top = 90;
  await user.click(entry(BACK_HOME));
  await screen.findByRole('button', { name: articles[0]!.title });
  await waitFor(() => expect(page.top).toBe(640));
});

it('[AC-F1-12b-HELP#27] 从课程目录看一课再返回，停在原来的滚动位置', async () => {
  const page = pageScroll();
  const { user } = await guide();
  page.top = 520;
  await openLesson(user, LESSONS[4]);
  page.top = 90;
  await backToGuide(user);
  await waitFor(() => expect(page.top).toBe(520));
});

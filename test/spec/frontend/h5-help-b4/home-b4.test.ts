// @vitest-environment jsdom
// 帮助首页的分类、常见问题各状态与订单问题自查、文章页返回按钮、只能离线阅读（design/specs/app-help.md
// 第 1、2 节「第 4 批」）。
// 分类请求与翻页已由 sections.test.ts 覆盖，这里只看读文章再回来之后的分类。
import { waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { articles, BODY_TEXT, doc, helpServer, paragraph } from '../h5-help/fixtures.ts';
import { entry, mount, paths } from '../h5-help/helpers.ts';
import {
  BACK_GUIDE,
  BACK_HOME,
  isOn,
  ISSUES,
  LESSONS,
  navigated,
  openGuide,
  ORDERS_BUTTON,
  practiceBridge,
  progress,
  selfCheck,
  type PracticeBridgeOptions,
} from './guide-kit.ts';
import {
  LOAD_FAILED,
  reply,
  sectionArticles,
  sectionEntry,
  sectionPage,
  SECTIONS,
  summaries,
} from './kit.ts';
import { screen, within } from '../h5-b4-kit/dom.ts';

/** 分类筛选组的读屏名（app-help.md §2「分类」；08 无键，规格写明的原文）。 */
const FILTER_NAME = '按帮助分类筛选';

it('[AC-F1-12b-HELP#13] 选了分类后读文章再返回帮助首页，所选分类和它的列表不变', async () => {
  const body = '分类文章的正文。';
  const items = sectionArticles('withdraw').map((item) => ({
    ...item,
    body: doc(paragraph(body)),
  }));
  const http = helpServer((url) => {
    const opened = items.find((item) => url.pathname === `/v1/articles/${item.article_id}`);
    if (opened !== undefined) return reply(opened);
    return url.searchParams.has('help_section') ? sectionPage(items) : reply(summaries());
  });
  mount(http.api);
  await screen.findByText(articles[0]!.title);
  const user = userEvent.setup();
  expect(isOn(entry('全部'))).toBe(true);
  await user.click(sectionEntry('提现'));
  await user.click(await screen.findByRole('button', { name: items[1]!.title }));
  await screen.findByText(body);
  await user.click(entry(BACK_HOME));
  for (const item of items) expect(await screen.findByText(item.title)).toBeTruthy();
  expect(isOn(sectionEntry('提现'))).toBe(true);
  expect(isOn(entry('全部'))).toBe(false);
  for (const article of articles) expect(screen.queryByText(article.title)).toBeNull();
});

it('[AC-F1-12b-HELP#14] 订单问题自查默认选中「订单未显示」且不给【查看我的订单】，换标签后标题和两步自查跟着换并播报', async () => {
  mount(helpServer().api, { bridge: practiceBridge().bridge });
  await screen.findByText(articles[0]!.title);
  expect(ISSUES.map((label) => isOn(entry(label)))).toEqual([true, false, false, false]);
  expect(selfCheck().steps).toHaveLength(2);
  expect(within(selfCheck().area).queryByRole('button', { name: ORDERS_BUTTON })).toBeNull();
  const seen = new Set([selfCheck().heading]);
  const user = userEvent.setup();
  for (const label of ISSUES.slice(1)) {
    const before = selfCheck().steps.map((step) => step.textContent);
    await user.click(entry(label));
    const { area, heading, steps } = selfCheck();
    expect(ISSUES.filter((issue) => isOn(entry(issue)))).toEqual([label]);
    expect(seen.has(heading), `「${label}」须换成自己的标题`).toBe(false);
    seen.add(heading);
    expect(steps).toHaveLength(2);
    for (const step of steps) {
      expect(before).not.toContain(step.textContent);
      expect(
        step.closest('[aria-live="polite"], [role="status"]'),
        '自查内容须在礼貌播报区内',
      ).not.toBeNull();
    }
    expect(within(area).getByRole('button', { name: ORDERS_BUTTON })).toBeTruthy();
  }
});

it('[AC-F1-12b-HELP#15] 自查的【查看我的订单】只经 nav.open 打开本人订单列表，全程不发订单请求', async () => {
  const http = helpServer();
  const native = practiceBridge();
  mount(http.api, { bridge: native.bridge });
  await screen.findByText(articles[0]!.title);
  const user = userEvent.setup();
  for (const label of ISSUES) await user.click(entry(label));
  await user.click(entry(ORDERS_BUTTON));
  await navigated(native);
  expect(native.navTargets()).toEqual([{ route: 'OrderList', params: { scope: 'self' } }]);
  // 只有首页常见问题的请求；假桥遇到 net.signedRequest 等其他方法会直接报错。
  expect(new Set(paths(http.requests))).toEqual(new Set(['/v1/articles']));
});

it.each([
  { name: '正常打开', status: 200, code: 0, reached: BODY_TEXT },
  { name: '加载失败', status: 500, code: 50001, reached: LOAD_FAILED },
  // 字典 error.30701 是「内容不存在或已下线」，受保护用例 ARTICLE#3 现在断言「文章不存在或已下线」，两种都认。
  { name: '已下线', status: 404, code: 30701, reached: /不存在或已下线/ },
])(
  '[AC-F1-12b-HELP#16] 从课程目录点进的文章「$name」时给【返回课程目录】，点了回到课程目录',
  async ({ status, code, reached }) => {
    const target = articles[0]!;
    const http = helpServer((url) => {
      if (url.pathname === '/v1/articles') return reply(summaries());
      return code === 0 ? reply(target) : reply(null, code, status);
    });
    mount(http.api);
    await screen.findByText(target.title);
    const user = userEvent.setup();
    await openGuide(user);
    // 课程目录照常列常见问题；从这里点进去，不是从首页。
    await user.click(await screen.findByRole('button', { name: target.title }));
    await screen.findByText(reached);
    expect(paths(http.requests).filter((path) => path !== '/v1/articles')).toEqual([
      `/v1/articles/${target.article_id}`,
    ]);
    expect(entry(BACK_GUIDE)).toBeTruthy();
    expect(screen.queryByRole('button', { name: BACK_HOME })).toBeNull();
    await user.click(entry(BACK_GUIDE));
    expect(await progress()).toBe('已读0/5课');
  },
);

it.each<{ name: string; options: PracticeBridgeOptions }>([
  { name: '在 App 外打开', options: { inApp: false } },
  // 桥能打开页面、客服和读配置，但没有接口客户端：同样只给离线阅读。
  { name: 'App 没有 app.getEnv', options: { missing: ['app.getEnv'] } },
])(
  '[AC-F1-12b-HELP#17] $name、没有接口客户端时只给五课折叠阅读，不出练习按钮、分平台练习、进度、自查和客服卡',
  async ({ options }) => {
    mount(null, { bridge: practiceBridge(options).bridge });
    await screen.findByText('暂时无法读取在线帮助。你可以先读下面的步骤，再回到凑狸 App 里练习。');
    expect(screen.getByRole('heading', { name: '新手指南' })).toBeTruthy();
    const user = userEvent.setup();
    const order: HTMLElement[] = [];
    for (const title of LESSONS) {
      const summary = await screen.findByText(new RegExp(title));
      const lesson = summary.closest('details');
      expect(lesson, `「${title}」须可折叠`).not.toBeNull();
      expect(lesson!.open).toBe(false);
      await user.click(summary);
      expect(lesson!.open).toBe(true);
      // 三个步骤，加一问一答（问答自己也可展开）。
      expect(lesson!.querySelectorAll('li')).toHaveLength(3);
      expect(lesson!.querySelectorAll('details')).toHaveLength(1);
      order.push(lesson!);
    }
    for (let index = 1; index < order.length; index += 1) {
      expect(
        order[index - 1]!.compareDocumentPosition(order[index]!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
    }
    expect(
      screen.queryAllByRole('button', { name: /试搜|查看我的订单|查看余额流水|标为已读|联系客服/ }),
    ).toEqual([]);
    for (const absent of ['分平台练习', '常见问题', '订单问题', '没找到答案？'])
      expect(screen.queryByText(absent)).toBeNull();
    expect(screen.queryByText(/已读\s*\d/)).toBeNull();
    expect(screen.queryByText(/^回到凑狸/)).toBeNull();
  },
);

it.each<{
  name: string;
  answer: () => Response | Promise<Response>;
  reached: (container: HTMLElement) => Promise<unknown>;
}>([
  {
    name: '加载中',
    answer: () => new Promise<Response>(() => {}),
    reached: (container) =>
      waitFor(() =>
        expect(
          container.querySelector('[aria-busy="true"], [data-slot="skeleton-block"]'),
        ).not.toBeNull(),
      ),
  },
  {
    name: '加载失败',
    answer: () => reply(null, 50001, 500),
    reached: () => screen.findByText(LOAD_FAILED),
  },
  {
    name: '为空',
    answer: () => reply(summaries([])),
    reached: () => screen.findByText('问题发布后会显示在这里'),
  },
])(
  '[AC-F1-12b-HELP#28] 常见问题「$name」时，新手指南卡、分类标签、订单问题和客服卡照常显示、可以用',
  async ({ answer, reached }) => {
    const http = helpServer(answer);
    const native = practiceBridge();
    const view = mount(http.api, { bridge: native.bridge });
    await waitFor(() => expect(http.requests).toHaveLength(1));
    await reached(view.container);
    const user = userEvent.setup();
    await user.click(entry('返利失效'));
    expect(isOn(entry('返利失效'))).toBe(true);
    await user.click(entry('联系客服'));
    await waitFor(() => expect(native.calls('cs.open')).toHaveLength(1));
    for (const { name } of SECTIONS) expect(sectionEntry(name)).toBeTruthy();
    await user.click(sectionEntry('提现'));
    expect(isOn(sectionEntry('提现'))).toBe(true);
    await openGuide(user);
    expect(await progress()).toBe('已读0/5课');
  },
);

it('[AC-F1-12b-HELP#29] 课程目录照常列常见问题和客服卡，但不带分类标签', async () => {
  mount(helpServer().api, { bridge: practiceBridge().bridge });
  // 首页有这组标签，进了课程目录才没有。
  expect(await screen.findByRole('group', { name: FILTER_NAME })).toBeTruthy();
  await openGuide(userEvent.setup());
  expect(await screen.findByRole('button', { name: articles[0]!.title })).toBeTruthy();
  expect(screen.getByRole('heading', { name: '常见问题' })).toBeTruthy();
  expect(entry('联系客服')).toBeTruthy();
  expect(screen.queryByRole('group', { name: FILTER_NAME })).toBeNull();
  expect(screen.queryByRole('button', { name: '全部' })).toBeNull();
});

it('[AC-F1-12b-HELP#30] 带 article_id 直接打开的文章加载失败时给【返回帮助首页】，点了到帮助首页', async () => {
  const http = helpServer((url) =>
    url.pathname === '/v1/articles' ? reply(summaries()) : reply(null, 50001, 500),
  );
  mount(http.api, { url: `/help?article_id=${articles[0]!.article_id}` });
  await screen.findByText(LOAD_FAILED);
  expect(screen.queryByRole('button', { name: BACK_GUIDE })).toBeNull();
  await userEvent.setup().click(entry(BACK_HOME));
  expect(await screen.findByRole('group', { name: FILTER_NAME })).toBeTruthy();
  expect(screen.getByTestId('location').textContent).toBe('/help');
});

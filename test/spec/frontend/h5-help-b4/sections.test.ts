// @vitest-environment jsdom
// Help home section entries and the per-section article list (design/specs/app-help.md §1 rows
// 「分类与常见问题」「分类文章列表」「加载失败 / 断网」, §3, §4 listArticles).
// Names come from the contract dictionary help.section.<help_section>.name (BR-TEXT-14). The batch 4
// design draws the sections as a chip row without the subtitles of the older grid, so the
// subtitles are not asserted. Section codes from the contract enum ArticleHelpSection; the list filter is the
// optional listArticles query parameter help_section (only with category=help).
import { act, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { articles, helpServer } from '../h5-help/fixtures.ts';
import { mount } from '../h5-help/helpers.ts';
import {
  expectSectionQuery,
  isSectionRequest,
  LOAD_FAILED,
  NO_CODE,
  reply,
  RETRY,
  SECTIONS,
  sectionArticles,
  sectionEntry,
  sectionPage,
  SERVER_ERROR,
  summaries,
} from './kit.ts';
import { screen } from '../h5-b4-kit/dom.ts';

it('[AC-F1-12b-HELP#32] 首页按字典展示六个分类的名称，首页请求不带 help_section', async () => {
  const http = helpServer();
  mount(http.api);
  await screen.findByText(articles[0]!.title);
  // sectionEntry asserts exactly one entry for each name.
  for (const section of SECTIONS) sectionEntry(section.name);
  // Home query shape (category, faq, cursor) is owned by AC-F1-03b-HOME; here only the section
  // filter must stay off the home list.
  expect(http.requests.length).toBeGreaterThan(0);
  expect(http.requests.filter(isSectionRequest)).toEqual([]);
});

for (const [index, section] of SECTIONS.entries()) {
  it(`[AC-F1-12b-HELP#${33 + index}] 点「${section.name}」以 help_section=${section.code} 请求该分类并展示返回的文章`, async () => {
    const items = sectionArticles(section.code);
    const http = helpServer((url) =>
      url.searchParams.has('help_section') ? sectionPage(items) : reply(summaries()),
    );
    mount(http.api);
    await screen.findByText(articles[0]!.title);
    await userEvent.setup().click(sectionEntry(section.name));
    for (const item of items) await screen.findByText(item.title);
    const sectionRequests = http.requests.filter(isSectionRequest);
    expect(sectionRequests).toHaveLength(1);
    expectSectionQuery(sectionRequests[0]!, section.code);
    // The home request that preceded the click stayed free of the section filter.
    expect(isSectionRequest(http.requests[0]!)).toBe(false);
  });
}

it('[AC-F1-12b-HELP#39] 分类游标与首页游标各自独立：进分类首请求不带首页游标，分类加载更多只用分类游标并追加，末页移除入口', async () => {
  const section = SECTIONS.find((item) => item.code === 'orders_claims')!;
  const items = sectionArticles(section.code);
  const homeCursor = 'home+/=第二页';
  const sectionCursor = 'section+/=第二页';
  const pending = Promise.withResolvers<Response>();
  const http = helpServer((url) => {
    const query = url.searchParams;
    if (query.has('help_section'))
      return query.has('cursor') ? pending.promise : sectionPage(items.slice(0, 2), sectionCursor);
    return query.has('cursor')
      ? reply(summaries(articles.slice(2)))
      : reply(summaries(articles.slice(0, 2), homeCursor));
  });
  mount(http.api);
  // The home list holds next_cursor=homeCursor (whether it shows load-more or reads on is owned
  // by AC-F1-03b-HOME), so a leaked home cursor would show up on the section request below.
  await screen.findByText(articles[1]!.title);
  const user = userEvent.setup();

  await user.click(sectionEntry(section.name));
  await screen.findByText(items[1]!.title);
  expect(screen.queryByText(items[2]!.title)).toBeNull();
  const firstSection = http.requests.filter(isSectionRequest);
  expect(firstSection).toHaveLength(1);
  expectSectionQuery(firstSection[0]!, section.code);

  await user.click(screen.getByRole('button', { name: '加载更多' }));
  await waitFor(() => expect(http.requests.filter(isSectionRequest)).toHaveLength(2));
  expectSectionQuery(http.requests.filter(isSectionRequest)[1]!, section.code, sectionCursor);
  await act(async () => {
    pending.resolve(sectionPage(items.slice(2)));
  });
  await screen.findByText(items[2]!.title);
  for (const item of items) expect(screen.getByText(item.title)).toBeTruthy();
  const shown = items.map((item) => screen.getByText(item.title));
  expect(shown[1]!.compareDocumentPosition(shown[2]!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
    0,
  );
  expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull();
  expect(http.requests.filter(isSectionRequest)).toHaveLength(2);
  // No request ever mixed the two cursors.
  for (const request of http.requests) {
    const query = new URL(request.url).searchParams;
    if (query.get('cursor') === homeCursor) expect(query.has('help_section')).toBe(false);
    if (query.get('cursor') === sectionCursor) expect(query.get('help_section')).toBe(section.code);
  }
});

it('[AC-F1-12b-HELP#40] 分类没有文章时不出错、不给加载更多，也不把首页常见问题当成分类内容', async () => {
  const section = SECTIONS.find((item) => item.code === 'withdraw')!;
  const http = helpServer((url) =>
    url.searchParams.has('help_section') ? sectionPage([]) : reply(summaries()),
  );
  mount(http.api);
  await screen.findByText(articles[0]!.title);
  await userEvent.setup().click(sectionEntry(section.name));
  await screen.findByText(/暂无.*(?:帮助|问题|内容|文章)|还没有.*(?:帮助|问题|内容|文章)/);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull();
  for (const article of articles) expect(screen.queryByText(article.title)).toBeNull();
  const sectionRequests = http.requests.filter(isSectionRequest);
  expect(sectionRequests).toHaveLength(1);
  expectSectionQuery(sectionRequests[0]!, section.code);
  expect(http.requests.every((request) => new URL(request.url).pathname === '/v1/articles')).toBe(
    true,
  );
});

/** Deepest elements in `root` whose whole text is `text`. */
function whole(root: HTMLElement, text: string): Element[] {
  const all = Array.from(root.querySelectorAll('*')).filter(
    (element) => (element.textContent ?? '').trim() === text,
  );
  return all.filter(
    (element) => !all.some((other) => other !== element && element.contains(other)),
  );
}

it.each([
  {
    label: '返回 50001',
    failure: () => reply(null, 50001, 500),
    shown: SERVER_ERROR,
  },
  {
    label: '的响应不是统一外壳（没有错误码）',
    failure: () => new Response('<html>bad gateway</html>', { status: 502 }),
    shown: [NO_CODE],
  },
])(
  '[AC-F1-12b-HELP#41] 分类请求$label：标题加载失败、说明按有没有错误码取，重试只按同一分类再请求一次',
  async ({ failure, shown }) => {
    const section = SECTIONS.find((item) => item.code === 'invite')!;
    const items = sectionArticles(section.code, 1);
    let sectionCalls = 0;
    const http = helpServer((url) => {
      if (!url.searchParams.has('help_section')) return reply(summaries());
      sectionCalls += 1;
      return sectionCalls === 1 ? failure() : sectionPage(items);
    });
    mount(http.api);
    await screen.findByText(articles[0]!.title);
    const user = userEvent.setup();
    await user.click(sectionEntry(section.name));
    const alert = await screen.findByRole('alert');
    // The title is a text of its own, not part of 「页面加载失败，请重试」 (h5.load_failed).
    expect(whole(alert, LOAD_FAILED)).toHaveLength(1);
    // One description and nothing else: the alert holds exactly the title and that sentence.
    expect(shown.map((text) => `${LOAD_FAILED}${text}`)).toContain(alert.textContent?.trim());
    expect(http.requests.filter(isSectionRequest)).toHaveLength(1);
    expect(screen.queryByText(items[0]!.title)).toBeNull();
    await user.click(screen.getByRole('button', { name: RETRY }));
    await screen.findByText(items[0]!.title);
    const sectionRequests = http.requests.filter(isSectionRequest);
    expect(sectionRequests).toHaveLength(2);
    for (const request of sectionRequests) expectSectionQuery(request, section.code);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body.textContent).not.toContain(LOAD_FAILED);
  },
);

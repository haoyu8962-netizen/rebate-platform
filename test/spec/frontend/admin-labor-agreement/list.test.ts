// @vitest-environment jsdom
import { cleanup, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  ARTICLE_ONLY,
  KEPT,
  LINK,
  LIST,
  VERSIONS,
  createServer,
  doc,
  failure,
  link,
  paragraph,
  plainOf,
  version,
} from './fixtures.ts';
import {
  FLOW_TIMEOUT,
  buttons,
  click,
  mainElement,
  mount,
  openEditor,
  press,
  proseMirror,
  sees,
  settled,
  showsPlain,
  texts,
} from './helpers.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function historyRow(number: number): HTMLElement {
  const found = within(mainElement())
    .queryAllByRole('row')
    .filter((row) =>
      new RegExp(`^(?:第\\s*)?${String(number)}(?:\\s*版)?$`).test(
        within(row).queryAllByRole('cell')[0]?.textContent?.trim() ?? '',
      ),
    );
  expect(found, `history row of version ${String(number)}`).toHaveLength(1);
  return found[0]!;
}

/** 【查看】 of one row; its name may go on with the version. */
async function view(number: number): Promise<void> {
  await click(within(historyRow(number)).getByRole('button', { name: /^查\s*看/ }));
}

it('[AC-F1-08czf-HUB#1] 只有 content.article：/content 仍是尚未接入，没有入口，不发请求', async () => {
  const server = createServer([version(1)]);
  const { directFetch } = await mount(server, { menuId: 'content', snapshot: ARTICLE_ONLY });
  await waitFor(() => expect(mainElement().textContent).toContain('尚未接入'));
  await settled(server);
  expect(buttons(texts.hub.open)).toEqual([]);
  expect(within(mainElement()).queryByRole('link', { name: texts.hub.open })).toBeNull();
  expect(server.log).toEqual([]);
  expect(directFetch).not.toHaveBeenCalled();
});

it('[AC-F1-08czf-HUB#2] 只有 content.article：直接打开劳务协议页显示没有权限，不发请求', async () => {
  const server = createServer([version(1)]);
  const { directFetch } = await mount(server, { snapshot: ARTICLE_ONLY });
  await waitFor(() => expect(mainElement().textContent).toContain('没有权限'));
  await settled(server);
  expect(buttons(texts.publishNext)).toEqual([]);
  expect(buttons(texts.publishFirst)).toEqual([]);
  expect(server.log).toEqual([]);
  expect(directFetch).not.toHaveBeenCalled();
});

it('[AC-F1-08czf-HUB#3] 有 content.agreement：/content 有入口且仍写尚未接入，点入口才读列表', async () => {
  const server = createServer([version(1)]);
  await mount(server, { menuId: 'content' });
  await waitFor(() => expect(mainElement().textContent).toContain('尚未接入'));
  await settled(server);
  expect(server.log).toEqual([]);
  await press(texts.hub.open, mainElement());
  await waitFor(() => expect(buttons(texts.publishNext)).toHaveLength(1));
  await settled(server);
  expect(server.requests('GET', LIST)).toHaveLength(1);
  const crumbs = document.querySelector('.ant-breadcrumb, [aria-label="breadcrumb"]');
  expect(crumbs?.textContent).toMatch(/内容管理.*劳务协议/);
});

it('[AC-F1-08czf-LIST#1] 没有版本：只读一次列表，说明还没发布过，按钮是发布第 1 版', async () => {
  const server = createServer();
  await mount(server);
  await waitFor(() => expect(buttons(texts.publishFirst)).toHaveLength(1));
  await settled(server);
  expect(mainElement().textContent).toContain(texts.current.none);
  expect(buttons(texts.publishNext)).toEqual([]);
  expect(server.log).toHaveLength(1);
  expect(server.log[0]).toMatchObject({
    method: 'GET',
    path: LIST,
    query: { type: 'labor_agreement', page: '1', page_size: '20' },
  });
  expect(Object.keys(server.log[0]!.query)).toHaveLength(3);
});

it('[AC-F1-08czf-LIST#2] 有版本：当前版本卡片与历史表格逐项显示，时间按北京时间', async () => {
  const server = createServer([version(1), version(2), version(3, { ...KEPT, min_version: 2 })]);
  await mount(server);
  await waitFor(() => expect(buttons(texts.publishNext)).toHaveLength(1));
  await settled(server);
  expect(server.log).toHaveLength(1);
  expect(buttons(texts.publishFirst)).toEqual([]);
  const table = historyRow(1).closest('table')!;
  const heads = within(table)
    .getAllByRole('columnheader')
    .map((head) => head.textContent)
    .join('|');
  for (const head of ['版本', '发布时间', '重', '法务确认人', '法务确认说明', '发布人'])
    expect(heads).toContain(head);
  // published_at 17:30Z is the next day 01:30 in Beijing.
  for (const [number, day, resign] of [
    [1, '02', texts.yes],
    [2, '03', texts.yes],
    [3, '04', texts.no],
  ] as const) {
    const row = historyRow(number);
    expect(row.textContent).toMatch(new RegExp(`2026[-/]10[-/]${day} 01:30`));
    expect(row.textContent).toContain(`样例法务${String(number)}`);
    expect(row.textContent).toContain(`样例说明第${String(number)}次`);
    expect(row.textContent).toContain(version(number).published_by);
    const cells = within(row).getAllByRole('cell');
    expect(cells.map((cell) => cell.textContent?.trim())).toContain(resign);
  }
  // The card stands outside the history table.
  const card = mainElement().cloneNode(true) as HTMLElement;
  for (const head of card.querySelectorAll('thead')) head.closest('table')!.remove();
  expect(card.textContent).toContain(texts.current.title);
  expect(card.textContent).toContain('第 3 版');
  expect(card.textContent).toMatch(/2026[-/]10[-/]04 01:30/);
  expect(card.textContent).toContain(texts.current.validFromValue(2));
  expect(card.textContent).toContain('样例法务3');
  expect(card.textContent).toContain('样例说明第3次');
}, 30_000);

it('[AC-F1-08czf-LIST#3] 列表读取失败：提示失败，点重试再读一次后正常显示', async () => {
  const server = createServer([version(1)]);
  server.once('GET', LIST, () => failure(50001));
  await mount(server);
  await waitFor(() => expect(mainElement().textContent).toContain(texts.loadFailedTitle));
  expect(buttons(texts.publishFirst)).toEqual([]);
  expect(buttons(texts.publishNext)).toEqual([]);
  await press(texts.retry, mainElement());
  await waitFor(() => expect(buttons(texts.publishNext)).toHaveLength(1));
  expect(server.requests('GET', LIST)).toHaveLength(2);
});

it('[AC-F1-08czf-LIST#4] 列表回 10403：显示没有权限，没有发布按钮', async () => {
  const server = createServer([version(1)]);
  server.once('GET', LIST, () => failure(10403, { reason: 'admin_permission_denied' }));
  await mount(server);
  await waitFor(() => expect(mainElement().textContent).toContain('没有权限'));
  expect(buttons(texts.publishFirst)).toEqual([]);
  expect(buttons(texts.publishNext)).toEqual([]);
});

it(
  '[AC-F1-08czf-VIEW#1] 查看历史版本：只读那一版，按 App 里的纯文字显示，链接写成 文字（地址）',
  async () => {
    const body = JSON.stringify(
      doc(paragraph('样例第一段'), paragraph('请看', link('样例链接'), '结束')),
    );
    const server = createServer([version(1, { title: '样例旧标题', body }), version(2)]);
    await mount(server);
    await waitFor(() => expect(buttons(texts.publishNext)).toHaveLength(1));
    await view(1);
    await showsPlain(`样例旧标题\n\n样例第一段\n\n请看样例链接（${LINK}）结束`);
    await settled(server);
    expect(server.log.slice(1).map((r) => [r.method, r.path])).toEqual([['GET', `${VERSIONS}/1`]]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-VIEW#4] 看旧版说明现在是第几版；看现行版没有这句',
  async () => {
    const server = createServer([version(1), version(2), version(3)]);
    await mount(server);
    await waitFor(() => expect(buttons(texts.publishNext)).toHaveLength(1));
    await view(3);
    await showsPlain(plainOf(3));
    expect(document.body.textContent).not.toContain('这是历史版本');
    cleanup();
    await mount(server);
    await waitFor(() => expect(buttons(texts.publishNext)).toHaveLength(1));
    await view(1);
    await showsPlain(plainOf(1));
    expect(document.body.textContent).toContain(texts.detail.old(3));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-LIST#5] 21 个版本翻到历史第 2 页：只多读第 2 页，当前版本卡片不变，再发新版仍从第 21 版开始',
  async () => {
    const server = createServer(Array.from({ length: 21 }, (_, index) => version(index + 1)));
    await mount(server);
    await waitFor(() => expect(buttons(texts.publishNext)).toHaveLength(1));
    const card = () => {
      const clone = mainElement().cloneNode(true) as HTMLElement;
      for (const head of clone.querySelectorAll('thead')) head.closest('table')!.remove();
      return clone.textContent;
    };
    expect(card()).toContain('第 21 版');
    expect(card()).toContain('样例法务21');
    await click(within(mainElement()).getByRole('listitem', { name: '2' }));
    await waitFor(() => expect(historyRow(1)).toBeDefined());
    await settled(server);
    expect(server.log.slice(1).map((r) => [r.path, r.query])).toEqual([
      [LIST, { type: 'labor_agreement', page: '2', page_size: '20' }],
    ]);
    expect(within(mainElement()).queryByRole('cell', { name: '第 2 版' })).toBeNull();
    expect(card()).toContain('第 21 版');
    expect(card()).toContain('样例法务21');
    const before = server.log.length;
    await openEditor(22);
    expect(server.log.slice(before).map((r) => r.path)).toEqual([`${VERSIONS}/21`]);
    expect(proseMirror().textContent).toBe('测试文字甲21测试文字乙21');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-VIEW#2] 查看时 30701：说明没有这一版',
  async () => {
    const server = createServer([version(1), version(2)]);
    server.once('GET', `${VERSIONS}/1`, () => failure(30701));
    await mount(server);
    await waitFor(() => expect(buttons(texts.publishNext)).toHaveLength(1));
    await view(1);
    await sees(texts.detail.missing);
    expect(document.body.textContent).not.toContain('测试文字甲1');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czf-VIEW#3] 查看时读取失败：提示失败，点重试后显示正文',
  async () => {
    const server = createServer([version(1), version(2)]);
    server.once('GET', `${VERSIONS}/1`, () => failure(50001));
    await mount(server);
    await waitFor(() => expect(buttons(texts.publishNext)).toHaveLength(1));
    await view(1);
    await sees(texts.detail.failed);
    await press(texts.retry);
    await showsPlain(plainOf(1));
    expect(server.requests('GET', `${VERSIONS}/1`)).toHaveLength(2);
  },
  FLOW_TIMEOUT,
);

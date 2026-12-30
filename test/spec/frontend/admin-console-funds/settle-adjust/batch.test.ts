// @vitest-environment jsdom
import { act, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { failure, ok } from '../../admin-settle-bills/fixtures.ts';
import {
  click,
  isDisabled,
  main,
  settle,
  settled,
  squash,
  textbox,
} from '../../admin-settle-bills/helpers.ts';
import { fill } from '../../admin-settle-bills-write/helpers.ts';
import { BATCH, PATH, REASON, approved, many, mixed, service, type Service } from './fixtures.ts';
import { button, checkWrite, enter, open, prepare, submit } from './flows.ts';

type Decision = '批准' | '驳回';

function checkReads(api: Service, since: number): void {
  const queries = api.reads().slice(since);
  expect(queries.length).toBeGreaterThan(0);
  for (const { query } of queries) {
    expect(query).toMatchObject({ batch_id: BATCH, status: 'pending' });
  }
}

function totals(root: HTMLElement, members: string, platform: string): void {
  const text = squash(root.textContent).replaceAll('：', '');
  expect(text).toContain(`受益人参考差额合计${members}`);
  expect(text).toContain(`平台参考差额合计${platform}`);
}

async function blocked(api: Service, root: HTMLElement, action: Decision): Promise<void> {
  if (action === '驳回') {
    for (const field of within(root).queryAllByRole('textbox')) {
      if (!isDisabled(field) && !field.hasAttribute('readonly')) {
        await fill(textbox(root, /原因/), REASON);
      }
    }
  }
  const confirm = button(root, `确认${action}`);
  expect(isDisabled(confirm)).toBe(true);
  await click(confirm);
  await settle();
  expect(api.writes()).toEqual([]);
}

it.each([
  [1, '批准'],
  [2, '驳回'],
] as const)(
  '[AC-F1-10m-ADJ#%i] %s提交到所点行的整批地址，不能带参考金额、候选清单或其他批次',
  { timeout: 60_000 },
  async (_, action) => {
    const rows = mixed().slice(0, 5);
    const api = service(rows);
    const root = await prepare(api, action);
    const prompt =
      action === '批准'
        ? '整批一起批准：逐单重新计算并入账，实际金额可能与参考差额不同，批准后不能撤销。'
        : '整批一起驳回：这些候选不再入账，也不能重新生成，驳回后不能撤销。';
    expect(root.textContent).toContain(prompt);
    api.server.once('POST', PATH[action], () =>
      action === '批准'
        ? approved([
            { order_id: rows[1]!.order_id, outcome: 'approved', credited_fen: 120 },
            { order_id: rows[4]!.order_id, outcome: 'approved_zero', credited_fen: 0 },
          ])
        : ok({ batch_id: BATCH, rejected_count: 3 }),
    );
    await submit(root, action);
    checkWrite(api, action);
    // 四条中有一条在确认前作废，以服务端的驳回条数为准。
    if (action === '驳回') expect(main().textContent).toContain('已驳回整批，共 3 条候选');
  },
);

it.each([
  [3, '批准'],
  [4, '驳回'],
] as const)(
  '[AC-F1-10m-ADJ#%i] %s要等到第 201 条返回才能提交，合计包含末页',
  { timeout: 60_000 },
  async (_, action) => {
    const rows = many();
    const api = service(rows);
    await enter(api);
    const since = api.reads().length;
    const gate = Promise.withResolvers<void>();
    api.state.intercept = (page) => {
      if (page.items.at(-1)?.id === rows.at(-1)?.id) return gate.promise.then(() => ok(page));
      return undefined;
    };
    const root = await open(action);
    try {
      await waitFor(() => expect(api.server.pending).toBeGreaterThan(0));
      checkReads(api, since);
      const reads = api.reads().slice(since);
      expect(reads.length).toBeGreaterThan(1);
      const pages = reads.map(({ query }) => Number(query.page ?? 1));
      expect(new Set(pages)).toEqual(new Set(reads.map((_, index) => index + 1)));
      await blocked(api, root, action);
    } finally {
      await act(async () => gate.resolve());
    }
    await settled(api.server);
    expect(squash(root.textContent)).toContain('201个子订单，201条候选');
    totals(root, '¥15.13', '¥0.00');
    if (action === '驳回') await fill(textbox(root, /原因/), REASON);
    const results = rows.map(({ order_id }) => ({
      order_id,
      outcome: 'approved' as const,
      credited_fen: 7,
    }));
    api.server.once('POST', PATH[action], () =>
      action === '驳回' ? ok({ batch_id: BATCH, rejected_count: 201 }) : approved(results),
    );
    await submit(root, action);
    checkWrite(api, action);
  },
);

it.each([
  [5, '批准', '读取失败'],
  [6, '驳回', '读取失败'],
  [7, '批准', '总数不符'],
  [8, '驳回', '总数不符'],
] as const)(
  '[AC-F1-10m-ADJ#%i] %s遇末页%s，两项合计均为破折号，禁止提交，可重新读取',
  { timeout: 60_000 },
  async (_, action, error) => {
    const api = service(many());
    await enter(api);
    const since = api.reads().length;
    api.state.intercept = (page) => {
      if (page.page === 1) return undefined;
      if (error === '读取失败') return failure(50001);
      const items = page.items.filter((item) => item.id !== api.state.rows.at(-1)?.id);
      return ok({ ...page, items });
    };
    const root = await open(action);
    await settled(api.server);
    checkReads(api, since);
    expect(api.reads().length - since).toBeGreaterThan(1);
    expect(root.textContent).toContain('补差候选加载失败');
    totals(root, '—', '—');
    await blocked(api, root, action);
    delete api.state.intercept;
    const before = api.reads().length;
    await click(button(root, /^重\s*试$/));
    await settled(api.server);
    checkReads(api, before);
    totals(root, '¥15.13', '¥0.00');
    expect(api.writes()).toEqual([]);
  },
);

it.each([
  [9, '批准'],
  [10, '驳回'],
] as const)(
  '[AC-F1-10m-ADJ#%i] %s打开时该批待审候选已经清空，不沿用列表旧行提交',
  { timeout: 60_000 },
  async (_, action) => {
    const api = service();
    await enter(api);
    const since = api.reads().length;
    api.state.rows = [];
    const root = await open(action);
    await settled(api.server);
    checkReads(api, since);
    expect(root.textContent).toContain('这个批次已没有待处理的候选，请关闭后核对列表。');
    await blocked(api, root, action);
  },
);

it.each([
  [59, '批准'],
  [60, '驳回'],
] as const)(
  '[AC-F1-10m-ADJ#%i] %s只合计本批待审候选，受益人和平台分开，负的平台份额保留符号',
  { timeout: 60_000 },
  async (_, action) => {
    const api = service(mixed());
    await enter(api);
    const since = api.reads().length;
    const root = await open(action);
    await settled(api.server);
    checkReads(api, since);
    expect(squash(root.textContent)).toContain('2个子订单，4条候选');
    totals(root, '¥21.19', '-¥0.01');
    expect(root.textContent).toContain('候选明细');
    expect(root.textContent).toContain('¥19.99');
    expect(root.textContent).not.toMatch(/¥(?:99\.99|80\.00|90\.00|60\.00|50\.00)/);
    expect(api.writes()).toEqual([]);
  },
);

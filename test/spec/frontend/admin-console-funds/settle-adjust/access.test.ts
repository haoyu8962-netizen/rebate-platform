// @vitest-environment jsdom
import { act, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  ADJUST_GRANTS,
  BILL,
  SETTLE_GRANTS,
  VIEW_GRANTS,
  ok,
} from '../../admin-settle-bills/fixtures.ts';
import {
  billRows,
  cellText,
  choose,
  click,
  isDisabled,
  listed,
  main,
  query,
  settle,
  settled,
  squash,
  textbox,
} from '../../admin-settle-bills/helpers.ts';
import { fill } from '../../admin-settle-bills-write/helpers.ts';
import { BATCH, mixed, row, service, type Candidate } from './fixtures.ts';
import { ROUTE, button, enter, entries, mount, resetShell, tab } from './flows.ts';

function menu(): HTMLElement[] {
  return screen.queryAllByRole('link', { name: '月结账单' });
}

function rows(): HTMLElement[] {
  return within(main())
    .queryAllByRole('row')
    .filter((node) => within(node).queryAllByRole('cell').length > 0);
}

const WRITE = /生成补差候选|批\s*准|驳\s*回/;

it(
  '[AC-F1-10m-ADJ#52] 只持 fund.view 无菜单，直达可读两个页签，待审行也没有任何写入口',
  { timeout: 60_000 },
  async () => {
    const api = service([row(1)], VIEW_GRANTS);
    await enter(api);
    expect(menu()).toHaveLength(0);
    expect(rows()).toHaveLength(1);
    expect(cellText(rows()[0]!, /^参考差额/)).toContain('¥0.07');
    expect(main().textContent).not.toContain('整批处理');
    expect(within(main()).queryAllByRole('button', { name: WRITE })).toHaveLength(0);
    expect(within(main()).queryAllByRole('link', { name: WRITE })).toHaveLength(0);
    await click(tab('月结账单'));
    await listed(BILL.issued);
    expect(api.server.reads().length).toBeGreaterThan(0);
    await click(tab());
    await settled(api.server);
    expect(within(main()).queryAllByRole('button', { name: WRITE })).toHaveLength(0);
    expect(api.writes()).toEqual([]);
  },
);

it(
  '[AC-F1-10m-ADJ#53] 只持 fund.settle_adjust 有菜单，原账单页无权限，切到补差才有三个写入口',
  { timeout: 60_000 },
  async () => {
    const api = service([row(1)], ADJUST_GRANTS);
    await mount(api, '/settle-bills');
    expect(tab().getAttribute('aria-selected')).toBe('false');
    expect(menu()).toHaveLength(1);
    expect(main().textContent).toContain('无权限查看');
    expect(within(main()).queryAllByRole('button', { name: WRITE })).toHaveLength(0);
    await click(tab());
    await settled(api.server);
    expect(window.location.pathname + window.location.search).toBe(ROUTE);
    expect(main().textContent).toContain('月结账单');
    expect(api.reads().length).toBeGreaterThan(0);
    expect(api.server.reads()).toEqual([]);
    expect(isDisabled(button(main(), '生成补差候选'))).toBe(false);
    expect(entries('批准')).toHaveLength(1);
    expect(entries('驳回')).toHaveLength(1);
    expect(api.writes()).toEqual([]);
  },
);

it(
  '[AC-F1-10m-ADJ#54] 同一地址只持 settle.bill 无补差页签也不读取候选，加 fund.view 才可读',
  { timeout: 60_000 },
  async () => {
    const bills = service([row(1)], SETTLE_GRANTS);
    await mount(bills);
    await settled(bills.server);
    expect(menu()).toHaveLength(1);
    expect(within(main()).queryAllByRole('tab')).toHaveLength(0);
    expect(bills.server.reads().length).toBeGreaterThan(0);
    expect(billRows(BILL.issued)).toHaveLength(1);
    expect(bills.reads()).toEqual([]);
    expect(bills.writes()).toEqual([]);
    resetShell();
    const both = service([row(1)], ['settle.bill', 'fund.view']);
    await enter(both);
    expect(rows()).toHaveLength(1);
    expect(both.writes()).toEqual([]);
  },
);

const statuses: Candidate['status'][] = [
  'pending',
  'approved',
  'rejected',
  'voided_stale_seq',
  'voided_by_clawback',
];

it(
  '[AC-F1-10m-ADJ#55] 五种候选状态使用不同中文名，只有待审行可以整批操作，列表不显示合计',
  { timeout: 60_000 },
  async () => {
    const api = service(statuses.map((status, i) => row(i, { status })));
    await enter(api);
    const visible = rows();
    expect(visible).toHaveLength(5);
    const names = visible.map((item) => squash(cellText(item, /^候选状态$/)));
    expect(new Set(names).size).toBe(5);
    for (const name of names) {
      expect(name).toMatch(/[\u4e00-\u9fff]/);
      expect(name).not.toMatch(/pending|approved|rejected|voided_stale_seq|voided_by_clawback/);
    }
    expect(cellText(visible[2]!, /^驳回原因$/)).toContain('重复结算');
    expect(main().textContent).not.toContain('合计');
    for (const action of ['批准', '驳回'] as const) {
      const found = entries(action);
      expect(found).toHaveLength(1);
      expect(visible[0]!.contains(found[0]!)).toBe(true);
    }
    for (const item of visible.slice(1)) {
      expect(within(item).queryAllByRole('button', { name: WRITE })).toHaveLength(0);
    }
    expect(api.writes()).toEqual([]);
  },
);

it(
  '[AC-F1-10m-ADJ#56] 只输入批次号末八位提示需要完整批次号，点击查询不发送新的列表请求',
  { timeout: 60_000 },
  async () => {
    const api = service();
    await enter(api);
    const since = api.server.log.length;
    await fill(textbox(main(), /完整批次号/), BATCH.slice(-8));
    await query();
    expect(main().textContent).toContain('请输入完整的批次号');
    expect(api.server.log.slice(since)).toEqual([]);
  },
);

it(
  '[AC-F1-10m-ADJ#57] 组合筛选将中文状态映射回枚举并带完整批次号，重置后清除两项',
  { timeout: 60_000 },
  async () => {
    const api = service(mixed());
    await enter(api);
    const platform = rows().find((item) => squash(cellText(item, /^受益人$/)) === '平台');
    expect(platform).toBeDefined();
    expect(squash(cellText(platform!, /^参考差额/))).toBe('-¥0.01');
    const rejected = rows().find((item) => item.textContent?.includes('重复结算'));
    expect(rejected).toBeDefined();
    const name = squash(cellText(rejected!, /^候选状态$/));
    await choose(main(), /候选状态/, new RegExp(name));
    await fill(textbox(main(), /完整批次号/), BATCH);
    const before = api.reads().length;
    await query();
    await settled(api.server);
    expect(api.reads().length).toBeGreaterThan(before);
    expect(api.reads().at(-1)?.query).toMatchObject({ batch_id: BATCH, status: 'rejected' });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]!.textContent).toContain('重复结算');
    const filtered = api.reads().length;
    await click(button(main(), /^重\s*置$/));
    await settled(api.server);
    expect(api.reads().length).toBeGreaterThan(filtered);
    expect(api.reads().at(-1)?.query).not.toHaveProperty('batch_id');
    expect(api.reads().at(-1)?.query).not.toHaveProperty('status');
    expect(api.writes()).toEqual([]);
  },
);

it(
  '[AC-F1-10m-ADJ#58] 列表重新读取期间不可用旧行打开整批批准或驳回，返回后恢复',
  { timeout: 60_000 },
  async () => {
    const api = service();
    await enter(api);
    expect(entries('批准')).toHaveLength(1);
    expect(entries('驳回')).toHaveLength(1);
    const gate = Promise.withResolvers<void>();
    api.state.intercept = (page) => gate.promise.then(() => ok(page));
    await query();
    try {
      expect(api.server.pending).toBeGreaterThan(0);
      const before = api.reads().length;
      for (const entry of [...entries('批准'), ...entries('驳回')]) {
        expect(isDisabled(entry)).toBe(true);
        await click(entry);
      }
      await settle();
      expect(screen.queryAllByRole('dialog')).toHaveLength(0);
      expect(api.reads()).toHaveLength(before);
      expect(api.writes()).toEqual([]);
    } finally {
      await act(async () => gate.resolve());
    }
    await settled(api.server);
    expect(entries('批准').filter((item) => !isDisabled(item))).toHaveLength(1);
    expect(entries('驳回').filter((item) => !isDisabled(item))).toHaveLength(1);
  },
);

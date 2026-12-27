// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ENTRY_GRANTS, VIEW_GRANTS, ok } from '../../admin-fund-ledger/fixtures.ts';
import {
  cellText,
  click,
  fillRange,
  isDisabled,
  main,
  query,
  settle,
  settled,
} from '../../admin-fund-ledger/helpers.ts';
import { choose } from '../../admin-settle-bills/helpers.ts';
import { ENTRY, created, receipt, reversed, service } from './fixtures.ts';
import { REVERSE, ROUTE, button, checkReads, enter, mount, tab, unmount } from './flows.ts';

function menu(): HTMLElement[] {
  return screen.queryAllByRole('link', { name: '平台资金台账' });
}

function noActions(): void {
  const name = /录入联盟回款|红\s*冲/;
  const ui = within(main());
  expect(ui.queryAllByRole('button', { name })).toHaveLength(0);
  expect(ui.queryAllByRole('link', { name })).toHaveLength(0);
  expect(ui.queryAllByRole('columnheader', { name: '操作' })).toHaveLength(0);
}

it(
  '[AC-F1-10m-RCPT#58] 默认按日台账不预读回款，切换页签才请求并同步地址',
  { timeout: 60_000 },
  async () => {
    const api = service();
    await mount(api, '/fund-ledger');
    expect(tab('按日台账').getAttribute('aria-selected')).toBe('true');
    expect(tab().getAttribute('aria-selected')).toBe('false');
    await settled(api.server);
    expect(api.server.reads().length).toBeGreaterThan(0);
    expect(api.reads()).toEqual([]);
    await click(tab());
    await settled(api.server);
    expect(tab().getAttribute('aria-selected')).toBe('true');
    expect(window.location.pathname + window.location.search).toBe(ROUTE);
    expect(api.reads().length).toBeGreaterThan(0);
    expect(api.writes()).toEqual([]);
  },
);

it(
  '[AC-F1-10m-RCPT#59] 只持 fund.view 无菜单，直达可读，无录入和红冲入口',
  { timeout: 60_000 },
  async () => {
    const api = service([receipt()], VIEW_GRANTS);
    await enter(api);
    expect(menu()).toHaveLength(0);
    expect(within(main()).queryAllByRole('cell', { name: '¥1,234.56' })).toHaveLength(1);
    noActions();
    expect(api.writes()).toEqual([]);
  },
);

it(
  '[AC-F1-10m-RCPT#60] 同持两项权限有写入口，去掉 fund.view 仍有菜单但无页签、无读写',
  { timeout: 60_000 },
  async () => {
    const both = service();
    await enter(both);
    expect(menu()).toHaveLength(1);
    expect(isDisabled(button(main(), '录入联盟回款'))).toBe(false);
    expect(isDisabled(button(main(), REVERSE))).toBe(false);
    expect(both.writes()).toEqual([]);
    unmount();

    const entry = service([receipt()], ENTRY_GRANTS);
    await mount(entry);
    await settled(entry.server);
    expect(menu()).toHaveLength(1);
    expect(main().textContent).toContain('无权限查看');
    expect(within(main()).queryAllByRole('tab')).toHaveLength(0);
    noActions();
    expect(entry.reads()).toEqual([]);
    expect(entry.server.snapshotRequests()).toEqual([]);
    expect(entry.writes()).toEqual([]);
  },
);

it(
  '[AC-F1-10m-RCPT#61] 已红冲记录保留原金额、操作人与北京时间，红冲按钮禁用并提示',
  { timeout: 60_000 },
  async () => {
    const api = service([reversed()]);
    await enter(api);
    const rows = within(main()).queryAllByRole('row', { name: /财务乙/ });
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(cellText(row, /^回款日期$/).trim()).toBe('2026-10-06');
    expect(cellText(row, /^回款金额/).trim()).toBe('¥1,234.56');
    expect(cellText(row, /^平台/)).toContain('京东');
    expect(cellText(row, /^平台/)).toContain('企业支付宝');
    expect(cellText(row, /^录入/)).toContain('财务甲');
    expect(cellText(row, /^录入/)).toContain('2026-10-07 00:01:02');
    expect(cellText(row, /^红冲/)).toContain('财务乙');
    expect(cellText(row, /^红冲/)).toContain('2026-10-07 00:03:04');
    expect(cellText(row, /^备注/)).toContain('九月回款');
    const reverse = button(row, REVERSE);
    expect(isDisabled(reverse)).toBe(true);
    const since = api.server.log.length;
    await act(async () => {
      fireEvent.mouseOver(reverse);
    });
    const hint = '这条回款已红冲，不能再次红冲';
    await waitFor(() => {
      const titles = screen.queryAllByTitle(hint);
      expect(titles.length > 0 || document.body.textContent?.includes(hint)).toBe(true);
    });
    await click(reverse);
    await settle();
    expect(screen.queryAllByRole('dialog')).toHaveLength(0);
    expect(api.server.log.slice(since)).toEqual([]);
    expect(api.writes()).toEqual([]);
  },
);

it(
  '[AC-F1-10m-RCPT#79] 后台录入与 R1 对账确认使用不同名称，缺少备注和红冲信息时显示横线',
  { timeout: 60_000 },
  async () => {
    const auto = receipt({
      method: 'R1_RECON',
      created_by: null,
      created_by_name: null,
      note: null,
    });
    const api = service([created(ENTRY), auto]);
    await enter(api);
    const rows = within(main()).queryAllByRole('row', { name: /¥/ });
    expect(rows).toHaveLength(2);
    const names = rows.map((row) => {
      const text = cellText(row, /^凭证/);
      expect(text).not.toMatch(/ADMIN_ENTRY|R1_RECON/);
      const name = text.match(/[\u4e00-\u9fff]+/g)?.join('');
      expect(name).toBeDefined();
      expect(cellText(row, /^备注/).trim()).toBe('—');
      expect(cellText(row, /^红冲/).trim()).toBe('—');
      return name;
    });
    expect(names[0]).not.toBe(names[1]);
    expect(api.writes()).toEqual([]);
  },
);

it('[AC-F1-10m-RCPT#62] 列表重读期间不能使用旧行发起红冲', { timeout: 60_000 }, async () => {
  const api = service();
  await enter(api);
  expect(isDisabled(button(main(), REVERSE))).toBe(false);
  const gate = Promise.withResolvers<void>();
  api.state.intercept = (page) => gate.promise.then(() => ok(page));
  const since = api.server.log.length;
  try {
    await query();
    checkReads(api, since);
    expect(api.server.pending).toBeGreaterThan(0);
    const before = api.server.log.length;
    for (const reverse of within(main()).queryAllByRole('button', { name: REVERSE })) {
      expect(isDisabled(reverse)).toBe(true);
      await click(reverse);
    }
    expect(screen.queryAllByRole('dialog')).toHaveLength(0);
    expect(api.server.log.slice(before)).toEqual([]);
    expect(api.writes()).toEqual([]);
  } finally {
    await act(async () => gate.resolve());
  }
  await settled(api.server);
  expect(isDisabled(button(main(), REVERSE))).toBe(false);
});

it(
  '[AC-F1-10m-RCPT#63] 组合查询按平台和回款日期闭区间读取，重置清除筛选',
  { timeout: 60_000 },
  async () => {
    const api = service();
    await enter(api);
    await choose(main(), /平台/, /京东/);
    await fillRange('2026-10-06', '2026-10-06');
    const since = api.server.log.length;
    await query();
    await settled(api.server);
    expect(checkReads(api, since).at(-1)?.query).toMatchObject({
      platform: 'jd',
      date_from: '2026-10-06',
      date_to: '2026-10-06',
    });
    expect(main().textContent).toContain('¥1,234.56');
    const filtered = api.server.log.length;
    await click(button(main(), /^重\s*置$/));
    await settled(api.server);
    const reset = checkReads(api, filtered).at(-1)!.query;
    expect(reset).not.toHaveProperty('platform');
    expect(reset).not.toHaveProperty('date_from');
    expect(reset).not.toHaveProperty('date_to');
    expect(api.writes()).toEqual([]);
  },
);

it.each([
  [64, '2026-10-07', '2026-10-06', '起始日期不能晚于截止日期'],
  [65, '2026-09-31', '2026-10-06', '请选择正确的日期'],
] as const)(
  '[AC-F1-10m-RCPT#%i] 筛选日期 %s 至 %s 无效，显示提示且不发查询',
  { timeout: 60_000 },
  async (_, from, to, message) => {
    const api = service();
    await enter(api);
    const since = api.server.log.length;
    await fillRange(from, to);
    await query();
    await settled(api.server);
    expect(main().textContent).toContain(message);
    expect(api.server.log.slice(since)).toEqual([]);
  },
);

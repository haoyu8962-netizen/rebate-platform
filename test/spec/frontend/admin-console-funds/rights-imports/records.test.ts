// @vitest-environment jsdom
import { act, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { rejected } from '../../admin-fund-ledger/fixtures.ts';
import { settled } from '../../admin-orders/orders-helpers.ts';
import { main } from '../../admin-orders-sync/helpers.ts';
import { cellText, labelledTexts } from '../../admin-settle-bills/helpers.ts';
import { DETAIL, ID, checkList, row, service, type Api, type Result } from './fixtures.ts';
import { REFRESH, VIEW, button, enter, press } from './flows.ts';

const finished_at = '2026-12-15T16:24:39Z';
const waiting = '还在处理，稍后刷新查看结果';
const noFailures = '没有失败的行';

// 只核对页面展示的返回值，不根据文件生成或推断处理结果。
const counts = {
  total_rows: 41,
  succeeded_rows: 21,
  failed_rows: 5,
  skipped_rows: 8,
  duplicate_rows: 7,
};
const summary = row({
  kind: 'punish',
  reason_sub: 'FAKE_TRADE',
  status: 'done',
  finished_at,
  ...counts,
});
const labels = [
  ['总行数', '41'],
  ['导入成功', '21'],
  ['失败', '5'],
  ['时间范围外', '8'],
  ['重复', '7'],
] as const;
const failures = [
  [3, 'invalid_row', '行格式不对'],
  [9, 'order_not_found', '订单不在本系统'],
  [12, 'platform_mismatch', '平台不符'],
  [17, 'received_at_missing', '无收货时间'],
  [39, 'sub_order_no_missing', '缺子订单号'],
] as const;
const result: Result = {
  ...summary,
  failures: failures.map(([row_no, reason]) => ({ row_no, reason })),
};

function record(name: RegExp): HTMLElement {
  const rows = within(main()).queryAllByRole('row', { name });
  expect(rows, String(name)).toHaveLength(1);
  return rows[0]!;
}

function drawer(): HTMLElement {
  const open = screen.queryAllByRole('dialog');
  const dialogs = open.filter((d) => d.textContent?.includes('导入结果'));
  expect(dialogs).toHaveLength(1);
  return dialogs[0]!;
}

function checkDetails(api: Api, count: number): void {
  const reads = api.server.requests('GET', DETAIL);
  expect(reads).toHaveLength(count);
  for (const request of reads) {
    expect(request.query).toEqual({});
    expect(request.body).toBeUndefined();
    expect(request.headers.has('Idempotency-Key')).toBe(false);
  }
  expect(api.server.log).toEqual([...api.reads(), ...reads]);
}

async function view(api: Api): Promise<HTMLElement> {
  await enter(api);
  await press(record(/运营小周/), VIEW);
  await settled(api.server);
  checkDetails(api, 1);
  return drawer();
}

it('[AC-F1-10m-RIGHTS#54] 空列表明确说明还没有导入记录', { timeout: 60_000 }, async () => {
  const api = service();
  await enter(api);
  expect(main().textContent).toContain('还没有导入记录');
  expect(api.writes()).toEqual([]);
});

it(
  '[AC-F1-10m-RIGHTS#55] 列表各列显示接口值，成功、失败、窗外与重复各自计数',
  { timeout: 60_000 },
  async () => {
    const api = service(undefined, [summary]);
    await enter(api);
    const item = record(/运营小周/);
    expect(cellText(item, /^提交时间$/)).toContain('2026-12-16 00:03');
    expect(cellText(item, /^类型$/).trim()).toBe('违规单');
    expect(cellText(item, /^平台$/)).toContain('京东');
    expect(cellText(item, /^状态$/).trim()).toBe('已完成');
    expect(cellText(item, /^提交人$/).trim()).toBe('运营小周');
    for (const [label, count] of labels) {
      expect(cellText(item, new RegExp('^' + label + '$')).trim()).toBe(count);
    }
    expect(cellText(item, /^操作$/)).toMatch(/查\s*看/);
    expect(button(item, VIEW)).toBeDefined();
    expect(api.server.log).toEqual(api.reads());
  },
);

it.each([
  [56, 'rights', '维权单', 'queued', '排队中'],
  [57, 'channel', '渠道单', 'running', '导入中'],
  [58, 'punish', '违规单', 'failed', '失败'],
] as const)(
  '[AC-F1-10m-RIGHTS#%i] 列表将 %s 显示为%s，%s 显示为%s，提交人缺失时写账号已删除',
  { timeout: 60_000 },
  async (_, kind, type, status, name) => {
    const item = row({
      kind,
      status,
      created_by_name: null,
      finished_at: status === 'failed' ? finished_at : null,
    });
    const api = service(undefined, [item]);
    await enter(api);
    const shown = record(/账号已删除/);
    expect(cellText(shown, /^类型$/).trim()).toBe(type);
    expect(cellText(shown, /^状态$/).trim()).toBe(name);
    expect(cellText(shown, /^提交人$/).trim()).toBe('账号已删除');
    expect(api.writes()).toEqual([]);
  },
);

it(
  '[AC-F1-10m-RIGHTS#59] 排队任务不自动刷新，点击刷新才重读并展示新状态',
  { timeout: 60_000 },
  async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = service(undefined, [row()]);
      await enter(api);
      api.state.items = [row({ status: 'running' })];
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      checkList(api);
      expect(record(/运营小周/).textContent).toContain('排队中');
      await press(main(), REFRESH);
      await settled(api.server);
      checkList(api, [1, 1]);
      expect(record(/运营小周/).textContent).toContain('导入中');
      expect(api.server.log).toEqual(api.reads());
    } finally {
      vi.useRealTimers();
    }
  },
);

it('[AC-F1-10m-RIGHTS#60] 按所选编号读取最新概况及五项计数', { timeout: 60_000 }, async () => {
  const other = row({
    import_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6c06',
    created_by_name: '另一人',
  });
  const selected = row({ kind: 'punish', reason_sub: 'FAKE_TRADE' });
  const api = service(undefined, [other, selected]);
  api.state.result = result;
  const root = await view(api);
  const text = root.textContent;
  expect(text).toContain('导入编号');
  expect(text).toContain(ID);
  expect(text).toContain('违规单');
  expect(text).toContain('京东');
  expect(text).toContain('已完成');
  expect(text).toContain('原因细分');
  expect(text).toContain('虚假交易');
  expect(text).toContain('运营小周');
  expect(text).toContain('提交时间');
  expect(text).toContain('2026-12-16 00:03');
  expect(text).toContain('完成时间');
  expect(text).toContain('2026-12-16 00:24');
  for (const [label, value] of labels) {
    const values = labelledTexts(root, new RegExp('^' + label + '(?:[：:]|\\d|$)'));
    const numbers = values.map((v) => v.match(/\d+/)?.[0]);
    expect(numbers, label).toContain(value);
  }
});

it(
  '[AC-F1-10m-RIGHTS#61] 失败明细按文件行号对应五种中文原因，不暴露英文枚举',
  { timeout: 60_000 },
  async () => {
    const api = service(undefined, [summary]);
    api.state.result = result;
    const root = await view(api);
    expect(root.textContent).not.toContain(noFailures);
    for (const [number, code, label] of failures) {
      const rows = within(root).queryAllByRole('row', { name: new RegExp(label) });
      expect(rows, code).toHaveLength(1);
      expect(cellText(rows[0]!, /^文件行号$/).trim()).toBe(String(number));
      expect(cellText(rows[0]!, /^失败原因$/).trim()).toBe(label);
      expect(root.textContent).not.toContain(code);
    }
  },
);

it.each([
  [62, 'queued', '排队中', 'rights'],
  [63, 'running', '导入中', 'channel'],
] as const)(
  '[AC-F1-10m-RIGHTS#%i] %s 详情显示%s和待刷新提示，不提前声称没有失败的行',
  { timeout: 60_000 },
  async (_, status, label, kind) => {
    const api = service(undefined, [row({ status, kind })]);
    const root = await view(api);
    expect(root.textContent).toContain(label);
    expect(root.textContent).toContain(waiting);
    expect(root.textContent).not.toContain(noFailures);
    expect(root.textContent).not.toContain('原因细分');
    expect(button(root, REFRESH)).toBeDefined();
  },
);

it(
  '[AC-F1-10m-RIGHTS#64] 刷新详情只重读当前任务，完成且零失败才显示没有失败的行',
  { timeout: 60_000 },
  async () => {
    const api = service(undefined, [row({ status: 'running' })]);
    const root = await view(api);
    expect(root.textContent).toContain(waiting);
    api.state.result = {
      ...row({ status: 'done', finished_at, total_rows: 4, duplicate_rows: 4 }),
      failures: [],
    };
    await press(root, REFRESH);
    await settled(api.server);
    checkDetails(api, 2);
    expect(drawer().textContent).toContain('已完成');
    expect(drawer().textContent).toContain(noFailures);
    expect(drawer().textContent).not.toContain(waiting);
  },
);

it(
  '[AC-F1-10m-RIGHTS#65] 结果读取失败可重试同一详情请求，不再上传文件',
  { timeout: 60_000 },
  async () => {
    const api = service(undefined, [row()]);
    api.state.read = () => rejected(['import_id']);
    const root = await view(api);
    expect(root.textContent).toContain('导入结果加载失败');
    api.state.read = undefined;
    await press(root, /^重\s*试$/);
    await settled(api.server);
    checkDetails(api, 2);
    expect(drawer().textContent).not.toContain('导入结果加载失败');
    expect(drawer().textContent).toContain(waiting);
  },
);

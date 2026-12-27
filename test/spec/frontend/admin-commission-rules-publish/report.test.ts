// @vitest-environment jsdom
import { addFen, formatYuanAdmin, yuanStrToFen } from '@couli/money';
import { expect, it } from 'vitest';
import { action, click, copy, disabled, main } from '../admin-commission-rules/helpers.ts';
import { button } from '../admin-commission-rules-editor/editor.ts';
import { publish, scenario, trials, type Totals } from './fixtures.ts';
import { checkReport, confirm, expectPublished, openConfirmation, ready } from './flow.ts';

const columns = [
  '平台',
  '联盟佣金',
  '预留比例',
  '预留金额',
  '本人份额',
  '直推份额',
  '间推份额',
  '平台留存',
];

function reportRows() {
  const tables = [...main().querySelectorAll('table')].filter((table) =>
    copy(table).includes('联盟佣金'),
  );
  expect(tables).toHaveLength(1);
  const table = tables[0]!;
  expect([...(table.tHead?.querySelectorAll('th') ?? [])].map(copy)).toEqual(columns);
  const rows = [...table.querySelectorAll<HTMLTableRowElement>('tbody tr, tfoot tr')]
    .filter((row) => row.cells.length === columns.length && copy(row))
    .map((row) => [...row.cells].map(copy));
  expect(rows.map((row) => row[0])).toEqual(['淘宝', '拼多多', '京东', '合计']);
  return rows;
}

function amounts(row: Totals) {
  return [
    row.reserve_fen,
    row.own_fen,
    row.direct_fen,
    row.indirect_fen,
    row.platform_retain_fen,
  ].map(BigInt);
}

function firstMoney(cell: string) {
  const value = /^¥([\d,]+\.\d{2})/.exec(cell);
  expect(value, cell).not.toBeNull();
  const fen = yuanStrToFen(value![1]!.replaceAll(',', ''));
  expect(value![0]).toBe(formatYuanAdmin(fen));
  return fen;
}

function displayed(row: string[]) {
  return [row[1]!, ...row.slice(3)].map(firstMoney);
}

it('[AC-F1-08cl-024#1] 校验后仅向当前草稿发一次无请求体的试算', async () => {
  const { server } = await ready(scenario('missingCurrent'));
  expect(server.writes().map(({ path, body }) => [path, body])).toEqual([[trials, null]]);
});

it('[AC-F1-08cl-024#2] 对比生效中 v2 而非基准 v3，样本数与付款窗口取自响应', async () => {
  const flow = scenario('missingCurrent');
  // 请求比收到结果早一分钟，不能按页面时钟倒推样本范围。
  flow.trial.sample_from = '2026-03-16T23:59:00+08:00';
  flow.trial.sample_to = '2026-03-23T23:59:00+08:00';
  flow.trial.expires_at = '2026-03-24T00:09:00+08:00';
  await ready(flow);
  expect(copy()).toContain('试算报告·草稿v4对比v2');
  expect(copy()).toContain('200单');
  expect(copy()).toContain('付款时间2026-03-1623:59至2026-03-2323:59');
});

it('[AC-F1-08cl-024#3] 淘宝五项合计、预留比例、间推正差、留存负差和不变项', async () => {
  await ready(scenario('missingCurrent'));
  const row = reportRows()[0]!;
  expect(row[1]).toMatch(/^¥1,000\.00/);
  expect(row[2]).toMatch(/^10\.00%/);
  expect(row[3]).toContain('无变化');
  expect(row[4]).toContain('无变化');
  expect(row[5]).toContain('无变化');
  expect(row[6]).toBe('¥30.00现行¥0.00差额+¥30.00');
  expect(row[7]).toBe('¥348.00现行¥378.00差额-¥30.00');
});

it('[AC-F1-08cl-024#4] 京东缺现行数据时不算差额，摘要只列草稿合计', async () => {
  const { trial } = await ready(scenario('missingCurrent'));
  const jd = reportRows()[2]!;
  for (const cell of jd.slice(1)) {
    expect(cell).toContain('现行无此平台数据');
    expect(cell).not.toMatch(/差额|无变化/);
  }
  const rows = trial.report.platforms.map(({ draft }) => amounts(draft));
  const user = rows.flatMap((row) => row.slice(1, 4)).reduce(addFen, 0n);
  const platform = rows.flatMap((row) => [row[0]!, row[4]!]).reduce(addFen, 0n);
  expect(copy()).toContain(
    '按草稿算用户份额合计' +
      formatYuanAdmin(user) +
      '、平台合计' +
      formatYuanAdmin(platform) +
      '；有平台没有现行数据，无法对比。',
  );
});

it('[AC-F1-08cl-024#5] 合计逐列相加，预留比例不相加', async () => {
  const { trial } = await ready(scenario('missingCurrent'));
  const total = reportRows()[3]!;
  expect(total[2]).toBe('—');
  const rows = trial.report.platforms.map(({ draft }) => amounts(draft));
  const sums = rows[0]!.map((_, i) => rows.map((row) => row[i]!).reduce(addFen, 0n));
  expect(displayed(total)).toEqual([sums.reduce(addFen, 0n), ...sums]);
});

it('[AC-F1-08cl-024#6] 第八项已生成并显示剩余时间，有效报告允许发布', async () => {
  await ready(scenario('missingCurrent'));
  expect(checkReport('已生成')).toContain('剩余10:00');
  expect(copy()).toContain('有效·剩余10:00');
  expect(disabled(button('发布'))).toBe(false);
});

it('[AC-F1-08cl-024#7] 各平台与合计的页面金额逐行守恒，五项不串列', async () => {
  const { trial } = await ready(scenario('missingCurrent'));
  const rows = reportRows();
  for (const [index, row] of rows.entries()) {
    const [commission, ...parts] = displayed(row);
    expect(parts.reduce(addFen, 0n), row[0]).toBe(commission);
    if (index < 3) expect(parts).toEqual(amounts(trial.report.platforms[index]!.draft));
  }
});

it('[AC-F1-08cl-025#1] 零样本仍有效，第八项也标零单，保留比例且全表金额为零', async () => {
  await ready(scenario('empty'));
  expect(copy()).toContain('样本0单：');
  expect(copy()).toContain('零样本的试算报告同样有效，可以发布');
  expect(checkReport('已生成')).toContain('样本0单');
  const rows = reportRows();
  expect(rows[1]![2]).toMatch(/^13\.33%/);
  for (const row of rows) expect(displayed(row)).toEqual(Array<bigint>(6).fill(0n));
});

it('[AC-F1-08cl-025#2] 零样本可确认发布，提示核对例子且实际提交试算号', async () => {
  const { server, success } = await ready(scenario('empty'));
  const modal = await openConfirmation();
  expect(copy(modal)).toContain('近7天没有订单，看不出金额变化；请对照上面的例子核对');
  server.once('POST', publish, success);
  await click(action(modal, confirm));
  expectPublished(server, 'T1');
});

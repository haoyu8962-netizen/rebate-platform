// @vitest-environment jsdom
import { addFen, applyReserve, formatYuanAdmin, splitByBp } from '@couli/money';
import { expect, it } from 'vitest';
import { actions, copy, dialogs, expectNoStepUp } from '../admin-commission-rules/helpers.ts';
import { expectNear, ratio, reserve } from '../admin-commission-rules-editor/editor.ts';
import type { Detail } from '../admin-commission-rules-editor/server.ts';
import { scenario, type Totals, type Trial } from './fixtures.ts';
import { confirm, openConfirmation, opened, ready, submit } from './flow.ts';

const names = { taobao: '淘宝', jd: '京东', pdd: '拼多多' } as const;

function example(modal: HTMLElement) {
  const tables = [...modal.querySelectorAll('table')].filter((table) =>
    copy(table).includes('直推上级'),
  );
  expect(tables, '10 元示例表').toHaveLength(1);
  const table = tables[0]!;
  const headings = [...(table.tHead?.querySelectorAll('th') ?? [])].map(copy);
  const rows = [...table.querySelectorAll<HTMLTableRowElement>('tbody tr')]
    .map((row) => [...row.cells].map(copy))
    .filter((cells) => cells[0]);
  return { headings, rows };
}

// §6.5.5 的固定场景，按已保存的 L1 自购行算。金额包提供这两个拆分原语。
function expectExample(modal: HTMLElement, draft: Detail) {
  const { headings, rows } = example(modal);
  expect(headings).toEqual([
    '平台',
    '平台预留',
    '本人',
    '直推上级',
    ...(draft.indirect_enabled ? ['间推上级'] : []),
    '平台留存',
  ]);
  expect(rows).toHaveLength(draft.reserves.length);
  for (const { platform, reserve_bp } of draft.reserves) {
    const rule = draft.rules.find(
      (item) => item.platform === platform && item.level === 'L1' && item.order_type === 'self',
    )!;
    const ratios = [rule.r_own_bp, rule.r_direct_bp];
    if (draft.indirect_enabled) ratios.push(rule.r_indirect_bp);
    const { reserve_fen, after_reserve_fen } = applyReserve(1000n, BigInt(reserve_bp));
    const { shares, remainder } = splitByBp(after_reserve_fen, ratios.map(BigInt));
    const name = names[platform as keyof typeof names];
    expect(rows.find(([label]) => label === name)).toEqual([
      name,
      ...[reserve_fen, ...shares, remainder].map((fen) => formatYuanAdmin(fen)),
    ]);
  }
}

it('[AC-F1-08cl-028#1] 指定生效时间按北京时间到秒，告知付款边界、撤销与不回溯', async () => {
  const { modal } = await opened();
  const text = copy(modal);
  expect(text).toContain('发布分佣规则v4');
  expect(text).toContain(
    '2026-12-2000:00:00（北京时间）起付款的订单，按这一版比例算；在这之前付款的订单不变，已经算好的返利也不会重算。',
  );
  expect(text).toContain('到生效时间之前，可以在列表里撤销这一版。');
  expect(text).toContain('样本200单');
  expect(text).toContain('剩余10:00');
  expect(text).toContain('发布后不能修改；要改，就再发一版新的。');
});

it('[AC-F1-08cl-028#2] 10 元示例逐平台核对 L1 自购，预留和各份取整尾差归平台', async () => {
  const { draft } = await ready();
  expect(reserve('拼多多').value).toBe('13.33');
  expectNear(reserve('拼多多'), '= 1333 bp');
  expect(ratio('拼多多').value).toBe('33.33');
  expectNear(ratio('拼多多'), '= 3333 bp');
  const modal = await openConfirmation();
  expect(copy(modal)).toContain('举个例子');
  expect(copy(modal)).toContain('假设一笔订单联盟给了10元佣金（L1会员自己买、上级也是L1）');
  expectExample(modal, draft);
});

it('[AC-F1-08cl-028#4] 间推关闭，示例不列间推上级也不提醒开启', async () => {
  const { modal } = await opened();
  expect(example(modal).headings).not.toContain('间推上级');
  expect(copy(modal)).not.toContain('本版本开启间推');
});

it('[AC-F1-08cl-028#4] 间推开启，示例包含间推上级的实际份额并提醒', async () => {
  const { modal, draft, trial } = await opened(scenario('indirect'));
  expectExample(modal, draft);
  expect(copy(modal)).toContain('本版本开启间推');
  expectImpact(modal, trial);
});

function impact(rows: Totals[]) {
  const users = rows.flatMap((row) => [row.own_fen, row.direct_fen, row.indirect_fen]);
  const platform = rows.flatMap((row) => [row.reserve_fen, row.platform_retain_fen]);
  return [users, platform].map((values) => formatYuanAdmin(values.map(BigInt).reduce(addFen, 0n)));
}

function expectImpact(modal: HTMLElement, trial: Trial) {
  const text = copy(modal);
  expect(text).toContain('影响说明（近7天样本200单）');
  const [u0, p0] = impact(trial.report.platforms.map((row) => row.current!));
  const [u1, p1] = impact(trial.report.platforms.map((row) => row.draft));
  expect(text).toContain('用户份额合计（本人+直推+间推）由' + u0 + '变为' + u1);
  expect(text).toContain('平台合计（预留+留存）由' + p0 + '变为' + p1);
}

it('[AC-F1-08cl-028#5] 差异相对 v3，影响说明按报告合计用户三项与平台两项', async () => {
  const flow = scenario();
  // 拼多多 L1 自购改了本人和直推，再改一格直推，区分两列的计数。
  for (const row of flow.draft.rules) {
    if (row.platform === 'jd' && row.level === 'L3' && row.order_type === 'share') {
      row.r_direct_bp = 725;
    }
  }
  const { modal, trial } = await opened(flow);
  expect(copy(modal)).toContain('与基准版本v3的差异');
  expect(copy(modal)).toContain('拼多多平台预留比例0.00%→13.33%');
  expect(copy(modal)).toMatch(/本人比例（1个）[，、：]?详见矩阵/);
  expect(copy(modal)).toMatch(/直推比例（2个）[，、：]?详见矩阵/);
  expectImpact(modal, trial);
});

function noCode() {
  expectNoStepUp();
  expect(
    document.querySelectorAll(
      'input[autocomplete="one-time-code"], input[placeholder*="动态码"], input[aria-label*="验证码"]',
    ),
  ).toHaveLength(0);
}

it('[AC-F1-08cl-028#6] 打开确认不发请求，开启间推也无需二次验证或动态码', async () => {
  const { server, success } = await ready(scenario('indirect'));
  noCode();
  const before = server.requests.length;
  const modal = await openConfirmation();
  expect(server.requests).toHaveLength(before);
  expect(dialogs()).toHaveLength(1);
  expect(actions(modal, confirm)).toHaveLength(1);
  expect(modal.querySelector('input')).toBeNull();
  noCode();
  await submit(server, success);
  noCode();
  expect(copy()).toContain('已发布v4');
});

it('[AC-F1-08cl-043#3] 差异块逐项列出开关、18 个间推比例、拼多多预留和其余未改', async () => {
  const { modal } = await opened(scenario('indirect'));
  const text = copy(modal);
  expect(text).toContain('间推开关关闭→开启');
  expect(text).toContain('间推比例（18个）全部0.00%→全部5.00%');
  expect(text).toContain('拼多多平台预留比例0.00%→2.00%');
  expect(text).toContain('其余未改：');
});

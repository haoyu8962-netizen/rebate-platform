// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { main, settled, squash } from '../../admin-settle-bills/helpers.ts';
import { PATH, approved, mixed, row, service, type Result } from './fixtures.ts';
import { SUFFIX, checkWrite, enter, open, prepare, send, submit } from './flows.ts';

it(
  '[AC-F1-10m-ADJ#11] 批准后分别列出五种结果的子订单数，受益人合计按实际入账额',
  { timeout: 60_000 },
  async () => {
    const outcomes: Result['outcome'][] = [
      'approved',
      'voided_by_clawback',
      'approved_zero',
      'voided_stale_seq',
      'already_decided',
      'approved',
      'voided_stale_seq',
      'voided_stale_seq',
      'voided_by_clawback',
      'voided_by_clawback',
      'voided_by_clawback',
      'already_decided',
      'already_decided',
      'already_decided',
      'already_decided',
    ];
    const rows = outcomes.map((_, n) => row(n));
    const api = service(rows);
    const root = await prepare(api, '批准');
    expect(squash(root.textContent)).toMatch(/受益人参考差额合计：?¥1\.05/);
    const results = outcomes.map((outcome, n) => ({
      order_id: rows[n]!.order_id,
      outcome,
      credited_fen: n === 0 ? 113 : n === 5 ? 1999 : 0,
    }));
    api.server.once('POST', PATH.批准, () => approved(results));
    await submit(root, '批准');
    await settled(api.server);
    checkWrite(api, '批准');
    const text = main().textContent;
    expect(text).toContain(`已批准补差批次 ${SUFFIX}`);
    expect(text).toContain('入账 2 个子订单，受益人合计 ¥21.12');
    expect(text).toContain('重新计算后差额为 0，未入账 1 个');
    expect(text).toContain('结算记录已更新，候选作废 3 个');
    expect(text).toContain('已发生扣回，候选作废 4 个');
    expect(text).toContain('此前已处理 5 个');
  },
);

it(
  '[AC-F1-10m-ADJ#12] 全批在批准前因扣回作废，只报出现的结果，不显示零个入账等空项',
  { timeout: 60_000 },
  async () => {
    const api = service();
    api.server.once('POST', PATH.批准, () =>
      approved([{ order_id: row(1).order_id, outcome: 'voided_by_clawback', credited_fen: 0 }]),
    );
    await send(api, '批准');
    const text = main().textContent;
    expect(text).toContain('已发生扣回，候选作废 1 个');
    expect(text).not.toMatch(/受益人合计|重新计算后差额|结算记录已更新，候选作废|此前已处理/);
  },
);

it(
  '[AC-F1-10m-ADJ#13] 只有平台补一分也可批准，受益人实际入账为零仍按 approved 计数',
  { timeout: 60_000 },
  async () => {
    const item = row(1, { user: null, role: null, diff_fen: 1 });
    const api = service([item]);
    const root = await prepare(api, '批准');
    expect(squash(root.textContent)).toMatch(/平台参考差额合计：?¥0\.01/);
    api.server.once('POST', PATH.批准, () =>
      approved([{ order_id: item.order_id, outcome: 'approved', credited_fen: 0 }]),
    );
    await submit(root, '批准');
    await settled(api.server);
    checkWrite(api, '批准');
    expect(main().textContent).toContain('入账 1 个子订单，受益人合计 ¥0.00');
    expect(main().textContent).not.toMatch(/重新计算后差额|候选作废|此前已处理/);
  },
);

it(
  '[AC-F1-10m-ADJ#14] 同一单三条候选等维权，列表标记、对话框按一单提醒，仍可批准',
  { timeout: 60_000 },
  async () => {
    const rows = mixed().slice(1, 5);
    for (const candidate of rows) {
      candidate.rights_waiting = candidate.order_id === rows[0]!.order_id;
    }
    const api = service(rows);
    await enter(api);
    expect(main().textContent?.match(/有等待中的维权/g)).toHaveLength(3);
    const root = await open('批准');
    await settled(api.server);
    expect(root.textContent).toContain('其中 1 个子订单有等待联盟回应的维权，请先核对再决定。');
    api.server.once('POST', PATH.批准, () =>
      approved([
        { order_id: rows[0]!.order_id, outcome: 'approved', credited_fen: 120 },
        { order_id: rows[3]!.order_id, outcome: 'approved', credited_fen: 1999 },
      ]),
    );
    await submit(root, '批准');
    checkWrite(api, '批准');
  },
);

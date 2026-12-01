// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  closePath,
  createServer,
  diff,
  ok,
  orderAppealRestore,
  type Diff,
  type DiffType,
  type Status,
} from './fixtures.ts';
import {
  CLOSE,
  FLOW_TIMEOUT,
  ORDER,
  RESTORE,
  SYNC,
  action,
  click,
  compact,
  dialogs,
  dismissDrawer,
  expectEntries,
  fill,
  mount,
  openDetail,
  row,
} from './helpers.ts';

const matrix: Record<DiffType, readonly string[]> = {
  union_mismatch: [CLOSE, ORDER, SYNC],
  channel_mismatch: [CLOSE, '核销'],
  ledger_mismatch: [CLOSE],
  platform_restore: [CLOSE, RESTORE],
  month_end_unbalanced: [CLOSE],
  settle_amount_mismatch: [CLOSE],
  settle_missing: [CLOSE],
  appeal_restore: [CLOSE, RESTORE],
  estimate_changed_after_credit: [CLOSE],
  blacklist_after_credit: [CLOSE, '确认扣回'],
};

async function checkDrawers(
  items: readonly Diff[],
  expected: (item: Diff) => readonly string[],
  permissions?: readonly string[],
) {
  const server = createServer(items);
  await mount(server, permissions === undefined ? undefined : { isSuper: false, permissions });
  for (const item of items) {
    const detail = await openDetail(server, item);
    expectEntries(detail, expected(item), item.type + ' / ' + item.status + ' / ' + item.ref_id);
    await dismissDrawer(item);
  }
  return server.writes();
}

async function checkMatrix(status: Status) {
  const items = Object.keys(matrix).map((type, index) => diff(index + 1, type as DiffType, status));
  if (status === 'open' || status === 'processing') {
    return checkDrawers(items, (item) => matrix[item.type]);
  }
  const active = diff(20);
  return checkDrawers([...items, active], (item) => (item === active ? matrix.appeal_restore : []));
}

it(
  '[AC-F1-08ef-ENTRIES#1] 待处理十种类型按矩阵显示操作，打开详情不写入',
  async () => {
    expect(await checkMatrix('open')).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-ENTRIES#2] 处理中十种类型按矩阵显示操作，打开详情不写入',
  async () => {
    expect(await checkMatrix('processing')).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-ENTRIES#3] 已调账十种类型均无操作，同账号待处理单仍有恢复入口',
  async () => {
    expect(await checkMatrix('adjusted')).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-ENTRIES#4] 已核销十种类型均无操作，同账号待处理单仍有恢复入口',
  async () => {
    expect(await checkMatrix('written_off')).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-ENTRIES#5] 已关闭十种类型均无操作，同账号待处理单仍有恢复入口',
  async () => {
    expect(await checkMatrix('closed')).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-ENTRIES#6] 缺 order.restore 时两类都无确认恢复，同账号联盟入口及原操作仍在',
  async () => {
    const items = [
      diff(1, 'appeal_restore'),
      diff(2, 'platform_restore', 'processing'),
      diff(3, 'channel_mismatch'),
      diff(4, 'blacklist_after_credit'),
      diff(5, 'union_mismatch'),
    ];
    const writes = await checkDrawers(
      items,
      (item) => matrix[item.type].filter((entry) => entry !== RESTORE),
      ['fund.recon', 'fund.adjust', 'order.view', 'payout.execute', 'order.blacklist_clawback'],
    );
    expect(writes).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-ENTRIES#7] 缺 order.view 时联盟单保留关闭，持 order.restore 的同账号仍可确认恢复',
  async () => {
    const items = [diff(1, 'union_mismatch'), diff(2, 'union_mismatch', 'processing'), diff(3)];
    const writes = await checkDrawers(
      items,
      (item) => (item.type === 'union_mismatch' ? [CLOSE] : [CLOSE, RESTORE]),
      ['fund.recon', 'fund.adjust', 'order.restore'],
    );
    expect(writes).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-ENTRIES#8] 只读对账账号凭两个独立权限使用联盟和恢复入口，旧写入口仍受各自权限限制',
  async () => {
    const items = [
      diff(1, 'union_mismatch'),
      diff(2),
      diff(3, 'channel_mismatch'),
      diff(4, 'blacklist_after_credit'),
    ];
    const writes = await checkDrawers(
      items,
      (item) => matrix[item.type].filter((entry) => [ORDER, SYNC, RESTORE].includes(entry)),
      ['fund.view', 'order.view', 'order.restore'],
    );
    expect(writes).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-ENTRIES#9] 待处理申诉单同时提供确认恢复和原关闭入口，原关闭仍必填原因并走 close',
  async () => {
    const item = diff(1);
    const server = createServer([item]);
    const closed: Diff = {
      ...item,
      status: 'closed',
      closed_at: item.created_at,
      resolution: { reason: '核对后结案' },
    };
    server.once('POST', closePath(item), () => ok({ recon_diff: closed, released_hold_count: 0 }));
    await mount(server);
    const detail = await openDetail(server, item);
    expectEntries(detail, [CLOSE, RESTORE]);
    await click(action(detail, CLOSE));
    const modal = await waitFor(() => {
      const found = dialogs().filter((node) => node.querySelector('textarea') !== null);
      expect(found).toHaveLength(1);
      return found[0]!;
    });
    const submit = action(modal, /^(?:确认关闭|关闭|确认|确定|提交|确认结案)$/);
    await click(submit);
    expect(server.writes()).toEqual([]);
    const reason = modal.querySelector('textarea');
    expect(reason).not.toBeNull();
    await fill(reason!, '  核对后结案  ');
    await click(submit);
    await waitFor(() => expect(compact(row(item).textContent)).toContain(CLOSE));
    const writes = server.writes();
    expect(writes).toHaveLength(1);
    expect(writes[0]?.path).toBe(closePath(item));
    expect(JSON.parse(writes[0]!.raw)).toEqual({ reason: '核对后结案' });
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-ENTRIES#10] 核销仍限 R2，同账号的 R1 通道类样本无核销、联盟单照常有订单入口',
  async () => {
    const channelR1 = diff(1, 'channel_mismatch', 'open', { source: 'R1' });
    const items = [channelR1, diff(2, 'channel_mismatch'), diff(3, 'union_mismatch')];
    const writes = await checkDrawers(items, (item) =>
      item === channelR1 ? [CLOSE] : matrix[item.type],
    );
    expect(writes).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-ENTRIES#11] 持恢复权限的账号查看待处理订单申诉，作废和扣回单均只有关闭与确认恢复',
  async () => {
    const items = [orderAppealRestore(1, 'VOID'), orderAppealRestore(2, 'CLAWED_BACK')];
    const writes = await checkDrawers(items, () => matrix.appeal_restore, [
      'fund.recon',
      'order.restore',
    ]);
    expect(writes).toEqual([]);
  },
  FLOW_TIMEOUT,
);

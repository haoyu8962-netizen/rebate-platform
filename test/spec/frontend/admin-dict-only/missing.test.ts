// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { createServer, exportRow } from '../admin-exports-filters/exports-fixtures.ts';
import * as records from '../admin-exports-filters/exports-helpers.ts';
import { DAY } from '../admin-fund-ledger/fixtures.ts';
import * as ledger from '../admin-fund-ledger/helpers.ts';
import { REF, createServer as reconServer } from '../admin-recon-blacklist-clawback/fixtures.ts';
import * as recon from '../admin-recon-blacklist-clawback/helpers.ts';
import { BATCH, BILL, createServer as billServer } from '../admin-settle-bills/fixtures.ts';
import * as bills from '../admin-settle-bills/helpers.ts';

vi.mock('../../../../contracts/texts.admin.default.json', async (importOriginal) => {
  const actual = await importOriginal<{ default: { texts: Record<string, string> } }>();
  const texts = { ...actual.default.texts };
  for (const key of Object.keys(texts)) {
    if (key.startsWith('admin_dict.platform.') || key.startsWith('admin_dict.export_status.')) {
      delete texts[key];
    }
  }
  delete texts['admin_dict.recon_diff_type.blacklist_after_credit'];
  return { default: { ...actual.default, texts } };
});

it(
  '[AC-F1-08czg#2] 差错单列表与导出记录字典缺键时显示编码，不出现自带的中文名',
  { timeout: 120_000 },
  async () => {
    // 导出记录已经按编码回退，先核对这一页再打开差错单。
    const statuses = ['pending', 'running', 'done', 'failed', 'expired', 'cancelled'] as const;
    const tasks = statuses.map((status, i) => exportRow(`exp_DictMissing000${i}`, status));
    const exportsServer = createServer(undefined, tasks);
    await records.mount(exportsServer);
    await records.readsDone(exportsServer, 1);
    await records.rowsAre(tasks.map((task) => task.id));
    for (const task of tasks) {
      const labels = records.statusOf(task.id);
      expect(labels, task.id).toContain(task.status);
      expect(labels.join(' ')).not.toMatch(/排队中|生成中|已完成|失败|已过期|已取消/);
    }
    records.unmount();

    const server = reconServer();
    await recon.mount(server);
    await recon.openDiffs(server, REF.open);
    const type = recon.cellText(REF.open, recon.COLUMN.type);
    expect(type).toBe('blacklist_after_credit');
    expect(type).not.toContain('已入账订单命中黑名单待复核');
  },
);

it(
  '[AC-F1-08czg#2] 平台资金台账字典缺键时显示编码，不出现自带的中文名',
  async () => {
    await ledger.mount();
    const row = await ledger.listed(DAY.latest);
    const platforms = ledger.cellText(row, /^已入账未回款$/);
    expect(platforms).toMatch(/\bjd\b/);
    expect(platforms).toMatch(/\bpdd\b/);
    expect(platforms).toMatch(/\btaobao\b/);
    expect(platforms).not.toMatch(/京东|拼多多|淘宝/);
  },
  ledger.FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czg#2] 月结账单字典缺键时显示编码，不出现自带的中文名',
  async () => {
    const server = billServer();
    await bills.mount(server);
    await bills.openBill(server, BILL.settling, BATCH.partial);
    const platform = bills.cellText(bills.idRow(BATCH.partial), /^平台$/).trim();
    expect(platform).toBe('taobao');
    expect(platform).not.toContain('淘宝');
  },
  bills.FLOW_TIMEOUT,
);

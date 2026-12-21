// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { export_resource, export_status } from '../../../../packages/contracts-ts/src/enums.gen.ts';
import { createServer, exportRow } from '../admin-exports-filters/exports-fixtures.ts';
import {
  chooseSource,
  chooseTab,
  mount,
  query,
  readsDone,
  resourceOf,
  rowsAre,
  selectedTabs,
  sourceShown,
  statusOf,
  tabNames,
} from '../admin-exports-filters/exports-helpers.ts';

const names = vi.hoisted(() => ({
  resources: {
    users: '测试来源甲',
    audit_logs: '测试来源乙',
    tax_withdrawals: '测试来源丙',
    ledger: '测试来源丁',
    // orders deliberately has no dictionary entry.
  } as Readonly<Record<string, string>>,
  statuses: {
    pending: '测试状态甲',
    running: '测试状态乙',
    done: '测试状态丙',
    failed: '测试状态丁',
    expired: '测试状态戊',
    cancelled: '测试状态己',
  },
}));

vi.mock('../../../../contracts/texts.admin.default.json', () => {
  const texts: Record<string, string> = {};
  for (const [key, name] of Object.entries(names.resources)) {
    texts[`admin_dict.export_resource.${key}`] = name;
  }
  for (const [key, name] of Object.entries(names.statuses)) {
    texts[`admin_dict.export_status.${key}`] = name;
  }
  return { default: { texts } };
});

it(
  '[AC-F1-08czb-EXPORTS#2] 导出记录的资源列、状态列和来源及状态筛选使用后台字典名称，缺少名称时显示原编码',
  { timeout: 120_000 },
  async () => {
    const tasks = export_status.map((status, index) => {
      const resource = export_resource[index % export_resource.length]!;
      return exportRow(`exp_FinalNames000${index}`, status, { resource });
    });
    const server = createServer(undefined, tasks);
    await mount(server);
    await readsDone(server, 1);
    await rowsAre(tasks.map((task) => task.id));

    for (const task of tasks) {
      const resourceName = names.resources[task.resource] ?? task.resource;
      expect(resourceOf(task.id), task.resource).toBe(resourceName);
      expect(statusOf(task.id), task.status).toContain(names.statuses[task.status]);
    }
    for (const status of export_status) expect(tabNames()).toContain(names.statuses[status]);

    // These four names are in the leading options of the virtual list; read the selected label.
    for (const name of Object.values(names.resources).reverse()) {
      await chooseSource(name);
      expect(sourceShown()).toBe(name);
    }
    const source = names.resources['users']!;
    expect(sourceShown()).toBe(source);
    await query(server);
    const users = tasks.filter((task) => task.resource === 'users');
    await rowsAre(users.map((task) => task.id));
    await chooseTab(server, names.statuses.pending);
    expect(selectedTabs()).toEqual([names.statuses.pending]);
    expect(sourceShown()).toBe(source);
    const pending = users.filter((task) => task.status === 'pending');
    await rowsAre(pending.map((task) => task.id));
  },
);

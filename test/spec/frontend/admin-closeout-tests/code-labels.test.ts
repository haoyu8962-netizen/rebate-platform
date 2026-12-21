// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { pid_scene } from '../../../../packages/contracts-ts/src/enums.gen.ts';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';
import { createServer, PID, pids } from '../admin-union-pids/fixtures.ts';
import * as pidUi from '../admin-union-pids/helpers.ts';
import {
  createServer as exportsServer,
  exportRow,
  type ExportRow,
} from '../admin-exports-filters/exports-fixtures.ts';
import * as exportsUi from '../admin-exports-filters/exports-helpers.ts';

const names = vi.hoisted(() => ({
  self_buy: '测试自购场景',
  agent: '测试助手场景',
  share: '测试分享场景',
  taolijin: '测试礼金场景',
  fallback: '测试兜底场景',
  query: '测试查价场景',
}));

vi.mock('../../../../contracts/texts.admin.default.json', () => ({
  default: {
    texts: Object.fromEntries(
      Object.entries(names).map(([code, label]) => [`admin_dict.pid_scene.${code}`, label]),
    ),
  },
}));

it(
  '[AC-F1-08cza-LABELS#1] 场景筛选跟随字典中的改名',
  async () => {
    // 每次只提供两个场景，避免 jsdom 中虚拟列表的可见窗口漏掉后面的选项。
    for (let index = 0; index < pid_scene.length; index += 2) {
      const rows = pids()
        .filter((row) => row.pid === PID.active || row.pid === PID.pendingTaobao)
        .map((row, offset) => ({ ...row, pid_scene: pid_scene[index + offset] ?? pid_scene[0] }));
      const { view } = await pidUi.mount(createServer(rows));
      await pidUi.openPids();
      expect(pidUi.hasRow(PID.pendingTaobao)).toBe(true);
      for (const row of rows) {
        const name = names[row.pid_scene];
        await pidUi.choose(pidUi.panel(), pidUi.LABEL.scene, new RegExp(`^${name}$`));
        await waitFor(() => {
          const combo = within(pidUi.panel()).getByRole('combobox', { name: pidUi.LABEL.scene });
          expect(
            combo.closest('.ant-select')?.querySelector('.ant-select-selection-item')?.textContent,
          ).toBe(name);
          expect(pidUi.hasRow(row.pid)).toBe(true);
          for (const other of rows.filter((item) => item.pid_scene !== row.pid_scene)) {
            expect(pidUi.hasRow(other.pid)).toBe(false);
          }
        });
      }
      view.unmount();
    }
  },
  pidUi.FLOW_TIMEOUT,
);

it('[AC-F1-08cza-LABELS#2] 推广位场景字典键均归ordinary', () => {
  const spec = parseYamlLite(
    readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../../../../specs/fund-term-keys.yaml'),
      'utf8',
    ),
  ) as {
    fund_terms: { keys: string[]; prefixes: string[] };
    ordinary: { keys: string[]; prefixes: string[] };
  };
  const prefix = 'admin_dict.pid_scene.';
  const keys = new Set([
    ...pid_scene.map((scene) => prefix + scene),
    ...spec.ordinary.keys.filter((key) => key.startsWith(prefix)),
    ...spec.fund_terms.keys.filter((key) => key.startsWith(prefix)),
  ]);
  for (const key of keys) {
    expect(spec.ordinary.keys, key).toContain(key);
    expect(
      spec.fund_terms.keys.includes(key) ||
        spec.fund_terms.prefixes.some((value) => key.startsWith(value)),
      key,
    ).toBe(false);
  }
});

it('[AC-F1-08cza-LABELS#3] 导出记录未登记的资源显示原编码', { timeout: 120_000 }, async () => {
  const resource = 'example_unlisted_resource';
  const task = exportRow('exp_UnknownResource01', 'done', {
    resource: resource as ExportRow['resource'],
  });
  const server = exportsServer(undefined, [task]);
  await exportsUi.mount(server);
  await exportsUi.readsDone(server, 1);
  await exportsUi.rowsAre([task.id]);
  expect(exportsUi.resourceOf(task.id)).toBe(resource);
});

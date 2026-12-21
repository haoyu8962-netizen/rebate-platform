// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { pid_scene } from '../../../../packages/contracts-ts/src/enums.gen.ts';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';
import { createServer } from '../admin-union-pids/fixtures.ts';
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
    await pidUi.mount(createServer());
    await pidUi.openPids();
    const options = await pidUi.choose(pidUi.panel(), pidUi.LABEL.scene, /测试自购场景|^自购$/);
    expect(options).toEqual(['全部', ...pid_scene.map((scene) => names[scene])]);
  },
  pidUi.FLOW_TIMEOUT,
);

it('[AC-F1-08cza-LABELS#2] 推广位场景字典键均归ordinary', () => {
  const spec = parseYamlLite(
    readFileSync(new URL('../../../../specs/fund-term-keys.yaml', import.meta.url), 'utf8'),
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

// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  export_resource,
  pid_scene,
  type ExportResource,
  type PidScene,
} from '../../../../packages/contracts-ts/src/enums.gen.ts';
import {
  createServer as createExportsServer,
  exportRow,
  ids,
  listQuery,
} from '../admin-exports-filters/exports-fixtures.ts';
import {
  chooseSource,
  leafTexts,
  mount as mountExports,
  query,
  reads,
  readsDone,
  resourceOf,
  rowsAre,
  sourceOptions,
} from '../admin-exports-filters/exports-helpers.ts';
import { createServer, PID, pids } from '../admin-union-pids/fixtures.ts';
import {
  choose,
  FLOW_TIMEOUT,
  hasRow,
  LABEL,
  mount,
  openPids,
  openRegister,
  panel,
  row,
  settle,
} from '../admin-union-pids/helpers.ts';

const SCENE_NAMES: Record<PidScene, string> = {
  self_buy: '自购',
  agent: 'AI 助手',
  share: '分享',
  taolijin: '淘礼金',
  fallback: '兜底',
  query: '查价',
};

const RESOURCE_NAMES: Record<ExportResource, string> = {
  users: '用户列表',
  audit_logs: '操作日志',
  tax_withdrawals: '涉税季度导出',
  ledger: '余额流水',
  orders: '订单列表',
};

it(
  '[AC-F1-08cx-LABEL#1] 推广位列表与场景筛选：契约每个场景都有中文名',
  async () => {
    const active = pids().find((item) => item.pid === PID.active)!;
    const pending = pids().find((item) => item.pid === PID.pendingJd)!;
    const items = pid_scene.map((scene, index) =>
      scene === active.pid_scene
        ? active
        : {
            ...pending,
            pid_id: `00000000-0000-7000-8000-${String(index + 1).padStart(12, '0')}`,
            pid: `test-label-pid-${index + 1}`,
            pid_scene: scene,
          },
    );
    const server = createServer(items);
    await mount(server);
    await openPids();

    const headers = Array.from(panel().querySelectorAll('thead th'));
    const sceneIndex = headers.findIndex((header) => header.textContent?.trim() === '场景');
    expect(sceneIndex).toBeGreaterThanOrEqual(0);
    for (const item of items) {
      const cell = row(item.pid).querySelectorAll('td')[sceneIndex];
      expect(cell, `场景列 ${item.pid}`).toBeDefined();
      expect(leafTexts(cell!), `场景 ${item.pid_scene}`).toEqual([
        SCENE_NAMES[item.pid_scene],
        item.pid_scene,
      ]);
    }
    expect(pid_scene).toEqual(Object.keys(SCENE_NAMES));

    await settle();
    const requestCount = server.log.length;
    const options = await choose(panel(), LABEL.scene, /^自购$/);
    expect(options).toEqual(['全部', ...pid_scene.map((scene) => SCENE_NAMES[scene])]);
    await settle();
    for (const item of items) {
      expect(hasRow(item.pid), `筛选后的推广位 ${item.pid}`).toBe(item.pid_scene === 'self_buy');
    }
    expect(server.log).toHaveLength(requestCount);

    const moduleUrl = import.meta.url;
    const dictionary = JSON.parse(
      readFileSync(new URL('../../../../contracts/texts.admin.default.json', moduleUrl), 'utf8'),
    ) as { texts: Record<string, string> };
    expect(
      Object.fromEntries(
        pid_scene.map((scene) => [scene, dictionary.texts[`admin_dict.pid_scene.${scene}`]]),
      ),
    ).toEqual(SCENE_NAMES);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cx-LABEL#2] 登记推广位的场景下拉：每个场景都是「中文（编码）」',
  async () => {
    await mount();
    const form = await openRegister();
    // Allow selecting the old code-only option so the complete label assertion fails directly.
    const options = await choose(form, LABEL.scene, /自购|self_buy/);
    expect(options).toEqual(pid_scene.map((scene) => `${SCENE_NAMES[scene]}（${scene}）`));
    expect(pid_scene).toEqual(Object.keys(SCENE_NAMES));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cx-LABEL#3] 导出记录：契约每个导出资源都有中文名，发出去的仍是编码',
  { timeout: 120_000 },
  async () => {
    const tasks = export_resource.map((resource, index) =>
      exportRow(`exp_TestLabel${String(index + 1).padStart(7, '0')}`, 'done', { resource }),
    );
    const server = createExportsServer(undefined, tasks);
    await mountExports(server);
    await readsDone(server, 1);
    await rowsAre(ids(tasks));

    expect(await sourceOptions()).toEqual([
      '全部',
      ...export_resource.map((resource) => RESOURCE_NAMES[resource]),
    ]);
    expect(export_resource).toEqual(Object.keys(RESOURCE_NAMES));
    for (const task of tasks) {
      expect(resourceOf(task.id)).toBe(RESOURCE_NAMES[task.resource]);
    }

    await chooseSource('订单列表');
    await query(server);
    expect(reads(server)[1]).toEqual(listQuery({ resource: 'orders' }));

    await chooseSource('涉税季度导出');
    await query(server);
    expect(reads(server)[2]).toEqual(listQuery({ resource: 'tax_withdrawals' }));
  },
);

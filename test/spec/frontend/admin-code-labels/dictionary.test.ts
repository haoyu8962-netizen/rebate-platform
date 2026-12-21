// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { pid_scene, type PidScene } from '../../../../packages/contracts-ts/src/enums.gen.ts';
import { leafTexts } from '../admin-exports-filters/exports-helpers.ts';
import { createServer, PID, pids } from '../admin-union-pids/fixtures.ts';
import {
  choose,
  FLOW_TIMEOUT,
  LABEL,
  mount,
  openPids,
  openRegister,
  panel,
  row,
} from '../admin-union-pids/helpers.ts';

const MOCK_SCENE_NAMES = vi.hoisted((): Partial<Record<PidScene, string>> => ({
  self_buy: '测试名：自购位',
  agent: '测试名：助手位',
  share: '测试名：分享位',
  taolijin: '测试名：礼金位',
  fallback: '测试名：兜底位',
}));

vi.mock('../../../../contracts/texts.admin.default.json', () => ({
  default: {
    texts: Object.fromEntries(
      Object.entries(MOCK_SCENE_NAMES).map(([scene, name]) => [
        `admin_dict.pid_scene.${scene}`,
        name,
      ]),
    ),
  },
}));

it(
  '[AC-F1-08cx-LABEL#4] 场景名取自后台字典：字典改了页面跟着变，字典缺名字时编码只显示一次',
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
    await mount(createServer(items));
    await openPids();

    const headers = Array.from(panel().querySelectorAll('thead th'));
    const sceneIndex = headers.findIndex((header) => header.textContent?.trim() === '场景');
    expect(sceneIndex).toBeGreaterThanOrEqual(0);
    for (const item of items) {
      const cell = row(item.pid).querySelectorAll('td')[sceneIndex];
      expect(cell, `场景列 ${item.pid}`).toBeDefined();
      const name = MOCK_SCENE_NAMES[item.pid_scene];
      const texts = cell!.children.length === 0 ? [cell!.textContent?.trim()] : leafTexts(cell!);
      expect(texts, `场景 ${item.pid_scene}`).toEqual(
        name === undefined ? [item.pid_scene] : [name, item.pid_scene],
      );
      if (name === undefined) expect(cell!.textContent?.trim()).toBe(item.pid_scene);
    }

    const form = await openRegister();
    const options = await choose(form, LABEL.scene, /self_buy/);
    expect(options).toEqual(
      pid_scene.map((scene) => {
        const name = MOCK_SCENE_NAMES[scene];
        return name === undefined ? scene : `${name}（${scene}）`;
      }),
    );
  },
  FLOW_TIMEOUT,
);

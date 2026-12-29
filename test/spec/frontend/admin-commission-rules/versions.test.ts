// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { MENU, createServer, detailRoute, v1, v3, version } from './fixtures.ts';
import { FLOW_TIMEOUT, actions, click, copy, main, mount } from './helpers.ts';

it.each([MENU, MENU + '/new', detailRoute(v3)])(
  '[AC-F1-08cj-009#3] 列表 operationId 在 planned 时 %s 显示占位且零请求',
  async (route) => {
    const server = createServer();
    await mount(server, { route, planned: new Set(['adminListCommissionRuleVersions']) });
    expect(copy()).toContain('功能开发中');
    expect(server.requests).toEqual([]);
  },
);

it(
  '[AC-F1-08czn-015#2] 修改记录可翻遍全部 25 个已发布版本并查看最早的比例',
  async () => {
    // 仅最早一版开启间推，详情里的间推为 5.00%。2–4 号已删除。
    const history = [{ ...v1, indirect_enabled: true }];
    for (let i = 0; i < 24; i++) {
      const at = '2026-02-' + String(i + 2).padStart(2, '0') + 'T00:00:00+08:00';
      history.push(
        version(i + 5, {
          base_version_id: history[i]!.rule_version_id,
          created_at: at,
          published_at: at,
          effective_from: at,
          in_effect: i === 23,
        }),
      );
    }
    await mount(createServer(history));
    expect(copy()).toContain('修改记录');
    let buttons = actions(main(), '查看');
    let total = buttons.length;
    while (total < 25) {
      const next =
        actions(main(), /下一页|NextPage/)[0] ??
        main().querySelector<HTMLElement>('[title="下一页"], [title="Next Page"]');
      expect(next).toBeTruthy();
      await click(next!);
      buttons = actions(main(), '查看');
      expect(buttons.length).toBeGreaterThan(0);
      total += buttons.length;
    }
    expect(total).toBe(25);
    await click(buttons.at(-1)!);
    await waitFor(() => expect(main().textContent).toMatch(/\b5\.00\s*%/));
  },
  FLOW_TIMEOUT,
);

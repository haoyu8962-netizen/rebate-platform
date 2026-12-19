// @vitest-environment jsdom
import { cleanup, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GROUPS, createServer, item, rows } from '../admin-config-center/fixtures.ts';
import {
  click,
  loaded,
  mainElement,
  mount,
  openEditor,
  settled,
} from '../admin-config-center/helpers.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it(
  '[AC-F1-08ct-CONFIG#1] 分组和抽屉照实说明生效时间，保留已提交业务单与经营数值的说明',
  { timeout: 120_000 },
  async () => {
    // Fill every group, including a mixed-permission group (withdraw), so all actual
    // descriptions are rendered rather than the empty-group message.
    const server = createServer([
      ...rows(),
      item('withdraw.fixture_general', { permission: 'config.general' }),
      item('invite.fixture_limit'),
      item('model.fixture_limit'),
      item('agent.example.fixture', { permission: 'config.general' }),
    ]);
    await mount(server, {
      isSuper: false,
      permissions: ['config.general', 'config.risk', 'config.business'],
    });
    await loaded();
    const descriptions: string[] = [];
    for (const group of [...GROUPS, '其他']) {
      await click(within(mainElement()).getByRole('menuitem', { name: new RegExp(group) }));
      await settled(server);
      const heading = within(mainElement()).getByRole('heading', { name: group });
      const description = heading.parentElement?.textContent ?? '';
      expect(description, group).not.toContain('修改立即生效');
      expect(description, group).not.toMatch(/分钟|秒/);
      expect(description, group).toContain('不一定立刻生效');
      descriptions.push(description);

      if (group === '提现设置') {
        const placeholder = within(mainElement())
          .queryAllByRole('note')
          .find((note) => note.textContent?.includes('经营数值为开发期占位值'));
        expect(placeholder).toBeDefined();
        expect(placeholder?.textContent).toContain('立即生效');
      }
    }

    const drawer = await openEditor(server, 'favorites.max_per_user');
    const effect = within(drawer).getByText('生效信息', { exact: true }).parentElement?.textContent;
    expect(effect).not.toContain('保存后立即生效');
    expect(effect).not.toMatch(/分钟|秒/);
    expect(effect).toContain('不一定立刻生效');
    expect(effect).toContain('不受影响');
    const allDescriptions = [...descriptions, effect].join('\n');
    expect(allDescriptions).toContain('缓存');
    expect(allDescriptions).toContain('App');
  },
);

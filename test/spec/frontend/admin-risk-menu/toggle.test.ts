// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { BASE_URL, LIST, createServer, ok } from '../admin-risk-rules/fixtures.ts';
import {
  FLOW_TIMEOUT,
  action,
  button,
  click,
  enabled,
  loaded,
  settled,
  verify,
} from '../admin-risk-rules/helpers.ts';
import { mountAt } from '../admin-route-status-param/helpers.ts';

it(
  '[AC-F1-10fb#4] 只持 config.risk 的普通账号从侧栏进入风控，能分别停用和启用规则',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const server = createServer();
    await mountAt('/', server, { isSuper: false, permissions: ['config.risk'] }, BASE_URL);
    const sidebar = await screen.findByRole('navigation', { name: '主导航' });
    const link = within(sidebar).queryByRole('link', { name: '风控' });
    expect(link?.getAttribute('href')).toBe('/risk');
    await click(link!);
    await loaded();

    const changes = [
      { rule: server.state[0]!, operation: 'disable', status: 'disabled' },
      { rule: server.state[1]!, operation: 'enable', status: 'enabled' },
    ] as const;
    for (const [index, { rule, operation, status }] of changes.entries()) {
      const { rule_id: id, version } = rule;
      const path = `${LIST}/${id}/${operation}`;
      // 旧替身默认强制校验动态码凭证，启停契约只要求 config.risk。
      server.once('POST', path, () => {
        rule.status = status;
        rule.version = version + 1;
        return ok(rule);
      });

      enabled(operation === 'disable', id);
      const toggle = action(operation, id);
      expect(toggle.matches(':disabled, [aria-disabled="true"]')).toBe(false);
      await click(toggle);
      const confirmation = await screen.findByRole('dialog');
      expect(server.writes()).toHaveLength(index);
      await click(button(confirmation, /确认/));

      // 确认后可能直接提交，也可能先显示动态码弹窗。
      const challenge = await waitFor(() => {
        if (server.writes().length > index) return null;
        return screen.getByRole('dialog', { name: /动态码/ });
      });
      if (challenge !== null) await verify(challenge);

      await waitFor(() => enabled(status === 'enabled', id));
      await settled(server);
      expect(server.writes()).toHaveLength(index + 1);
      expect(server.writes()[index]).toMatchObject({
        method: 'POST',
        path,
        body: { expected_version: version },
      });
    }
  },
);

// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { BASE_URL, LIST, VERIFY, createServer } from '../admin-risk-rules/fixtures.ts';
import {
  FLOW_TIMEOUT,
  action,
  click,
  confirmChange,
  enabled,
  loaded,
  settled,
} from '../admin-risk-rules/helpers.ts';
import { mountAt } from '../admin-route-status-param/helpers.ts';

it(
  '[AC-F1-10fb#4] 只持 config.risk 的普通账号从侧栏进入风控，停用和启用规则均确认即提交，不做二次验证',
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

      enabled(operation === 'disable', id);
      const toggle = action(operation, id);
      expect(toggle.matches(':disabled, [aria-disabled="true"]')).toBe(false);
      await click(toggle);
      const confirmation = await screen.findByRole('dialog');
      expect(screen.queryAllByLabelText(/动态码/)).toHaveLength(0);
      expect(server.requests('POST', VERIFY)).toHaveLength(0);
      expect(server.writes()).toHaveLength(index);
      await confirmChange(confirmation);
      await waitFor(() => enabled(status === 'enabled', id));
      await settled(server);
      expect(screen.queryAllByRole('dialog')).toHaveLength(0);
      expect(screen.queryAllByLabelText(/动态码/)).toHaveLength(0);
      expect(server.requests('POST', VERIFY)).toHaveLength(0);
      expect(server.writes()).toHaveLength(index + 1);
      const request = server.writes()[index]!;
      expect(request).toMatchObject({
        method: 'POST',
        path,
        body: { expected_version: version },
      });
      expect(request.headers.has('X-Step-Up-Token')).toBe(false);
      expect(request.headers.has('Idempotency-Key')).toBe(false);
    }
  },
);

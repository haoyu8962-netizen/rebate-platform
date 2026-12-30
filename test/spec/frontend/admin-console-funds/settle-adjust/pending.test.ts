// @vitest-environment jsdom
import { act, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { click, settled } from '../../admin-settle-bills/helpers.ts';
import { holdReply, observe } from '../../admin-write-outcome-unknown/replies.ts';
import { PATH, service, success } from './fixtures.ts';
import { button, checkWrite, prepare, submit } from './flows.ts';

it.each([
  [61, '生成'],
  [62, '批准'],
  [63, '驳回'],
] as const)(
  '[AC-F1-10m-ADJ#%i] 补差%s尚未收到响应时再次点击确认，前后只发一次写请求',
  { timeout: 60_000 },
  async (_, action) => {
    const api = service();
    const root = await prepare(api, action);
    const name = '确认' + action;
    const confirm = button(root, name);
    const release = holdReply(api.server, PATH[action], () => success(action));
    try {
      await submit(root, action);
      await waitFor(() => expect(api.writes()).toHaveLength(1));
      checkWrite(api, action);
      expect(api.server.pending).toBeGreaterThan(0);

      // 加载时原按钮可能改名、被替换或移除，仍能点到就再点一次。
      const repeat = screen.queryByRole('button', { name: new RegExp(name) }) ?? confirm;
      if (repeat.isConnected) await click(repeat);
      await observe();
      checkWrite(api, action);
    } finally {
      await act(async () => release());
    }
    await settled(api.server);
    await observe();
    checkWrite(api, action);
  },
);

// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SHORT, sudoRequired } from '../admin-step-up-tiers/union-requests.ts';
import { submitPhone } from '../admin-step-up-tiers/union-phones.ts';
import { askSudo, noVerification } from '../admin-step-up-tiers/union-submit.ts';
import { CREDENTIAL, PHONES, PHONE, POLL, SECRET, START, createServer } from './fixtures.ts';
import {
  FLOW_TIMEOUT,
  assertWrite,
  fill,
  mount,
  openAdd,
  openManual,
  openOAuth,
  openRemove,
  settle,
} from './helpers.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it.each([
  { action: 'oauth', method: 'POST', path: START },
  { action: 'manual', method: 'PUT', path: CREDENTIAL },
  { action: 'add', method: 'POST', path: PHONES },
  { action: 'remove', method: 'DELETE', path: PHONES },
] as const)(
  '[AC-F1-10ga-STEPUP#1] $action 的 10003 totp 不自动重发；再次动态码后使用新 token',
  async ({ action, method, path }) => {
    const server = createServer();
    // The test ends as soon as the re-verified write is observed; no external popup.
    vi.spyOn(window, 'open').mockReturnValue(null);
    await mount(server);
    const form =
      action === 'oauth'
        ? await openOAuth()
        : action === 'manual'
          ? await openManual()
          : action === 'add'
            ? await openAdd(server)
            : await openRemove(server);
    if (action === 'manual') await fill(within(form).getByLabelText(/^(?:新)?凭据$/), SECRET);
    if (action === 'add') await fill(within(form).getByLabelText(/^(?:告警)?手机号$/), PHONE);
    if (action === 'add' || action === 'remove') {
      const failures = () => screen.queryAllByText(/失败|出错|无法|错误|未完成|请重试/);
      const before = failures().length;
      await submitPhone(server, form, action === 'add' ? 'POST' : 'DELETE', sudoRequired);
      await waitFor(() => expect(failures().length).toBeGreaterThan(before), SHORT);
      await settle();
      noVerification(server);
      expect(server.requests(method, path)).toHaveLength(1);
      expect(server.requests('GET', POLL)).toEqual([]);
      return;
    }
    const step = await askSudo(server, form, method, path);
    expect(server.requests(method, path)).toHaveLength(1);
    expect(server.requests('GET', POLL)).toEqual([]);
    const replay = await step.confirm();
    expect(server.requests(method, path)).toHaveLength(2);
    assertWrite(replay);
  },
  FLOW_TIMEOUT,
);

// @vitest-environment jsdom
import { cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LIST, createServer, item, rows } from '../admin-kill-switches/fixtures.ts';
import {
  FLOW_TIMEOUT,
  control,
  loaded,
  mainElement,
  mount,
  row,
  settled,
} from '../admin-kill-switches/helpers.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it(
  '[AC-F1-08ct-SWITCH#1] 未接入的两项开关照实说明，仍可操作且进入页面只读原列表',
  async () => {
    const pdd = 'pdd.direct_convert.enabled';
    const jev = 'jev.enabled';
    const server = createServer([...rows(), item(pdd, { value: false, default: false })]);
    const { directFetch } = await mount(server);
    await loaded(pdd);
    await loaded(jev);
    await settled(server);

    expect(row(pdd).textContent).toContain('未接入');
    expect(row(pdd).textContent).toContain('打开无效');
    expect(row(jev).textContent).toContain('尚未接入');
    expect(row(jev).textContent).toContain('不起作用');
    for (const key of ['withdraw.enabled', 'payout.enabled']) {
      expect(row(key).textContent).not.toContain('未接入');
    }
    expect(mainElement().textContent).not.toMatch(/待接入|页面建设中/);
    for (const key of [pdd, jev]) {
      const entry = control(key);
      expect(entry.disabled, key).toBe(false);
      expect(entry.getAttribute('aria-disabled'), key).not.toBe('true');
      expect(entry.getAttribute('aria-checked'), key).toBe('false');
    }
    expect(server.log.map(({ method, path }) => ({ method, path }))).toEqual([
      { method: 'GET', path: LIST },
    ]);
    expect(directFetch).not.toHaveBeenCalled();
  },
  FLOW_TIMEOUT,
);

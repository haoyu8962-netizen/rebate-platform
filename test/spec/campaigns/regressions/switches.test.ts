// @vitest-environment jsdom
import { cleanup, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createServer, item } from '../../frontend/admin-kill-switches/fixtures.ts';
import {
  FLOW_TIMEOUT,
  loaded,
  mount,
  row,
  settled,
} from '../../frontend/admin-kill-switches/helpers.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it(
  '[AC-B1-38#358] 采集、会场和提醒的未设置行展示对应平台和用途，可操作且不自动写入',
  async () => {
    const expected = new Map([['campaign.remind.enabled', '营销活动开始提醒']]);
    for (const [platform, label] of [
      ['jd', '京东'],
      ['pdd', '拼多多'],
      ['taobao', '淘宝'],
    ] as const) {
      expected.set(`campaign.collect.enabled.${platform}`, `${label}营销活动采集`);
      expected.set(`campaign.open.enabled.${platform}`, `${label}活动会场入口`);
    }
    const server = createServer(
      Array.from(expected.keys(), (key) =>
        item(key, {
          value: null,
          default: false,
          version: 0,
          updated_at: null,
          updated_by: null,
        }),
      ),
    );
    await mount(server);
    await loaded('campaign.remind.enabled');
    for (const [key, label] of expected) {
      const line = row(key);
      expect(line.textContent, key).toContain(label);
      expect(line.textContent, key).toMatch(/没设置过.*默认/u);
      const action = within(line).getByRole('button');
      expect(action.hasAttribute('disabled'), key).toBe(false);
      expect(action.getAttribute('aria-disabled'), key).not.toBe('true');
    }
    await settled(server);
    expect(server.log.filter((request) => request.method !== 'GET')).toEqual([]);
  },
  FLOW_TIMEOUT,
);

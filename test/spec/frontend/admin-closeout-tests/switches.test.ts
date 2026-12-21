// @vitest-environment jsdom
import { cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { killSwitchesTexts as t } from '../../../../apps/admin/src/texts/kill-switches.ts';
import { createServer, item } from '../admin-kill-switches/fixtures.ts';
import {
  FLOW_TIMEOUT,
  button,
  click,
  confirm,
  loaded,
  mount,
  row,
  settled,
} from '../admin-kill-switches/helpers.ts';
import { nameOf } from '../admin-platform-icons/helpers.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function check(key: string, platform: string, value: boolean): Promise<void> {
  const server = createServer([item(key, { value, default: false })]);
  await mount(server);
  await loaded(key);
  await settled(server);
  const entry = row(key);
  const table = entry.closest('table');
  expect(table).not.toBeNull();
  const column = Array.from(table!.querySelectorAll('thead th')).findIndex(
    (header) => header.textContent === t.columns.current,
  );
  expect(column).toBeGreaterThanOrEqual(0);
  const current = entry.querySelectorAll('td')[column];
  expect(current?.textContent).toContain(value ? t.unconnected.on : t.unconnected.off);
  const dialog = await confirm(key);
  expect(nameOf(dialog)).toBe(t.unconnected.confirmTitle(t.patternNames.watch(platform)));
  await click(button(dialog, t.cancel));
  await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
}

it.each([
  ['watch.enabled.jd', '京东', true],
  ['watch.enabled.pdd', '拼多多', false],
  ['watch.enabled.taobao', '淘宝', true],
] as const)('[AC-F1-08cza-SWITCH#1] %s当前状态和确认标题均按未接入显示', check, FLOW_TIMEOUT);

it(
  '[AC-F1-08cza-SWITCH#2] 未登记的平台开关键也按前缀标未接入',
  async () => {
    await check('watch.enabled.vip', '唯品会', true);
  },
  FLOW_TIMEOUT,
);

// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import { LIST, createServer, item } from '../admin-kill-switches/fixtures.ts';
import {
  FLOW_TIMEOUT,
  button,
  click,
  dialog,
  loaded,
  mount,
  row,
  settled,
  verify,
} from '../admin-kill-switches/helpers.ts';

type SwitchRow = Schema<'AdminKillSwitch'>;
const defaultHint = '没设置过，按默认值';
const platformDefaults = [
  ['convert.enabled', false],
  ['convert.off_reason', 'not_launched'],
  ['search.enabled', null],
  ['shop.entry.enabled', false],
  ['detail.sales.enabled', false],
  ['detail.shop_scores.enabled', false],
  ['detail.coupon_end.enabled', false],
  ['credit.enabled', false],
  ['watch.enabled', false],
  ['campaign.collect.enabled', false],
  ['campaign.open.enabled', false],
] as const;

function unset(key: string, fallback: SwitchRow['default'], patch: Partial<SwitchRow> = {}) {
  return item(key, {
    ...patch,
    value: null,
    default: fallback,
    version: 0,
    updated_by: null,
    updated_at: null,
  });
}

function expandedFixtures(): SwitchRow[] {
  const platformRows = platformDefaults.flatMap(([prefix, fallback]) =>
    ['jd', 'pdd', 'taobao'].map((platform) =>
      unset(
        `${prefix}.${platform}`,
        fallback,
        prefix === 'convert.off_reason'
          ? { value_type: 'enum', options: ['not_launched', 'maintenance'] }
          : {},
      ),
    ),
  );
  const payout = { permissions: ['switch.all', 'switch.payout'] };
  const pay = { permissions: ['switch.all', 'switch.pay'] };
  return [
    ...platformRows,
    ...['alipay', 'bank_card', 'wechat'].map((channel) =>
      unset(`payout.channel_enabled.${channel}`, channel === 'alipay', payout),
    ),
    ...['alipay', 'bank_card', 'wechat'].map((channel) =>
      unset(`payout.channel_paused.${channel}`, false, payout),
    ),
    ...['alipay', 'wechat_pay'].map((channel) =>
      unset(`pay.channel_enabled.${channel}`, null, pay),
    ),
  ];
}

function column(key: string, title: string): HTMLElement {
  const entry = row(key);
  const table = entry.closest<HTMLElement>('table, [role="table"]');
  expect(table, key).not.toBeNull();
  const headings = within(table!).getAllByRole('columnheader');
  const index = headings.findIndex((heading) => heading.textContent?.trim() === title);
  expect(index, title).toBeGreaterThanOrEqual(0);
  const cell = entry.querySelectorAll<HTMLElement>('td, [role="cell"]')[index];
  expect(cell, `${key} ${title}`).toBeDefined();
  return cell!;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('[AC-F1-10kd-PAGE#1] 只有未写入的行在当前状态标注按默认值，最近修改仍显示系统初始化', async () => {
  const fixtures = [
    unset('convert.enabled.taobao', false),
    unset('convert.off_reason.pdd', 'not_launched', {
      value_type: 'enum',
      options: ['not_launched', 'maintenance'],
    }),
    item('convert.enabled.jd', { value: false, default: false, updated_by: 'fixture-admin' }),
    item('convert.enabled.pdd', { value: true, default: false, updated_by: 'fixture-admin' }),
  ];
  await mount(createServer(fixtures));
  await loaded('convert.enabled.taobao');

  for (const entry of fixtures) {
    const current = column(entry.key, '当前状态');
    if (entry.value === null) {
      const recent = column(entry.key, '最近修改');
      expect(recent.textContent, entry.key).toContain('系统初始化');
      expect(current.textContent, entry.key).toContain(defaultHint);
    } else {
      expect(current.textContent, entry.key).not.toContain(defaultHint);
    }
  }
});

it('[AC-F1-10kd-PAGE#2] 默认值也是 null 时，当前状态只标注没设置过', async () => {
  const search = 'search.enabled.pdd';
  const pay = 'pay.channel_enabled.wechat_pay';
  const permissions = ['switch.all', 'switch.pay'];
  await mount(createServer([unset(search, null), unset(pay, null, { permissions })]));
  await loaded(pay);

  for (const key of [search, pay]) {
    const current = column(key, '当前状态').textContent;
    expect(current, key).not.toMatch(/已开放|未开放|已暂停|未开启|按默认值/u);
    expect(current, key).toContain('没设置过');
  }
});

it(
  '[AC-F1-10kd-PAGE#3] 41 个展开的开关有中文名，未设置行可取消或使用版本 0 提交',
  async () => {
    const fixtures = expandedFixtures();
    const key = 'detail.sales.enabled.jd';
    const server = createServer(fixtures);
    await mount(server);
    await loaded(key);

    expect(fixtures).toHaveLength(41);
    for (const entry of fixtures) {
      const name = column(entry.key, '功能 / 开关键').textContent ?? '';
      expect(name, entry.key).toContain(entry.key);
      expect(name.replace(entry.key, ''), entry.key).toMatch(/\p{Script=Han}/u);
      const action = within(column(entry.key, '操作')).queryByRole(
        entry.value_type === 'enum' ? 'combobox' : 'button',
      );
      expect(action, entry.key).not.toBeNull();
      expect(action?.hasAttribute('disabled'), entry.key).toBe(false);
      expect(action?.getAttribute('aria-disabled'), entry.key).not.toBe('true');
    }

    const openConfirmation = async () => {
      const action = within(column(key, '操作')).getByRole('button');
      await click(action);
      await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(1));
      return screen.getByRole('dialog');
    };
    await click(button(await openConfirmation(), '取消'));
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
    await settled(server);
    expect(server.requests('PUT')).toEqual([]);

    await click(button(await openConfirmation(), /验证并|确认/));
    await verify(await dialog('二次验证 · 动态码'));
    await waitFor(() => expect(server.requests('PUT')).toHaveLength(1));
    const request = server.requests('PUT')[0]!;
    expect(request.path).toBe(`${LIST}/${key}`);
    expect(request.body).toMatchObject({ value: true, expected_version: 0 });
  },
  FLOW_TIMEOUT,
);

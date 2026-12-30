// @vitest-environment jsdom
// F1-10q 「发送记录」 tab: how it is reached, what it shows, and its no-permission, failed and empty
// states.
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { dictName } from '../../../../apps/admin/src/providers/dict/index.ts';
import { NO_FUND_GRANTS, READER_GRANTS } from '../admin-messages/fixtures.ts';
import {
  CHANNELS_TAB,
  FORBIDDEN,
  SMS_TAB,
  actions,
  openTab,
  squash,
} from '../admin-messages/helpers.ts';
import { ITEMS, NOW, USER, createServer, minuteOf } from './fixtures.ts';
import {
  EMPTY,
  FILTER,
  FLOW_TIMEOUT,
  LOAD_FAILED,
  NOTE,
  QUERY,
  RESET_FILTERS,
  TAB,
  cell,
  cellText,
  choose,
  columnTitles,
  conditionsOf,
  dataRows,
  expectLastSevenDays,
  listed,
  mount,
  openLogs,
  panel,
  panelText,
  press,
  readsDone,
  rowAt,
  selectedTabs,
  settled,
  unmount,
} from './helpers.ts';

const RETRY = /重试/;

it(
  '[AC-F1-10q#20] 「消息」页在「消息模板」「短信」之外有「发送记录」页签；打开后地址栏带 tab，用这个地址重新进页直接停在该页签并请求一次',
  async () => {
    const first = createServer();
    await mount(first);
    for (const name of [CHANNELS_TAB, SMS_TAB, TAB]) await openTab(name);
    await readsDone(first, 1);
    expect(selectedTabs()).toEqual([TAB]);
    const { pathname, search } = window.location;
    expect(new URLSearchParams(search).get('tab'), 'the tab is in the address').toBeTruthy();

    unmount();
    const second = createServer();
    await mount(second, `${pathname}${search}`);
    await readsDone(second, 1);
    expect(selectedTabs()).toEqual([TAB]);
    await listed(ITEMS);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10q#21] 列依次为创建时间、模板、渠道、状态、说明、用户、发出时间；时间按北京时间；没有用户的行显示「站长告警」；页签里固定有「不含验证码短信…」的说明',
  async () => {
    const server = createServer();
    await openLogs(server);
    await listed(ITEMS);
    expect(columnTitles()).toEqual([
      '创建时间',
      '模板',
      '渠道',
      '状态',
      '说明',
      '用户',
      '发出时间',
    ]);
    ITEMS.forEach((item, index) => {
      const row = rowAt(minuteOf(index + 1));
      const template = cellText(row, '模板');
      const name = dictName('notify_template_code', item.code);
      expect(
        template.includes(item.code) || (name !== undefined && template.includes(squash(name))),
        `${template} names ${item.code}`,
      ).toBe(true);
      if (item.user_id === null) expect(cellText(row, '用户')).toBe('站长告警');
      else {
        expect(cell(row, '用户').innerHTML).toContain(USER);
        expect(cellText(row, '用户')).not.toContain('站长告警');
      }
    });
    // 2026-12-29T03:21:30Z.
    expect(cellText(rowAt(minuteOf(1)), '发出时间')).toContain('12-2911:21');
    expect(cellText(rowAt(minuteOf(4)), '发出时间')).not.toMatch(/\d/);
    expect(panelText()).toContain(squash(NOTE));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10q#22] 渠道与状态文案：站内信 success「已写入」，推送和短信 success「已受理」，queued「待发送」，failed「发送失败」，suppressed「未发送」；unconfirmed 的行只显示「结果未确认」；push_disabled 的说明为「用户关闭了此类推送」，别的行没有',
  async () => {
    const server = createServer();
    await openLogs(server);
    await listed(ITEMS);
    const WORDS = ['已写入', '已受理', '待发送', '发送失败', '未发送', '结果未确认'];
    const expected = [
      ['站内信', '已写入'],
      ['推送', '已受理'],
      ['短信', '已受理'],
      ['推送', '待发送'],
      ['推送', '结果未确认'],
      ['短信', '发送失败'],
      ['短信', '结果未确认'],
      ['推送', '未发送'],
      ['推送', '发送失败'],
    ] as const;
    expect(expected).toHaveLength(ITEMS.length);
    expected.forEach(([channel, status], index) => {
      const row = rowAt(minuteOf(index + 1));
      const label = `row ${index + 1}`;
      expect(cellText(row, '渠道'), label).toBe(channel);
      const shown = cellText(row, '状态');
      expect(
        WORDS.filter((word) => shown.includes(word)),
        label,
      ).toEqual([status]);
      const disabled = ITEMS[index]!.suppress_reason === 'push_disabled';
      expect(cellText(row, '说明').includes('用户关闭了此类推送'), label).toBe(disabled);
    });
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10q#23] 没有 notify.channels（只有 content.article 等）：页签里显示无权限提示，不发发送记录的请求；只有 notify.channels 的账号照常请求并列出',
  async () => {
    const reader = createServer({ permissions: READER_GRANTS });
    await mount(reader);
    await openTab(TAB);
    await settled(reader);
    expect(panel().textContent).toMatch(FORBIDDEN);
    expect(reader.reads).toEqual([]);

    unmount();
    const holder = createServer({ permissions: NO_FUND_GRANTS });
    await openLogs(holder);
    await listed(ITEMS);
    expect(panel().textContent).not.toMatch(FORBIDDEN);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10q#24] 接口报错：显示出错与【重试】，不显示成空列表；重试再请求一次，成功后列出',
  async () => {
    const server = createServer();
    server.failNext();
    await openLogs(server);
    await waitFor(() => expect(panel().textContent).toMatch(LOAD_FAILED));
    expect(panel().textContent).not.toMatch(EMPTY);
    await press(server, RETRY);
    await readsDone(server, 2);
    await listed(ITEMS);
    expect(actions(panel(), RETRY)).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10q#25] 空结果显示空态：默认条件下没有【重置条件】；筛选过的空态带【重置条件】，点了回到默认条件重新请求',
  async () => {
    const server = createServer({ items: [] });
    await openLogs(server);
    await waitFor(() => expect(panel().textContent).toMatch(EMPTY));
    expect(dataRows()).toEqual([]);
    expect(actions(panel(), RESET_FILTERS)).toEqual([]);

    await choose(FILTER.channel, '短信');
    await press(server, QUERY);
    await readsDone(server, 2);
    expect(conditionsOf(server.reads[1]!.query)).toEqual({ channel: 'sms' });
    await waitFor(() => expect(actions(panel(), RESET_FILTERS)).toHaveLength(1));
    expect(panel().textContent).toMatch(EMPTY);

    await press(server, RESET_FILTERS);
    await readsDone(server, 3);
    expect(conditionsOf(server.reads[2]!.query)).toEqual({});
    expectLastSevenDays(server.reads[2]!.query, NOW);
    await waitFor(() => expect(actions(panel(), RESET_FILTERS)).toEqual([]));
  },
  FLOW_TIMEOUT,
);

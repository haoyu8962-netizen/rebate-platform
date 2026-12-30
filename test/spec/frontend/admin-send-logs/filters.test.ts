// @vitest-environment jsdom
// F1-10q 「发送记录」 tab: the default seven days (Beijing time), 【查询】 with every condition, the
// two checks that stop a request, 【重置】 after the page stayed open past midnight, and the limits
// of the time range to the second.
import { waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { actions, bodyText, squash } from '../admin-messages/helpers.ts';
import { NOW, USER, createServer } from './fixtures.ts';
import {
  FILTER,
  FLOW_TIMEOUT,
  QUERY,
  RANGE_ERROR,
  RESET,
  RESET_FILTERS,
  USER_ERROR,
  choose,
  chooseTemplate,
  conditionsOf,
  enter,
  expectLastSevenDays,
  expectRange,
  filterInput,
  nextPage,
  openLogs,
  panel,
  press,
  readsDone,
  shownRange,
  typeRange,
} from './helpers.ts';

it(
  '[AC-F1-10q#26] 进页即按默认条件请求一次：创建时间为最近 7 天（按北京时间，凌晨也不错到前一天），不带别的筛选；起止框里显示默认时间',
  async () => {
    const server = createServer();
    await openLogs(server);
    const [request] = server.reads;
    expect(request!.method).toBe('GET');
    expect(conditionsOf(request!.query)).toEqual({});
    expectLastSevenDays(request!.query, NOW);
    expect(request!.query['page'] ?? '1').toBe('1');
    expect(shownRange()).toEqual(['2026-12-24 00:00:00', '2026-12-30 23:59:59']);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10q#27] 用户 UID、模板、渠道、状态选好后点【查询】才请求，一次带上全部条件与时间范围，从第 1 页起',
  async () => {
    const server = createServer();
    await openLogs(server);
    await enter(filterInput(FILTER.user), USER);
    await chooseTemplate('WD_FAILED', '提现失败');
    await choose(FILTER.channel, '推送');
    await choose(FILTER.status, '未发送');
    expect(server.reads, 'nothing is sent before 【查询】').toHaveLength(1);
    await press(server, QUERY);
    await readsDone(server, 2);
    const { query } = server.reads[1]!;
    expect(conditionsOf(query)).toEqual({
      user_id: USER,
      code: 'WD_FAILED',
      channel: 'push',
      status: 'suppressed',
    });
    expectLastSevenDays(query, NOW);
    expect(query['page'] ?? '1').toBe('1');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10q#28] 翻页沿用已查询的条件：过了几分钟再点下一页，时间范围与渠道和第 1 页完全相同，只有页码变',
  async () => {
    const server = createServer({ total: 500 });
    await openLogs(server);
    await choose(FILTER.channel, '推送');
    await press(server, QUERY);
    await readsDone(server, 2);
    vi.setSystemTime(new Date(Date.parse(NOW) + 5 * 60_000));
    await nextPage(server);
    await readsDone(server, 3);
    expect(server.reads[2]!.query).toEqual({ ...server.reads[1]!.query, page: '2' });
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10q#29] 开始晚于结束：不发请求并提示「请选择起止时间：开始不晚于结束，跨度不超过 31 天」；改成同一天的起止后照常请求、提示消失',
  async () => {
    const server = createServer();
    await openLogs(server);
    expect(bodyText()).not.toContain(squash(RANGE_ERROR));
    await typeRange('2026-12-20 00:00:00', '2026-12-19 23:59:59');
    await press(server, QUERY);
    await waitFor(() => expect(bodyText()).toContain(squash(RANGE_ERROR)));
    expect(server.reads).toHaveLength(1);

    await typeRange('2026-12-20 00:00:00', '2026-12-20 23:59:59');
    await press(server, QUERY);
    await readsDone(server, 2);
    expectRange(server.reads[1]!.query, '2026-12-20 00:00:00', '2026-12-21 00:00:00');
    await waitFor(() => expect(bodyText()).not.toContain(squash(RANGE_ERROR)));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10q#30] 跨度超过 31 天：不发请求并给出同一句提示；正好 31 天照常请求',
  async () => {
    const server = createServer();
    await openLogs(server);
    await typeRange('2026-11-01 00:00:00', '2026-12-02 00:01:01');
    await press(server, QUERY);
    await waitFor(() => expect(bodyText()).toContain(squash(RANGE_ERROR)));
    expect(server.reads).toHaveLength(1);

    await typeRange('2026-11-01 00:00:00', '2026-12-01 23:59:59');
    await press(server, QUERY);
    await readsDone(server, 2);
    expectRange(server.reads[1]!.query, '2026-11-01 00:00:00', '2026-12-02 00:00:00');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10q#31] 用户 UID 不是完整 UUID（少一位）：不发请求并提示「请输入完整的用户 UID」；补全后照常请求、提示消失',
  async () => {
    const server = createServer();
    await openLogs(server);
    expect(bodyText()).not.toContain(squash(USER_ERROR));
    await enter(filterInput(FILTER.user), USER.slice(0, -1));
    await press(server, QUERY);
    await waitFor(() => expect(bodyText()).toContain(squash(USER_ERROR)));
    expect(server.reads).toHaveLength(1);

    await enter(filterInput(FILTER.user), USER);
    await press(server, QUERY);
    await readsDone(server, 2);
    expect(conditionsOf(server.reads[1]!.query)).toEqual({ user_id: USER });
    await waitFor(() => expect(bodyText()).not.toContain(squash(USER_ERROR)));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10q#32] 【重置】清掉筛选并回到点击当时的最近 7 天：北京时间 23:50 打开、过零点后 00:10 点重置，按新的一天重算；重置后的空态不带【重置条件】（不算筛选过）',
  async () => {
    const opened = '2026-12-29T15:50:00Z';
    const pressed = '2026-12-29T16:10:00Z';
    const server = createServer({ items: [] });
    await openLogs(server, opened);
    expectLastSevenDays(server.reads[0]!.query, opened);
    await choose(FILTER.channel, '推送');
    await press(server, QUERY);
    await readsDone(server, 2);
    await waitFor(() => expect(actions(panel(), RESET_FILTERS)).toHaveLength(1));

    vi.setSystemTime(new Date(pressed));
    await press(server, RESET);
    await readsDone(server, 3);
    const { query } = server.reads[2]!;
    expect(conditionsOf(query)).toEqual({});
    expectLastSevenDays(query, pressed);
    expect(shownRange()).toEqual(['2026-12-24 00:00:00', '2026-12-30 23:59:59']);
    await waitFor(() => expect(actions(panel(), RESET_FILTERS)).toEqual([]));
  },
  FLOW_TIMEOUT,
);

// The limits of the range, one second apart. The end typed is the last second included: `to` is
// one second after it, and the 31 days are counted on `from` / `to`.

it(
  '[AC-F1-10q#33] 起比止晚 1 秒：不发请求并提示起止时间不合格',
  async () => {
    const server = createServer();
    await openLogs(server);
    await typeRange('2026-12-20 10:00:01', '2026-12-20 10:00:00');
    await press(server, QUERY);
    await waitFor(() => expect(bodyText()).toContain(squash(RANGE_ERROR)));
    expect(server.reads).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10q#34] 起等于止：合格，查这 1 秒——请求一次，from 为所填的起，to 比 from 晚 1 秒，没有提示',
  async () => {
    const server = createServer();
    await openLogs(server);
    await typeRange('2026-12-20 10:00:00', '2026-12-20 10:00:00');
    await press(server, QUERY);
    await readsDone(server, 2);
    expectRange(server.reads[1]!.query, '2026-12-20 10:00:00', '2026-12-20 10:00:01');
    expect(bodyText()).not.toContain(squash(RANGE_ERROR));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10q#35] 跨度恰好 31 天：合格，请求一次，to 为所填的止加 1 秒，没有提示；从零点起、从 10:00 起（跨到第 32 个日期）都一样',
  async () => {
    const server = createServer();
    await openLogs(server);
    await typeRange('2026-12-01 00:00:00', '2026-12-31 23:59:59');
    await press(server, QUERY);
    await readsDone(server, 2);
    expectRange(server.reads[1]!.query, '2026-12-01 00:00:00', '2027-01-01 00:00:00');
    expect(bodyText()).not.toContain(squash(RANGE_ERROR));

    await typeRange('2026-12-01 10:00:00', '2027-01-01 09:59:59');
    await press(server, QUERY);
    await readsDone(server, 3);
    expectRange(server.reads[2]!.query, '2026-12-01 10:00:00', '2027-01-01 10:00:00');
    expect(bodyText()).not.toContain(squash(RANGE_ERROR));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10q#36] 跨度 31 天零 1 秒：不发请求并提示起止时间不合格',
  async () => {
    const server = createServer();
    await openLogs(server);
    await typeRange('2026-12-01 00:00:00', '2027-01-01 00:00:00');
    await press(server, QUERY);
    await waitFor(() => expect(bodyText()).toContain(squash(RANGE_ERROR)));
    expect(server.reads).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

// Times with seconds other than 00 are sent as typed, not cut to the minute or the day.

it(
  '[AC-F1-10q#37] 起止都是 10:00:37：请求一次，from 精确为 10:00:37、to 为 10:00:38，不截到整分钟，没有提示',
  async () => {
    const server = createServer();
    await openLogs(server);
    await typeRange('2026-12-20 10:00:37', '2026-12-20 10:00:37');
    await press(server, QUERY);
    await readsDone(server, 2);
    expectRange(server.reads[1]!.query, '2026-12-20 10:00:37', '2026-12-20 10:00:38');
    expect(bodyText()).not.toContain(squash(RANGE_ERROR));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10q#38] 起 10:00:37、止 18:30:59：请求一次，from 精确为 10:00:37、to 为 18:31:00，不截到整分钟或整天，没有提示',
  async () => {
    const server = createServer();
    await openLogs(server);
    await typeRange('2026-12-20 10:00:37', '2026-12-20 18:30:59');
    await press(server, QUERY);
    await readsDone(server, 2);
    expectRange(server.reads[1]!.query, '2026-12-20 10:00:37', '2026-12-20 18:31:00');
    expect(bodyText()).not.toContain(squash(RANGE_ERROR));
  },
  FLOW_TIMEOUT,
);

// @vitest-environment jsdom
// 收益看板第 4 批「按月对比」弹层（design/specs/app-earnings.md §2「按月对比（第 4 批）」、§3、§4）。
// 期望值按 BR-TEXT-10 由 ../h5-earnings/earnings-fixtures.ts 的分值手算，不调用实现的格式化函数。
// 页面三栏的金额缺失与分栏重试成功已由 earnings-b4.test.ts 覆盖，这里不重复。
import { act, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it } from 'vitest';
import {
  ALL,
  copy,
  defaultSummary,
  earningsServer,
  period,
  platformNames,
  reply,
  summary,
  taobaoSummary,
  type EarningsServer,
  type EarningsSummary,
} from '../h5-earnings/earnings-fixtures.ts';
import {
  columnValues,
  control,
  exactName,
  expectQuery,
  isSelected,
  money,
  mount,
  numbers,
  pullDown,
  ready,
  section,
  squash,
} from '../h5-earnings/earnings-helpers.ts';
import {
  buttons,
  DASH,
  edited,
  grid,
  gridText,
  listen,
  openCompare,
  retrying,
  serverError,
  source,
  spoken,
  state,
  usableRetry,
  whole,
  withoutAmounts,
  wording,
  type User,
} from './earnings-b4-helpers.ts';
import { screen, within } from '../h5-b4-kit/dom.ts';

const MONTHS = [copy.period.this_month, copy.period.last_month] as const;
const BOTH = ['this_month', 'last_month'] as const;

it('[AC-F1-12b-EARN#1] 四个期间下自购、分享栏头都有「按月对比」，读屏名各带栏别，邀请栏没有', async () => {
  mount(earningsServer().api);
  await ready();
  const user = userEvent.setup();
  for (const key of ['today', 'yesterday', 'last_month', 'this_month'] as const) {
    await user.click(control(copy.period[key]));
    await waitFor(() => expect(isSelected(control(copy.period[key]))).toBe(true));
    for (const column of ['self', 'share'] as const) {
      const entry = within(section(copy[column])).getByRole('button', {
        name: exactName(wording.entry[column]),
      });
      expect(squash(entry.textContent), '栏头显示的字').toBe(wording.compare);
    }
    expect(squash(section(copy.referral).textContent)).toContain(squash(copy.referralNote));
    expect(squash(section(copy.referral).textContent)).not.toContain(wording.compare);
  }
});

it('[AC-F1-12b-EARN#2] 某栏在所选期间整块出错时不显示这一栏的「按月对比」，切到有数的期间又出现', async () => {
  const data = withoutAmounts(summary, 'share', ['this_month']);
  mount(earningsServer({ summary: () => reply(data) }).api);
  await ready();
  expect(whole(document.body, state.failedTitle), '分享栏本月整块出错').toHaveLength(1);
  expect(buttons(document.body, wording.entry.self)).toHaveLength(1);
  expect(buttons(document.body, wording.entry.share)).toEqual([]);
  await userEvent.setup().click(control(copy.period.last_month));
  await waitFor(() => expect(whole(document.body, state.failedTitle)).toEqual([]));
  expect(buttons(document.body, wording.entry.share)).toHaveLength(1);
});

it('[AC-F1-12b-EARN#3] 自购的表只有本月、上月两列三行，照列接口的数（负数带负号），没有差额、合计与今日昨日', async () => {
  mount(earningsServer().api);
  await ready();
  const dialog = await openCompare(userEvent.setup(), 'self');
  expect(isSelected(source(dialog, 'self')), '先选中点的那一栏').toBe(true);
  expect(gridText(dialog)).toEqual({
    header: [ALL, ...MONTHS],
    rows: {
      [copy.paidCount]: ['5', '7'],
      [copy.estSelf]: ['¥8.12', '¥19.9'],
      [copy.credited]: ['-¥5.2', '¥3'],
    },
  });
  // 整个弹层只有这四个金额：没有差额、合计，也没有邀请栏的金额。
  expect(money(dialog)).toEqual(['¥8.12', '¥19.9', '-¥5.2', '¥3']);
  const text = squash(dialog.textContent);
  expect(text).not.toContain('%');
  expect(text).not.toContain(copy.period.today);
  expect(text).not.toContain(copy.period.yesterday);
  expect(text).not.toContain(copy.referral);
});

it('[AC-F1-12b-EARN#4] 从分享栏打开先选中分享推广收益，切到自购换成自购的数与指标名，不发请求', async () => {
  const http = earningsServer();
  mount(http.api);
  await ready();
  const user = userEvent.setup();
  const dialog = await openCompare(user, 'share');
  expect(within(dialog).queryAllByLabelText(wording.source), '来源的读屏名').toHaveLength(1);
  expect(isSelected(source(dialog, 'share'))).toBe(true);
  expect(isSelected(source(dialog, 'self'))).toBe(false);
  expect(gridText(dialog).rows).toEqual({
    [copy.paidCount]: ['6', '8'],
    [copy.estPromo]: ['¥10.01', '¥20'],
    [copy.credited]: ['¥0.61', '¥9.9'],
  });
  await user.click(source(dialog, 'self'));
  await waitFor(() => expect(isSelected(source(dialog, 'self'))).toBe(true));
  expect(gridText(dialog).rows).toEqual({
    [copy.paidCount]: ['5', '7'],
    [copy.estSelf]: ['¥8.12', '¥19.9'],
    [copy.credited]: ['-¥5.2', '¥3'],
  });
  await act(async () => {});
  expect(http.summaryRequests()).toHaveLength(1);
});

it('[AC-F1-12b-EARN#5] 选了淘宝时表里是淘宝的数、左上角写淘宝；查看上月、本月汇总关闭弹层并切期间，平台不变、不发请求', async () => {
  const http = earningsServer();
  mount(http.api);
  await ready();
  const user = userEvent.setup();
  await user.click(control(platformNames.taobao));
  await waitFor(() => expect(columnValues(copy.self).count).toEqual(['2']));
  await user.click(control(copy.period.today));
  const dialog = await openCompare(user, 'self');
  expect(gridText(dialog)).toEqual({
    header: [platformNames.taobao, ...MONTHS],
    rows: {
      [copy.paidCount]: ['2', '1'],
      [copy.estSelf]: ['¥2.22', '¥4.44'],
      [copy.credited]: ['¥3.33', '¥0'],
    },
  });
  await user.click(within(dialog).getByRole('button', { name: wording.viewMonth.last_month }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(isSelected(control(copy.period.last_month))).toBe(true);
  expect(columnValues(copy.self)).toEqual({ count: ['1'], est: ['¥4.44'], credited: ['¥0'] });

  const again = await openCompare(user, 'self');
  await user.click(within(again).getByRole('button', { name: wording.viewMonth.this_month }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(isSelected(control(copy.period.this_month))).toBe(true);
  expect(columnValues(copy.self)).toEqual({ count: ['2'], est: ['¥2.22'], credited: ['¥3.33'] });

  expect(isSelected(control(platformNames.taobao)), '平台不变').toBe(true);
  await act(async () => {});
  expect(http.summaryRequests(), '只有进页与切平台两次请求').toHaveLength(2);
});

it('[AC-F1-12b-EARN#6] 弹层里单个金额缺失写「—」并读 state.value_missing.a11y，付款笔数缺失也写「—」，0 与其他格照常', async () => {
  // 自购本月预估为 null、已结算为真实 0；上月没有 paid_count 字段。
  const data = edited(summary, (draft) => {
    draft.self!.this_month = { paid_count: 5, est_fen: null, credited_fen: 0 };
    delete draft.self!.last_month!.paid_count;
  });
  mount(earningsServer({ summary: () => reply(data) }).api);
  await ready();
  const dialog = await openCompare(userEvent.setup(), 'self');
  const { cells } = grid(dialog);
  const [estNow, estLast] = cells[copy.estSelf]!;
  expect(squash(estNow!.textContent)).toContain(DASH);
  expect(money(estNow!), '不补 0').toEqual([]);
  expect(squash(spoken(estNow!)), '读屏读缺失的词，不读符号').toBe(squash(state.missingA11y));
  expect(squash(estLast!.textContent)).toBe('¥19.9');
  const [countNow, countLast] = cells[copy.paidCount]!;
  expect(squash(countNow!.textContent)).toBe('5');
  expect(squash(countLast!.textContent)).toContain(DASH);
  expect(numbers(countLast!), '不补 0').toEqual([]);
  expect(cells[copy.credited]!.map((cell) => squash(cell.textContent))).toEqual(['¥0', '¥3']);
});

it('[AC-F1-12b-EARN#7] 所选来源两个月金额全缺：表格换成整块出错加【重试】，来源切换、查看汇总与核对说明仍在，另一来源照常有表', async () => {
  const data = withoutAmounts(summary, 'share', BOTH);
  mount(earningsServer({ summary: () => reply(data) }).api);
  await ready();
  const user = userEvent.setup();
  const dialog = await openCompare(user, 'self');
  expect(within(dialog).queryAllByRole('table')).toHaveLength(1);
  expect(buttons(dialog, state.retry)).toEqual([]);
  await user.click(source(dialog, 'share'));
  await waitFor(() => expect(whole(dialog, state.failedTitle)).toHaveLength(1));
  expect(whole(dialog, state.failedDesc)).toHaveLength(1);
  expect(buttons(dialog, state.retry)).toHaveLength(1);
  expect(within(dialog).queryAllByRole('table')).toEqual([]);
  expect(isSelected(source(dialog, 'share'))).toBe(true);
  for (const month of BOTH) expect(buttons(dialog, wording.viewMonth[month])).toHaveLength(1);
  expect(whole(dialog, wording.reconcile)).toHaveLength(1);
  await user.click(source(dialog, 'self'));
  await waitFor(() => expect(within(dialog).queryAllByRole('table')).toHaveLength(1));
  expect(gridText(dialog).rows[copy.estSelf]).toEqual(['¥8.12', '¥19.9']);
  expect(whole(dialog, state.failedTitle)).toEqual([]);
});

/** 淘宝、分享栏两个月金额全缺，弹层停在分享的整块出错；第 3 次起的请求由 `answer` 回。 */
async function failedShare(
  answer: (url: URL, count: number) => Response | Promise<Response>,
): Promise<{ user: User; http: EarningsServer; dialog: HTMLElement }> {
  const http = earningsServer({
    summary: (url, count) =>
      count === 1
        ? defaultSummary(url)
        : count === 2
          ? reply(withoutAmounts(taobaoSummary, 'share', BOTH))
          : answer(url, count),
  });
  mount(http.api);
  await ready();
  const user = userEvent.setup();
  await user.click(control(platformNames.taobao));
  await waitFor(() => expect(columnValues(copy.self).count).toEqual(['2']));
  const dialog = await openCompare(user, 'self');
  await user.click(source(dialog, 'share'));
  await usableRetry(dialog);
  expect(http.summaryRequests()).toHaveLength(2);
  return { user, http, dialog };
}

/** 重试取回的数：分享本月 1 笔 ¥5.55 / ¥0，上月 3 笔 ¥7.77 / ¥0.88。 */
const recovered: EarningsSummary = {
  ...taobaoSummary,
  share: { ...taobaoSummary.share, last_month: period(3, 777, 88) },
};
const recoveredRows = {
  [copy.paidCount]: ['1', '3'],
  [copy.estPromo]: ['¥5.55', '¥7.77'],
  [copy.credited]: ['¥0', '¥0.88'],
};

it('[AC-F1-12b-EARN#8] 弹层【重试】按当前平台重取一次、连点不重复；取回有金额换回表格，焦点从【重试】移到表格', async () => {
  const pending = Promise.withResolvers<Response>();
  const { user, http, dialog } = await failedShare(() => pending.promise);
  await user.dblClick(await usableRetry(dialog));
  await waitFor(() => expect(http.summaryRequests()).toHaveLength(3));
  expectQuery(http.summaryRequests()[2]!, 'taobao');
  await retrying(dialog);
  await act(async () => {
    pending.resolve(reply(recovered));
  });
  const table = await within(dialog).findByRole('table');
  expect(gridText(dialog).rows).toEqual(recoveredRows);
  await waitFor(() => expect(table.contains(document.activeElement), '焦点在表格').toBe(true));
  expect(http.summaryRequests()).toHaveLength(3);
});

it('[AC-F1-12b-EARN#9] 等待时焦点已离开【重试】，取回有金额后表格出现而焦点不动', async () => {
  const pending = Promise.withResolvers<Response>();
  const { user, http, dialog } = await failedShare(() => pending.promise);
  await user.click(await usableRetry(dialog));
  await waitFor(() => expect(http.summaryRequests()).toHaveLength(3));
  await retrying(dialog);
  await user.click(source(dialog, 'share'));
  expect(document.activeElement).toBe(source(dialog, 'share'));
  await act(async () => {
    pending.resolve(reply(recovered));
  });
  await within(dialog).findByRole('table');
  await act(async () => {});
  expect(document.activeElement).toBe(source(dialog, 'share'));
});

it('[AC-F1-12b-EARN#10] 重试取回后金额仍全缺：留在整块出错，可以再试，再试取到金额才换回表格', async () => {
  const pending = Promise.withResolvers<Response>();
  const { user, http, dialog } = await failedShare((_url, count) =>
    count === 3 ? pending.promise : reply(recovered),
  );
  await user.click(await usableRetry(dialog));
  await waitFor(() => expect(http.summaryRequests()).toHaveLength(3));
  await retrying(dialog);
  await act(async () => {
    pending.resolve(reply(withoutAmounts(taobaoSummary, 'share', BOTH)));
  });
  const retry = await usableRetry(dialog);
  expect(whole(dialog, state.failedTitle)).toHaveLength(1);
  expect(within(dialog).queryAllByRole('table')).toEqual([]);
  await user.click(retry);
  await within(dialog).findByRole('table');
  expect(gridText(dialog).rows).toEqual(recoveredRows);
  expect(http.summaryRequests()).toHaveLength(4);
});

/** 网关页：没有 {code, msg, data} 外壳，拿不到错误码（BR-TEXT-14 表 C「没有错误码时」）。 */
function gatewayPage(): Response {
  return new Response('<html>Bad Gateway</html>', {
    status: 502,
    headers: { 'Content-Type': 'text/html' },
  });
}

it('[AC-F1-12b-EARN#11] 重试失败且没有错误码：标题仍是 state.load_failed.title、说明是 state.load_failed.desc 各一次，可再试', async () => {
  const pending = Promise.withResolvers<Response>();
  const { user, http, dialog } = await failedShare((_url, count) =>
    count === 3 ? pending.promise : reply(recovered),
  );
  await user.click(await usableRetry(dialog));
  await waitFor(() => expect(http.summaryRequests()).toHaveLength(3));
  await retrying(dialog);
  await act(async () => {
    pending.resolve(gatewayPage());
  });
  const retry = await usableRetry(dialog);
  expect(whole(dialog, state.failedTitle), '标题固定').toHaveLength(1);
  expect(whole(dialog, state.failedDesc), '说明只出现一次').toHaveLength(1);
  expect(squash(dialog.textContent)).not.toContain(squash(copy.loadFailed));
  await user.click(retry);
  await within(dialog).findByRole('table');
  expect(http.summaryRequests()).toHaveLength(4);
});

it('[AC-F1-12b-EARN#12] 重试返回 10405：标题仍是 state.load_failed.title，说明换成 error.10405，不再叫用户重试', async () => {
  const { user, dialog } = await failedShare(() =>
    reply({ min_supported_version: '9.9.9' }, 10405, 403),
  );
  await user.click(await usableRetry(dialog));
  await waitFor(() => expect(whole(dialog, copy.outdated)).toHaveLength(1));
  expect(whole(dialog, state.failedTitle), '标题固定').toHaveLength(1);
  expect(squash(dialog.textContent)).not.toContain(squash(state.failedDesc));
});

it('[AC-F1-12b-EARN#24] 重试返回 50001：标题仍是 state.load_failed.title，说明取 error.50001 而不是 state.load_failed.desc', async () => {
  const { user, http, dialog } = await failedShare(() => reply(null, 50001, 500));
  await user.click(await usableRetry(dialog));
  await waitFor(() => expect(http.summaryRequests()).toHaveLength(3));
  await waitFor(() => expect(squash(dialog.textContent)).toContain(squash(serverError)));
  expect(whole(dialog, state.failedTitle), '标题固定').toHaveLength(1);
  expect(squash(dialog.textContent)).not.toContain(squash(state.failedDesc));
});

// 失败前后标题、说明可能一字不差（#11），所以看播报区有没有重新插入或改动，不只看里面写了什么。
it('[AC-F1-12b-EARN#25] 重试失败时在弹层里播报一次失败', async () => {
  const pending = Promise.withResolvers<Response>();
  const { user, http, dialog } = await failedShare(() => pending.promise);
  await user.click(await usableRetry(dialog));
  await waitFor(() => expect(http.summaryRequests()).toHaveLength(3));
  await retrying(dialog);
  const heard = listen(dialog);
  await act(async () => {
    pending.resolve(gatewayPage());
  });
  await usableRetry(dialog);
  expect(heard().join('\n'), '弹层的播报区在失败后有更新').toMatch(/失败|没有加载出来/);
});

it('[AC-F1-12b-EARN#26] 重试返回 30701（看板已关闭）：弹层收起，整页换成 error.30701，不再显示任何金额与【重试】', async () => {
  const { user, http, dialog } = await failedShare(() => reply(null, 30701, 404));
  expect(money(document.body), '关闭前页面上有金额').not.toEqual([]);
  await user.click(await usableRetry(dialog));
  await waitFor(() => expect(whole(document.body, copy.closed)).toHaveLength(1));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(money(document.body)).toEqual([]);
  expect(buttons(document.body, state.retry)).toEqual([]);
  expect(http.summaryRequests()).toHaveLength(3);
});

it('[AC-F1-12b-EARN#13] 弹层【重试】等待时按钮用 state.loading', async () => {
  const pending = Promise.withResolvers<Response>();
  const { user, http, dialog } = await failedShare(() => pending.promise);
  await user.click(await usableRetry(dialog));
  await waitFor(() => expect(http.summaryRequests()).toHaveLength(3));
  await retrying(dialog);
  expect(buttons(dialog, state.loading), `等待时按钮读「${state.loading}」`).toHaveLength(1);
  await act(async () => {
    pending.resolve(reply(recovered));
  });
  await within(dialog).findByRole('table');
});

it('[AC-F1-12b-EARN#14] 「按月对比」打开时下拉不刷新，关闭后同样的下拉才重取一次', async () => {
  const http = earningsServer();
  mount(http.api);
  await ready();
  const user = userEvent.setup();
  const dialog = await openCompare(user, 'self');
  pullDown(dialog);
  await act(async () => {});
  expect(whole(document.body, wording.refreshing), '没有开始刷新').toEqual([]);
  await user.click(within(dialog).getByRole('button', { name: wording.viewMonth.this_month }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(http.summaryRequests(), '弹层里的下拉没有请求').toHaveLength(1);
  pullDown(section(copy.self));
  await waitFor(() => expect(http.summaryRequests()).toHaveLength(2));
  await act(async () => {});
  expect(http.summaryRequests()).toHaveLength(2);
});

// @vitest-environment jsdom
// 消息中心的类别筛选（design/specs/app-messages.md 第 1、2 节「第 4 批」：归类、筛选、加载更多）。
// 「全部」下滑到底自动翻页、下拉刷新只取第一页已由 ../h5-messages 的 PAGING#1/#3 覆盖，不重复。
import { act, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it } from 'vitest';
import dictionary from '../../../../contracts/texts.default.json' with { type: 'json' };
import {
  list,
  message,
  messagesServer,
  orderId,
  paid,
  reply,
  risk,
  tracked,
} from '../h5-messages/messages-fixtures.ts';
import type { InboxMessage } from '../h5-messages/messages-fixtures.ts';
import {
  expectListQuery,
  mount,
  pullDown,
  reachBottom,
  settle,
} from '../h5-messages/messages-helpers.ts';
import {
  expectGroups,
  filterGroup,
  isDisabled,
  labels,
  MORE,
  pick,
  selected,
  shown,
} from './filter-kit.ts';
import { screen } from '../h5-b4-kit/dom.ts';

const toOrder: InboxMessage['route'] = { route: 'OrderDetail', params: { order_id: orderId } };
const toLedger: InboxMessage['route'] = { route: 'Ledger', params: {} };
const toNotice: InboxMessage['route'] = { route: 'Notice', params: { article_id: 'fx-notice' } };

it('[AC-F1-12b-MSG#1] 归类先看 APPEAL_RESULT（进订单详情归订单，其余归账号），再看落点 Notice 归公告，最后才看 code', async () => {
  const orderAppeal = message({ code: 'APPEAL_RESULT', body: '订单申诉结果', route: toOrder });
  const accountAppeal = message({ code: 'APPEAL_RESULT', body: '账户申诉结果', route: null });
  // 两条规则同时命中：APPEAL_RESULT 在前，落点是 Notice 也归账号。
  const noticeAppeal = message({ code: 'APPEAL_RESULT', body: '落点公告的申诉', route: toNotice });
  // 落点 Notice 先于 code：订单类、收益类编码也归公告。
  const noticeOrder = message({ code: 'ORDER_TRACKED', body: '落点公告的跟单', route: toNotice });
  const noticeCredit = message({ code: 'CREDITED', body: '落点公告的结算', route: toNotice });
  const http = messagesServer({
    list: () => reply(list([orderAppeal, accountAppeal, noticeAppeal, noticeOrder, noticeCredit])),
  });
  mount(http.api);
  await screen.findByText(orderAppeal.body);
  expect(labels()).toEqual(['全部', '订单', '公告', '账号']);
  await expectGroups(userEvent.setup(), {
    订单: [orderAppeal],
    公告: [noticeOrder, noticeCredit],
    账号: [accountAppeal, noticeAppeal],
  });
});

it('[AC-F1-12b-MSG#2] 其余消息只按 code 归类，不受标题、正文和落点影响；没列出的 code 归其他', async () => {
  // 每条的标题和正文都写着别的类别的字；邀请类跟单、失效落点是余额流水，仍归订单（BR-TEXT-09）。
  const misleading = (code: string, route: InboxMessage['route'] = null) =>
    message({
      code,
      title: '订单 收益 公告 账号',
      body: `${code} 的正文：订单、提现、公告、账号`,
      route,
    });
  const groups = {
    订单: [
      misleading('ORDER_TRACKED', toLedger),
      misleading('ORDER_INVALID', toLedger),
      misleading('CLAIM_RESULT'),
    ],
    收益: [
      misleading('CREDITED', toLedger),
      misleading('CLAWBACK', toOrder),
      misleading('SETTLE_ADJUSTED', toOrder),
      misleading('BALANCE_ADJUSTED'),
      misleading('BALANCE_CORRECTED'),
      misleading('WD_SUCCESS'),
      misleading('WD_FAILED'),
      misleading('WD_REJECTED'),
      misleading('WD_OVERDUE'),
    ],
    账号: [misleading('RISK_STATE_CHANGED'), misleading('DELETION_PROGRESS')],
    其他: [misleading('FIXTURE_FUTURE_TEMPLATE', toOrder)],
  };
  const http = messagesServer({ list: () => reply(list(Object.values(groups).flat())) });
  mount(http.api);
  await screen.findByText(groups.订单[0]!.body);
  await expectGroups(userEvent.setup(), groups);
});

it('[AC-F1-12b-MSG#3] 筛选默认「全部」，只列已加载消息里有的类别，顺序固定、单选，选类不另取数', async () => {
  // 服务端顺序故意与类别顺序相反；没有公告类消息。
  const other = message({ code: 'FIXTURE_FUTURE_TEMPLATE', body: '新模板的消息', route: null });
  const http = messagesServer({ list: () => reply(list([other, risk, paid, tracked])) });
  mount(http.api);
  await screen.findByText(other.body);
  expect(labels()).toEqual(['全部', '订单', '收益', '账号', '其他']);
  expect(selected()).toEqual(['全部']);
  const user = userEvent.setup();
  await pick(user, '收益');
  expect(selected()).toEqual(['收益']);
  await pick(user, '其他');
  expect(selected()).toEqual(['其他']);
  await pick(user, '全部');
  expect(selected()).toEqual(['全部']);
  expect(shown([other, risk, paid, tracked])).toHaveLength(4);
  await settle();
  expect(http.listRequests()).toHaveLength(1);
});

it('[AC-F1-12b-MSG#4] 已加载的消息只有一类时整排筛选不显示，翻页带来第二类后才出现', async () => {
  const second = message({ body: '同一类的另一条' });
  const http = messagesServer({
    list: (url) =>
      url.searchParams.has('cursor')
        ? reply(list([paid]))
        : reply(list([tracked, second], 'page-2')),
  });
  mount(http.api);
  await screen.findByText(second.body);
  expect(filterGroup()).toBeNull();
  reachBottom(screen.getByText(second.body));
  await screen.findByText(paid.body);
  expect(labels()).toEqual(['全部', '订单', '收益']);
});

it('[AC-F1-12b-MSG#5] 选了类别后滑到底不自动取下一页，点一次【加载更多消息】只取一页，这一页没有该类别也照常', async () => {
  const older = message({ body: '第二页的订单消息', created_at: '2026-10-01T08:00:00+08:00' });
  const http = messagesServer({
    list: (url) =>
      url.searchParams.has('cursor')
        ? reply(list([older], 'page-3'))
        : reply(list([tracked, paid], 'page-2')),
  });
  mount(http.api);
  await screen.findByText(paid.body);
  // 「全部」时没有这个按钮。
  expect(screen.queryByRole('button', { name: MORE })).toBeNull();
  const user = userEvent.setup();
  await pick(user, '收益');
  expect(screen.getByRole('button', { name: MORE })).toBeTruthy();
  reachBottom(screen.getByText(paid.body));
  await settle();
  expect(http.listRequests()).toHaveLength(1);

  await user.click(screen.getByRole('button', { name: MORE }));
  await waitFor(() => expect(http.listRequests()).toHaveLength(2));
  await settle();
  expectListQuery(http.listRequests()[1]!, 'page-2');
  expect(http.listRequests()).toHaveLength(2);
  expect(selected()).toEqual(['收益']);
  expect(shown([tracked, paid, older])).toEqual([paid.body]);
  expect(screen.getByRole('button', { name: MORE })).toBeTruthy();
  // 这一页确实加载了，只是被筛选挡住。
  await pick(user, '全部');
  expect(shown([tracked, paid, older])).toHaveLength(3);
});

it('[AC-F1-12b-MSG#6] 选着类别时刷新在途，【加载更多消息】不可点', async () => {
  const pending = Promise.withResolvers<Response>();
  const http = messagesServer({
    list: (_url, count) => (count === 1 ? reply(list([tracked, paid], 'page-2')) : pending.promise),
  });
  mount(http.api);
  await screen.findByText(paid.body);
  const user = userEvent.setup();
  await pick(user, '收益');
  expect(isDisabled(screen.getByRole('button', { name: MORE }))).toBe(false);
  pullDown(screen.getByText(paid.body));
  await waitFor(() => expect(http.listRequests()).toHaveLength(2));
  await waitFor(() => expect(isDisabled(screen.getByRole('button', { name: MORE }))).toBe(true));
  await user.click(screen.getByRole('button', { name: MORE }));
  await settle();
  expect(http.listRequests()).toHaveLength(2);
  await act(async () => {
    pending.resolve(reply(list([tracked, paid], 'page-2')));
  });
  await waitFor(() => expect(isDisabled(screen.getByRole('button', { name: MORE }))).toBe(false));
});

it('[AC-F1-12b-MSG#7] 刷新失败时已加载的消息和所选类别都不变，【加载更多消息】不可点', async () => {
  const http = messagesServer({
    list: (_url, count) =>
      count === 1 ? reply(list([tracked, paid], 'page-2')) : reply(null, 50001, 500),
  });
  mount(http.api);
  await screen.findByText(paid.body);
  const user = userEvent.setup();
  await pick(user, '收益');
  pullDown(screen.getByText(paid.body));
  await screen.findByRole('alert');
  expect(http.listRequests()).toHaveLength(2);
  expect(selected()).toEqual(['收益']);
  expect(shown([tracked, paid])).toEqual([paid.body]);
  expect(isDisabled(screen.getByRole('button', { name: MORE }))).toBe(true);
  await pick(user, '全部');
  expect(shown([tracked, paid])).toHaveLength(2);
});

const freshOrder = message({ body: '刷新后的订单消息' });
const freshCredit = message({ code: 'CREDITED', body: '刷新后的收益消息', route: toLedger });
const freshAccount = message({ code: 'RISK_STATE_CHANGED', body: '刷新后的账号消息', route: null });

it.each([
  {
    name: '第一页没有所选类别，回到「全部」',
    first: [freshOrder, freshAccount],
    now: '全部',
    visible: [freshOrder.body, freshAccount.body],
  },
  {
    name: '第一页还有所选类别，仍选着它',
    first: [freshOrder, freshCredit],
    now: '收益',
    visible: [freshCredit.body],
  },
])('[AC-F1-12b-MSG#8] 选着「收益」刷新成功：$name', async ({ first, now, visible }) => {
  const http = messagesServer({
    list: (_url, count) => reply(list(count === 1 ? [tracked, paid] : first)),
  });
  mount(http.api);
  await screen.findByText(paid.body);
  await pick(userEvent.setup(), '收益');
  pullDown(screen.getByText(paid.body));
  await screen.findByText(visible[0]!);
  await settle();
  expect(http.listRequests()).toHaveLength(2);
  expect(selected()).toEqual([now]);
  expect(shown([tracked, paid, ...first])).toEqual(visible);
});

it('[AC-F1-12b-MSG#9] 选了类别后离开本页再进来，回到「全部」', async () => {
  const http = messagesServer({ list: () => reply(list([tracked, paid])) });
  const view = mount(http.api);
  await screen.findByText(paid.body);
  await pick(userEvent.setup(), '收益');
  expect(selected()).toEqual(['收益']);
  view.unmount();
  mount(http.api);
  await screen.findByText(tracked.body);
  expect(selected()).toEqual(['全部']);
  expect(shown([tracked, paid])).toHaveLength(2);
});

it('[AC-F1-12b-MSG#17] 选着类别时取下一页失败：已显示的和所选类别不变，底部给加载失败和【重试】，点一次用原游标只再取一页', async () => {
  const older = message({
    code: 'CREDITED',
    body: '重试后取到的收益消息',
    created_at: '2026-10-01T08:00:00+08:00',
    route: toLedger,
  });
  const http = messagesServer({
    list: (url, count) => {
      if (!url.searchParams.has('cursor')) return reply(list([tracked, paid], 'page-2'));
      return count === 2 ? reply(null, 50001, 500) : reply(list([older]));
    },
  });
  mount(http.api);
  await screen.findByText(paid.body);
  const user = userEvent.setup();
  await pick(user, '收益');
  await user.click(screen.getByRole('button', { name: MORE }));
  expect((await screen.findByRole('alert')).textContent).toContain(
    dictionary.texts['state.load_failed.title'],
  );
  await settle();
  expect(http.listRequests()).toHaveLength(2);
  expect(selected()).toEqual(['收益']);
  expect(shown([tracked, paid])).toEqual([paid.body]);
  await user.click(screen.getByRole('button', { name: dictionary.texts['state.retry'] }));
  await screen.findByText(older.body);
  await settle();
  expect(http.listRequests()).toHaveLength(3);
  expectListQuery(http.listRequests()[2]!, 'page-2');
  expect(selected()).toEqual(['收益']);
  expect(shown([tracked, paid, older])).toEqual([paid.body, older.body]);
});

it('[AC-F1-12b-MSG#18] 刷新后只剩所选这一类时筛选仍在，点回「全部」后整排不显示', async () => {
  const http = messagesServer({
    list: (_url, count) => reply(list(count === 1 ? [tracked, paid] : [freshCredit])),
  });
  mount(http.api);
  await screen.findByText(paid.body);
  const user = userEvent.setup();
  await pick(user, '收益');
  pullDown(screen.getByText(paid.body));
  await screen.findByText(freshCredit.body);
  expect(labels()).toEqual(['全部', '收益']);
  expect(selected()).toEqual(['收益']);
  await pick(user, '全部');
  expect(filterGroup()).toBeNull();
  expect(shown([freshCredit])).toEqual([freshCredit.body]);
});

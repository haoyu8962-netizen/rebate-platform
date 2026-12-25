// @vitest-environment jsdom
// 消息中心页首一行：未读汇总与【全部已读】（design/specs/app-messages.md 第 1、2 节）。
// 「全部已读」在「全部」下发 {all:true}、失败与冷静期的处理已由 ../h5-messages 的 READALL 覆盖，不重复。
import { waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it } from 'vitest';
import {
  deletion,
  list,
  messagesServer,
  paid,
  reply,
  risk,
  texts,
  tracked,
} from '../h5-messages/messages-fixtures.ts';
import { announcesUnread, mount, rowFor, settle } from '../h5-messages/messages-helpers.ts';
import { pick, READ_ALL_SCOPED, shown } from './filter-kit.ts';
import { screen } from '../h5-b4-kit/dom.ts';

// tracked、risk 未读，paid、deletion 已读（../h5-messages 的夹具）。
it.each([
  { items: [tracked, paid, risk], next: null, sentence: '有 2 条未读' },
  { items: [paid, deletion], next: null, sentence: '消息均已读' },
  { items: [tracked, paid, risk], next: 'page-2', sentence: '已加载消息中有 2 条未读' },
  { items: [paid, deletion], next: 'page-2', sentence: '已加载的消息均已读' },
])(
  '[AC-F1-12b-MSG#10] 下一页游标为 $next 时未读汇总写「$sentence」，并在礼貌播报区内',
  async ({ items, next, sentence }) => {
    const http = messagesServer({ list: () => reply(list(items, next)) });
    mount(http.api);
    await screen.findByText(items[0]!.body);
    const summary = screen.getByText(sentence);
    expect(summary.closest('[aria-live="polite"], [role="status"]')).not.toBeNull();
    // 只数已加载的消息，不另调未读数接口。
    await settle();
    expect(new Set(http.requests.map((request) => new URL(request.url).pathname))).toEqual(
      new Set(['/v1/messages']),
    );
  },
);

it('[AC-F1-12b-MSG#11] 未读汇总数的是全部已加载的消息，不随所选类别变', async () => {
  // 唯一的未读在「订单」；「收益」里没有未读。
  const http = messagesServer({ list: () => reply(list([tracked, paid])) });
  mount(http.api);
  await screen.findByText(tracked.body);
  expect(screen.getByText('有 1 条未读')).toBeTruthy();
  const user = userEvent.setup();
  await pick(user, '收益');
  expect(shown([tracked, paid])).toEqual([paid.body]);
  expect(screen.getByText('有 1 条未读')).toBeTruthy();
  expect(screen.queryByText('消息均已读')).toBeNull();
});

it('[AC-F1-12b-MSG#12] 选了某一类时按钮写【全部已读（所有类别）】，只发 {all:true}，被筛选挡住的未读也变已读', async () => {
  const http = messagesServer({
    list: () => reply(list([tracked, paid, risk])),
    read: () => reply({ marked_count: 2, unread_count: 0 }),
  });
  mount(http.api);
  await screen.findByText(tracked.body);
  expect(screen.queryByRole('button', { name: READ_ALL_SCOPED })).toBeNull();
  const user = userEvent.setup();
  await pick(user, '收益');
  expect(shown([tracked, paid, risk])).toEqual([paid.body]);
  await user.click(screen.getByRole('button', { name: READ_ALL_SCOPED }));
  expect(await screen.findByText('消息均已读')).toBeTruthy();
  expect(http.reads).toStrictEqual([{ all: true }]);
  await pick(user, '全部');
  for (const item of [tracked, paid, risk]) expect(announcesUnread(rowFor(item.body))).toBe(false);
  expect(screen.getByRole('button', { name: texts.readAll })).toBeTruthy();
});

it('[AC-F1-12b-MSG#13] 没有未读时【全部已读】仍在，点了照样发一次请求', async () => {
  const http = messagesServer({
    list: () => reply(list([paid, deletion])),
    read: () => reply({ marked_count: 0, unread_count: 0 }),
  });
  mount(http.api);
  await screen.findByText(paid.body);
  expect(screen.getByText('消息均已读')).toBeTruthy();
  await userEvent.setup().click(screen.getByRole('button', { name: texts.readAll }));
  await waitFor(() => expect(http.reads).toHaveLength(1));
  await settle();
  expect(http.reads).toStrictEqual([{ all: true }]);
});

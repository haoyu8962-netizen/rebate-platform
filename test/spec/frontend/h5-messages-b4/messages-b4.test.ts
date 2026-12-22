// @vitest-environment jsdom
// F1-12c · 消息中心第 4 批：依据 design/specs/app-messages.md 与 08 BR-TEXT-11、BR-TEXT-23。
// 真实消息页 + 真实 app API；只有原生桥与 HTTP 是假的（复用 ../h5-messages 的夹具与挂载）。
// 已由 ../h5-messages 覆盖、这里不重复：游标翻页追加（PAGING#1）、下拉刷新（PAGING#3）、
// 「全部已读」发 {all:true}（READALL#1/#2）、上海日期与 UTC 边界（ROW#2/#3）、有 route 才可点（ROW#4/#5）。
import { waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { list, message, messagesServer, reply } from '../h5-messages/messages-fixtures.ts';
import type { InboxMessage } from '../h5-messages/messages-fixtures.ts';
import { compact, mount, reachBottom, rowFor, settle } from '../h5-messages/messages-helpers.ts';
import dictionary from '../../../../contracts/texts.default.json' with { type: 'json' };
import { screen } from '../h5-b4-kit/dom.ts';

/** 行里唯一的可点控件（行本身或行内的按钮 / 链接）；没有就返回 null。 */
function controlOf(row: HTMLElement): HTMLElement | null {
  const selector = 'a, button, [role="button"], [role="link"]';
  if (row.matches(selector)) return row;
  const inner = Array.from(row.querySelectorAll<HTMLElement>(selector));
  expect(inner.length, '一行最多一个可点控件').toBeLessThanOrEqual(1);
  return inner[0] ?? null;
}

it('[AC-F1-12c-MSG#19] 跨年：按北京时间判断今天 / 昨天 / 同年，设备时区不影响；翻页追加的旧消息同样按年份写全', async () => {
  // BR-TEXT-11：客户端一律按 Asia/Shanghai 换算、不随设备时区变化；今天 / 昨天带 HH:mm，同年 MM-DD，其他 YYYY-MM-DD。
  // 北京时间 2027-01-01 07:00，此刻 UTC 与设备（洛杉矶）都还在 2026-12-31。
  const originalTz = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  try {
    // 前提：设备时区确已切到洛杉矶，否则这条测不出「按设备时区算」的写错（不是被测页面的问题）。
    expect(
      Intl.DateTimeFormat().resolvedOptions().timeZone,
      '测试进程未能切换设备时区（process.env.TZ）',
    ).toBe('America/Los_Angeles');
    vi.setSystemTime(new Date('2027-01-01T07:00:00+08:00'));
    // 北京 2027-01-01 00:30（UTC 仍是 2026-12-31）→ 今天 00:30
    const newYear = message({ body: '新年零点半的消息', created_at: '2026-12-31T16:30:00Z' });
    // 北京 2026-12-31 23:30 → 昨天 23:30（跨年也是「昨天」，不写年月日）
    const eve = message({ body: '跨年夜的消息', created_at: '2026-12-31T23:30:00+08:00' });
    // 北京 2026-12-30 → 已不是今年：2026-12-30（不能写成同年的 12-30）
    const lastYear = message({ body: '去年年底的消息', created_at: '2026-12-30T10:00:00+08:00' });
    // 北京 2026-01-01 00:00（UTC 还是 2025 年）→ 同样是去年：2026-01-01
    const lastNewYear = message({ body: '去年元旦的消息', created_at: '2025-12-31T16:00:00Z' });
    const http = messagesServer({
      list: (url) =>
        url.searchParams.get('cursor') === 'older'
          ? reply(list([lastYear, lastNewYear]))
          : reply(list([newYear, eve], 'older')),
    });
    mount(http.api);
    await screen.findByText(newYear.body, { exact: false });
    expect(compact(rowFor(newYear.body))).toContain('今天00:30');
    expect(compact(rowFor(newYear.body))).not.toMatch(/2026|12-31|昨天/);
    expect(compact(rowFor(eve.body))).toContain('昨天23:30');
    expect(compact(rowFor(eve.body))).not.toMatch(/2026|12-31|今天/);

    reachBottom(screen.getByText(eve.body, { exact: false }));
    await screen.findByText(lastYear.body, { exact: false });
    // 翻页是追加：第一页仍在，第二页排在其后。
    expect(screen.getByText(newYear.body, { exact: false })).toBeTruthy();
    expect(
      rowFor(eve.body).compareDocumentPosition(rowFor(lastYear.body)) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    const december = compact(rowFor(lastYear.body));
    expect(december).toContain('2026-12-30');
    expect(december).not.toMatch(/今天|昨天|10:00/);
    const january = compact(rowFor(lastNewYear.body));
    expect(january).toContain('2026-01-01');
    expect(january).not.toMatch(/2025|今天|昨天|00:00/);
  } finally {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  }
});

it('[AC-F1-12c-MSG#20] 订单申诉结果（通过与维持）点开进 OrderDetail{order_id}，账户申诉结果没有落地、不可点', async () => {
  // BR-TEXT-23 细则（D10-1183）：订单申诉的 APPEAL_RESULT 点开进 OrderDetail{order_id}，order_revoked 与 upheld 都是；账户申诉没有落地。
  // app-messages.md §2：有 route 才可点，经 nav.open。标题取 inbox.title.APPEAL_RESULT（BR-TEXT-14 表 C）。
  const title = dictionary.texts['inbox.title.APPEAL_RESULT'];
  const revokedOrderId = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c01';
  const upheldOrderId = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c02';
  const orderRevoked: InboxMessage = message({
    code: 'APPEAL_RESULT',
    title,
    body: '你对一笔订单的申诉已通过，返利将在复核后恢复。',
    created_at: '2026-10-22T10:00:00+08:00',
    route: { route: 'OrderDetail', params: { order_id: revokedOrderId } },
  });
  const orderUpheld: InboxMessage = message({
    code: 'APPEAL_RESULT',
    title,
    body: '你的申诉已处理，维持原处理结果。如有疑问请联系客服。',
    created_at: '2026-10-22T09:00:00+08:00',
    route: { route: 'OrderDetail', params: { order_id: upheldOrderId } },
  });
  const accountRevoked: InboxMessage = message({
    code: 'APPEAL_RESULT',
    title,
    body: '你的申诉已通过，相关限制已解除。',
    created_at: '2026-10-22T08:00:00+08:00',
    route: null,
  });
  const http = messagesServer({
    list: () => reply(list([orderRevoked, orderUpheld, accountRevoked])),
  });
  mount(http.api);
  await screen.findByText(orderRevoked.body, { exact: false });
  await settle();
  for (const item of [orderRevoked, orderUpheld, accountRevoked]) {
    expect(rowFor(item.body).textContent).toContain(title);
  }
  // 账户申诉：没有 route，不是按钮或链接。
  expect(controlOf(rowFor(accountRevoked.body))).toBeNull();

  const user = userEvent.setup();
  const revokedControl = controlOf(rowFor(orderRevoked.body));
  expect(revokedControl).not.toBeNull();
  expect(controlOf(rowFor(orderUpheld.body))).not.toBeNull();
  await user.click(revokedControl!);
  await waitFor(() => expect(http.navigation()).toHaveLength(1));
  // 第一条标已读后行会重绘，点第二条前重新取控件，免得点到已脱离文档的旧节点。
  const upheldControl = controlOf(rowFor(orderUpheld.body));
  expect(upheldControl).not.toBeNull();
  await user.click(upheldControl!);
  await waitFor(() => expect(http.navigation()).toHaveLength(2));
  expect(http.navigation().map((request) => request.params)).toEqual([
    { route: 'OrderDetail', params: { order_id: revokedOrderId } },
    { route: 'OrderDetail', params: { order_id: upheldOrderId } },
  ]);
  // 点账户申诉那一行不跳转。
  await user.click(screen.getByText(accountRevoked.body, { exact: false }));
  await settle();
  expect(http.navigation()).toHaveLength(2);
});

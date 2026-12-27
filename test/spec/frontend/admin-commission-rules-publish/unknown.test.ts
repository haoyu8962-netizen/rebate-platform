// @vitest-environment jsdom
import { act, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  MENU,
  NOW,
  detailPath,
  error,
  missingVersion,
  revoked,
  type Server,
} from '../admin-commission-rules/fixtures.ts';
import {
  action,
  actions,
  click,
  compact,
  copy,
  dialog,
  dialogs,
  disabled,
} from '../admin-commission-rules/helpers.ts';
import { D1 } from '../admin-commission-rules-editor/server.ts';
import { expires, publish, readDetail, trials } from './fixtures.ts';
import {
  advance,
  confirm,
  escape,
  expectPublished,
  opened,
  startTimers,
  submit,
  title,
} from './flow.ts';

const unknown = '结果未知：没有收到服务器的回应';
const query = '查询发布结果';
const list = '回版本列表核对';
const path = detailPath(D1);
const offline = () => Promise.reject(new Error('连接中断'));
const timeout = () => Promise.reject(new DOMException('请求超时', 'TimeoutError'));
const unavailable = () => new Response('Bad Gateway', { status: 502 });
const unreadable = () => new Response('{"code":', { status: 200 });
const internal = () => error(500, 50001);

function onceOnly(server: Server) {
  expectPublished(server, 'T1');
  expect(server.writes().map((item) => item.path)).toEqual([trials, publish]);
}

function expectLock() {
  const modal = dialog(unknown);
  expect(copy(modal)).not.toMatch(/失败|发布没有成功/);
  expect(actions(modal, confirm)).toHaveLength(0);
  const scope = within(modal);
  const controls = [...scope.queryAllByRole('button'), ...scope.queryAllByRole('link')];
  const names = controls
    .filter((node) => !disabled(node))
    .map((node) => compact(node.getAttribute('aria-label') ?? node.textContent));
  expect(names.sort()).toEqual([query, list].sort());
  return modal;
}

async function loseReply(reply: Parameters<typeof submit>[1] = offline) {
  const state = await opened();
  const reads = state.server.reads(path).length;
  await submit(state.server, reply);
  expect(state.server.reads(path)).toHaveLength(reads);
  expect(copy(document.body)).not.toContain('发布失败');
  onceOnly(state.server);
  return { ...state, modal: expectLock() };
}

async function check(server: Server, response: Response) {
  const offset = server.requests.length;
  const gate = Promise.withResolvers<Response>();
  server.once('GET', path, () => gate.promise);
  try {
    await click(action(dialog(unknown), query));
    const reads = server.requests.slice(offset);
    const calls = reads.map((item) => [item.method, item.path, item.body]);
    expect(calls).toEqual([['GET', path, null]]);
    expect(dialogs().flatMap((node) => actions(node, confirm))).toHaveLength(0);
    onceOnly(server);
  } finally {
    await act(async () => gate.resolve(response));
  }
  expect(server.requests.slice(offset).filter((item) => item.path === path)).toHaveLength(1);
  onceOnly(server);
}

function markers() {
  return Object.values(sessionStorage)
    .filter((value: string) => value.includes(MENU))
    .map((value: string) => JSON.parse(value) as unknown);
}

const lostReplies = [
  ['断网', offline],
  ['超时', timeout],
  ['网关 502', unavailable],
  ['服务端 50001', internal],
  ['响应读不出', unreadable],
] as const;

it.each(lostReplies)('[AC-F1-08cl-034#1] %s 时锁定且不报失败', async (_, reply) => {
  const { modal, server } = await loseReply(reply);
  expect(copy(modal)).toContain('提交时间');
  expect(copy(modal)).toContain('剩余10:00');
  for (const close of actions(modal, /^(关闭|取消|close)$/i)) await click(close);
  await escape(modal);
  expect(expectLock()).toBe(modal);
  onceOnly(server);
});

it('[AC-F1-08cl-034#2] 经过重试间隔和试算有效期仍不重发，回列表核对也不重发', async () => {
  const { server, clock } = await opened();
  startTimers();
  await submit(server, unavailable);
  expectLock();
  await advance(clock, '2026-03-24T00:00:30+08:00');
  onceOnly(server);
  await advance(clock, '2026-03-24T00:11:00+08:00');
  await click(action(expectLock(), list));
  expect(location.pathname).toBe('/' + MENU);
  expect(server.listReads().length).toBeGreaterThan(0);
  onceOnly(server);
});

it('[AC-F1-08cl-034#3] 核对已发布按成功回列表，按读取结果显示生效时间', async () => {
  const { server, draft, published } = await loseReply();
  server.put(published);
  await check(server, readDetail({ ...draft, ...published }));
  expect(location.pathname).toBe('/' + MENU);
  expect(copy()).toContain('已发布v4');
  expect(copy()).toContain('2026-12-2000:00:00');
  expect(copy()).toContain('生效前可以撤销');
  await waitFor(() => expect(dialogs()).toHaveLength(0));
  expect(markers()).toEqual([]);
});

it('[AC-F1-08cl-034#3] 核对仍是草稿且试算有效才解锁，未再次确认不发布', async () => {
  const { server, draft } = await loseReply();
  await check(server, readDetail(draft));
  expect(disabled(action(dialog(title), confirm))).toBe(false);
  expect(copy(document.body)).not.toContain(unknown);
  onceOnly(server);
});

it('[AC-F1-08cl-034#3] 核对仍是草稿但试算过期，要求重新生成且禁止确认', async () => {
  const { server, draft, clock } = await loseReply(timeout);
  clock.now = expires;
  await check(server, readDetail(draft));
  const visible = dialogs();
  const content = visible.length ? visible.map(copy).join('') : copy();
  expect(content).toMatch(/试算报告已过期|重新生成试算报告|请重新试算/);
  expect(content).not.toContain(unknown);
  const buttons = visible.flatMap((node) => actions(node, confirm));
  expect(buttons.filter((node) => !disabled(node))).toHaveLength(0);
  onceOnly(server);
});

it('[AC-F1-08cl-034#3] 核对发现已发布后又被撤销，回列表告知结果', async () => {
  const { server, draft, published } = await loseReply();
  const item = revoked(published);
  server.put(item);
  await check(server, readDetail({ ...draft, ...item }));
  expect(location.pathname).toBe('/' + MENU);
  expect(copy(document.body)).toContain('v4已经发布，之后又被撤销了');
  await waitFor(() => expect(dialogs()).toHaveLength(0));
  expect(markers()).toEqual([]);
});

it('[AC-F1-08cl-034#3] 核对得到 20001，提示版本不存在并回列表', async () => {
  const { server } = await loseReply();
  server.remove(D1);
  await check(server, missingVersion());
  expect(location.pathname).toBe('/' + MENU);
  expect(copy(document.body)).toContain('v4不存在，可能已被删除');
  await waitFor(() => expect(dialogs()).toHaveLength(0));
  expect(markers()).toEqual([]);
});

it('[AC-F1-08cl-034#3] 核对失败仍锁定，保留两种核对入口，可再次查询', async () => {
  const { server, draft } = await loseReply();
  await check(server, internal());
  expect(copy(expectLock())).toContain('查询没有成功，请稍后再查');
  await check(server, readDetail(draft));
  expect(disabled(action(dialog(title), confirm))).toBe(false);
});

it('[AC-F1-08cl-034#4] 会话只记页面、未知标志和时刻，核对失败不清除，确定后清除', async () => {
  const { server, draft } = await loseReply();
  const expected = [{ page: MENU, unknown: true, at: new Date(NOW).toISOString() }];
  expect(markers()).toEqual(expected);
  await check(server, internal());
  expect(markers()).toEqual(expected);
  await check(server, readDetail(draft));
  expect(markers()).toEqual([]);
});

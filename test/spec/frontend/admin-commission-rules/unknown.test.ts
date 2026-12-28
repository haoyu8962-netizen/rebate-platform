// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  NOW,
  PUBLISHER,
  createServer,
  detailPath,
  detailReply,
  error,
  missingVersion,
  revokePath,
  revoked,
  v3,
  v4,
  version,
} from './fixtures.ts';
import {
  FLOW_TIMEOUT,
  UNKNOWN,
  action,
  actions,
  click,
  copy,
  dialog,
  dialogs,
  disabled,
  expectWrite,
  listed,
  mount,
  versionRows,
} from './helpers.ts';

const revoke = {
  item: v3,
  entry: '撤销',
  title: '撤销待生效版本 v3',
  confirm: '确认撤销',
  success: '已撤销v3',
  method: 'POST',
  path: revokePath(v3),
  completed: () => detailReply(revoked(v3)),
} as const;

const remove = {
  item: v4,
  entry: '删除草稿',
  title: '删除草稿 v4',
  confirm: '删除',
  success: '已删除草稿v4',
  method: 'DELETE',
  path: detailPath(v4),
  completed: missingVersion,
} as const;

const noNetwork = () => Promise.reject(new Error('模拟写请求连接中断'));
const unreadable = () => new Response('{"code":', { status: 200 });
const serverError = () => error(500, 50001);

it.each([
  ['[AC-F1-08cj-036#4]', '已完成（列表仍显示旧状态）', revoke, 'success', noNetwork],
  ['[AC-F1-08cj-036#4]', '仍已发布（版本已离开当前页）', revoke, 'unchanged', noNetwork],
  ['[AC-F1-08cj-036#4]', '核对详情失败', revoke, 'unavailable', noNetwork],
  ['[AC-F1-08cj-036#4]', '核对发现版本不存在', revoke, 'missing', noNetwork],
  ['[AC-F1-08cj-036#4]', '5xx 响应，核对发现已撤销', revoke, 'success', serverError],
  ['[AC-F1-08cj-036#4]', '无法解析响应，核对发现已撤销', revoke, 'success', unreadable],
  ['[AC-F1-08cj-037#5]', '已消失（列表仍显示旧状态）', remove, 'success', noNetwork],
  ['[AC-F1-08cj-037#5]', '仍是草稿（版本已离开当前页）', remove, 'unchanged', noNetwork],
  ['[AC-F1-08cj-037#5]', '核对详情失败', remove, 'unavailable', noNetwork],
  ['[AC-F1-08cj-037#5]', '核对发现草稿已发布', remove, 'published', noNetwork],
  ['[AC-F1-08cj-037#5]', '5xx 响应，核对发现已删除', remove, 'success', serverError],
  ['[AC-F1-08cj-037#5]', '无法解析响应，核对发现已删除', remove, 'success', unreadable],
] as const)(
  '%s 写入结果未知，按详情核对：%s',
  async (_id, _case, flow, outcome, writeReply) => {
    const server = createServer();
    server.once(flow.method, flow.path, writeReply);
    await mount(server);
    await click(action(await listed(flow.item), flow.entry));
    const modal = await waitFor(() => dialog(flow.title));
    await click(action(modal, flow.confirm));
    const locked = await waitFor(() => dialog(UNKNOWN));
    expect(actions(locked, flow.confirm)).toEqual([]);
    const exits = actions(locked, /^(取消|关闭|close)$/i);
    expect(exits.filter((button) => !disabled(button))).toEqual([]);
    expectWrite(server, flow.method, flow.path);

    // 挤出当前页但保留详情。核对成功的用例则让列表继续返回旧状态。
    if (outcome === 'unchanged') {
      for (let index = 0; index < 20; index += 1) {
        server.put(
          version(50 + index, {
            status: 'draft',
            created_at: new Date(Date.parse(NOW) + index * 1000).toISOString(),
            publisher_id: null,
            published_at: null,
          }),
        );
      }
    }

    const reads = server.listReads().length;
    const detailReads = server.reads(detailPath(flow.item)).length;
    const answer = Promise.withResolvers<Response>();
    server.once('GET', detailPath(flow.item), () => answer.promise);
    try {
      await click(action(locked, UNKNOWN));
      await waitFor(() => {
        expect(server.listReads().length).toBeGreaterThan(reads);
        expect(server.reads(detailPath(flow.item)).length).toBeGreaterThan(detailReads);
      });
      expect(dialogs().flatMap((node) => actions(node, flow.confirm))).toEqual([]);
      expect(copy(document.body)).not.toContain(flow.success);
      expectWrite(server, flow.method, flow.path);
    } finally {
      const replies = {
        success: flow.completed,
        unavailable: serverError,
        missing: missingVersion,
        published: () =>
          detailReply({ ...v4, status: 'published', publisher_id: PUBLISHER, published_at: NOW }),
      };
      const reply = outcome === 'unchanged' ? detailReply(flow.item) : replies[outcome]();
      await act(async () => answer.resolve(reply));
    }

    if (outcome === 'success') {
      await waitFor(() => expect(copy(document.body)).toContain(flow.success));
      expect(dialogs().flatMap((node) => actions(node, flow.confirm))).toEqual([]);
    } else if (outcome === 'unchanged') {
      await waitFor(() => {
        const unlocked = dialog(flow.title);
        expect(disabled(action(unlocked, flow.confirm))).toBe(false);
        expect(versionRows(flow.item)).toEqual([]);
      });
      expect(copy(document.body)).not.toContain(flow.success);
    } else if (outcome === 'missing' || outcome === 'published') {
      const message =
        outcome === 'missing' ? '这个版本不存在' : '已经不是草稿了（可能刚被发布），不能删除';
      await waitFor(() => {
        expect(copy(document.body)).toContain(message);
        const buttons = dialogs().flatMap((node) => actions(node, flow.confirm));
        expect(buttons.filter((button) => !disabled(button))).toEqual([]);
      });
      expect(copy(document.body)).not.toContain(flow.success);
    } else {
      const unresolved = await waitFor(() => dialog(UNKNOWN));
      expect(actions(unresolved, flow.confirm)).toEqual([]);
      expect(copy(document.body)).not.toContain(flow.success);
      const close = actions(unresolved, /^(关闭|close)$/i).find((button) => !disabled(button));
      expect(close, '核对详情失败后可以关闭').toBeDefined();
      await click(close!);
      await waitFor(() => expect(dialogs()).toHaveLength(0));
    }
    expectWrite(server, flow.method, flow.path);
  },
  FLOW_TIMEOUT,
);

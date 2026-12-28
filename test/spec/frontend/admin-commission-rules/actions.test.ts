// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  LIST,
  PUBLISHER,
  VERSIONS,
  conflict,
  createServer,
  detailPath,
  detailRoute,
  missingVersion,
  revokePath,
  v1,
  v2,
  v3,
  v4,
  v5,
  version,
} from './fixtures.ts';
import {
  FLOW_TIMEOUT,
  action,
  actions,
  click,
  copy,
  current,
  dialog,
  dialogs,
  disabled,
  expectNoStepUp,
  expectWrite,
  listed,
  main,
  matrix,
  mount,
  pending,
  row,
  versionRows,
} from './helpers.ts';

it(
  '[AC-F1-08cj-036#1] [AC-F1-08cj-036#2] [AC-F1-08cj-038#1] 撤销告知受影响草稿，提交无请求体和验证头并刷新',
  async () => {
    const v7 = version(7, {
      status: 'draft',
      effective_from: v4.effective_from,
      base_version_id: v2.rule_version_id,
      created_at: v4.created_at,
      publisher_id: null,
      published_at: null,
    });
    const server = createServer([...VERSIONS, v7]);
    await mount(server);
    await listed(v7);
    await waitFor(() => pending());
    await click(action(await listed(v3), '撤销'));
    const modal = await waitFor(() => dialog('撤销待生效版本 v3'));
    expect(copy(modal)).toContain('不会再生效');
    expect(copy(modal)).toContain('会影响草稿v4');
    expect(copy(modal)).not.toContain('v7');
    expect(modal.querySelector('input, textarea, [contenteditable="true"]')).toBeNull();
    expectNoStepUp();
    expect(server.writes()).toEqual([]);
    const reads = server.listReads().length;
    await click(action(modal, '确认撤销'));
    await waitFor(() => {
      expect(copy(document.body)).toContain('已撤销v3');
      expect(copy(row(v3))).toContain('已撤销');
      expect(copy()).not.toContain('待生效版本v3');
    });
    expect(server.listReads().length).toBeGreaterThan(reads);
    expect(actions(row(v3), '撤销')).toEqual([]);
    expectWrite(server, 'POST', revokePath(v3));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-036#3] 撤销发现版本已经生效时只能关闭，关闭刷新版本列表',
  async () => {
    const server = createServer();
    server.once('POST', revokePath(v3), () => {
      server.put({ ...v2, in_effect: false });
      server.put({ ...v3, in_effect: true });
      return conflict('already_effective');
    });
    await mount(server);
    await waitFor(() => {
      current(2);
      pending(3);
    });
    await click(action(await listed(v3), '撤销'));
    const modal = await waitFor(() => dialog('撤销待生效版本 v3'));
    await click(action(modal, '确认撤销'));
    const refusal = await waitFor(() =>
      dialog('已经到生效时间，不能撤销；要改回去，请再发一版新的'),
    );
    expect(actions(refusal, /^(确认撤销|刷新列表核对|取消)$/)).toEqual([]);
    const reads = server.listReads().length;
    await click(action(refusal, '关闭'));
    await waitFor(() => {
      expect(dialogs()).toHaveLength(0);
      expect(server.listReads().length).toBeGreaterThan(reads);
      expect(copy(row(v3))).toContain('生效中');
      expect(current(3)).toBeDefined();
      expect(copy()).not.toContain('当前生效版本v2');
      expect(copy()).not.toContain('待生效版本v3');
    });
    expectWrite(server, 'POST', revokePath(v3));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-036#5] 从版本详情撤销成功后留在只读详情并显示已撤销',
  async () => {
    const server = createServer();
    await mount(server, { route: detailRoute(v3) });
    await waitFor(() => matrix(main()));
    await click(action(main(), '撤销'));
    const modal = await waitFor(() => dialog('撤销待生效版本 v3'));
    await click(action(modal, '确认撤销'));
    await waitFor(() => {
      expect(copy()).toContain('已撤销');
      expect(copy()).toContain('撤销时间');
      matrix(main());
    });
    expect(actions(main(), '撤销')).toEqual([]);
    expect(versionRows(v3)).toEqual([]);
    expectWrite(server, 'POST', revokePath(v3));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-037#1] [AC-F1-08cj-038#1] 只有草稿可以删除，提交无请求体和验证头并刷新',
  async () => {
    const server = createServer();
    await mount(server);
    await listed(v4);
    for (const item of [v1, v2, v3, v5]) {
      expect(action(row(item), '查看')).toBeDefined();
      expect(actions(row(item), '删除草稿')).toEqual([]);
    }
    await click(action(row(v4), '删除草稿'));
    const modal = await waitFor(() => dialog('删除草稿 v4'));
    expectNoStepUp();
    expect(server.writes()).toEqual([]);
    const reads = server.listReads().length;
    await click(action(modal, '删除'));
    await waitFor(() => {
      expect(copy(document.body)).toContain('已删除草稿v4');
      expect(versionRows(v4)).toEqual([]);
    });
    expect(server.listReads().length).toBeGreaterThan(reads);
    expectWrite(server, 'DELETE', detailPath(v4));
  },
  FLOW_TIMEOUT,
);

it.each([
  ['[AC-F1-08cj-037#2]', '已经不是草稿了（可能刚被发布），不能删除', true],
  ['[AC-F1-08cj-037#3]', '这条草稿已经不在了', false],
] as const)(
  '%s 删除收到确定拒绝时提示「%s」并刷新',
  async (_id, message, published) => {
    const server = createServer(VERSIONS);
    server.once('DELETE', detailPath(v4), () => {
      if (published) {
        server.put({
          ...v4,
          status: 'published',
          publisher_id: PUBLISHER,
          published_at: v3.published_at,
        });
        return conflict();
      }
      server.remove(v4);
      return missingVersion();
    });
    await mount(server);
    await click(action(await listed(v4), '删除草稿'));
    const modal = await waitFor(() => dialog('删除草稿 v4'));
    const initialReads = server.reads(LIST).length;
    await click(action(modal, '删除'));
    await waitFor(() => {
      expect(copy(document.body)).toContain(message);
      expect(server.reads(LIST).length).toBeGreaterThan(initialReads);
      if (published) {
        expect(copy(row(v4))).toContain('待生效');
        expect(pending(4)).toBeDefined();
      } else {
        expect(versionRows(v4)).toEqual([]);
      }
    });
    expectWrite(server, 'DELETE', detailPath(v4));
  },
  FLOW_TIMEOUT,
);

it.each([
  {
    ac: '[AC-F1-08cj-036#2]',
    item: v3,
    entry: '撤销',
    title: '撤销待生效版本 v3',
    confirm: '确认撤销',
    inFlight: /^(确认撤销|撤销中(?:…|\.\.\.)?)$/,
    method: 'POST',
    path: revokePath(v3),
    success: '已撤销v3',
  },
  {
    ac: '[AC-F1-08cj-037#1]',
    item: v4,
    entry: '删除草稿',
    title: '删除草稿 v4',
    confirm: '删除',
    inFlight: /^(删除|删除中(?:…|\.\.\.)?)$/,
    method: 'DELETE',
    path: detailPath(v4),
    success: '已删除草稿v4',
  },
] as const)(
  '$ac $entry 请求在途时禁止重复确认，放行后成功',
  async ({ item, entry, title, confirm, inFlight, method, path, success }) => {
    const server = createServer();
    const release = server.holdNextWrite(method, path);
    try {
      await mount(server);
      await click(action(await listed(item), entry));
      const modal = await waitFor(() => dialog(title));
      await click(action(modal, confirm));
      await waitFor(() => expectWrite(server, method, path));
      const submitting = action(dialog(title), inFlight);
      expect(disabled(submitting) || submitting.matches('.ant-btn-loading')).toBe(true);
      await click(submitting);
      expectWrite(server, method, path);
    } finally {
      await act(async () => release());
    }
    await waitFor(() => {
      expect(copy(document.body)).toContain(success);
      if (method === 'POST') {
        expect(copy(row(item))).toContain('已撤销');
      } else {
        expect(versionRows(item)).toEqual([]);
      }
    });
    expectWrite(server, method, path);
  },
  FLOW_TIMEOUT,
);

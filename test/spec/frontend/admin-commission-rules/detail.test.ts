// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  DRAFTER,
  PUBLISHER,
  createServer,
  detailPath,
  detailReply,
  detailRoute,
  missingVersion,
  revoked,
  v2,
  v3,
  v4,
  v5,
} from './fixtures.ts';
import {
  B,
  FLOW_TIMEOUT,
  STALE_DRAFT,
  action,
  actions,
  click,
  copy,
  expectTime,
  listed,
  main,
  matrix,
  mount,
} from './helpers.ts';

function expectReadOnly() {
  matrix(main());
  expect(main().querySelector('input, textarea, [contenteditable="true"]')).toBeNull();
}

it.each([
  ['列表查看', v2],
  ['直接打开', v3],
  ['已撤销版本', v5],
] as const)(
  '[AC-F1-08cj-041#1] %s 进入只读详情时显示状态和完整版本信息',
  async (via, item) => {
    const server = createServer();
    if (via === '列表查看') {
      await mount(server);
      await click(action(await listed(item), '查看'));
    } else {
      await mount(server, { route: detailRoute(item) });
    }
    await waitFor(() => {
      expect(server.reads(detailPath(item))).not.toHaveLength(0);
      expectReadOnly();
    });
    const status = item === v2 ? '生效中' : item === v3 ? '待生效' : '已撤销';
    expect(copy()).toContain(status);
    expect(copy()).not.toContain('不能再改');
    if (item === v2 || item === v5) expect(actions(main(), '撤销')).toEqual([]);
    expect(copy()).toContain(DRAFTER);
    expect(copy()).toContain(PUBLISHER);
    for (const text of ['基准版本', '间推', '起草人', '保存时间', '发布人', '发布时间']) {
      expect(copy()).toContain(text);
    }
    expectTime(main(), item.effective_from, false);
    expectTime(main(), item.created_at.slice(0, 16), false);
    expectTime(main(), item.published_at!.slice(0, 16), false);
    if (item.revoked_at !== null) {
      expect(copy()).toContain('已撤销');
      expect(copy()).toContain('撤销时间');
      expectTime(main(), item.revoked_at.slice(0, 16), false);
    } else {
      expect(copy()).not.toContain('撤销时间');
    }
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-041#2] 详情返回 20001 rule_version_id 时显示不存在并可回版本列表',
  async () => {
    const server = createServer();
    server.once('GET', detailPath(v4), missingVersion);
    await mount(server, { route: detailRoute(v4), account: B });
    await waitFor(() => expect(copy()).toContain('这个版本不存在或已删除'));
    await click(action(main(), '回版本列表'));
    await listed(v4);
  },
  FLOW_TIMEOUT,
);

it.each([
  ['编辑', 'published'],
  ['试算', 'published'],
  ['编辑', 'revoked'],
  ['试算', 'revoked'],
] as const)(
  '[AC-F1-08cj-041#3] 从草稿行点%s时遇到 %s 显示只读详情和草稿变更提示',
  async (entry, status) => {
    const server = createServer();
    const published = {
      ...v4,
      status: 'published',
      publisher_id: PUBLISHER,
      published_at: '2026-03-20T11:22:33+08:00',
    } as const;
    const updated = status === 'revoked' ? revoked(published) : published;
    server.once('GET', detailPath(v4), () => detailReply(updated));
    await mount(server);
    await click(action(await listed(v4), entry));
    await waitFor(() => {
      expect(copy()).toMatch(STALE_DRAFT);
      expectReadOnly();
    });
    expect(copy()).toContain(PUBLISHER);
    expect(actions(main(), /^(编辑|试算|删除草稿)$/)).toEqual([]);
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

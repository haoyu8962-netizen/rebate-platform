// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  LIST,
  SERVER_MSG,
  adjusted,
  createServer,
  detailPath,
  diff,
  failure,
  restorePath,
} from './fixtures.ts';
import {
  FLOW_TIMEOUT,
  RESTORE,
  RETRY,
  SUBMIT,
  UNKNOWN,
  action,
  click,
  compact,
  dialogs,
  disabled,
  dismissDrawer,
  drawer,
  freshNotice,
  matching,
  mount,
  notices,
  openRestore,
  row,
} from './helpers.ts';

const GENERIC_FAILURE = /^(?:操作|请求|处理|恢复|提交)?失败[，。！!,.]*(?:请稍后重试[。！!,.]*)?$/;

function expectSpecificRefusal(message: string): void {
  expect(message).not.toBe('');
  expect(document.body.textContent).not.toContain(SERVER_MSG);
  expect(message).not.toMatch(GENERIC_FAILURE);
  expect(message).not.toMatch(UNKNOWN);
  expect(dialogs().flatMap((dialog) => matching(dialog, RETRY))).toHaveLength(0);
}

async function dismissRestore(modal: HTMLElement): Promise<void> {
  if (!dialogs().includes(modal)) return;
  const cancel = matching(modal, '取消')[0] ?? action(modal, /^(?:关闭|close)$/i);
  await click(cancel);
  await waitFor(() => expect(dialogs()).not.toContain(modal));
}

it(
  '[AC-F1-08ef-REFUSAL#1] 五种 20001 restore 原因各有具体提示，不展示服务端消息，也不进入结果未知或重发',
  async () => {
    const cases = [
      ['appeal_restore', 'restore_not_supported'],
      ['appeal_restore', 'restore_user_deleted'],
      ['platform_restore', 'restore_platform_invalid'],
      ['platform_restore', 'restore_commission_zero'],
      ['platform_restore', 'restore_snapshot_unavailable'],
    ] as const;
    const items = cases.map(([type], index) => diff(index + 1, type));
    const server = createServer(items);
    await mount(server);
    const hints = new Set<string>();
    for (const [index, [, reason]] of cases.entries()) {
      const item = items[index]!;
      server.once('POST', restorePath(item), () =>
        failure(400, 20001, { fields: ['recon_diff_id'], reason }),
      );
      const modal = await openRestore(server, item);
      const before = notices();
      await click(action(modal, SUBMIT));
      await waitFor(() => expect(freshNotice(before)).not.toBe(''));
      const hint = freshNotice(before);
      expectSpecificRefusal(hint);
      hints.add(hint);
      expect(server.writes()).toHaveLength(index + 1);
      expect(compact(row(item).textContent)).toContain('待处理');
      await dismissRestore(modal);
      await dismissDrawer(item);
    }
    expect(hints.size).toBe(cases.length);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-REFUSAL#2] 20001 [recon_diff_id] 没有 reason 时，给提示并重新读取差错单',
  async () => {
    const item = diff(1);
    const server = createServer([item]);
    server.once('POST', restorePath(item), () => {
      server.put(adjusted(item));
      return failure(400, 20001, { fields: ['recon_diff_id'] });
    });
    await mount(server);
    const modal = await openRestore(server, item);
    const before = notices();
    const detailReads = server.reads(detailPath(item)).length;
    await click(action(modal, SUBMIT));
    await waitFor(() => {
      expect(server.reads(detailPath(item)).length).toBeGreaterThan(detailReads);
      expect(freshNotice(before)).not.toBe('');
    });
    expectSpecificRefusal(freshNotice(before));
    expect(server.writes()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-REFUSAL#3] 20902 的两种资源各给不同提示，并重新读取详情与列表',
  async () => {
    const hints: string[] = [];
    const items = [diff(1, 'platform_restore'), diff(2, 'platform_restore')];
    const server = createServer(items);
    await mount(server);
    for (const [index, resource] of (['recon_diff', 'order'] as const).entries()) {
      const item = items[index]!;
      server.once('POST', restorePath(item), () => {
        server.put(adjusted(item));
        return failure(409, 20902, { resource });
      });
      const modal = await openRestore(server, item);
      const before = notices();
      const detailReads = server.reads(detailPath(item)).length;
      const listReads = server.reads(LIST).length;
      await click(action(modal, SUBMIT));
      await waitFor(() => {
        expect(server.reads(detailPath(item)).length).toBeGreaterThan(detailReads);
        expect(server.reads(LIST).length).toBeGreaterThan(listReads);
        expect(freshNotice(before)).not.toBe('');
        expect(compact(row(item).textContent)).toContain('已调账');
      });
      const hint = freshNotice(before);
      expectSpecificRefusal(hint);
      hints.push(hint);
      expect(matching(drawer(item), RESTORE)).toHaveLength(0);
      expect(server.writes()).toHaveLength(index + 1);
      await dismissRestore(modal);
      await dismissDrawer(item);
    }
    expect(hints[0]).not.toBe(hints[1]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-REFUSAL#4] 首次提交收到 10403 时显示无权限，本次不能再交且不进入结果未知',
  async () => {
    const item = diff(1);
    const server = createServer([item]);
    server.once('POST', restorePath(item), () =>
      failure(403, 10403, { reason: 'admin_permission_denied' }),
    );
    await mount(server);
    const modal = await openRestore(server, item);
    const before = notices();
    await click(action(modal, SUBMIT));
    await waitFor(() => expect(freshNotice(before)).toMatch(/无权限|权限不足|没有.{0,8}权限/));
    expectSpecificRefusal(freshNotice(before));
    const enabledSubmits = dialogs()
      .filter((dialog) => dialog.querySelector('input,textarea'))
      .flatMap((dialog) => matching(dialog, SUBMIT))
      .filter((button) => !disabled(button));
    expect(enabledSubmits).toHaveLength(0);
    expect(server.writes()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

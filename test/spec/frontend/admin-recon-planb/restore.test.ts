// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  createServer,
  diff,
  failure,
  orderAppealRestore,
  restorePath,
  restored,
  SERVER_MSG,
  type Diff,
  type RequestLog,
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
  disabled,
  drawer,
  expectNoStepUp,
  fill,
  freshNotice,
  matching,
  note,
  noteError,
  mount,
  notices,
  openRestore,
  row,
} from './helpers.ts';

function expectRestoreRequest(request: RequestLog, item: Diff, body: object): void {
  expect(request.method).toBe('POST');
  expect(request.path).toBe(restorePath(item));
  expect(request.headers.get('Idempotency-Key')).toMatch(/\S/);
  expect(request.headers.has('X-Step-Up-Token')).toBe(false);
  expect(JSON.parse(request.raw)).toEqual(body);
}

it(
  '[AC-F1-08ef-RESTORE#1] 预估金额只展示，空备注只送空对象，连点只发一次且免二次验证，成功按响应金额和差错单刷新',
  async () => {
    const item = diff(1);
    const server = createServer([item]);
    const answer = Promise.withResolvers<Response>();
    server.once('POST', restorePath(item), () => answer.promise);
    await mount(server);
    const modal = await openRestore(server, item);
    const copy = compact(modal.textContent);
    expect(copy).toMatch(/[¥￥]1,234\.56/);
    expect(copy).toMatch(/仅.{0,8}(?:供参考|参考|展示)|只.{0,8}(?:供参考|参考|展示)/);
    expect(copy).toMatch(/(?:服务端|系统).{0,12}(?:为准|计算|核算)|(?:以|按).{0,8}(?:服务端|系统)/);
    expect(server.writes()).toEqual([]);
    const before = notices();
    await click(action(modal, SUBMIT), true);
    await waitFor(() => expect(server.writes()).toHaveLength(1));
    expectNoStepUp();
    expectRestoreRequest(server.writes()[0]!, item, {});

    // 详情和列表的读取仍返回原记录，用来确认页面采用本次写响应。
    await act(async () => answer.resolve(restored(item)));
    await waitFor(() => {
      expect(compact(row(item).textContent)).toContain('已调账');
      expect(compact(drawer(item).textContent)).toContain('已调账');
      expect(matching(drawer(item), RESTORE)).toHaveLength(0);
      expect(freshNotice(before)).toMatch(/84\.70(?!\d)/);
    });
    expect(freshNotice(before)).not.toContain('1,234.56');
    expect(server.writes()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-RESTORE#2] 平台恢复备注去首尾空白，以码点计数，201 字前端拦截，200 字只送 note',
  async () => {
    const item = diff(1, 'platform_restore', 'processing');
    const server = createServer([item]);
    server.once('POST', restorePath(item), () => restored(item));
    await mount(server);
    const modal = await openRestore(server, item);
    const valid = '𠮷'.repeat(200);
    await fill(note(modal), '  ' + valid + '𠮷  ');
    await click(action(modal, SUBMIT));
    expect(server.writes()).toEqual([]);
    expect(noteError(note(modal))).not.toBe('');

    await fill(note(modal), '  ' + valid + '  ');
    await click(action(modal, SUBMIT));
    await waitFor(() => expect(server.writes()).toHaveLength(1));
    expectRestoreRequest(server.writes()[0]!, item, { note: valid });
    await waitFor(() => expect(compact(row(item).textContent)).toContain('已调账'));
    expectNoStepUp();
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-RESTORE#3] 备注只有空白时可提交且不附带 note',
  async () => {
    const item = diff(1);
    const server = createServer([item]);
    server.once('POST', restorePath(item), () => restored(item));
    await mount(server);
    const modal = await openRestore(server, item);
    await fill(note(modal), '  \t  ');
    await click(action(modal, SUBMIT));
    await waitFor(() => expect(server.writes()).toHaveLength(1));
    expectRestoreRequest(server.writes()[0]!, item, {});
    await waitFor(() => expect(compact(row(item).textContent)).toContain('已调账'));
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-RESTORE#4] 20001 [note] 在备注旁给出可纠正的提示，修改后可重新提交',
  async () => {
    const item = diff(1);
    const server = createServer([item]);
    const path = restorePath(item);
    server.once('POST', path, () => failure(400, 20001, { fields: ['note'] }));
    server.once('POST', path, () => restored(item));
    await mount(server);
    const modal = await openRestore(server, item);
    await fill(note(modal), '首次备注');
    await click(action(modal, SUBMIT));
    await waitFor(() => expect(noteError(note(modal))).not.toBe(''));
    expect(noteError(note(modal))).not.toContain(SERVER_MSG);
    expect(compact(modal.textContent)).not.toMatch(UNKNOWN);
    expect(matching(modal, RETRY)).toHaveLength(0);
    expect(disabled(note(modal))).toBe(false);
    expect(server.writes()).toHaveLength(1);
    expectRestoreRequest(server.writes()[0]!, item, { note: '首次备注' });

    await fill(note(modal), '  修正备注  ');
    await click(action(modal, SUBMIT));
    await waitFor(() => expect(compact(row(item).textContent)).toContain('已调账'));
    expect(server.writes()).toHaveLength(2);
    expectRestoreRequest(server.writes()[1]!, item, { note: '修正备注' });
  },
  FLOW_TIMEOUT,
);

it.each([
  ['[AC-F1-08ef-RESTORE#5] 作废订单申诉', 'VOID', 0, 'WAITING'],
  ['[AC-F1-08ef-RESTORE#6] 扣回订单申诉', 'CLAWED_BACK', 8470, 'CREDITED'],
] as const)(
  '%s 可打开确认框并以空对象提交，成功后列表和详情均显示已调账',
  async (_title, rebateStatus, restoredFen, rebateStatusAfter) => {
    const item = orderAppealRestore(1, rebateStatus);
    const server = createServer([item]);
    server.once('POST', restorePath(item), () =>
      restored(item, { restored_fen: restoredFen, rebate_status_after: rebateStatusAfter }),
    );
    await mount(server);
    const modal = await openRestore(server, item);
    expect(server.writes()).toEqual([]);
    await click(action(modal, SUBMIT));
    await waitFor(() => {
      expect(compact(row(item).textContent)).toContain('已调账');
      expect(compact(drawer(item).textContent)).toContain('已调账');
    });
    const writes = server.writes();
    expect(writes).toHaveLength(1);
    expectRestoreRequest(writes[0]!, item, {});
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-RESTORE#7] 作废订单的平台恢复返回零金额时，成功提示显示 ¥0.00',
  async () => {
    const item = diff(1, 'platform_restore', 'open', {
      ref_id: 'taobao:72001#RESTORE#91',
      expected_fen: 123_456,
      diff_fen: 123_456,
      resolution: {
        reason_code: 'REFUND',
        rebate_status: 'VOID',
        trigger: 'status',
        platform_status: 'RECEIVED',
      },
    });
    const server = createServer([item]);
    server.once('POST', restorePath(item), () =>
      restored(item, { restored_fen: 0, rebate_status_after: 'WAITING' }),
    );
    await mount(server);
    const modal = await openRestore(server, item);
    const before = notices();
    await click(action(modal, SUBMIT));
    await waitFor(() => {
      expect(compact(row(item).textContent)).toContain('已调账');
      const notice = freshNotice(before);
      expect(notice).toMatch(/¥0\.00(?!\d)/);
      expect(notice).not.toContain('1,234.56');
    });
  },
  FLOW_TIMEOUT,
);

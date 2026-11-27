// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  adjusted,
  createServer,
  detailPath,
  diff,
  failure,
  ok,
  restorePath,
  restored,
  type RequestLog,
} from './fixtures.ts';
import {
  CHECK,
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
  drawer,
  expectNoStepUp,
  fill,
  matching,
  mount,
  note,
  noteError,
  openRestore,
  row,
} from './helpers.ts';

const NOTE = '等待核实的原始备注';

function expectUnknown(modal: HTMLElement): void {
  expect(compact(modal.textContent)).toMatch(UNKNOWN);
  expect(note(modal).value).toBe(NOTE);
  expect(disabled(note(modal))).toBe(true);
  expect(disabled(action(modal, RETRY))).toBe(false);
  expect(disabled(action(modal, CHECK))).toBe(false);
  expect(matching(modal, SUBMIT).filter((button) => !disabled(button))).toHaveLength(0);
}

function expectSameRequests(writes: readonly RequestLog[], path: string, count: number): void {
  expect(writes).toHaveLength(count);
  const original = writes[0]!;
  const key = original.headers.get('Idempotency-Key');
  expect(key).toMatch(/\S/);
  expect(JSON.parse(original.raw)).toEqual({ note: NOTE });
  for (const request of writes) {
    expect(request.method).toBe('POST');
    expect(request.path).toBe(path);
    expect(request.raw).toBe(original.raw);
    expect(request.headers.get('Idempotency-Key')).toBe(key);
    expect(request.headers.has('X-Step-Up-Token')).toBe(false);
  }
  expectNoStepUp();
}

it.each([
  ['[AC-F1-08ef-UNKNOWN#1] 网络中断', () => Promise.reject(new Error('fake network failure'))],
  [
    '[AC-F1-08ef-UNKNOWN#2] 超时',
    () => Promise.reject(new DOMException('fake timeout', 'TimeoutError')),
  ],
  ['[AC-F1-08ef-UNKNOWN#3] 无法解析的响应', () => new Response('{"code":', { status: 200 })],
  ['[AC-F1-08ef-UNKNOWN#4] 带外壳的 5xx', () => failure(500, 50001)],
  ['[AC-F1-08ef-UNKNOWN#5] 不带外壳的 5xx', () => new Response('Bad gateway', { status: 502 })],
] as const)(
  '%s 后锁定备注，不自动重发，只能原样重试或核对',
  async (_title, firstReply) => {
    const item = diff(1);
    const path = restorePath(item);
    const server = createServer([item]);
    const retryAnswer = Promise.withResolvers<Response>();
    server.once('POST', path, firstReply);
    server.once('POST', path, () => retryAnswer.promise);
    await mount(server);
    const modal = await openRestore(server, item);
    await fill(note(modal), '  ' + NOTE + '  ');
    await click(action(modal, SUBMIT));
    await waitFor(() => expectUnknown(modal));
    expectSameRequests(server.writes(), path, 1);
    await click(action(modal, RETRY), true);
    await waitFor(() => expect(server.writes()).toHaveLength(2));
    expectSameRequests(server.writes(), path, 2);
    await act(async () => retryAnswer.resolve(restored(item)));
    await waitFor(() => expect(compact(row(item).textContent)).toContain('已调账'));
    expect(matching(drawer(item), RESTORE)).toHaveLength(0);
    expect(compact(document.body.textContent)).not.toMatch(UNKNOWN);
    expectSameRequests(server.writes(), path, 2);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-UNKNOWN#6] 结果未知后重试收到 40901、10403、10001 或 429 仍锁定，确定拒绝后才可改备注',
  async () => {
    const item = diff(1);
    const path = restorePath(item);
    const server = createServer([item]);
    server.once('POST', path, () => Promise.reject(new Error('fake network failure')));
    await mount(server);
    const modal = await openRestore(server, item);
    await fill(note(modal), NOTE);
    await click(action(modal, SUBMIT));
    await waitFor(() => expectUnknown(modal));

    const retryErrors = [
      [409, 40901],
      [403, 10403],
      [401, 10001],
      [429, 42901],
    ] as const;
    for (const [status, code] of retryErrors) {
      const answer = Promise.withResolvers<Response>();
      server.once('POST', path, () => answer.promise);
      const count = server.writes().length;
      await click(action(modal, RETRY));
      await waitFor(() => expect(server.writes()).toHaveLength(count + 1));
      await act(async () => answer.resolve(failure(status, code)));
      await waitFor(() => expectUnknown(modal));
      expectSameRequests(server.writes(), path, count + 1);
    }

    server.once('POST', path, () => failure(400, 20001, { fields: ['note'] }));
    await click(action(modal, RETRY));
    await waitFor(() => {
      expect(noteError(note(modal))).not.toBe('');
      expect(disabled(note(modal))).toBe(false);
      expect(compact(modal.textContent)).not.toMatch(UNKNOWN);
    });
    expect(matching(modal, RETRY)).toHaveLength(0);
    expectSameRequests(server.writes(), path, 6);

    server.once('POST', path, () => restored(item));
    await fill(note(modal), '修正后的备注');
    await click(action(modal, SUBMIT));
    await waitFor(() => expect(compact(row(item).textContent)).toContain('已调账'));
    const writes = server.writes();
    expect(writes).toHaveLength(7);
    const newKey = writes[6]!.headers.get('Idempotency-Key');
    expect(newKey).toMatch(/\S/);
    expect(newKey).not.toBe(writes[0]!.headers.get('Idempotency-Key'));
    expect(JSON.parse(writes[6]!.raw)).toEqual({ note: '修正后的备注' });
  },
  FLOW_TIMEOUT,
);

async function recheckAfterLeaving(leave: RegExp) {
  const item = diff(1);
  const path = restorePath(item);
  const server = createServer([item]);
  server.once('POST', path, () => Promise.reject(new Error('connection dropped after submit')));
  await mount(server);
  const modal = await openRestore(server, item);
  await fill(note(modal), NOTE);
  await click(action(modal, SUBMIT));
  await waitFor(() => expectUnknown(modal));

  const detailReads = server.reads(detailPath(item)).length;
  const fresh = Promise.withResolvers<Response>();
  server.put(adjusted(item));
  server.once('GET', detailPath(item), () => fresh.promise);
  const allowed = matching(modal, leave).filter((button) => !disabled(button));
  const exit = allowed.at(-1);
  expect(exit, '核对或关闭入口').toBeDefined();
  await click(exit!);
  await waitFor(() => expect(dialogs()).not.toContain(modal));
  // 核对可以保留详情，也可以退回列表。退回列表时，从原列表行重新进入。
  if (dialogs().length === 0 && server.reads(detailPath(item)).length === detailReads) {
    await click(action(row(item), /^(?:详情|处理|查看)$/));
  }
  await waitFor(() => expect(server.reads(detailPath(item)).length).toBeGreaterThan(detailReads));
  const staleEntries = dialogs()
    .flatMap((dialog) => matching(dialog, RESTORE))
    .filter((button) => !disabled(button));
  expect(staleEntries).toHaveLength(0);

  await act(async () => fresh.resolve(ok(adjusted(item))));
  if (dialogs().length === 0) {
    await click(action(row(item), /^(?:详情|处理|查看)$/));
  }
  await waitFor(() => {
    expect(compact(drawer(item).textContent)).toContain('已调账');
    expect(matching(drawer(item), RESTORE)).toHaveLength(0);
  });
  return server.writes();
}

it(
  '[AC-F1-08ef-UNKNOWN#7] 从核对入口离开后重读详情，读到已调账便不再显示恢复入口',
  async () => {
    const writes = await recheckAfterLeaving(CHECK);
    expect(writes).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-UNKNOWN#8] 关闭恢复对话框后重读详情，读到已调账便不再显示恢复入口',
  async () => {
    const writes = await recheckAfterLeaving(/^(?:取消|关闭|close)$/i);
    expect(writes).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

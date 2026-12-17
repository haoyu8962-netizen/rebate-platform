// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  button,
  click,
  dialogsTitled,
  idemOf,
  stepUpDialogs,
} from '../admin-adjustment-create/helpers.ts';
import { TOTP, WRONG_TOTP } from './fixtures.ts';
import {
  assertFormKept,
  assertWrite,
  prepare,
  settledTransport,
  start,
  success,
  totpDialog,
  verify,
} from './helpers.ts';

async function fallback(operation: Parameters<typeof prepare>[0]): Promise<void> {
  const flow = await prepare(operation);
  const root = await flow.open();
  const dialog = await start(flow, root);
  await verify(flow.transport, dialog);
  await waitFor(() => expect(flow.transport.writes()).toHaveLength(1));
  assertWrite(flow, 0, 1);
  await success(flow);
  expect(flow.transport.sends()).toHaveLength(1);
  expect(flow.transport.verifications().map((r) => r.body)).toEqual([{ tier: 'totp', code: TOTP }]);
  expect(flow.transport.writes()).toHaveLength(1);
}

it(
  '[AC-F1-08ch-TOTP#1] 新建调账发码被拒后改用动态码，验证成功才写入一次',
  { timeout: 90_000 },
  async () => {
    await fallback('create');
  },
);

it(
  '[AC-F1-08ch-TOTP#1] 红冲发码被拒后改用动态码，验证成功才写入一次',
  { timeout: 90_000 },
  async () => {
    await fallback('reverse');
  },
);

it(
  '[AC-F1-08ch-TOTP#1] 批准调账发码被拒后改用动态码，验证成功才写入一次',
  { timeout: 90_000 },
  async () => {
    await fallback('approve');
  },
);

it(
  '[AC-F1-08ch-TOTP#1] 批准坏账核销发码被拒后改用动态码，验证成功才写入一次',
  { timeout: 90_000 },
  async () => {
    await fallback('writeoff');
  },
);

it(
  '[AC-F1-08ch-TOTP#2] 动态码错误 20002 保留弹窗且不写入，重新输入正确的码后完成',
  { timeout: 90_000 },
  async () => {
    const flow = await prepare('create');
    const root = await flow.open();
    const dialog = await start(flow, root);
    await verify(flow.transport, dialog, WRONG_TOTP);
    expect(await totpDialog()).toBe(dialog);
    expect(flow.transport.tokens).toEqual([]);
    expect(flow.transport.writes()).toEqual([]);
    await verify(flow.transport, dialog);
    await waitFor(() => expect(flow.transport.writes()).toHaveLength(1));
    assertWrite(flow, 0, 1);
    await success(flow);
    expect(flow.transport.sends()).toHaveLength(1);
    expect(flow.transport.verifications().map((r) => r.body)).toEqual([
      { tier: 'totp', code: WRONG_TOTP },
      { tier: 'totp', code: TOTP },
    ]);
    expect(flow.transport.writes()).toHaveLength(1);
  },
);

it(
  '[AC-F1-08ch-TOTP#3] 取消动态码不写入且表单保留，再提交直接弹动态码，不再发码',
  { timeout: 90_000 },
  async () => {
    const flow = await prepare('create');
    const root = await flow.open();
    const dialog = await start(flow, root);
    await click(button(dialog, '取消'));
    await waitFor(() => expect(stepUpDialogs()).toEqual([]));
    await settledTransport(flow.transport);
    expect(dialogsTitled(flow.title)).toEqual([root]);
    assertFormKept(root);
    expect(flow.transport.writes()).toEqual([]);
    expect(flow.transport.verifications()).toEqual([]);

    const again = await start(flow, root);
    assertFormKept(root);
    expect(flow.transport.sends()).toHaveLength(1);
    await verify(flow.transport, again);
    await waitFor(() => expect(flow.transport.writes()).toHaveLength(1));
    assertWrite(flow, 0, 1);
    await success(flow);
    expect(flow.transport.sends()).toHaveLength(1);
    expect(flow.transport.verifications()).toHaveLength(1);
    expect(flow.transport.writes()).toHaveLength(1);
  },
);

it(
  '[AC-F1-08ch-TOTP#6] 新建调账完成关掉表单后重新打开，重新发码再动态码验证，换新幂等键',
  { timeout: 120_000 },
  async () => {
    const flow = await prepare('create');
    const firstRoot = await flow.open();
    await verify(flow.transport, await start(flow, firstRoot));
    await waitFor(() => expect(flow.transport.writes()).toHaveLength(1));
    const first = assertWrite(flow, 0, 1);
    await success(flow);

    const secondRoot = await flow.open();
    await verify(flow.transport, await start(flow, secondRoot, 2));
    await waitFor(() => expect(flow.transport.writes()).toHaveLength(2));
    const second = assertWrite(flow, 1, 2);
    expect(idemOf(second)).not.toBe(idemOf(first));
    expect(second.headers.get('X-Step-Up-Token')).not.toBe(first.headers.get('X-Step-Up-Token'));
    await success(flow, 2);
    expect(flow.transport.sends()).toHaveLength(2);
    expect(flow.transport.verifications()).toHaveLength(2);
    expect(flow.transport.writes()).toHaveLength(2);
  },
);

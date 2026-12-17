// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { button, click, stepUpDialogs, usable } from '../admin-adjustment-create/helpers.ts';
import { TOTP } from './fixtures.ts';
import {
  assertReplay,
  assertWrite,
  prepare,
  settledTransport,
  start,
  success,
  totpDialog,
  verify,
} from './helpers.ts';

async function refused(operation: Parameters<typeof prepare>[0]): Promise<void> {
  const flow = await prepare(operation);
  const root = await flow.open();
  const { transport } = flow;
  const initial = flow.state();
  transport.refuseNextWrite();
  await verify(transport, await start(flow, root));
  await waitFor(() => expect(transport.writes()).toHaveLength(1));
  const first = assertWrite(flow, 0, 1);
  const again = await totpDialog();
  expect(flow.state()).toEqual(initial);
  expect(transport.sends()).toHaveLength(1);
  expect(transport.verifications()).toHaveLength(1);
  expect(transport.writes()).toHaveLength(1);

  await verify(transport, again);
  await waitFor(() => expect(transport.writes()).toHaveLength(2));
  const second = assertWrite(flow, 1, 2);
  assertReplay(first, second);
  await success(flow);
  expect(transport.sends()).toHaveLength(1);
  expect(transport.verifications().map((r) => r.body)).toEqual([
    { tier: 'totp', code: TOTP },
    { tier: 'totp', code: TOTP },
  ]);
  expect(transport.writes()).toHaveLength(2);
}

async function lost(operation: Parameters<typeof prepare>[0]): Promise<void> {
  const flow = await prepare(operation);
  const root = await flow.open();
  const { transport } = flow;
  transport.loseNextWrite();
  await verify(transport, await start(flow, root));
  await waitFor(() => expect(transport.writes()).toHaveLength(1));
  const first = assertWrite(flow, 0, 1);
  await settledTransport(transport);
  await waitFor(() => expect(root.textContent).toContain('上次提交结果未知'));
  await waitFor(() => expect(usable(root, flow.retryLabel)).toHaveLength(1));
  await flow.assertUnknown(root);
  expect(stepUpDialogs()).toEqual([]);
  flow.assertApplied(1);
  const committed = flow.state();
  expect(transport.writes()).toHaveLength(1);

  await click(button(root, flow.retryLabel));
  await settledTransport(transport);
  const again = await totpDialog();
  expect(transport.sends()).toHaveLength(1);
  expect(transport.verifications()).toHaveLength(1);
  expect(transport.writes()).toHaveLength(1);

  await verify(transport, again);
  await waitFor(() => expect(transport.writes()).toHaveLength(2));
  const second = assertWrite(flow, 1, 2);
  assertReplay(first, second);
  await success(flow);
  expect(flow.state()).toEqual(committed);
  expect(transport.sends()).toHaveLength(1);
  expect(transport.verifications().map((r) => r.body)).toEqual([
    { tier: 'totp', code: TOTP },
    { tier: 'totp', code: TOTP },
  ]);
  expect(transport.writes()).toHaveLength(2);
}

it(
  '[AC-F1-08ch-TOTP#4] 新建调账写入回 10003，重新动态码验证，原键原体重发且不再发码',
  { timeout: 90_000 },
  async () => {
    await refused('create');
  },
);

it(
  '[AC-F1-08ch-TOTP#4] 红冲写入回 10003，重新动态码验证，原键原体重发且不再发码',
  { timeout: 90_000 },
  async () => {
    await refused('reverse');
  },
);

it(
  '[AC-F1-08ch-TOTP#4] 批准调账写入回 10003，重新动态码验证，原键原体重发且不再发码',
  { timeout: 90_000 },
  async () => {
    await refused('approve');
  },
);

it(
  '[AC-F1-08ch-TOTP#4] 批准坏账核销写入回 10003，重新动态码验证，原键原体重发且不再发码',
  { timeout: 90_000 },
  async () => {
    await refused('writeoff');
  },
);

it(
  '[AC-F1-08ch-TOTP#5] 新建调账已生效回答丢失，未知锁定，重试直接动态码，原键原体仅生效一次',
  { timeout: 120_000 },
  async () => {
    await lost('create');
  },
);

it(
  '[AC-F1-08ch-TOTP#5] 红冲已生效回答丢失，未知锁定，重试直接动态码，原键原体仅生效一次',
  { timeout: 120_000 },
  async () => {
    await lost('reverse');
  },
);

it(
  '[AC-F1-08ch-TOTP#5] 批准调账已生效回答丢失，未知锁定，重试直接动态码，原键原体仅生效一次',
  { timeout: 120_000 },
  async () => {
    await lost('approve');
  },
);

it(
  '[AC-F1-08ch-TOTP#5] 批准坏账核销已生效回答丢失，未知锁定，重试直接动态码，原键原体仅生效一次',
  { timeout: 120_000 },
  async () => {
    await lost('writeoff');
  },
);

import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { DemoUnionAdapter } from '../../../../apps/api/src/modules/union/index.ts';
import { validate } from '../pdd-auth-link/kit.ts';
import { environment } from '../share-filing-and-connections/app.ts';
import { converted, expectHit, withAgentLink, withLink } from './kit.ts';

const env = environment({ acquireTestRedis, createTestDatabase });

it('[AC-B1-06zu#1] 京东同一账号换位后应以新 pid 转链并下发新方案', async () => {
  await withLink(env, async ({ pid, open, replace }) => {
    const first = await converted(await open(), pid);
    const next = await replace();
    const second = await converted(await open(), next.pid);
    expect(second.primary.value).not.toBe(first.primary.value);
  });
}, 60_000);

it('[AC-B1-06zu#2] 京东换到另一联盟账号的新推广位时应重新转链', async () => {
  await withLink(env, async ({ pid, open, replace }) => {
    const first = await converted(await open(), pid);
    const next = await replace(true);
    const second = await converted(await open(), next.pid);
    expect(second.primary.value).not.toBe(first.primary.value);
  });
}, 60_000);

it('[AC-B1-06zu#3] 京东无返利购买换自购位后应以新位重新转链', async () => {
  await withLink(env, async ({ pid, open, replace }) => {
    const first = await converted(await open(true), pid);
    const next = await replace();
    const second = await converted(await open(true), next.pid);
    expect(second.primary.value).not.toBe(first.primary.value);
  });
}, 60_000);

it('[AC-B1-06zu#4] 京东换位后复核取价失败应返回 50303，不下发旧方案', async () => {
  await withLink(env, async ({ pid, open, replace }) => {
    await converted(await open(), pid);
    await replace();
    const price = vi.mocked(DemoUnionAdapter.prototype.getItem);
    const original = price.getMockImplementation()!;
    price.mockClear().mockRejectedValue(new Error('合成商品取价失败'));
    try {
      const { response, calls, logs } = await open();
      expect(price).toHaveBeenCalled();
      const error = response.json();
      expect(error).toMatchObject({ code: 50303 });
      expect(response.statusCode).toBe(503);
      expect(error).not.toHaveProperty('data.jump');
      await validate(error, 'ErrorEnvelope');
      expect(calls).toHaveLength(0);
      expect(logs).toEqual([{ cache_hit: false, result_code: 50303, no_rebate: false }]);
    } finally {
      price.mockImplementation(original);
    }
  });
}, 60_000);

it('[AC-B1-06zu#5] 京东应复用新位方案，换回原位后只下发原位方案', async () => {
  await withLink(env, async ({ pid, open, replace }) => {
    const first = await converted(await open(), pid);
    const next = await replace();
    const second = await converted(await open(), next.pid);
    expect(second.primary.value).not.toBe(first.primary.value);
    await expectHit(await open(), second);

    await next.restore();
    const restored = await open();
    // 原位仍有有效条目时可以复用，也可以重新转链。
    if (restored.calls.length === 0) {
      await expectHit(restored, first);
    } else {
      const fresh = await converted(restored, pid);
      expect(fresh.primary.value).not.toBe(second.primary.value);
    }
  });
}, 60_000);

it('[AC-B1-06zu#11] 京东单飞窗口内换位后再打开同一链接应以新位重新转链', async () => {
  await withLink(env, async ({ pid, open, replace }) => {
    const first = await converted(await open(), pid);
    const next = await replace();
    const second = await converted(await open(false, 0, 1000), next.pid);
    expect(second.primary.value).not.toBe(first.primary.value);
  });
}, 60_000);

it('[AC-B1-06zu#12] 京东 Agent 链接无返利购买应走自购位，仅换自购位后应重新转链', async () => {
  await withAgentLink(env, 'self_buy', async ({ pid, open, replace }) => {
    const first = await converted(await open(true), pid);
    const next = await replace();
    const second = await converted(await open(true), next.pid);
    expect(second.primary.value).not.toBe(first.primary.value);
  });
}, 60_000);

it('[AC-B1-06zu#13] 京东 Agent 链接带归因购买应走 Agent 位，仅换该位后应重新转链', async () => {
  await withAgentLink(env, 'agent', async ({ pid, open, replace }) => {
    const first = await converted(await open(), pid);
    const next = await replace();
    const second = await converted(await open(), next.pid);
    expect(second.primary.value).not.toBe(first.primary.value);
  });
}, 60_000);

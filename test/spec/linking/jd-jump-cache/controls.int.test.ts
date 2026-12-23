import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { environment } from '../share-filing-and-connections/app.ts';
import { converted, expectHit, withLink } from './kit.ts';

const env = environment({ acquireTestRedis, createTestDatabase });

it('[AC-B1-06zu#6] 对照 京东带归因且推广位不变时应命中缓存', async () => {
  await withLink(env, async ({ pid, open }) => {
    const first = await converted(await open(), pid);
    const second = await open();
    expect(Date.parse(first.expire_at)).toBeGreaterThan(env.h.clock.now().getTime());
    await expectHit(second, first);
  });
}, 60_000);

it('[AC-B1-06zu#7] 对照 京东无返利且自购位不变时应命中缓存', async () => {
  await withLink(env, async ({ pid, open }) => {
    const first = await converted(await open(true), pid);
    const second = await open(true);
    expect(Date.parse(first.expire_at)).toBeGreaterThan(env.h.clock.now().getTime());
    await expectHit(second, first);
  });
}, 60_000);

it('[AC-B1-06zu#8] 对照 京东无返利购买不能命中带归因的方案', async () => {
  await withLink(env, async ({ pid, open }) => {
    const first = await converted(await open(), pid);
    const second = await converted(await open(true), pid);
    expect(second.primary.value).not.toBe(first.primary.value);
  });
}, 60_000);

it('[AC-B1-06zu#9] 对照 京东带归因购买不能命中无返利的方案', async () => {
  await withLink(env, async ({ pid, open }) => {
    const first = await converted(await open(true), pid);
    const second = await converted(await open(), pid);
    expect(second.primary.value).not.toBe(first.primary.value);
  });
}, 60_000);

it('[AC-B1-06zu#10] 对照 两位用户打开同一京东自购链接应各自转链', async () => {
  await withLink(
    env,
    async ({ pid, open }) => {
      const first = await converted(await open(), pid);
      const second = await converted(await open(false, 1), pid);
      expect(second.primary.value).not.toBe(first.primary.value);
    },
    true,
  );
}, 60_000);

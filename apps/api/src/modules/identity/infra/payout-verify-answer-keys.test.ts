import { expect, it } from 'vitest';
import { FixedClock, type RedisHandle } from '../../platform/index.ts';
import { createPayoutVerifyAnswerKeys } from './payout-verify-answer-keys.ts';

const OWNER = { appId: 'couli', userId: '019a0000-0000-7000-8000-0000000000a1' };
/** A UUIDv7 of 2025-10-02: a record verified more than a year before the key used it. */
const ATTEMPT = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b';
const USED_AT = new Date('2026-12-20T04:00:00.000Z');
const DAYS_30_MS = 30 * 86_400_000;

function memory() {
  const store = new Map<string, string>();
  const ttls: number[] = [];
  const clock = new FixedClock(USED_AT);
  const handle: RedisHandle = {
    namespace: (name) => ({
      get: async (key) => store.get(`${name}:${key}`) ?? null,
      set: async (key, value, ttlSeconds) => {
        store.set(`${name}:${key}`, value);
        ttls.push(ttlSeconds);
      },
      eval: () => Promise.reject(new Error('not used')),
    }),
    close: async () => undefined,
    onApplicationShutdown: async () => undefined,
  };
  return { store, ttls, clock, keys: createPayoutVerifyAnswerKeys(handle, clock) };
}

it('[BR-WDR-02] 记下的键按应用、用户、幂等键取回核验记录 id；很早以前核验的记录刚被用到，仍可用', async () => {
  const { keys } = memory();
  await keys.remember(OWNER, 'this-key-001', ATTEMPT);
  expect(await keys.find(OWNER, 'this-key-001')).toBe(ATTEMPT);
  expect(await keys.find(OWNER, 'this-key-002')).toBeNull();
  expect(await keys.find({ ...OWNER, appId: 'other' }, 'this-key-001')).toBeNull();
  expect(await keys.find({ ...OWNER, userId: 'other' }, 'this-key-001')).toBeNull();
});

it('[BR-WDR-02] 从记下的时刻起按时钟算：恰好 30 天可用，超过 1 毫秒不可用；Redis 保存期比 30 天长', async () => {
  const { ttls, clock, keys } = memory();
  await keys.remember(OWNER, 'this-key-001', ATTEMPT);
  clock.advanceMs(DAYS_30_MS);
  expect(await keys.find(OWNER, 'this-key-001')).toBe(ATTEMPT);
  clock.advanceMs(1);
  expect(await keys.find(OWNER, 'this-key-001')).toBeNull();
  expect(ttls).toHaveLength(1);
  expect(ttls[0]! * 1000).toBeGreaterThan(DAYS_30_MS);
});

it('[BR-WDR-02] 只是查找不改起算时刻；再次用到记录又回 10007（再记一次）从那时重新算满 30 天', async () => {
  const { clock, keys } = memory();
  await keys.remember(OWNER, 'found-only-01', ATTEMPT);
  await keys.remember(OWNER, 'used-again-01', ATTEMPT);
  clock.advanceMs(20 * 86_400_000);
  expect(await keys.find(OWNER, 'found-only-01')).toBe(ATTEMPT);
  await keys.remember(OWNER, 'used-again-01', ATTEMPT);
  clock.advanceMs(DAYS_30_MS);
  expect(await keys.find(OWNER, 'found-only-01')).toBeNull();
  expect(await keys.find(OWNER, 'used-again-01')).toBe(ATTEMPT);
  clock.advanceMs(1);
  expect(await keys.find(OWNER, 'used-again-01')).toBeNull();
});

it('[BR-WDR-02] 只存记录 id 与时刻：键名和值里没有幂等键原文', async () => {
  const { store, keys } = memory();
  await keys.remember(OWNER, 'this-key-001', ATTEMPT);
  expect([...store.values()]).toEqual([`${ATTEMPT}:${String(USED_AT.getTime())}`]);
  expect([...store.keys()].join()).not.toContain('this-key-001');
});

it.each([
  ['空值', ''],
  ['不是记录 id', `not-an-id:${String(USED_AT.getTime())}`],
  ['旧格式，只有 id', ATTEMPT],
  ['缺时刻', `${ATTEMPT}:`],
  ['时刻不是数字', `${ATTEMPT}:NaN`],
  ['时刻位数不对', `${ATTEMPT}:1766203200`],
  ['时刻超出范围', `${ATTEMPT}:99999999999999999999`],
  ['后面多了内容', `${ATTEMPT}:${String(USED_AT.getTime())}:1`],
])('[BR-WDR-02] 存的值读不懂（%s）：按没有处理，不抛错', async (_label, value) => {
  const { store, keys } = memory();
  await keys.remember(OWNER, 'this-key-001', ATTEMPT);
  for (const key of store.keys()) store.set(key, value);
  expect(await keys.find(OWNER, 'this-key-001')).toBeNull();
});

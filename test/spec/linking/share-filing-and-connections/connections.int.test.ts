import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { it } from 'vitest';
import { TIMEOUT } from '../pdd-pid-filings/kit.ts';
import { environment } from './app.ts';
import { conversion, entries } from './conversion.ts';
import { shop } from './shop.ts';

const env = environment({ acquireTestRedis, createTestDatabase });

it.each(entries)(
  '[AC-B1-06zq#9] %s %s 单连接完成转链，身份与归档正确，同键重放不再转链',
  async (platform, route) => {
    await conversion(env, platform, route, 1, 1);
  },
  TIMEOUT,
);

it.each(entries)(
  '[AC-B1-06zq#10] %s %s 两个用户并发处理不同商品，各自归因并归还两条连接',
  async (platform, route) => {
    await conversion(env, platform, route, 2, 2);
  },
  TIMEOUT,
);

it('[AC-B1-06zq#11] 淘宝首次进店单连接返回 30101 和一次性 state', async () => {
  await shop(env, 1, 1);
}, 60_000);

it('[AC-B1-06zq#12] 两人并发进店各得 30101 与独立 state', async () => {
  await shop(env, 2, 2);
}, 60_000);

it('[AC-B1-06zq#13] 同用户三键并发进店，两条连接完成三次签发', async () => {
  await shop(env, 2, 3, 'same');
}, 60_000);

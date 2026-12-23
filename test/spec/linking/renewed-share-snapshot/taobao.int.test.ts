import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { promoHarness } from '../promo-url/kit.ts';
import { generateShare, renew } from './kit.ts';

const h = promoHarness({ createTestDatabase, acquireTestRedis });

it('[AC-B1-06zw#1] 其他登录用户打开淘宝分享遇到涨价，新链接应沿用分享者的完整身份快照', async () => {
  const { tenant, original } = await generateShare(h, 'taobao');
  const member = await tenant.user();
  expect(member.uid).not.toBe(original.user_id);
  const renewed = await renew(h, member, original);
  expect(renewed.identity_snapshot).toEqual(original.identity_snapshot);
}, 120_000);

it('[AC-B1-06zw#2] 游客打开淘宝分享遇到涨价，新链接应沿用分享者的完整身份快照', async () => {
  const { tenant, original } = await generateShare(h, 'taobao');
  const renewed = await renew(h, await tenant.guest(), original);
  expect(renewed.identity_snapshot).toEqual(original.identity_snapshot);
}, 120_000);

it('[AC-B1-06zw#3] 淘宝分享换券且券后价和券面额不变，新链接应沿用分享者的完整身份快照', async () => {
  const { tenant, original } = await generateShare(h, 'taobao');
  const renewed = await renew(h, await tenant.user(), original, '换券');
  expect(renewed.identity_snapshot).toEqual(original.identity_snapshot);
}, 120_000);

it('[AC-B1-06zw#4] 淘宝分享连续两次变价，第三条链接应保留最初的完整身份快照', async () => {
  const { tenant, original } = await generateShare(h, 'taobao');
  const opener = await tenant.user();
  const second = await renew(h, opener, original);
  const third = await renew(h, opener, second);
  expect(await h.link(original.link_id)).toEqual(original);
  expect(third.identity_snapshot).toEqual(original.identity_snapshot);
  expect(second.identity_snapshot).toEqual(original.identity_snapshot);
}, 120_000);

it('[AC-B1-06zw#5] 生成淘宝分享后商品降价，他人打开时新链接应保留含 relation_id 的完整快照', async () => {
  const { tenant, original } = await generateShare(h, 'taobao');
  const renewed = await renew(h, await tenant.user(), original, '降价');
  expect(renewed.identity_snapshot).toEqual(original.identity_snapshot);
}, 120_000);

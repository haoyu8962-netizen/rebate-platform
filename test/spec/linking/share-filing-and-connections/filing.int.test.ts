import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { DemoUnionAdapter } from '../../../../apps/api/src/modules/union/index.ts';
import { file, filed, filings, rendezvous, TIMEOUT } from '../pdd-pid-filings/kit.ts';
import { expectShared, sharesHarness } from '../shares/kit.ts';
import { within } from './deadline.ts';
import { filedShareCase, filingCase, inactive, needsFiling, queryFailure } from './filing.ts';

const h = sharesHarness({ createTestDatabase, acquireTestRedis });

it('[AC-B1-06zq#1] 仅自购位已备案，返回 30111 与分享位备案链接', async () => {
  await needsFiling(await filingCase(h));
}, 60_000);

it('[AC-B1-06zq#2] 分享位记本人和账号，再分享复用备案', async () => {
  const f = await filingCase(h);
  const before = await filings(f.tenant);
  const first = await expectShared(await f.share());
  f.checkQueries();
  expect(f.query.mock.calls).toHaveLength(1);
  const rows = await filings(f.tenant);
  expect(rows).toHaveLength(2);
  expect(rows).toEqual(
    expect.arrayContaining([...before, filed(f.tenant, f.uid, f.pid, h.clock.now())]),
  );
  h.clock.advanceMs(1000);
  const second = await expectShared(await f.share());
  expect(second.link_id).not.toBe(first.link_id);
  expect(f.query.mock.calls).toHaveLength(1);
  expect(await filings(f.tenant)).toEqual(rows);
  expect(h.converts()).toHaveLength(2);
  for (const call of h.converts()) expect(call.identity.claims.promotionSlot).toBe(f.pid);
}, 60_000);

it.each(['失败', '超时'])(
  '[AC-B1-06zq#3] 分享位备案查询%s返回 50303，不生成备案链接与分享',
  async (failure) => {
    await queryFailure(await filingCase(h), failure === '超时');
  },
  TIMEOUT,
);

it('[AC-B1-06zq#4] 同一分享位仅他人已备案，仍核对本人', async () => {
  const f = await filingCase(h);
  const other = await f.t.user();
  await file(f.tenant, other.uid, f.pid);
  await needsFiling(f);
}, 60_000);

it('[AC-B1-06zq#5] 并发两次分享成功，分享位只记一次', async () => {
  const f = await filingCase(h);
  const before = await filings(f.tenant);
  const meet = rendezvous(2, 1500);
  f.query.mockImplementation(async () => {
    await meet();
    return { authorized: true };
  });
  const responses = await within(Promise.all([f.share(), f.share()]));
  const shares = await Promise.all(responses.map(expectShared));
  expect(new Set(shares.map((s) => s.link_id)).size).toBe(2);
  f.checkQueries();
  const rows = await filings(f.tenant);
  expect(rows).toHaveLength(before.length + 1);
  expect(rows).toEqual(
    expect.arrayContaining([...before, filed(f.tenant, f.uid, f.pid, h.clock.now())]),
  );
  const { materials } = await h.persisted(f.tenant.appId);
  expect(materials.map((m) => m.link_id).sort()).toEqual(shares.map((s) => s.link_id).sort());
}, 60_000);

it('[AC-B1-06zq#6] 更换分享位后只用已核对的位转链', async () => {
  const f = await filingCase(h);
  const next = 'synthetic-share-next';
  const checked = new Set<string>();
  const sent: { pid: string; checked: boolean }[] = [];
  const convert = vi.mocked(DemoUnionAdapter.prototype.convert);
  const original = convert.getMockImplementation()!;
  convert.mockImplementation(function (this: DemoUnionAdapter, request, identity, ctx) {
    const pid = identity.claims.promotionSlot;
    sent.push({ pid, checked: checked.has(pid) });
    return original.call(this, request, identity, ctx);
  });
  f.query.mockImplementation(async (identity) => {
    if (checked.size === 0) await f.changeSlot(next);
    checked.add(identity.claims.promotionSlot);
    return { authorized: true };
  });
  try {
    const first = await f.share();
    expect(f.query.mock.calls.length, first.payload).toBeGreaterThan(0);
    const [identity, ctx] = f.query.mock.calls[0]!;
    f.check({ identity, ctx });
    if ((first.json() as { code: number }).code === 0) {
      await expectShared(first);
      expect(sent).toHaveLength(1);
    } else {
      expect(await h.persisted(f.tenant.appId)).toEqual(f.before);
    }
    const previous = sent.length;
    await expectShared(await f.share());
    expect(sent.slice(previous)).toEqual([{ pid: next, checked: true }]);
    for (const call of sent) expect(call.checked).toBe(true);
    const subsequent = f.query.mock.calls.slice(1);
    expect(subsequent.length).toBeGreaterThan(0);
    for (const [who, context] of subsequent) f.check({ identity: who, ctx: context }, next);
  } finally {
    convert.mockImplementation(original);
  }
}, 60_000);

it.each(inactive)(
  '[AC-B1-06zq#7] %s 绑定未备案，30111 的链接与查询使用同一分享位',
  async (status) => {
    await needsFiling(await filingCase(h, status));
  },
  TIMEOUT,
);

it.each(inactive)(
  '[AC-B1-06zq#8] %s 绑定仅有自购位可用，返回 50301，不签发 state',
  async (status) => {
    const f = await filingCase(h, status);
    await f.changeSlot();
    await f.refused(50301);
    expect(f.query.mock.calls).toHaveLength(0);
  },
  TIMEOUT,
);

it.each(inactive)(
  '[AC-B1-06zq#24] 绑定为 %s 时已有本人分享位备案仍查一次，未备案返回 30111 和同一分享位的备案链接',
  async (status) => {
    const f = await filedShareCase(h, status);
    await needsFiling(f);
    expect(f.query.mock.calls).toHaveLength(1);
    await f.expectUnchanged();
  },
  TIMEOUT,
);

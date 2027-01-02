import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { DemoUnionAdapter } from '../../../../apps/api/src/modules/union/index.ts';
import { expectAuthorityIdentity, expectedLink, issued, planOver } from '../pdd-auth-link/kit.ts';
import { file, filings, TIMEOUT } from '../pdd-pid-filings/kit.ts';
import { expectShared } from '../shares/kit.ts';
import { environment } from './app.ts';
import { conversion, entries } from './conversion.ts';
import { within } from './deadline.ts';
import { filingCase, queryFailure } from './filing.ts';
import { shop } from './shop.ts';

const env = environment({ acquireTestRedis, createTestDatabase });
const { h } = env;

it.each(entries)(
  '[AC-B1-06zq#14] 对照 %s %s 连接有余时成功并保留原始报文',
  async (platform, route) => {
    await conversion(env, platform, route, 4, 1);
  },
  TIMEOUT,
);

it.each(entries)(
  '[AC-B1-06zq#15] 对照 %s %s 联盟 5xx 返回 50303，仅保留原始报文和失败日志',
  async (platform, route) => {
    await conversion(env, platform, route, 4, 1, true);
  },
  TIMEOUT,
);

it('[AC-B1-06zq#16] 对照 淘宝进店并发数小于连接数时各得 30101 与 state', async () => {
  await shop(env, 3, 2);
}, 60_000);

it('[AC-B1-06zq#17] 对照 库里留下转链关闭的旧行，进店照常答 30101 并签发 state', async () => {
  await shop(env, 2, 1, 'off');
}, 60_000);

it('[AC-B1-06zq#18] 对照 进店同键重放保持 30101 和原 state', async () => {
  await shop(env, 2, 1, 'replay');
}, 60_000);

it('[AC-B1-06zq#19] 对照 分享位已备案直接出分享，保留原备案', async () => {
  const f = await filingCase(h);
  await file(f.tenant, f.uid, f.pid);
  const rows = await filings(f.tenant);
  await expectShared(await f.share());
  expect(f.query.mock.calls).toHaveLength(0);
  expect(await filings(f.tenant)).toEqual(rows);
}, 60_000);

it('[AC-B1-06zq#20] 对照 用户正常且绑定停用，分享返回 30153', async () => {
  const f = await filingCase(h, 'blocked');
  await f.refused(30153);
  expect(f.query.mock.calls).toHaveLength(0);
}, 60_000);

it('[AC-B1-06zq#21] 对照 绑定不可用且备案查询失败返回 50303', async () => {
  await queryFailure(await filingCase(h, 'invalid'));
}, 60_000);

it('[AC-B1-06zq#22] 对照 绑定可用但无分享位时返回 50301，不签发 state', async () => {
  const f = await filingCase(h);
  await f.changeSlot();
  await f.refused(50301);
  expect(f.query.mock.calls).toHaveLength(0);
}, 60_000);

it('[AC-B1-06zq#23] 对照 单独获取拼多多授权地址仍使用自购位', async () => {
  const t = await h.tenant();
  const user = await t.user({ pdd: 'absent' });
  const urls = vi.mocked(DemoUnionAdapter.prototype.pddAuthorityUrl).mockClear();
  await env.run(
    { appId: t.appId, route: 'open', max: 3, count: 1, users: [user] },
    async ([client]) => {
      const data = await issued(await within(client!.authUrl()));
      expect(urls.mock.calls).toHaveLength(1);
      const [identity, ctx] = urls.mock.calls[0]!;
      expectAuthorityIdentity(
        { identity, ctx },
        {
          appId: t.appId,
          pid: t.pid('pdd', 'self_buy'),
          attrCode: user.attrCode,
          scene: 'self_buy',
          privateValues: [user.uid],
        },
      );
      const link = expectedLink(await urls.mock.results[0]!.value);
      expect(data.auth_url).toBe(link);
      expect(data.auth_jump).toEqual(planOver(link));
    },
  );
}, 60_000);

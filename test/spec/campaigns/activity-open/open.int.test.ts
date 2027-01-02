import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import {
  createActivityOpen,
  type ActivityOpenInput,
  type ActivityOpenOptions,
} from '../../../../apps/api/src/modules/linking/application/activity-open.ts';
import { loadLinkOpenApps } from '../../../../apps/api/src/modules/linking/infra/apps-json.ts';
import {
  UnionError,
  type UnionAdapter,
} from '../../../../apps/api/src/modules/union/domain/types.ts';
import { databaseFixture } from '../../linking/open-requote/kit.ts';
import { setup, SECOND_PID, TRACE, type ShopPlatform } from '../../linking/shop-open/kit.ts';

const database = databaseFixture(createTestDatabase);
const targets = {
  jd: 'https://pro.m.jd.com/synthetic',
  taobao: '90071992547409937',
  pdd: 'tmc:3456',
};
const urls = {
  jd: 'https://union-click.jd.com/synthetic',
  taobao: 'https://s.click.taobao.com/synthetic',
  pdd: 'https://mobile.yangkeduo.com/synthetic',
};
async function fixture(platform: ShopPlatform = 'taobao') {
  const f = await setup(database(), platform);
  const key = 'campaign.open.enabled.' + platform;
  f.config.set(key, true);
  const campaignId = randomUUID();
  const campaign = {
    campaignId,
    platform,
    targetRef: targets[platform],
    startAt: f.clock.now(),
    endAt: new Date(f.clock.now().getTime() + 60000),
  };
  const campaignOf = vi.fn<ActivityOpenOptions['campaignOf']>(async () => campaign);
  const convert = vi.fn<NonNullable<UnionAdapter['convertActivity']>>(async () => ({
    url: urls[platform],
  }));
  const query = vi.fn(async () => ({ authorized: true }));
  const adapter: UnionAdapter = {
    ...f.adapter,
    convertActivity: convert,
    queryPddAuthority: query,
    pddAuthorityUrl: async () => ({ url: 'https://mobile.yangkeduo.com/synthetic-auth' }),
  };
  const cache = { get: vi.fn(async () => null), put: vi.fn(async () => {}) };
  const options: ActivityOpenOptions = {
    ...f.options,
    campaignOf,
    cache,
    registry: { get: () => adapter },
    environment: { appEnv: 'test', apps: loadLinkOpenApps(), verifiedPaths: {} },
    attrCodes: {
      attrCode: async (app, user) => (app === f.appId && user === f.a ? 'shop0001' : null),
    },
  };
  const input: ActivityOpenInput = {
    campaignId,
    idempotencyKey: randomUUID(),
    traceId: TRACE,
    client: 'ios',
    body: { installed: 'unknown' },
  };
  const open = (patch: Partial<ActivityOpenOptions> = {}) =>
    createActivityOpen({ ...options, ...patch }).open(input);
  return { ...f, key, campaign, campaignOf, convert, query, cache, options, input, open };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function refused(
  f: Fixture,
  code: number,
  status = 422,
  reason?: string,
  patch?: Partial<ActivityOpenOptions>,
) {
  const result = await f.open(patch);
  expect(result).toMatchObject({ status, envelope: { code } });
  if (reason) expect(result.envelope.data).toMatchObject({ reason });
  expect((await f.footprint()).links).toEqual([]);
  if (code !== 50303 && reason !== 'not_convertible') expect(f.convert).not.toHaveBeenCalled();
  if (code === 50303)
    expect(JSON.stringify(result)).not.toMatch(/:\/\/|\.com\b|\.invalid\b|"jump"/i);
  return result.envelope.data;
}
it('[AC-B1-38#17] 未登录先于幂等和活动查询', async () => {
  const f = await fixture();
  f.opener(null);
  f.campaignOf.mockResolvedValue(null);
  await refused(f, 10001, 401);
  expect(f.executeInTransaction).not.toHaveBeenCalled();
  expect(f.campaignOf).not.toHaveBeenCalled();
});
it('[AC-B1-38#18] 查无活动或已隐藏先于入口关闭', async () => {
  const f = await fixture();
  f.campaignOf.mockResolvedValue(null);
  f.config.delete(f.key);
  await refused(f, 30701, 404);
  expect(f.campaignOf).toHaveBeenCalledWith(f.appId, f.input.campaignId);
});
it('[AC-B1-38#19] 未开始和恰好结束均先于入口关闭', async () => {
  for (const future of [true, false]) {
    const f = await fixture();
    const now = f.clock.now().getTime();
    f.campaignOf.mockResolvedValue({
      ...f.campaign,
      startAt: new Date(now + (future ? 1 : -1)),
      endAt: new Date(now + (future ? 1000 : 0)),
    });
    f.config.delete(f.key);
    await refused(f, 30149, 422, future ? 'not_started' : 'ended');
  }
});
it('[AC-B1-38#20] 入口开关缺失、读取失败或非布尔真均先于转链暂停', async () => {
  for (const value of [undefined, null, false, 'true', 1, {}, 'error']) {
    const f = await fixture();
    if (value === undefined) f.config.delete(f.key);
    else f.config.set(f.key, value);
    f.config.set('convert.enabled.taobao', false);
    const read = f.configValue.getMockImplementation()!;
    if (value === 'error')
      f.configValue.mockImplementation(async (app, key) => {
        if (key === f.key) throw new Error('synthetic read failure');
        return read(app, key);
      });
    await refused(f, 30149, 422, 'open_disabled');
  }
});
it('[AC-B1-38#21] 无会场或缺少适配器能力时入口关闭，先于授权', async () => {
  for (const missing of ['target', 'method']) {
    const f = await fixture();
    if (missing === 'target') f.campaignOf.mockResolvedValue({ ...f.campaign, targetRef: null });
    await refused(
      f,
      30149,
      422,
      'open_disabled',
      missing === 'method' ? { registry: { get: () => f.adapter } } : {},
    );
    expect(await f.sessions()).toEqual([]);
  }
});
it('[AC-B1-38#22] 库里留下转链关闭的旧行不起作用：未绑定照常引导授权，已绑定照常转链进会场', async () => {
  for (const reason of ['not_launched', 'maintenance']) {
    for (const bound of [false, true]) {
      const f = await fixture();
      f.config.set('convert.enabled.taobao', false);
      f.config.set('convert.off_reason.taobao', reason);
      if (!bound) {
        const data = await refused(f, 30101);
        const sessions = await f.sessions();
        expect(sessions).toMatchObject([{ user_id: f.a, platform: 'taobao' }]);
        expect(data).toMatchObject({
          state: sessions[0]!.state,
          auth_url: expect.any(String),
          auth_methods: expect.arrayContaining(['web_code']),
        });
        continue;
      }
      await f.bind('active');
      expect(await f.open()).toMatchObject({
        status: 200,
        envelope: { code: 0, data: { jump: { primary: { value: urls.taobao } } } },
      });
      expect(f.convert).toHaveBeenCalledTimes(1);
      const [req, identity] = f.convert.mock.calls[0]!;
      expect(req.targetRef).toBe(targets.taobao);
      expect(identity.claims).toMatchObject({ userId: f.a, relationId: 'rel-A' });
      expect((await f.footprint()).links).toHaveLength(1);
      expect(await f.sessions()).toEqual([]);
    }
  }
});
it('[AC-B1-38#23] 生产环境没有已核验路径时先于拼多多备案拒绝', async () => {
  const f = await fixture('pdd');
  f.query.mockResolvedValue({ authorized: false });
  await refused(f, 50301, 503, undefined, {
    appEnv: 'prod',
    environment: { ...f.options.environment, appEnv: 'prod' },
  });
  expect(f.query).not.toHaveBeenCalled();
});
it('[AC-B1-38#24] 淘宝未绑定与失效分别要求授权和重新授权，停用时不签发授权', async () => {
  for (const [binding, code] of [
    ['absent', 30101],
    ['invalid', 30102],
    ['blocked', 30153],
  ] as const) {
    const f = await fixture();
    await f.bind(binding);
    const data = await refused(f, code);
    if (binding === 'blocked') expect(await f.sessions()).toEqual([]);
    else
      expect(data).toMatchObject({
        state: expect.any(String),
        auth_url: expect.any(String),
        auth_methods: expect.arrayContaining(['web_code']),
      });
  }
});
it('[AC-B1-38#25] 拼多多未备案仅给授权跳转，备案查询失败则不给地址', async () => {
  for (const failure of [false, true]) {
    const f = await fixture('pdd');
    if (failure) f.query.mockRejectedValue(new UnionError('upstream_unavailable', urls.pdd, 'pdd'));
    else f.query.mockResolvedValue({ authorized: false });
    const data = await refused(f, failure ? 50303 : 30111, failure ? 503 : 422);
    if (!failure) expect(data).toMatchObject({ auth_jump: { primary: expect.any(Object) } });
    expect(f.convert).not.toHaveBeenCalled();
  }
});
it('[AC-B1-38#26] 授权账号没有自购推广位时不可借用默认账号', async () => {
  const f = await fixture();
  await f.bind('active', f.a, 'rel-A', await f.addAccount({}));
  await refused(f, 50301, 503);
});
it('[AC-B1-38#27] 联盟拒绝会场返回不可转链，其他异常均返回无地址的服务错误', async () => {
  for (const error of [
    new UnionError('item_unavailable', targets.jd, 'jd'),
    new UnionError('upstream_unavailable', urls.jd, 'jd'),
    new UnionError('invalid_dto', urls.jd, 'jd'),
    new Error('https://synthetic.invalid/failure'),
  ]) {
    const f = await fixture('jd');
    f.convert.mockRejectedValue(error);
    if (error instanceof UnionError && error.code === 'item_unavailable')
      await refused(f, 30149, 422, 'not_convertible');
    else await refused(f, 50303, 503);
    expect(f.convert).toHaveBeenCalledTimes(1);
  }
});
it('[AC-B1-38#28] 淘宝只用本人的绑定和同账号自购位，忽略伪造身份与会场，百川打开并保留网页兜底', async () => {
  const f = await fixture();
  await f.bind('active', f.a, 'rel-A', await f.addAccount());
  await f.bind('active', f.b, 'rel-B');
  Object.assign(f.input.body, {
    user_id: f.b,
    relation_id: 'rel-B',
    pid: 'mm_9_8_7',
    targetRef: '999',
    identity: { userId: f.b },
  });
  const result = await f.open();
  expect(result).toMatchObject({
    status: 200,
    envelope: {
      code: 0,
      data: {
        jump: {
          primary: {
            type: 'sdk',
            value: urls.taobao,
            sdk: { provider: 'baichuan', open_by: 'url', url: urls.taobao },
          },
          fallbacks: [{ type: 'h5', value: urls.taobao }],
        },
      },
    },
  });
  const [req, identity] = f.convert.mock.calls[0]!;
  expect(req.targetRef).toBe(targets.taobao);
  expect(identity.claims).toMatchObject({
    userId: f.a,
    relationId: 'rel-A',
    promotionSlot: SECOND_PID.self_buy,
  });
});
it('[AC-B1-38#29] 京东同键重放只转链一次，仅登记一条本人会场链接和成功日志，无商品报价', async () => {
  const f = await fixture('jd');
  const first = await f.open();
  expect(first).toMatchObject({
    status: 200,
    envelope: { code: 0, data: { jump: expect.any(Object) } },
  });
  const identity = f.convert.mock.calls[0]![1];
  expect(identity).toMatchObject({
    subUnionId: 'n_shop0001',
    claims: { userId: 'shop0001' },
  });
  expect(JSON.stringify(identity.claims)).not.toContain(f.a);
  f.campaignOf.mockResolvedValue(null);
  expect(await f.open()).toEqual(first);
  expect(f.convert).toHaveBeenCalledTimes(1);
  expect(f.cache.put).not.toHaveBeenCalled();
  const links = await f.db.selectFrom('links').selectAll().where('app_id', '=', f.appId).execute();
  expect(links).toHaveLength(1);
  expect(links[0]).toMatchObject({
    user_id: f.a,
    entry_source: 'campaign',
    sub_scene: f.input.campaignId,
    product_key: null,
    raw_item_id: null,
    quoted_at: null,
    quoted_coupon_fen: null,
    quoted_coupon_id: null,
    quoted_final_price_fen: null,
    identity_snapshot: { user_id: f.a, pid_scene: 'self_buy', attr_code: 'shop0001' },
  });
  const logs = await f.db
    .selectFrom('link_logs')
    .selectAll()
    .where('app_id', '=', f.appId)
    .execute();
  expect(logs).toHaveLength(1);
  expect(logs[0]).toMatchObject({ link_id: links[0]!.link_id, event: 'convert', result_code: 0 });
  expect((await f.footprint()).attempts).toEqual([]);
});
it('[AC-B1-38#30] 拼多多归因取本人自购参数和绑定账号推广位，点击码只在开关为真时注入', async () => {
  for (const enabled of [true, false]) {
    const f = await fixture('pdd');
    f.config.set('attr.click_code.pdd', enabled);
    await f.bind('active', f.a, 'rel-A', await f.addAccount());
    expect(await f.open()).toMatchObject({ status: 200, envelope: { code: 0 } });
    const identity = f.convert.mock.calls[0]![1];
    expect(identity.claims).toMatchObject({
      userId: 'shop0001',
      promotionSlot: SECOND_PID.self_buy,
    });
    expect(JSON.stringify(identity.claims)).not.toContain(f.a);
    expect(identity).toMatchObject({
      custom_parameters: { app: 'n', uid: 'shop0001', sc: 'self_buy' },
    });
    if (enabled) expect(identity).toHaveProperty('custom_parameters.lk', expect.any(String));
    else expect(identity).not.toHaveProperty('custom_parameters.lk');
  }
});

// 只按键或按设备复用幂等结果，会把甲的会场链接和返利归属交给乙。
it('[AC-B1-38#34] 同设备换用户后同键进入同一会场，按乙的绑定重新转链并分别登记', async () => {
  const f = await fixture();
  await f.bind('active', f.a, 'rel-A');
  await f.bind('active', f.b, 'rel-B', await f.addAccount());
  const secondUrl = urls.taobao + '-b';
  f.convert.mockResolvedValueOnce({ url: urls.taobao }).mockResolvedValueOnce({ url: secondUrl });
  expect(await f.open()).toMatchObject({
    status: 200,
    envelope: { code: 0, data: { jump: { primary: { value: urls.taobao } } } },
  });
  f.opener(f.b);
  const second = await f.open();
  expect(second).toMatchObject({
    status: 200,
    envelope: { code: 0, data: { jump: { primary: { value: secondUrl } } } },
  });
  expect(f.convert).toHaveBeenCalledTimes(2);
  expect(f.convert.mock.calls[1]![1].claims).toMatchObject({
    userId: f.b,
    relationId: 'rel-B',
    promotionSlot: SECOND_PID.self_buy,
  });
  const links = await f.db
    .selectFrom('links')
    .select(['user_id', 'entry_source', 'sub_scene'])
    .where('app_id', '=', f.appId)
    .execute();
  expect(links).toHaveLength(2);
  for (const user_id of [f.a, f.b])
    expect(links).toContainEqual({
      user_id,
      entry_source: 'campaign',
      sub_scene: f.input.campaignId,
    });
});

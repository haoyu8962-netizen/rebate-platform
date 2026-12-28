import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { createActivityOpen } from '../../../../apps/api/src/modules/linking/application/activity-open.ts';
import { loadLinkOpenApps } from '../../../../apps/api/src/modules/linking/infra/apps-json.ts';
import type { UnionAdapter } from '../../../../apps/api/src/modules/union/domain/types.ts';
import { databaseFixture } from '../../linking/open-requote/kit.ts';
import { setup, SECOND_PID, TRACE } from '../../linking/shop-open/kit.ts';

const database = databaseFixture(createTestDatabase);
for (const [platform, title, targetRef, url] of [
  [
    'taobao',
    '[AC-B1-38#303] 淘宝快照固化实际转链的绑定和推广位',
    '123',
    'https://s.click.taobao.com/synthetic',
  ],
  [
    'jd',
    '[AC-B1-38#304] 京东会场快照无 relation_id',
    'https://pro.m.jd.com/synthetic',
    'https://union-click.jd.com/synthetic',
  ],
  [
    'pdd',
    '[AC-B1-38#305] 拼多多已有授权仍不写 relation_id',
    'tmc:123',
    'https://mobile.yangkeduo.com/synthetic',
  ],
] as const) {
  it(title, async () => {
    const f = await setup(database(), platform);
    if (platform !== 'jd') await f.bind('active', f.a, 'rel-A', await f.addAccount());
    f.config.set('campaign.open.enabled.' + platform, true);
    const campaignId = randomUUID();
    const convertActivity = vi.fn<NonNullable<UnionAdapter['convertActivity']>>(async () => ({
      url,
    }));
    const adapter: UnionAdapter = {
      ...f.adapter,
      convertActivity,
      queryPddAuthority: async () => ({ authorized: true }),
      pddAuthorityUrl: async () => ({ url: 'https://mobile.yangkeduo.com/synthetic-auth' }),
    };
    const service = createActivityOpen({
      ...f.options,
      campaignOf: async () => ({
        campaignId,
        platform,
        targetRef,
        startAt: f.clock.now(),
        endAt: new Date(f.clock.now().getTime() + 60000),
      }),
      cache: { get: async () => null, put: async () => {} },
      registry: { get: () => adapter },
      environment: { appEnv: 'test', apps: loadLinkOpenApps(), verifiedPaths: {} },
      attrCodes: { attrCode: async () => 'shop0001' },
    });
    expect(
      await service.open({
        campaignId,
        idempotencyKey: randomUUID(),
        traceId: TRACE,
        client: 'ios',
        body: { installed: 'unknown' },
      }),
    ).toMatchObject({ status: 200, envelope: { code: 0 } });
    const { identity_snapshot: snapshot } = await f.db
      .selectFrom('links')
      .select('identity_snapshot')
      .where('app_id', '=', f.appId)
      .where('sub_scene', '=', campaignId)
      .executeTakeFirstOrThrow();
    expect(snapshot).toMatchObject({ user_id: f.a, pid_scene: 'self_buy' });
    if (platform === 'taobao') {
      const { claims } = convertActivity.mock.calls[0]![1];
      expect(claims).toMatchObject({ relationId: 'rel-A', promotionSlot: SECOND_PID.self_buy });
      expect(snapshot).toMatchObject({ relation_id: claims.relationId, pid: claims.promotionSlot });
    } else expect(snapshot).not.toHaveProperty('relation_id');
  });
}

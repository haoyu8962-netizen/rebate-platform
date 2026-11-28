import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import {
  createDemoUnionAuthApps,
  parseTaobaoSdkAppRef,
} from '../../../../apps/api/src/modules/linking/infra/auth-apps.ts';
import { bodyOf, expectRefused, sharesHarness } from '../shares/kit.ts';

const h = sharesHarness({ createTestDatabase, acquireTestRedis });
const WEB_ONLY = ['web_code'] as const;
const BOTH = ['sdk_token', 'web_code'] as const;
const WEB_FIRST = ['web_code', 'sdk_token'] as const;

async function shareWithoutBinding(methods: typeof WEB_ONLY | typeof BOTH | typeof WEB_FIRST) {
  const t = await h.tenant();
  await h
    .db()
    .insertInto('config_items')
    .values({
      app_id: t.appId,
      key: 'union.taobao.auth_methods.ios',
      value: JSON.stringify(methods),
      updated_by: 'synthetic-fixture',
    })
    .execute();
  const sharer = await t.user({ taobao: 'absent' });
  const card = (await sharer.search('taobao')).find(({ product_key }) => product_key !== null);
  expect(card).toBeDefined();
  const request = bodyOf(card!);
  const { data } = await expectRefused(await sharer.share(request), 422, 30101);
  expect(data).toMatchObject({
    auth_url: expect.any(String),
    state: expect.any(String),
    auth_methods: methods,
  });
  const rows = await h
    .db()
    .selectFrom('union_auth_sessions')
    .selectAll()
    .where('app_id', '=', t.appId)
    .execute();
  expect(rows).toEqual([
    expect.objectContaining({
      state: data?.['state'],
      user_id: sharer.uid,
      link_id: null,
      client: 'ios',
      auth_methods: methods,
    }),
  ]);
  return { data, refs: rows[0]?.auth_app_refs as Record<string, unknown> | null };
}

it('[AC-B1-04zzzzr#6] 分享 30101 转出 state 的 SDK 应用标识，网页授权配置没有该字段', async () => {
  const web = await shareWithoutBinding(WEB_ONLY);
  expect(web.data).not.toHaveProperty('sdk_app_key');
  expect(web.refs).toEqual({ web_code: 'demo/test/taobao/ios/web_code' });

  const sdk = await shareWithoutBinding(BOTH);
  expect(sdk.data).toHaveProperty('sdk_app_key', expect.stringMatching(/\S/));
  expect(sdk.refs).toEqual({ sdk_token: expect.any(String), web_code: web.refs?.['web_code'] });
  const recorded = parseTaobaoSdkAppRef(sdk.refs?.['sdk_token']);
  expect(recorded).toEqual({ appKey: sdk.data?.['sdk_app_key'] });

  // 更换演示环境、应用和设备端，SDK 应用标识仍用同一个固定值。
  const demo = createDemoUnionAuthApps();
  const local = await demo.resolve('synthetic-other-app', 'local', 'android', 'sdk_token');
  expect(parseTaobaoSdkAppRef(local.ref)).toEqual(recorded);
}, 120_000);

it('[AC-B1-04zzzzr#6] 网页授权排在首位时，分享 30101 仍转出 state 的 SDK 应用标识', async () => {
  const sdk = await shareWithoutBinding(WEB_FIRST);
  expect(sdk.data).toHaveProperty('sdk_app_key', expect.stringMatching(/\S/));
  const recorded = parseTaobaoSdkAppRef(sdk.refs?.['sdk_token']);
  expect(recorded).toEqual({ appKey: sdk.data?.['sdk_app_key'] });
}, 120_000);

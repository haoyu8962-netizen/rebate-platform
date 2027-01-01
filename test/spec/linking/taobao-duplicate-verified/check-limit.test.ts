import { expect, it, vi } from 'vitest';
import { FixedClock } from '../../../../apps/api/src/modules/platform/index.ts';
import type { UnionTransport } from '../../../../apps/api/src/modules/union/infra/replay.ts';
import {
  TaobaoUnionAdapter,
  type TaobaoAdapterOptions,
  type TaobaoWarning,
} from '../../../../apps/api/src/modules/union/infra/taobao/taobao-adapter.ts';
import { ManualScheduler, observe } from '../../platform/http/kit.ts';
import {
  appKey,
  ctx,
  endpoint,
  formFields,
  instant,
  response,
  secret,
  sent,
} from '../../union/taobao-core/kit.ts';
import { ACCESS, UNION_ACCOUNT_ID } from '../../union/taobao-site-oauth/kit.ts';
import { INVITER_CODE, USER_REDIRECT } from '../taobao-user-auth/kit.ts';

const GET = 'taobao.tbk.sc.publisher.info.get';
const SAVE_MS = 100;
type Stall = '取会话挂起' | '核对请求挂起';

async function at999ms(scenario: Stall | '及时答复', relationId: string) {
  const scheduler = new ManualScheduler();
  const site = `fixture-site-${relationId}`;
  // 挂起时连取消信号也不响应，调用方必须能独立结束等待。
  const pending = Promise.withResolvers<never>().promise;
  const siteSession = vi.fn<NonNullable<TaobaoAdapterOptions['siteSession']>>(async () => {
    if (scenario === '取会话挂起') return pending;
    await scheduler.sleep(250);
    return site;
  });
  const transport = vi
    .fn<UnionTransport>()
    .mockImplementationOnce(async () => {
      // 保存备案耗时不计入后续核对的 1 秒。
      await scheduler.sleep(SAVE_MS);
      return response({
        tbk_sc_publisher_info_save_response: {
          data: { desc: '重复绑定渠道', relation_id: relationId },
        },
      });
    })
    .mockImplementationOnce(async () => {
      if (scenario === '核对请求挂起') return pending;
      await scheduler.sleep(749);
      const row = { relation_app: 'common', relation_id: relationId };
      return response({
        tbk_sc_publisher_info_get_response: {
          data: { total_count: 1, inviter_list: { map_data: [row] } },
        },
      });
    });
  const warn = vi.fn<(event: TaobaoWarning) => void>();
  const adapter = new TaobaoUnionAdapter({
    clock: new FixedClock(instant),
    scheduler,
    endpoint,
    credentials: async () => ({
      appKey,
      appSecret: secret,
      userOAuth: {
        inviterCode: INVITER_CODE,
        inviterAccountId: UNION_ACCOUNT_ID,
        redirectUri: USER_REDIRECT,
      },
    }),
    siteSession,
    transport,
    warn,
  });
  const run = observe(
    adapter.bindPublisher(
      {
        unionAccountId: UNION_ACCOUNT_ID,
        credentialType: 'sdk_token',
        authorizationCode: ACCESS,
        oauthApp: { appKey, redirectUri: USER_REDIRECT },
      },
      ctx,
    ),
  );
  await scheduler.advance(SAVE_MS + 999);
  expect(siteSession).toHaveBeenCalledExactlyOnceWith({
    appId: ctx.appId,
    unionAccountId: UNION_ACCOUNT_ID,
  });
  expect(warn).not.toHaveBeenCalled();
  if (scenario !== '取会话挂起') {
    expect(formFields(sent(transport, 1))).toMatchObject({
      method: GET,
      session: site,
      relation_id: relationId,
    });
  }
  return { scheduler, transport, warn, run };
}

async function timeoutCode(scenario: Stall, relationId: string) {
  const { scheduler, transport, warn, run } = await at999ms(scenario, relationId);
  expect(run.settled).toBe('pending');
  const signal = scenario === '核对请求挂起' ? sent(transport, 1).signal : undefined;
  if (scenario === '核对请求挂起') expect(signal?.aborted).toBe(false);

  await scheduler.advance(1);
  expect(run.settled).toBe('resolved');
  expect(run.value).toStrictEqual({ relationId, fromDuplicateLookup: true });
  expect(transport).toHaveBeenCalledTimes(scenario === '取会话挂起' ? 1 : 2);
  if (scenario === '核对请求挂起') expect(signal?.aborted).toBe(true);
  expect(warn.mock.calls).toStrictEqual([[{ method: GET, code: expect.any(String) }]]);
  const code = warn.mock.calls[0]![0].code;
  expect(code.trim()).not.toBe('');
  expect(code).not.toContain(ACCESS);
  expect(code).not.toContain(relationId);
  return code;
}

it('[AC-B1-04zzzzt#22] 取站长会话和核对请求共用一秒，挂起到点中止并保留重复结果，及时答复仍核对成功', async () => {
  for (const scenario of ['取会话挂起', '核对请求挂起'] as const) {
    // 换渠道号与会话，验证同类超时的告警码固定。
    const code = await timeoutCode(scenario, '818800002');
    expect(await timeoutCode(scenario, '818800003')).toBe(code);
  }

  const relationId = '818800004';
  const { scheduler, run, warn } = await at999ms('及时答复', relationId);
  expect(run.settled).toBe('resolved');
  expect(run.value).toStrictEqual({ relationId, fromDuplicateLookup: true, accountVerified: true });
  await scheduler.advance(1);
  expect(warn).not.toHaveBeenCalled();
});

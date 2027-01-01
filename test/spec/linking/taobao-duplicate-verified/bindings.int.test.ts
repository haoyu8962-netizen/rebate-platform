import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { createUnionAuthReads } from '../../../../apps/api/src/modules/linking/application/union-auth-reads.ts';
import { UnionBindingExchanger } from '../../../../apps/api/src/modules/linking/application/union-binding-exchanger.ts';
import { createUnionBindings } from '../../../../apps/api/src/modules/linking/application/union-bindings.ts';
import {
  createIdempotency,
  systemScheduler,
} from '../../../../apps/api/src/modules/platform/index.ts';
import {
  createGovernedAdapter,
  createUnionRegistry,
  type BindResult,
} from '../../../../apps/api/src/modules/union/index.ts';
import type { UnionTransport } from '../../../../apps/api/src/modules/union/infra/replay.ts';
import type {
  TaobaoAdapterOptions,
  TaobaoWarning,
} from '../../../../apps/api/src/modules/union/infra/taobao/taobao-adapter.ts';
import { capture } from '../../orders/attribution/kit.ts';
import { endpoint, formFields, response } from '../../union/taobao-core/kit.ts';
import { visible } from '../../union/taobao-orders/kit.ts';
import {
  ACCESS,
  APP_KEY,
  CODE,
  SECRET,
  TOKEN_ENDPOINT,
  tokenAnswer,
} from '../../union/taobao-site-oauth/kit.ts';
import { databaseFixture } from '../open-requote/kit.ts';
import { setup as setupShop } from '../shop-open/kit.ts';
import { INVITER_CODE, USER_REDIRECT } from '../taobao-user-auth/kit.ts';

const database = databaseFixture(createTestDatabase);
const SAVE = 'taobao.tbk.sc.publisher.info.save';
const GET = 'taobao.tbk.sc.publisher.info.get';
const SITE = 'fixture-site-session-only';
const APP_REF = 'synthetic-duplicate-check';
const RELATION = '818800002';
const OTHER = '818800003';
const duplicate = { relationId: RELATION, fromDuplicateLookup: true } as const;
const verified = { ...duplicate, accountVerified: true } as const;
const failures = [
  '空列表',
  '其他编号',
  '多个编号',
  '非通用场景',
  '网关拒绝',
  '超时',
  '无会话',
  '端口抛错',
] as const;
type Check = (typeof failures)[number] | '匹配';

function lookup(ids: string[], total?: number, scene = 'common') {
  const rows = ids.map((relation_id) => ({ relation_id, relation_app: scene }));
  return response({
    tbk_sc_publisher_info_get_response: {
      data: { total_count: total, inviter_list: { map_data: rows } },
    },
  });
}

function siteReply(check: Check) {
  switch (check) {
    case '匹配':
      return lookup([RELATION, RELATION]);
    case '空列表':
      return lookup([]);
    case '其他编号':
      return lookup([OTHER]);
    case '多个编号':
      return lookup([RELATION, OTHER]);
    case '非通用场景':
      return lookup([RELATION], 1, 'other');
    case '网关拒绝':
      return response({ error_response: { code: 27, sub_code: 'isv.invalid-session', msg: SITE } });
    case '超时':
      throw Object.assign(new Error(`synthetic timeout ${SITE}`), { name: 'TimeoutError' });
    default:
      throw new Error('unexpected site lookup');
  }
}

async function fixture(check: Check, source: 'save' | 'get' | 'new' = 'save', total = 1) {
  const db = database();
  const shop = await setupShop(db);
  const { account, appId, a: userId, device, clock, options } = shop;
  const siteSession = vi.fn<NonNullable<TaobaoAdapterOptions['siteSession']>>(async () => {
    if (check === '端口抛错') throw new Error(`synthetic port failure ${SITE}`);
    return check === '无会话' ? null : SITE;
  });
  const transport = vi.fn<UnionTransport>(async (request) => {
    if (request.url === TOKEN_ENDPOINT) return response(tokenAnswer());
    const fields = formFields(request);
    if (fields.method === SAVE) {
      return response({
        tbk_sc_publisher_info_save_response: {
          data:
            source === 'new'
              ? { relation_id: RELATION }
              : { desc: '重复绑定渠道', relation_id: source === 'save' ? RELATION : undefined },
        },
      });
    }
    if (fields.method === GET && fields.session === ACCESS) return lookup([RELATION], total);
    if (fields.method === GET && fields.session === SITE) return siteReply(check);
    throw new Error('unexpected synthetic filing request');
  });
  const warn = vi.fn<(event: TaobaoWarning) => void>();
  const registry = createUnionRegistry({
    environment: 'staging',
    seed: 'synthetic-duplicate',
    clock,
    endpoints: [
      { platform: 'jd', mode: 'demo', baseUrl: null, quotaKey: 'synthetic-jd' },
      { platform: 'pdd', mode: 'demo', baseUrl: null, quotaKey: 'synthetic-pdd' },
      endpoint,
    ],
    taobaoLive: {
      transport,
      siteSession,
      warn,
      credentials: async () => ({
        appKey: APP_KEY,
        appSecret: SECRET,
        userOAuth: {
          redirectUri: USER_REDIRECT,
          inviterCode: INVITER_CODE,
          inviterAccountId: account,
        },
      }),
    },
  });
  const governed = createGovernedAdapter(registry.get('taobao'), {
    endpoint,
    scheduler: systemScheduler(),
    quota: { bucketKey: endpoint.quotaKey, tryAcquire: () => true },
  });
  const publisher = vi.fn(governed.bindPublisher!.bind(governed));
  const exchanger = new UnionBindingExchanger(() => publisher, {
    resolveApp: (ref, method) =>
      ref === APP_REF && method === 'web_code'
        ? { appKey: APP_KEY, redirectUri: USER_REDIRECT }
        : null,
  });
  const exchange = vi.spyOn(exchanger, 'exchange');
  const bindingWarn = vi.fn<(...args: unknown[]) => void>();
  const logger = { warn: bindingWarn };
  const service = createUnionBindings({
    db,
    clock,
    callerContext: options.callerContext,
    reads: createUnionAuthReads({ ...options, appEnv: 'staging' }),
    idempotency: createIdempotency({ db, clock, logger }),
    exchanger,
    logger,
  });

  async function submit() {
    const state = randomUUID();
    await db
      .insertInto('union_auth_sessions')
      .values({
        state,
        app_id: appId,
        user_id: userId,
        device_id: device,
        client: 'ios',
        platform: 'taobao',
        mode: 'bind',
        created_at: clock.now(),
        expire_at: new Date(clock.now().getTime() + 300_000),
        used_at: null,
        auth_methods: ['web_code'],
        auth_app_refs: { web_code: APP_REF },
      })
      .execute();
    const result = await capture(() =>
      service.bind({
        platform: 'taobao',
        body: { state, auth_method: 'web_code', code: CODE },
        idempotencyKey: randomUUID(),
        traceId: randomUUID(),
      }),
    );
    const bindings = await db
      .selectFrom('union_bindings')
      .selectAll()
      .where('app_id', '=', appId)
      .execute();
    const sessions = await shop.sessions();
    const attempts = await db
      .selectFrom('union_filing_attempts')
      .selectAll()
      .where('app_id', '=', appId)
      .execute();
    const keys = await db
      .selectFrom('idempotency_keys')
      .selectAll()
      .where('app_id', '=', appId)
      .execute();
    const archive = await db
      .selectFrom('union_raw_payloads')
      .select('id')
      .where('app_id', '=', appId)
      .execute();
    expect(archive).toEqual([]);
    for (const [request] of transport.mock.calls) expect(request.archive).toBeUndefined();
    const exposed = visible([
      result,
      publisher.mock.settledResults,
      exchange.mock.settledResults,
      warn.mock.calls,
      bindingWarn.mock.calls,
      bindings,
      sessions,
      attempts,
      keys,
    ]);
    expect(exposed).not.toContain(SITE);
    expect(exposed).not.toContain(ACCESS);
    expect(result).toMatchObject({ ok: true });
    return { result, bindings, sessions, attempts };
  }

  function checkVerification(expected: BindResult) {
    expect(siteSession).toHaveBeenCalledExactlyOnceWith({ appId, unionAccountId: account });
    const forms = transport.mock.calls.slice(1).map(([request]) => formFields(request));
    const save = { method: SAVE, session: ACCESS };
    const get = { method: GET, info_type: '1', relation_app: 'common' };
    const userLookup = source === 'get' ? [{ ...get, session: ACCESS }] : [];
    const siteLookup =
      check === '无会话' || check === '端口抛错'
        ? []
        : [{ ...get, session: SITE, relation_id: RELATION }];
    expect(forms).toMatchObject([save, ...userLookup, ...siteLookup]);
    expect(publisher.mock.settledResults).toStrictEqual([{ type: 'fulfilled', value: expected }]);
    expect(exchange.mock.settledResults).toStrictEqual([
      { type: 'fulfilled', value: { kind: 'bound', ...expected } },
    ]);
  }

  return {
    shop,
    submit,
    checkVerification,
    siteSession,
    warn,
    bindingWarn,
    transport,
    publisher,
    exchange,
  };
}

it.each(['save', 'get'] as const)(
  '[AC-B1-04zzzzt#15] 重复备案由 %s 给出编号，站长授权核对唯一编号后无历史也可绑定',
  async (source) => {
    const f = await fixture('匹配', source);
    const { result, bindings, attempts } = await f.submit();
    expect(result).toMatchObject({ value: { envelope: { code: 0 } } });
    f.checkVerification(verified);
    expect(attempts).toMatchObject([{ outcome: 'duplicate' }]);
    expect(bindings).toMatchObject([
      {
        app_id: f.shop.appId,
        user_id: f.shop.a,
        union_account_id: f.shop.account,
        relation_id: RELATION,
        status: 'active',
      },
    ]);
  },
);

it.each(failures)(
  '[AC-B1-04zzzzt#16] 核对遇到%s时保留重复标志，无历史返回 50001，有同账号历史仍可恢复',
  async (check) => {
    const f = await fixture(check);
    const denied = await f.submit();
    expect(denied.result).toMatchObject({ value: { status: 500, envelope: { code: 50001 } } });
    expect(denied.bindings).toEqual([]);
    f.checkVerification(duplicate);
    expect(f.bindingWarn.mock.calls.map(([fields]) => fields)).toContainEqual(
      expect.objectContaining({ failure: 'duplicate_unverified' }),
    );
    if (check === '网关拒绝' || check === '超时' || check === '端口抛错') {
      expect(f.warn).toHaveBeenCalled();
    }
    for (const [entry] of f.warn.mock.calls) {
      expect(entry).toStrictEqual({ method: GET, code: expect.any(String) });
      expect(entry.code).not.toContain(RELATION);
      expect(entry.code).not.toContain(OTHER);
    }

    const history = await fixture(check, 'get');
    await history.shop.bind('invalid', history.shop.a, RELATION);
    const restored = await history.submit();
    history.checkVerification(duplicate);
    expect(restored.result).toMatchObject({ value: { envelope: { code: 0 } } });
    expect(restored.bindings).toMatchObject([
      { user_id: history.shop.a, relation_id: RELATION, status: 'active' },
    ]);
  },
);

it('[AC-B1-04zzzzt#17] 已核对也不能抢占他人的渠道或绕过停用', async () => {
  const blocked = await fixture('匹配');
  await blocked.shop.bind('blocked', blocked.shop.a, RELATION);
  const refusal = await blocked.submit();
  expect(refusal.result).toMatchObject({ value: { envelope: { code: 30153 } } });
  expect(refusal.sessions).toMatchObject([{ used_at: null }]);
  expect(refusal.bindings).toMatchObject([{ status: 'blocked' }]);
  expect(blocked.transport).not.toHaveBeenCalled();

  const f = await fixture('匹配');
  await f.shop.bind('active', f.shop.b, RELATION);
  const { result, bindings } = await f.submit();
  expect(result).toMatchObject({ value: { envelope: { code: 30151 } } });
  f.checkVerification(verified);
  expect(bindings).toMatchObject([{ user_id: f.shop.b, relation_id: RELATION, status: 'active' }]);
  const conflicts = await f.shop.db
    .selectFrom('union_binding_conflicts')
    .select(['user_id', 'union_account_id', 'kind'])
    .where('app_id', '=', f.shop.appId)
    .execute();
  expect(conflicts).toEqual([
    { user_id: f.shop.a, union_account_id: f.shop.account, kind: 'occupied' },
  ]);
});

it('[AC-B1-04zzzzt#18] 用户查询只有一行但 total_count 大于一，历史相符也不接受', async () => {
  const f = await fixture('匹配', 'get', 2);
  await f.shop.bind('invalid', f.shop.a, RELATION);
  const { result, bindings } = await f.submit();
  expect(result).toMatchObject({ value: { status: 500, envelope: { code: 50001 } } });
  expect(f.warn).toHaveBeenCalledWith({ method: GET, code: 'relation_id_ambiguous' });
  expect(f.siteSession).not.toHaveBeenCalled();
  expect(bindings).toMatchObject([{ user_id: f.shop.a, relation_id: RELATION, status: 'invalid' }]);
});

it('[AC-B1-04zzzzt#20] 普通备案不用站长会话，核对通过的重复备案也不能换掉已有绑定', async () => {
  const fresh = await fixture('匹配', 'new');
  const saved = await fresh.submit();
  expect(saved.result).toMatchObject({ value: { envelope: { code: 0 } } });
  expect(fresh.siteSession).not.toHaveBeenCalled();
  expect(fresh.transport).toHaveBeenCalledTimes(2);
  expect(fresh.publisher.mock.settledResults).toStrictEqual([
    { type: 'fulfilled', value: { relationId: RELATION } },
  ]);
  expect(fresh.exchange.mock.settledResults).toStrictEqual([
    { type: 'fulfilled', value: { kind: 'bound', relationId: RELATION } },
  ]);

  const f = await fixture('匹配', 'get');
  await f.shop.bind('invalid', f.shop.a, OTHER);
  const { result, bindings } = await f.submit();
  f.checkVerification(verified);
  expect(result).toMatchObject({ value: { envelope: { code: 30151 } } });
  expect(bindings).toMatchObject([{ user_id: f.shop.a, relation_id: OTHER, status: 'invalid' }]);
});

import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { grant, seed } from '../../admin/accounts/kit.ts';
import {
  fixture,
  signedIn,
  useHarness,
  type Fixture,
  type Request,
  type Response,
} from '../../admin/auth/kit.ts';
import { end, fixture as campaigns, id, start } from './kit.ts';

const h = useHarness();
const path = '/admin/v1/campaigns';
type Method = 'GET' | 'POST' | 'PATCH';
const methods = ['GET', 'POST', 'PATCH'] as const;

async function login(f: Fixture, appId: string, permission = 'content.page') {
  const owner = await seed(h, appId, { isSuper: true });
  const actor = await seed(h, appId);
  await grant(h, actor, owner, [permission]);
  return (await signedIn(f, actor)).admin_token;
}

async function send(f: Fixture, method: Method, key: string, token?: string) {
  const app = f.app as unknown as {
    inject(request: Omit<Request, 'method'> & { method: Method }): Promise<Response>;
  };
  const body =
    method === 'POST'
      ? {
          campaign_id: key,
          platform: 'vip',
          title: '合成专场',
          start_at: start.toISOString(),
          end_at: end.toISOString(),
        }
      : { hidden: true };
  const response = await app.inject({
    method,
    url: method === 'PATCH' ? path + '/' + key : path,
    headers: {
      'x-trace-id': randomUUID(),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
    },
    ...(method === 'GET' ? {} : { payload: JSON.stringify(body) }),
    remoteAddress: '127.0.0.1',
  });
  return response.json();
}

// 路由漏挂登录守卫时，匿名请求会读写活动或落入业务校验。
it.each(methods)('[AC-B1-38#129] 后台活动 %s 未登录返回 10001', async (method) => {
  const f = await fixture(h);
  const key = method === 'PATCH' ? await campaigns(h.db).seed() : id();
  expect(await send(f, method, key)).toMatchObject({ code: 10001 });
});

// 只查后台登录态或误用商品池权限会放行没有页面权限的账号。
it.each(methods)('[AC-B1-38#130] 后台活动 %s 只有商品池权限时返回 10403', async (method) => {
  const f = await fixture(h);
  const own = campaigns(h.db);
  const token = await login(f, own.appId, 'content.pool');
  const key = method === 'PATCH' ? await own.seed() : id();
  expect(await send(f, method, key, token)).toMatchObject({ code: 10403 });
});

// 错配权限会拒绝合法录入，列表漏掉应用过滤会混入另一个应用的活动。
it('[AC-B1-38#131] 具备页面权限的后台账号能录入活动且只列出本应用活动', async () => {
  const f = await fixture(h);
  const own = campaigns(h.db);
  const token = await login(f, own.appId);
  await campaigns(h.db).seed();
  const key = id();
  expect(await send(f, 'POST', key, token)).toMatchObject({ code: 0, data: { campaign_id: key } });
  expect(await send(f, 'GET', key, token)).toMatchObject({
    code: 0,
    data: { total: 1, items: [{ campaign_id: key }] },
  });
});

// 仅凭活动编号更新或先写审计再检查应用归属，会留下跨应用写入。
it('[AC-B1-38#132] 跨应用修改活动返回 30701，活动和双方审计日志不变', async () => {
  const f = await fixture(h);
  const own = campaigns(h.db);
  const other = campaigns(h.db);
  const token = await login(f, own.appId);
  const key = await other.seed();
  const audits = () =>
    h.db
      .selectFrom('audit_logs')
      .selectAll()
      .where('app_id', 'in', [own.appId, other.appId])
      .orderBy('id')
      .execute();
  const before = await other.rows();
  const logs = await audits();
  expect(await send(f, 'PATCH', key, token)).toMatchObject({ code: 30701 });
  expect(await other.rows()).toEqual(before);
  expect(await audits()).toEqual(logs);
});

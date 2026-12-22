import { randomUUID } from 'node:crypto';
import { beforeAll, expect, vi } from 'vitest';
import { GovernanceError } from '../../../../apps/api/src/modules/platform/index.ts';
import { DemoUnionAdapter, UnionError } from '../../../../apps/api/src/modules/union/index.ts';
import {
  expectAuthorityIdentity,
  expectAuthSteps,
  expectedLink,
  planValues,
  type IdentityCall,
} from '../pdd-auth-link/kit.ts';
import { EARLIER, file, filed, filings, setBinding } from '../pdd-pid-filings/kit.ts';
import {
  bodyOf,
  cardWith,
  expectRefused,
  type BindingStatus,
  type SharesHarness,
} from '../shares/kit.ts';
import { within } from './deadline.ts';

// 治理层在应用初始化时取得备案链接生成端口。
beforeAll(() => {
  vi.spyOn(DemoUnionAdapter.prototype, 'pddAuthorityUrl');
});

export const inactive = ['absent', 'unbound', 'pending_auth', 'invalid', 'released'] as const;
type Status = BindingStatus | 'released' | 'blocked';

export async function filingCase(h: SharesHarness, status: Status = 'active') {
  const t = await h.tenant();
  const { appId } = t;
  const db = h.db();
  const { id: accountId } = await db
    .selectFrom('union_accounts')
    .select('id')
    .where('app_id', '=', appId)
    .where('platform', '=', 'pdd')
    .executeTakeFirstOrThrow();
  const tenant = { db, appId, accountId };
  const user = await t.user({
    pdd: status === 'released' || status === 'blocked' ? 'active' : status,
  });
  const { uid, attrCode } = user;
  const pid = t.pid('pdd', 'share');
  if (status === 'active') await file(tenant, uid, t.pid('pdd', 'self_buy'));
  if (status === 'blocked') await setBinding(tenant, uid, 'blocked');
  if (status === 'released') {
    await db
      .updateTable('union_bindings')
      .set({ status, released_at: h.clock.now(), cooldown_until: h.clock.now() })
      .where('app_id', '=', appId)
      .where('user_id', '=', uid)
      .where('platform', '=', 'pdd')
      .execute();
  }
  const body = bodyOf(cardWith(await user.search('pdd'), true));
  const before = await h.persisted(appId);
  h.clearObservations();
  const query = vi.mocked(DemoUnionAdapter.prototype.queryPddAuthority);
  query.mockClear().mockResolvedValue({ authorized: true });
  const urls = vi.mocked(DemoUnionAdapter.prototype.pddAuthorityUrl).mockClear();

  function check(call: IdentityCall, slot = pid) {
    expectAuthorityIdentity(call, {
      appId,
      pid: slot,
      attrCode,
      scene: 'share',
      privateValues: [uid],
    });
  }

  function checkQueries(slot = pid) {
    expect(query.mock.calls.length).toBeGreaterThan(0);
    for (const [identity, ctx] of query.mock.calls) check({ identity, ctx }, slot);
  }

  async function changeSlot(replacement?: string) {
    await db.transaction().execute(async (trx) => {
      const old = await trx
        .updateTable('union_pids')
        .set({ status: 'retired' })
        .where('app_id', '=', appId)
        .where('pid', '=', pid)
        .returningAll()
        .executeTakeFirstOrThrow();
      if (replacement) {
        await trx
          .insertInto('union_pids')
          .values({ ...old, id: randomUUID(), status: 'active', pid: replacement })
          .execute();
      }
    });
  }

  const share = () => within(user.share(body));
  const sessions = () =>
    db.selectFrom('union_auth_sessions').selectAll().where('app_id', '=', appId).execute();

  async function refused(code: number) {
    const previous = await filings(tenant);
    const result = await expectRefused(await share(), code >= 50000 ? 503 : 422, code);
    expect(await h.persisted(appId)).toEqual(before);
    expect(await filings(tenant)).toEqual(previous);
    expect(h.converts()).toEqual([]);
    if (code !== 30111) {
      expect(result.data?.['auth_jump']).toBeUndefined();
      expect(result.data?.['auth_url']).toBeUndefined();
      expect(urls.mock.calls).toHaveLength(0);
      expect(await sessions()).toEqual([]);
    }
    return result;
  }

  return {
    t,
    tenant,
    uid,
    pid,
    before,
    share,
    query,
    urls,
    check,
    checkQueries,
    changeSlot,
    refused,
  };
}

type Case = Awaited<ReturnType<typeof filingCase>>;

export async function filedShareCase(
  h: SharesHarness,
  status: (typeof inactive)[number] | 'blocked',
) {
  const f = await filingCase(h, status);
  const { tenant, uid, pid } = f;
  await file(tenant, uid, pid);
  const records = () =>
    tenant.db
      .selectFrom('union_pdd_pid_filings')
      .selectAll()
      .where('app_id', '=', tenant.appId)
      .execute();
  const bindings = () =>
    tenant.db
      .selectFrom('union_bindings')
      .select(['id', 'status', 'union_account_id'])
      .where('app_id', '=', tenant.appId)
      .where('user_id', '=', uid)
      .where('platform', '=', 'pdd')
      .execute();
  const original = await records();
  expect(original).toMatchObject([filed(tenant, uid, pid, EARLIER)]);
  const before = await bindings();
  expect(before).toMatchObject(status === 'absent' ? [] : [{ status }]);

  async function expectUnchanged() {
    expect(await records()).toEqual(original);
    expect(await bindings()).toEqual(before);
  }

  return { ...f, expectUnchanged };
}

export async function needsFiling(f: Case) {
  f.query.mockResolvedValue({ authorized: false });
  const { data } = await f.refused(30111);
  f.checkQueries();
  expect(f.urls.mock.calls).toHaveLength(1);
  const [identity, ctx] = f.urls.mock.calls[0]!;
  f.check({ identity, ctx });
  const link = await f.urls.mock.results[0]!.value;
  expect(data?.['auth_jump']).toMatchObject({
    primary: expect.any(Object),
    fallbacks: expect.any(Array),
  });
  expectAuthSteps(data?.['auth_jump'], link);
  expect(planValues(data?.['auth_jump'])).toContain(expectedLink(link));
}

export async function queryFailure(f: Case, timeout = false) {
  f.query.mockRejectedValue(
    timeout
      ? new GovernanceError('timeout', 'synthetic-query', 'synthetic timeout')
      : new UnionError('upstream_unavailable', 'synthetic failure', 'pdd'),
  );
  await f.refused(50303);
  f.checkQueries();
}

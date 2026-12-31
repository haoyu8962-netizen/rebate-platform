import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { createTaobaoSiteSession } from '../../../../apps/api/src/modules/union/application/taobao-site-session.ts';
import { databaseFixture, harness, seed } from '../../union/reauth-session/kit.ts';

const database = databaseFixture(createTestDatabase);

async function fixture() {
  const db = database();
  const h = await harness(db);
  const { clock, crypto, appId } = h;
  const read = createTaobaoSiteSession({ db, crypto, clock });

  async function account(auth = 'active', platform = 'taobao') {
    const row = await seed(h, {
      account_name: randomUUID(),
      platform,
      auth_status: auth,
      auth_expires_at: null,
      alert_stage: 'none',
    });
    return { appId, unionAccountId: row.id };
  }

  async function credential(
    scope: { unionAccountId: string },
    access: string,
    expires: Date | null,
    current = true,
  ) {
    await db
      .insertInto('union_credentials')
      .values({
        id: randomUUID(),
        app_id: appId,
        union_account_id: scope.unionAccountId,
        access_token_cipher: Buffer.from(crypto.encrypt(access, 'union_credentials.access')),
        refresh_token_cipher: Buffer.from(
          crypto.encrypt('fixture-refresh', 'union_credentials.refresh'),
        ),
        is_current: current,
        expires_at: expires,
        created_at: clock.now(),
        updated_at: clock.now(),
      })
      .execute();
  }

  return { read, account, credential, clock };
}

it('[AC-B1-04zzzzt#12] 仅解密本应用本账号的当前访问令牌，旧凭据和其他账号不能代用', async () => {
  const f = await fixture();
  const first = await f.account();
  const second = await f.account();
  await f.credential(first, 'synthetic-old', null, false);
  await f.credential(second, 'synthetic-second', null);
  expect(await f.read(first)).toBeNull();
  expect(await f.read(second)).toBe('synthetic-second');
  await f.credential(first, 'synthetic-current', null);
  expect(await f.read(first)).toBe('synthetic-current');
  expect(await f.read({ ...first, appId: 'synthetic-other-app' })).toBeNull();
  expect(await f.read({ ...first, unionAccountId: randomUUID() })).toBeNull();
});

it('[AC-B1-04zzzzt#13] 临近过期账号仍可用，凭据到期当刻和之后均取不到会话', async () => {
  const f = await fixture();
  const scope = await f.account('expiring');
  const expires = new Date(f.clock.now().getTime() + 1_000);
  await f.credential(scope, 'synthetic-expiring', expires);
  expect(await f.read(scope)).toBe('synthetic-expiring');
  f.clock.advanceMs(1_000);
  expect(await f.read(scope)).toBeNull();
  f.clock.advanceMs(1);
  expect(await f.read(scope)).toBeNull();
});

it('[AC-B1-04zzzzt#14] 可用的当前凭据也不能绕过账号已失效或平台不符', async () => {
  const f = await fixture();
  for (const scope of [await f.account('expired'), await f.account('active', 'jd')]) {
    await f.credential(scope, 'synthetic-ineligible', null);
    expect(await f.read(scope)).toBeNull();
  }
});

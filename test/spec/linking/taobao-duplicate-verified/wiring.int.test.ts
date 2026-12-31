import { createTestDatabase } from '@couli/db/testing';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { DB, FIELD_CRYPTO } from '../../../../apps/api/src/modules/platform/index.ts';
import {
  UNION_QUERY_PID_SOURCE,
  UnionModule,
} from '../../../../apps/api/src/modules/union/union.module.ts';
import { databaseFixture, harness, seed } from '../../union/reauth-session/kit.ts';
import {
  SECRET,
  configured,
  endpoints,
  observeTaobao,
  removeDirectory,
  startUnion,
  temporaryDirectory,
} from '../../union/taobao-live-wiring/kit.ts';

const database = databaseFixture(createTestDatabase);

it('[AC-B1-04zzzzt#21] 淘宝 live 用注入的数据库和字段加密服务读取站长会话，缺任一项也能启动并返回空', async () => {
  const db = database();
  const h = await harness(db);
  const { appId, crypto, clock } = h;
  const account = await seed(h, {
    auth_status: 'active',
    auth_expires_at: null,
    alert_stage: 'none',
  });
  const access = `fixture-access-${randomUUID()}`;
  await db
    .insertInto('union_credentials')
    .values({
      id: randomUUID(),
      app_id: appId,
      union_account_id: account.id,
      access_token_cipher: Buffer.from(crypto.encrypt(access, 'union_credentials.access')),
      refresh_token_cipher: Buffer.from(
        crypto.encrypt('fixture-refresh', 'union_credentials.refresh'),
      ),
      is_current: true,
      expires_at: null,
      created_at: clock.now(),
      updated_at: clock.now(),
    })
    .execute();

  const directory = await temporaryDirectory();
  try {
    const file = join(directory, 'synthetic-secret.txt');
    await writeFile(file, SECRET, 'utf8');
    const observed = observeTaobao();
    const forRoot = vi.spyOn(UnionModule, 'forRoot');
    for (const [connection, fieldCrypto, expected] of [
      [db, crypto, access],
      [undefined, crypto, null],
      [db, undefined, null],
    ] as const) {
      // 每次启动用独立模块，注册表与注入工厂共享本次的依赖。
      const module = UnionModule.forRoot();
      const source = module.providers?.find(
        (p) => typeof p === 'object' && 'provide' in p && p.provide === UNION_QUERY_PID_SOURCE,
      ) as {
        inject: readonly unknown[];
        useFactory: (db?: typeof h.db, crypto?: typeof h.crypto) => unknown;
      };
      expect(source?.inject?.slice(0, 2)).toEqual([
        { token: DB, optional: true },
        { token: FIELD_CRYPTO, optional: true },
      ]);
      forRoot.mockReturnValueOnce(module);
      observed.constructor.mockClear();
      await startUnion(configured(file), endpoints('live'));
      const read = observed.constructor.mock.calls[0]?.[0].siteSession;
      expect(read).toBeTypeOf('function');
      // 注册表先创建，同一个读取器要能看到随后注入的依赖。
      const request = { appId, unionAccountId: account.id };
      expect(await read!(request)).toBeNull();
      source.useFactory(connection, fieldCrypto);
      expect(await read!(request)).toBe(expected);
    }
  } finally {
    vi.restoreAllMocks();
    await removeDirectory(directory);
  }
});

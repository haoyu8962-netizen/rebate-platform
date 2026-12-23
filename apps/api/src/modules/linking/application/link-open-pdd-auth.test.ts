import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
} from 'kysely';
import { describe, expect, it, vi } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import type { LinkOpenOwnerResult } from './link-open-owner.ts';
import {
  createPddAuthorization,
  pddCacheTag,
  type PddAuthLinkOpenOptions,
} from './link-open-pdd-auth.ts';

// Synthetic ids of two union accounts and two bindings of one app.
const ACCOUNT_X = '0199a3b4-5c6d-7000-8000-0000000000b1';
const ACCOUNT_Y = '0199a3b4-5c6d-7000-8000-0000000000b2';
const BINDING_1 = '0199a3b4-5c6d-7000-8000-0000000000c1';
const BINDING_2 = '0199a3b4-5c6d-7000-8000-0000000000c2';
const SLOT = { pid: 'synthetic-self_buy', union_account_id: ACCOUNT_X };

describe('Pinduoduo cache tag (B1-06v)', () => {
  it('[AC-B1-06v] a rebind, another account or another slot is a miss', () => {
    const first = pddCacheTag(
      { binding: { id: BINDING_1, accountId: ACCOUNT_X }, slot: SLOT },
      false,
    );
    expect(
      pddCacheTag({ binding: { id: BINDING_1, accountId: ACCOUNT_X }, slot: SLOT }, false),
    ).toBe(first);
    expect(
      pddCacheTag({ binding: { id: BINDING_2, accountId: ACCOUNT_X }, slot: SLOT }, false),
    ).not.toBe(first);
    expect(
      pddCacheTag({ binding: { id: BINDING_1, accountId: ACCOUNT_Y }, slot: SLOT }, false),
    ).not.toBe(first);
    expect(
      pddCacheTag(
        { binding: { id: BINDING_1, accountId: ACCOUNT_X }, slot: { ...SLOT, pid: 'synthetic-2' } },
        false,
      ),
    ).not.toBe(first);
  });

  it('[AC-B1-06v] no_rebate is tagged by its slot and never meets an attributed tag', () => {
    const none = pddCacheTag({ binding: null, slot: SLOT }, true);
    expect(
      pddCacheTag({ binding: { id: BINDING_1, accountId: ACCOUNT_X }, slot: SLOT }, true),
    ).toBe(none);
    expect(
      pddCacheTag({ binding: { id: BINDING_1, accountId: ACCOUNT_X }, slot: SLOT }, false),
    ).not.toBe(none);
  });

  it('[AC-B1-06v] an open not authorized here gets a tag no stored entry has', () => {
    expect(pddCacheTag(undefined, false)).toBe('unauthorized');
    expect(pddCacheTag(undefined, true)).toBe('unauthorized');
    expect(pddCacheTag({ binding: null, slot: SLOT }, false)).toBe('unauthorized');
  });
});

describe('the filing check that activates a pdd binding (B1-06zt)', () => {
  const APP = 'synthetic-app';
  const USER = '0199a3b4-5c6d-7000-8000-0000000000e1';

  /**
   * An open whose user has no binding when it is judged (so ACCOUNT_X is queried) and an active
   * one of `winner` when the activation reads again.
   */
  async function open(winner: string) {
    const writes: string[] = [];
    let bindingReads = 0;
    const driver = new DummyDriver();
    const connection = await driver.acquireConnection();
    connection.executeQuery = async <Row>(query: CompiledQuery) => {
      const { sql } = query;
      const rows = (values: readonly unknown[]) => ({ rows: values as Row[] });
      if (/^(insert|update|delete)/.test(sql)) {
        writes.push(sql);
        return rows([]);
      }
      if (sql.includes('from "union_bindings"')) {
        bindingReads += 1;
        return rows(
          bindingReads === 1
            ? []
            : [{ id: BINDING_1, status: 'active', union_account_id: winner, row_version: 0 }],
        );
      }
      if (sql.includes('from "union_accounts"')) {
        return rows([{ id: ACCOUNT_X, auth_status: 'active', auth_expires_at: null }]);
      }
      if (sql.includes('from "users"')) return rows([{ id: USER, status: 'active' }]);
      return rows([]);
    };
    driver.acquireConnection = async () => connection;
    const db = new Kysely<DB>({
      dialect: {
        createDriver: () => driver,
        createAdapter: () => new PostgresAdapter(),
        createIntrospector: (handle) => new PostgresIntrospector(handle),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    });
    const warn = vi.fn();
    const pdd = createPddAuthorization({
      db,
      clock: new FixedClock('2032-04-01T00:00:00.000Z'),
      config: { configValue: async () => null },
      attrCodes: { attrCode: async () => 'synth001' },
      pids: {
        getActivePid: async (query: Record<string, unknown>) => ({
          app_id: query['appId'],
          platform: 'pdd',
          pid_scene: query['pidScene'],
          pid: `synthetic-of-${String(query['unionAccountId'] ?? ACCOUNT_X).slice(-2)}`,
          union_account_id: query['unionAccountId'] ?? ACCOUNT_X,
          status: 'active',
        }),
      },
      registry: { get: () => ({ queryPddAuthority: async () => ({ authorized: true }) }) },
      logger: { warn },
      appEnv: 'staging',
      environment: { appEnv: 'staging', apps: { apps: {} }, verifiedPaths: {} },
    } as unknown as PddAuthLinkOpenOptions);
    const owner = {
      link: { app_id: APP, platform: 'pdd', link_id: 'synthetic-link', lk: null },
      identitySnapshot: { user_id: USER, pid: 'synthetic-old', pid_scene: 'self_buy' },
    } as unknown as LinkOpenOwnerResult;
    try {
      const answer = await pdd.authorize({
        caller: { appId: APP, userId: USER, deviceId: null },
        owner,
        noRebate: false,
        client: 'ios',
        installed: 'unknown',
        traceId: 'synthetic-trace',
        executor: db,
      } as unknown as Parameters<typeof pdd.authorize>[0]);
      const events = warn.mock.calls.map(([fields]) => (fields as { event: string }).event);
      return { answer, writes, events, slotPid: pdd.slotPid(owner) };
    } finally {
      await db.destroy();
    }
  }

  it('[AC-B1-06zt-UNIT#24] 激活返回的绑定属于另一个账号：50303，不写备案行，不定位', async () => {
    const other = await open(ACCOUNT_Y);
    expect(other.answer).toEqual({ kind: 'refused', code: 50303 });
    expect(other.writes).toEqual([]);
    expect(other.slotPid).toBeUndefined();
    expect(other.events).toEqual(['linking.open.binding_account_changed']);
  });

  it('[AC-B1-06zt-UNIT#25] 激活返回同一个账号：放行，写所查位的备案，报告同一个位', async () => {
    const same = await open(ACCOUNT_X);
    expect(same.answer).toEqual({ kind: 'allowed' });
    expect(same.writes).toHaveLength(1);
    expect(same.slotPid).toBe('synthetic-of-b1');
    expect(same.events).toEqual([]);
  });
});

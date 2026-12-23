// B1-06zt 源码旁单元测试：新登记的 link 冻结哪个推广位（BR-ATTR-05 细则 ⑦「登记时怎么选」）。
// 不连库：内存驱动按语句应答（Kysely 真实编译 SQL）；推广位端口按「联盟账号 + 场景」查一张表。
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
} from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import type { Platform, UnionPidService } from '../../union/index.ts';
import { openScopedPids, withOpenReads } from './link-open-reads.ts';
import { LinkSlotUnread, resolveOwnSnapshot, resolveSnapshot } from './link-registration.ts';

const APP = 'synthetic-app';
const USER = '0199a3b4-5c6d-7000-8000-00000000000a';
const ACCOUNT_X = '0199a3b4-5c6d-7000-8000-0000000000a1';
const ACCOUNT_Y = '0199a3b4-5c6d-7000-8000-0000000000a2';

type PidReader = Pick<UnionPidService, 'getActivePid'>;
type PidQuery = Parameters<PidReader['getActivePid']>[0];

interface Slot {
  readonly account: string;
  readonly scene: string;
  readonly pid: string;
}

const X_SELF: Slot = { account: ACCOUNT_X, scene: 'self_buy', pid: 'synthetic-x-self' };
const Y_SELF: Slot = { account: ACCOUNT_Y, scene: 'self_buy', pid: 'synthetic-y-self' };
const X_AGENT: Slot = { account: ACCOUNT_X, scene: 'agent', pid: 'synthetic-x-agent' };
const Y_AGENT: Slot = { account: ACCOUNT_Y, scene: 'agent', pid: 'synthetic-y-agent' };

const handles: Kysely<DB>[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((db) => db.destroy()));
});

interface World {
  readonly bindings?: readonly { readonly status: string; readonly union_account_id: string }[];
  /** The platform's earliest registered account. */
  readonly firstAccount?: string;
  /** Active slots, earliest first. */
  readonly slots?: readonly Slot[];
  /** Reads naming an account fail. */
  readonly scopedFail?: boolean;
}

function world(given: World) {
  const statements: string[] = [];
  const driver = new DummyDriver();
  driver.acquireConnection = async () => ({
    executeQuery: async <Row>(query: CompiledQuery) => {
      statements.push(query.sql);
      if (query.sql.includes('from "union_bindings"')) {
        return { rows: [...(given.bindings ?? [])] as Row[] };
      }
      if (query.sql.includes('from "union_accounts"')) {
        const { firstAccount } = given;
        return { rows: (firstAccount === undefined ? [] : [{ id: firstAccount }]) as Row[] };
      }
      throw new Error('unit: unexpected query');
    },
    streamQuery: () => {
      throw new Error('not streamed');
    },
  });
  const db = new Kysely<DB>({
    dialect: {
      createDriver: () => driver,
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (handle) => new PostgresIntrospector(handle),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  handles.push(db);
  const reads: PidQuery[] = [];
  const pids: PidReader = {
    getActivePid: async (query) => {
      reads.push(query);
      if (given.scopedFail === true && query.unionAccountId !== undefined) {
        throw new Error('synthetic slot read failure');
      }
      const slot = (given.slots ?? []).find(
        (one) =>
          one.scene === query.pidScene &&
          (query.unionAccountId === undefined || one.account === query.unionAccountId),
      );
      return (
        slot === undefined
          ? null
          : {
              app_id: query.appId,
              platform: query.platform,
              pid_scene: query.pidScene,
              pid: slot.pid,
              union_account_id: slot.account,
              status: 'active',
            }
      ) as Awaited<ReturnType<PidReader['getActivePid']>>;
    },
  };
  const argsOf = (platform: Platform, userId: string | null, scene: 'detail' | 'agent') => ({
    caller: { appId: APP, userId, deviceId: 'synthetic-device' },
    attrCodes: { attrCode: async () => 'demo000a' },
    pids,
    platform,
    scene,
    agentSessionId: null,
  });
  const deps = {
    db,
    config: { configValue: async () => null },
    clock: new FixedClock('2031-05-06T07:00:00.000Z'),
  };
  const own = (
    platform: Platform = 'pdd',
    userId: string | null = USER,
    scene: 'detail' | 'agent' = 'detail',
  ) => resolveOwnSnapshot(argsOf(platform, userId, scene), deps);
  return { own, argsOf, deps, pids, reads, statements };
}

describe('the slot a new link is registered with (B1-06zt)', () => {
  it.each(['pending_auth', 'active', 'invalid', 'blocked'])(
    '[AC-B1-06zt-UNIT#1] 未释放的绑定（%s）：取绑定所属账号的位，不取全局最早的位',
    async (status) => {
      for (const platform of ['taobao', 'pdd'] as const) {
        const w = world({
          bindings: [
            { status: 'released', union_account_id: ACCOUNT_X },
            { status, union_account_id: ACCOUNT_Y },
          ],
          firstAccount: ACCOUNT_X,
          slots: [X_SELF, Y_SELF],
        });
        expect(await w.own(platform)).toMatchObject({
          user_id: USER,
          platform,
          pid: Y_SELF.pid,
          pid_scene: 'self_buy',
          attr_code: 'demo000a',
        });
      }
    },
  );

  it('[AC-B1-06zt-UNIT#2] 没有未释放绑定：先按最早 active self_buy 位所属账号，再按最早登记的账号', async () => {
    for (const bindings of [[], [{ status: 'released', union_account_id: ACCOUNT_X }]]) {
      const bySlot = world({
        bindings,
        firstAccount: ACCOUNT_X,
        slots: [Y_SELF, X_SELF, X_AGENT, Y_AGENT],
      });
      expect((await bySlot.own('pdd', USER, 'agent')).pid).toBe(Y_AGENT.pid);
      const byAccount = world({ bindings, firstAccount: ACCOUNT_Y, slots: [X_AGENT, Y_AGENT] });
      expect((await byAccount.own('pdd', USER, 'agent')).pid).toBe(Y_AGENT.pid);
    }
  });

  it('[AC-B1-06zt-UNIT#3] 所用账号在该场景没有位、或一个账号都没有：pid 记空，不借别的账号的位', async () => {
    const other = world({
      bindings: [{ status: 'active', union_account_id: ACCOUNT_Y }],
      slots: [X_SELF],
    });
    expect((await other.own()).pid).toBeNull();
    const none = world({ slots: [X_AGENT] });
    expect((await none.own('pdd', USER, 'agent')).pid).toBeNull();
  });

  it('[AC-B1-06zt-UNIT#4] 游客与京东不分账号：取该场景的位，不读绑定', async () => {
    const bindings = [{ status: 'active', union_account_id: ACCOUNT_Y }];
    for (const [platform, userId] of [
      ['pdd', null],
      ['taobao', null],
      ['jd', USER],
    ] as const) {
      const w = world({ bindings, slots: [X_SELF, Y_SELF] });
      expect((await w.own(platform, userId)).pid).toBe(X_SELF.pid);
      expect(w.statements).toEqual([]);
      expect(w.reads.map((read) => read.unionAccountId)).toEqual([undefined]);
    }
  });

  it('[AC-B1-06zt-UNIT#5] 全局那次读取恰好属于所用账号时直接用，不再按账号读', async () => {
    const w = world({
      bindings: [{ status: 'active', union_account_id: ACCOUNT_X }],
      slots: [X_SELF, Y_SELF],
    });
    expect((await w.own()).pid).toBe(X_SELF.pid);
    expect(w.reads.map((read) => read.unionAccountId)).toEqual([undefined]);
  });

  it('[AC-B1-06zt-UNIT#6] 在一次打开里：取事务前按账号预读的那个值，即转链所用的同一个值', async () => {
    const slots = [X_SELF];
    const w = world({ bindings: [{ status: 'active', union_account_id: ACCOUNT_X }], slots });
    const pids = openScopedPids(w.pids);
    const base = {
      appId: APP,
      platform: 'pdd' as const,
      pidScene: 'self_buy' as const,
      purpose: 'convert' as const,
    };
    const resolved = await withOpenReads(
      async () => {
        await pids.getActivePid(base);
        // The slot is replaced between the two pre-reads.
        slots[0] = { ...X_SELF, pid: 'synthetic-x-self-2' };
        await pids.getActivePid({ ...base, unionAccountId: ACCOUNT_X });
      },
      () => resolveOwnSnapshot({ ...w.argsOf('pdd', USER, 'detail'), pids }, w.deps),
    );
    expect(resolved.pid).toBe('synthetic-x-self-2');
    expect(w.reads).toHaveLength(2);
  });

  it('[AC-B1-06zt-UNIT#7] 按账号读位失败：打开里报 LinkSlotUnread，出卡登记里照原错误抛出', async () => {
    const w = world({
      bindings: [{ status: 'active', union_account_id: ACCOUNT_Y }],
      slots: [X_SELF, Y_SELF],
      scopedFail: true,
    });
    const inOpen = withOpenReads(
      async () => {},
      () => w.own(),
    );
    await expect(inOpen).rejects.toBeInstanceOf(LinkSlotUnread);
    await expect(inOpen).rejects.toMatchObject({ platform: 'pdd' });
    await expect(w.own()).rejects.toThrow('synthetic slot read failure');
  });

  it('[AC-B1-06zt-UNIT#8] 分享用的 resolveSnapshot 不变：不读绑定，取该场景的位', async () => {
    const w = world({
      bindings: [{ status: 'active', union_account_id: ACCOUNT_Y }],
      slots: [X_SELF, Y_SELF],
    });
    expect((await resolveSnapshot(w.argsOf('pdd', USER, 'detail'))).pid).toBe(X_SELF.pid);
    expect(w.statements).toEqual([]);
  });
});

import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import { afterEach, expect, vi } from 'vitest';
import { readOwnTaobaoOrderNos } from '../../../../apps/api/src/modules/orders/index.ts';
import type { RightsCommandPort } from '../../../../apps/api/src/modules/orders/application/rights-ports.ts';
import { createOrderSyncRuntime } from '../../../../apps/api/src/modules/orders/worker-runtime.ts';
import {
  FixedClock,
  type JobHandler,
  type JobQueue,
  type ReceivedJob,
  type RootLogger,
} from '../../../../apps/api/src/modules/platform/index.ts';
import type { UnionRegistry } from '../../../../apps/api/src/modules/union/index.ts';
import { memoryLogger } from '../../platform/queue/kit.ts';
import {
  DATAOKE_SECRET,
  TAOBAO_SECRET,
  configured,
  endpoints,
  removeDirectory,
  temporaryDirectory,
} from '../../union/dataoke-wiring/kit.ts';
import { MIN, NOW, iso } from '../manual-sync/kit.ts';
import { pid, type account } from '../wiring/db-kit.ts';

type Account = Awaited<ReturnType<typeof account>>;
type Database = Kysely<DB>;
type Factory = { provide: unknown; useFactory: (...args: unknown[]) => unknown };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// 生产联盟模块使用合成配置，所有请求都交给本用例的内存回包。
async function liveRegistry(db: Database, id: string, clock: FixedClock, logger: RootLogger) {
  const path = '../../../../apps/api/src/modules/union/union.module.ts';
  const mod = (await import(/* @vite-ignore */ new URL(path, import.meta.url).href)) as {
    UNION_QUERY_PID_SOURCE: symbol;
    UNION_REGISTRY: symbol;
    UnionModule: {
      forRoot(
        directory: undefined,
        options: { taobaoOwnOrders: typeof readOwnTaobaoOrderNos },
      ): { providers: Factory[] };
    };
  };
  const { providers } = mod.UnionModule.forRoot(undefined, {
    taobaoOwnOrders: readOwnTaobaoOrderNos,
  });
  const factory = (token: symbol) => providers.find((p) => p.provide === token)!.useFactory;
  factory(mod.UNION_QUERY_PID_SOURCE)(db);
  const directory = await temporaryDirectory();
  try {
    const tb = join(directory, 'synthetic-tb.txt');
    const dtk = join(directory, 'synthetic-dtk.txt');
    const pdd = join(directory, 'synthetic-pdd.txt');
    await writeFile(tb, TAOBAO_SECRET);
    await writeFile(dtk, DATAOKE_SECRET);
    await writeFile(pdd, 'synthetic-pdd-value');
    const config = {
      ...configured(tb, dtk, { PDD_CLIENT_ID: 'synthetic-client', PDD_CLIENT_SECRET_FILE: pdd }),
      taobaoConvertSource: 'dataoke',
      taobaoInviterCode: 'synthetic-inviter',
      taobaoInviterAccountId: id,
    };
    const routes = endpoints().map((e) => ({ ...e, mode: 'live' as const }));
    return (await factory(mod.UNION_REGISTRY)(routes, config, clock, logger)) as UnionRegistry;
  } finally {
    await removeDirectory(directory);
  }
}

export const SLOT = '800817';
export const PDD_SLOT = 'synthetic-detail-pid';

export async function worker(
  db: Database,
  acc: Account,
  clock = new FixedClock(NOW),
  rights?: RightsCommandPort,
) {
  const appId = acc.app_id;
  await pid(db, acc, {
    pid: acc.platform === 'taobao' ? `mm_1001_2002_${SLOT}` : PDD_SLOT,
    site_id: acc.platform === 'taobao' ? '2002' : null,
  });
  const { logger, lines } = memoryLogger('worker');
  const network = vi.fn<typeof fetch>().mockRejectedValue(new Error('missing synthetic reply'));
  vi.stubGlobal('fetch', network);
  const registry = await liveRegistry(db, acc.id, clock, logger);
  const register = vi.fn<(queue: string, handler: JobHandler) => void>();
  const send = vi.fn<JobQueue['send']>(async () => randomUUID());
  const runtime = createOrderSyncRuntime({
    db,
    clock,
    logger,
    queue: { register, send, start: vi.fn(), stop: vi.fn() },
    events: { publish: vi.fn() },
    endpoints: endpoints().map((e) => ({ ...e, mode: 'live' as const })),
    registry,
    ports: {
      quota: (e) => ({ bucketKey: e.quotaKey, tryAcquire: () => true }),
      users: () => ({ findByAttrCode: async () => null }),
      bindings: () => ({ findByRelation: vi.fn() }),
      rightsSync: () => rights ?? { record: vi.fn() },
    },
  });
  // 每个用例有独立的 App 和账号，凭据只对应本用例的账号。
  vi.spyOn(runtime.access, 'queryableAccount').mockResolvedValue(acc.id);
  const handle = register.mock.calls.find(([name]) => name === 'order-sync')![1];
  const window = (kind: 'rights' | 'punish' | 'increment'): ReceivedJob => ({
    id: randomUUID(),
    name: kind === 'increment' ? 'window' : `${kind}.window`,
    queue: 'order-sync',
    attempt: 1,
    payload: {
      app_id: appId,
      platform: acc.platform,
      union_account_id: acc.id,
      query_kind: kind,
      scene: '-',
      window_start: iso(clock.now().getTime() - 10 * MIN),
      window_end: clock.now().toISOString(),
    },
  });
  const reply = (body: unknown) => network.mockImplementation(async () => response(body));
  const warnings = () =>
    lines.filter((line) => (JSON.parse(line) as { level: number }).level >= 40);
  const cursors = () =>
    db.selectFrom('sync_cursors').selectAll().where('app_id', '=', appId).execute();
  const platform = acc.platform;
  return {
    appId,
    platform,
    clock,
    handle,
    network,
    reply,
    registry,
    window,
    lines,
    warnings,
    cursors,
    send,
  };
}

export type Worker = Awaited<ReturnType<typeof worker>>;

export function response(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200 });
}

export function fieldAlert(w: Worker, field: RegExp, hidden: string[]) {
  const warnings = w.warnings();
  const platform = w.platform === 'pdd' ? /pdd|拼多多/i : /taobao|淘宝/i;
  expect(warnings.some((line) => platform.test(line) && field.test(line))).toBe(true);
  for (const value of hidden) expect(warnings.join('\n')).not.toContain(value);
}

export function renewals(w: Worker) {
  const action = /续期|续签|续授权|续约|重新授权|重授权|renew|reauth|re.authori[sz]e/i;
  return w.warnings().filter((line) => /大淘客|dataoke/i.test(line) && action.test(line));
}

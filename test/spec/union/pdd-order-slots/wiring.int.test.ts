import { createTestDatabase } from '@couli/db/testing';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { UnionError } from '../../../../apps/api/src/modules/union/index.ts';
import { readPddOrderSlots } from '../../../../apps/api/src/modules/union/pids/pdd-order-slots.ts';
import {
  UNION_QUERY_PID_SOURCE,
  UnionModule,
} from '../../../../apps/api/src/modules/union/union.module.ts';
import { databaseFixture } from '../../linking/open-pdd-auth/database.ts';
import {
  SECRET,
  configured,
  endpoints,
  observePdd,
  removeDirectory,
  startUnion,
  temporaryDirectory,
} from '../pdd-live-wiring/kit.ts';
import { harness, seedPid } from '../pids/kit.ts';
import { ctx, outcome, success } from './kit.ts';

const database = databaseFixture(createTestDatabase);

// 抓只读 active、限定单一场景或账号、漏掉 app 或平台条件。
it('[AC-B1-38c#14] 按 app 读取所有场景和状态的拼多多推广位', async () => {
  const db = database();
  const h = harness(db);
  const expected: string[] = [];
  for (const status of ['pending', 'active', 'retired'] as const) {
    for (const pid_scene of [
      'self_buy',
      'agent',
      'share',
      'taolijin',
      'fallback',
      'query',
    ] as const) {
      const slot = await seedPid(h, { platform: 'pdd', status, pid_scene });
      expected.push(slot.pid);
    }
  }
  await seedPid(h, { platform: 'jd' });
  await seedPid(h, { platform: 'taobao' });
  await seedPid(harness(db), { platform: 'pdd' });
  const actual = await success(() => readPddOrderSlots(db, h.appId));
  expect([...actual].sort()).toEqual(expected.sort());
});

// 抓模块或 registry 漏传读取器、启动时固定租户，以及缺库时静默放行。
it('[AC-B1-38c#15] staging live 的读取器按调用切换 app，无库时明确拒绝', async () => {
  const db = database();
  const a = harness(db);
  const b = harness(db);
  const first = await seedPid(a, { platform: 'pdd', status: 'retired' });
  const second = await seedPid(b, { platform: 'pdd', status: 'pending' });
  const directory = await temporaryDirectory();
  try {
    const file = join(directory, 'SYN-secret.txt');
    await writeFile(file, SECRET, 'utf8');
    const observed = observePdd();
    const module = UnionModule.forRoot();
    const source = module.providers?.find(
      (p) => typeof p === 'object' && 'provide' in p && p.provide === UNION_QUERY_PID_SOURCE,
    );
    expect(source).toBeDefined();
    const bind = (source as { useFactory: (value: typeof db) => unknown }).useFactory;
    // 与启动夹具共享同一模块闭包，先验证缺库，再模拟 Nest 注入 DB。
    vi.spyOn(UnionModule, 'forRoot').mockReturnValueOnce(module);
    await success(() => startUnion(configured(file), endpoints()));
    const reader = observed.constructor.mock.calls[0]?.[0].orderSlots;
    expect(reader).toBeTypeOf('function');
    const call = { ...ctx, appId: a.appId };
    const result = await outcome(() => reader!(call));
    expect(result.refused).toBeInstanceOf(UnionError);
    expect(result.refused).toMatchObject({ code: 'adapter_unimplemented' });
    bind(db);
    expect(await success(() => reader!(call))).toEqual([first.pid]);
    expect(await success(() => reader!({ ...ctx, appId: b.appId }))).toEqual([second.pid]);
  } finally {
    vi.restoreAllMocks();
    await removeDirectory(directory);
  }
});

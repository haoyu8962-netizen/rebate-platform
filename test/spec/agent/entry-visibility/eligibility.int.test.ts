// The live /v1/config adapter is the boundary: the response and its ETag must be viewer-specific.
import { randomBytes } from 'node:crypto';
import { createDb, destroyDb } from '@couli/db';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  configured,
  harness,
  registerDevice,
  seedConfig,
  session,
  success,
  type Harness,
} from '../../content/config/kit.ts';

let database: Awaited<ReturnType<(typeof import('@couli/db/testing'))['createTestDatabase']>>;
let redis: Awaited<ReturnType<(typeof import('@couli/db/testing'))['acquireTestRedis']>>;
let db: ReturnType<typeof createDb>;
let h: Harness;
const entry = 'agent.entry.visible';
beforeAll(async () => {
  const testing = await import('@couli/db/testing');
  database = await testing.createTestDatabase();
  db = createDb({ connectionString: database.urlFor('couli_app'), max: 4 });
  redis = await testing.acquireTestRedis();
  h = await harness(db, database.urlFor('couli_app'), redis.url);
}, 180_000);
afterAll(async () => {
  try {
    await h?.close();
  } finally {
    try {
      if (db !== undefined) await destroyDb(db);
      await database?.drop();
    } finally {
      await redis?.stop();
    }
  }
});
async function bind(id: string, userId: string) {
  await h.db
    .withSchema('app')
    .updateTable('users')
    .set({
      phone_hmac: randomBytes(32).toString('hex'),
      phone_cipher: Buffer.from('synthetic-bound'),
    })
    .where('app_id', '=', id)
    .where('id', '=', userId)
    .executeTakeFirstOrThrow();
}

it('[AC-B3-03u#1][BR-AI-12] 内测中游客和名单外已绑定账号不可见，基础字典不能强开', async () => {
  const id = await configured(h, {
    'agent.enabled': true,
    'agent.whitelist_only': true,
    'features.flags': { [entry]: true, untouched: true },
  });
  const outsider = await session(h, id, await registerDevice(h, id));
  await bind(id, outsider.user.id);
  for (const headers of [outsider.headers, undefined]) {
    const data = await success(h.app, id, headers);
    expect(data.agent.enabled).toBe(false);
    expect(data.features.flags).toMatchObject({ [entry]: false, untouched: true });
  }
});
it('[AC-B3-03u#2][BR-AI-12] 名单内未绑只收起入口，绑定后能立即展示，切账号时不能复用可见状态', async () => {
  const id = await configured(h, { 'agent.enabled': true });
  const device = await registerDevice(h, id);
  const member = await session(h, id, device);
  const other = await session(h, id, device);
  await seedConfig(h.db, id, { 'agent.whitelist_user_ids': [member.user.id, other.user.id] });
  const before = await success(h.app, id, member.headers);
  expect(before.agent).toMatchObject({ enabled: true, whitelist_only: true });
  await bind(id, member.user.id);
  const after = await success(h.app, id, member.headers);
  const unbound = await success(h.app, id, other.headers);
  expect(unbound.agent.enabled).toBe(true);
  const again = await success(h.app, id, member.headers);
  expect([before, after, unbound, again].map((data) => data.features.flags?.[entry])).toEqual([
    false,
    true,
    false,
    true,
  ]);
  expect(after.agent.enabled).toBe(true);
  expect(after.config_version).not.toBe(before.config_version);
  expect(again.config_version).toBe(after.config_version);
  expect(JSON.stringify(after)).not.toContain(member.user.id);
});

it('[AC-B3-03u#3][BR-AI-12] 全量面向游客和未绑账号，仍尊重主动隐藏和总开关', async () => {
  const open = { 'agent.enabled': true, 'agent.whitelist_only': false };
  const hidden = await configured(h, { ...open, 'features.flags': { [entry]: false } });
  const off = await configured(h, {
    ...open,
    'agent.enabled': false,
    'features.flags': { [entry]: true },
  });
  const plainOff = await configured(h, { ...open, 'agent.enabled': false });
  const noMaster = await configured(h, {
    'agent.whitelist_only': false,
    'features.flags': { [entry]: true },
  });
  const id = await configured(h, open);
  const member = await session(h, id, await registerDevice(h, id));
  const states = await Promise.all([
    success(h.app, hidden),
    success(h.app, off),
    success(h.app, plainOff),
    success(h.app, noMaster),
    success(h.app, id),
    success(h.app, id, member.headers),
  ]);
  expect(states.map((data) => [data.agent.enabled, data.features.flags?.[entry]])).toEqual([
    [true, false],
    [false, false],
    [false, false],
    [false, false],
    [true, true],
    [true, true],
  ]);
});

it('[AC-B3-03u#4][BR-AI-12] 已绑定内测成员尊重显式隐藏，无关开关不影响可见性', async () => {
  async function visible(hide: boolean) {
    const id = await configured(h, {
      'agent.enabled': true,
      'features.flags': hide ? { [entry]: false } : { other: false },
    });
    const member = await session(h, id, await registerDevice(h, id));
    await bind(id, member.user.id);
    await seedConfig(h.db, id, { 'agent.whitelist_user_ids': [member.user.id] });
    const data = await success(h.app, id, member.headers);
    expect(data.agent.enabled).toBe(true);
    return data.features.flags?.[entry];
  }
  expect([await visible(true), await visible(false)]).toEqual([false, true]);
});

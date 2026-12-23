import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import {
  ANSWER,
  GRANTS,
  REASON,
  accepted,
  orderNow,
  orderPath,
  refused,
  seedOrder,
  setup,
  type Scenario,
} from '../../orders/admin-mounts/kit.ts';
import { fixture, NOW, PAID } from '../../orders/claims-submit/kit.ts';
import { closeKit, openKit, type Kit } from '../bind-phone/http-kit.ts';
import { scene } from '../merge-account/kit.ts';
import * as accounts from '../payout-account/kit.ts';
import {
  bounded,
  cooling,
  deletion,
  duringDeletion,
  interleave,
  merged,
  queued,
  response,
  unstored,
  userLock,
} from './race.ts';

let kit: Kit;
let other: accounts.Kit;
beforeAll(async () => {
  kit = await openKit();
  other = await accounts.open(kit.suite.database, kit.suite.server);
  kit.clock.set(NOW);
  other.clock.set(NOW);
}, 180_000);
afterAll(async () => {
  try {
    await accounts.close(other);
  } finally {
    await closeKit(kit);
  }
}, 60_000);

async function claim(disabled = false) {
  const f = await fixture(kit.suite.db, kit.redis);
  const appId = f.subject.app_id;
  if (disabled) {
    await sql`INSERT INTO app.config_items (app_id, key, value, updated_by)
      VALUES (${appId}, 'claims.enabled', 'false'::jsonb, 'fixture')`.execute(f.db);
  }
  const s = await scene(kit, { appId });
  const order = await f.seed();
  const key = randomUUID();
  const body = { platform: order.platform, order_no: order.sub_order_id, paid_date: PAID };
  const send = () => s.post('/v1/orders/claims', body, { key });
  const rows = async () => ({
    claims: await s.db
      .selectFrom('claims')
      .selectAll()
      .where('app_id', '=', appId)
      .where('user_id', '=', s.source)
      .orderBy('id')
      .execute(),
    items: await s.db
      .selectFrom('claim_items')
      .selectAll()
      .where('app_id', '=', appId)
      .where('applicant_user_id', '=', s.source)
      .execute(),
    failures: await f.count({ app_id: appId, user_id: s.source }),
  });
  return { s, key, body, order, send, rows };
}

for (const [n, state] of [
  [34, '冷静期'],
  [35, '并号'],
] as const) {
  it(`[AC-B1-15ze#${n}] 找回等待订单锁时${state}先提交，不受理、不计次、不存结果`, async () => {
    const { s, key, body, rows, send } = await claim();
    const d = await deletion(other, s.appId, s.source);
    const before = await rows();
    const ticket = state === '并号' ? await s.offer() : '';
    const mergeKey = randomUUID();
    const change: () => Promise<{ json<T>(): T }> =
      state === '并号' ? () => s.merge(ticket, { key: mergeKey }) : d.apply;
    const lock = `orders.order_key:${body.platform}:${body.order_no}`;
    const [result, changed] = await interleave(
      s.db,
      (trx) => sql`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))`.execute(trx),
      send,
      change,
    );
    expect(await response(change, changed)).toMatchObject({ code: 0 });
    expect(await response(send, result)).toMatchObject(state === '并号' ? merged : cooling);
    expect(await rows()).toEqual(before);
    await unstored(s.db, s.appId, key);
    if (state === '冷静期') {
      expect(await response(d.cancel)).toMatchObject({ code: 0 });
      expect(await response(send)).toMatchObject({ code: 0 });
      expect((await rows()).claims).toHaveLength(1);
      expect((await rows()).items).toHaveLength(1);
    }
  });
}

for (const [n, code] of [
  [36, 30203],
  [37, 30206],
] as const) {
  it(`[AC-B1-15ze#${n}] 找回遇冷静期，不计次且不存 ${code}，撤回后同键再判`, async () => {
    const { s, key, send, rows } = await claim(code === 30206);
    if (code === 30203) {
      for (let i = 0; i < 5; i++) await s.claim(s.source);
    }
    const before = await rows();
    const subject = { appId: s.appId, uid: s.source };
    const resume = await duringDeletion(other, subject, key, send);
    expect(await rows()).toEqual(before);
    await resume(code);
  });
}

it('[AC-B1-15ze#38] 找回已写入尚未提交，并号应等受理完成后拒绝', async () => {
  const { s, send, order, rows } = await claim();
  const ticket = await s.offer();
  const key = randomUUID();
  const confirm = () => s.merge(ticket, { key });
  const id = randomUUID();
  // 暂占同一子单的唯一键，受理写完申请后在明细处排队。回滚占位，保留真实申请。
  const [accepted, merge] = await interleave(
    s.db,
    async (trx) => {
      await sql`INSERT INTO app.claims
        (id, app_id, user_id, platform, order_no, order_no_type, paid_date, status,
          created_at, updated_at)
        VALUES (${id}, ${s.appId}, ${s.source}, 'jd', ${order.sub_order_id}, 'sub',
          ${PAID}, 'submitted', ${kit.clock.now()}, ${kit.clock.now()})`.execute(trx);
      await sql`INSERT INTO app.claim_items
        (id, app_id, claim_id, applicant_user_id, platform, sub_order_id, order_id, updated_at)
        VALUES (${randomUUID()}, ${s.appId}, ${id}, ${s.source}, 'jd', ${order.sub_order_id},
          ${order.order_id}, ${kit.clock.now()})`.execute(trx);
    },
    send,
    confirm,
    true,
  );
  expect(await response(send, accepted)).toMatchObject({ code: 0 });
  expect(await response(confirm, merge)).toMatchObject({ code: 30411 });
  expect((await rows()).claims).toHaveLength(1);
  expect((await rows()).items).toHaveLength(1);
  expect((await s.user(s.source)).status).toBe('normal');
  await s.ticketKept(ticket);
});

const h = useHarness();

async function adminScene() {
  const admin = await setup({ ...h, db: kit.suite.db.withSchema('app') });
  admin.f.clock.set(kit.clock.now());
  return admin;
}

async function assignment(f: Scenario, uid: string) {
  const caller = await f.caller(GRANTS.reassign);
  const stepUp = await f.stepUp(caller);
  const order = await seedOrder(f);
  const path = orderPath(order.order_id, 'reassign');
  const body = {
    user_id: uid,
    expected_user_id: null,
    expected_locked: order.locked,
    reason: REASON,
  };
  const assign = () => f.post(path, body, { caller, stepUp });
  return { order, assign };
}

// 请求提前应答时也要释放占位，收齐应答后再核对两个操作是否相遇。
async function overlap<A, B>(
  prepare: Parameters<typeof interleave>[1],
  first: () => Promise<A>,
  second?: () => Promise<B>,
) {
  const db = kit.suite.db.withSchema('app');
  let a!: Promise<A>;
  let b: Promise<B> | undefined;
  let waited = false;
  try {
    await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL lock_timeout = '5s'`.execute(trx);
      await prepare(trx);
      a = first();
      waited = await queued(db, a);
      if (second) {
        b = second();
        const alsoWaited = await queued(db, b, waited ? 2 : 1);
        waited = waited && alsoWaited;
      }
    });
  } finally {
    await bounded(Promise.allSettled([a, b]));
  }
  return { first: await a, second: await b, waited };
}

it('[AC-B1-15ze#39] 目标冷静期已写未提交，后台指派应拒绝且订单不变', async () => {
  const f = await adminScene();
  const uid = f.userId;
  const { order, assign } = await assignment(f, uid);
  const result = await overlap(async (trx) => {
    await userLock(f.appId, uid)(trx);
    const now = kit.clock.now();
    await sql`INSERT INTO app.deletion_requests
        (id, app_id, user_id, status, apply_at, cooling_until, balance_snapshot_fen)
        VALUES (${randomUUID()}, ${f.appId}, ${uid}, 'cooling', ${now},
          ${now}::timestamptz + interval '15 days', 0)`.execute(trx);
  }, assign);
  await refused(result.first, 20001, { fields: ['user_id'], reason: 'target_deleting' });
  expect(result.waited).toBe(true);
  expect(await orderNow(f, order.order_id)).toEqual(order);
  expect((await f.state()).assignments).toEqual([]);
});

it('[AC-B1-15ze#40] 目标并号已写未提交，后台指派应拒绝且订单不变', async () => {
  const f = await adminScene();
  const s = await scene(kit, { appId: f.appId });
  const ticket = await s.offer();
  const { order, assign } = await assignment(f, s.source);
  const key = randomUUID();
  const confirm = () => s.merge(ticket, { key });
  // 源账号置为已并号后才吊销会话，暂占会话行使并号停在提交前。
  const result = await overlap(
    (trx) =>
      trx
        .selectFrom('sessions')
        .select('id')
        .where('app_id', '=', s.appId)
        .where('sid', '=', s.session.sid)
        .forUpdate()
        .executeTakeFirstOrThrow(),
    confirm,
    assign,
  );
  expect(await response(confirm, result.first)).toMatchObject({ code: 0 });
  await refused(result.second!, 20001, { fields: ['user_id'], reason: 'target_deleted' });
  expect(result.waited).toBe(true);
  expect(await orderNow(f, order.order_id)).toEqual(order);
  expect((await f.state()).assignments).toEqual([]);
});

it('[AC-B1-15ze#41] 指派已写入尚未提交，并号应等指派完成后拒绝', async () => {
  const f = await adminScene();
  const s = await scene(kit, { appId: f.appId });
  const ticket = await s.offer();
  const { order, assign } = await assignment(f, s.source);
  const key = randomUUID();
  const send = () => s.merge(ticket, { key });
  // 允许指派读取订单并判定目标，等并号到达后才放行订单写入。
  const result = await overlap(
    (trx) => sql`LOCK TABLE ONLY app.orders IN SHARE MODE`.execute(trx),
    assign,
    send,
  );
  await accepted(result.first, ANSWER.reassign);
  expect(await response(send, result.second)).toMatchObject({ code: 30411 });
  expect(result.waited).toBe(true);
  expect(await orderNow(f, order.order_id)).toMatchObject({ user_id: s.source, locked: true });
  expect((await s.user(s.source)).status).toBe('normal');
  await s.ticketKept(ticket);
});

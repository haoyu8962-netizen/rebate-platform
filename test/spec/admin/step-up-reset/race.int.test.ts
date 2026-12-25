import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { row, useHarness, wrongCode } from '../auth/kit.ts';
import { error, lastCode, ME, ok, SEND, setup, STEP } from '../step-up/kit.ts';

const h = useHarness();

async function waiting(pid: number, request: Promise<unknown>) {
  // 用事务外的连接观察本次写锁。没有清零写入时，请求可以直接结束。
  const end = performance.now() + 10_000;
  const done = request.then(
    () => true,
    () => true,
  );
  while (performance.now() < end) {
    const result = await sql`
      SELECT 1 FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'
        AND ${pid} = ANY(pg_blocking_pids(pid))
      LIMIT 1`.execute(h.db);
    if (result.rows.length > 0) return;
    if (await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 20))])) return;
  }
}

async function setupAfterSmsReset() {
  const s = await setup(h);
  await error(await s.step('totp', wrongCode(s.a.secret, s.f.clock)), STEP, 20002);
  expect((await row(h, s.a)).failed_login_count).toBe(1);
  await ok(await s.send(), SEND);
  await ok(await s.step('sms', lastCode(s.f)), STEP);
  expect((await row(h, s.a)).failed_login_count).toBe(0);
  s.f.clock.advanceMs(60_000);
  return s;
}

it('[AC-F1-06zy#7] 短信验证与锁定交错，清零不能覆盖并发提交的第五次失败和锁定时刻', async () => {
  const s = await setupAfterSmsReset();
  await ok(await s.send(), SEND);
  const code = lastCode(s.f);
  await h.db
    .updateTable('admin_users')
    .set({ failed_login_count: 4 })
    .where('id', '=', s.a.id)
    .execute();
  expect((await row(h, s.a)).failed_login_count).toBe(4);

  const until = new Date(s.f.clock.now().getTime() + 1_800_000);
  const { request } = await h.db.transaction().execute(async (trx) => {
    const { pid } = await trx
      .updateTable('admin_users')
      .set({ failed_login_count: 5, locked_until: until })
      .where('id', '=', s.a.id)
      .returning(sql<number>`pg_backend_pid()`.as('pid'))
      .executeTakeFirstOrThrow();
    const request = s.step('sms', code);
    await waiting(pid, request);
    // 先提交放锁，再等请求完成。
    return { request };
  });
  await request;
  expect(await row(h, s.a)).toMatchObject({ failed_login_count: 5, locked_until: until });
  await error(await s.f.read(s.session.admin_token), ME, 10001);
}, 30_000);

it('[AC-F1-06zy#8] 四次失败后短信正确与动态码错误并发，最终只能锁定或重新计一次', async () => {
  const s = await setupAfterSmsReset();
  await h.db
    .updateTable('admin_users')
    .set({ failed_login_count: 4 })
    .where('id', '=', s.a.id)
    .execute();
  await ok(await s.send(), SEND);
  const [, rejected] = await Promise.all([
    s.step('sms', lastCode(s.f)),
    s.step('totp', wrongCode(s.a.secret, s.f.clock)),
  ]);
  await error(rejected, STEP, 20002);
  const { failed_login_count, locked_until } = await row(h, s.a);
  expect([
    { failed_login_count: 5, locked_until: new Date(s.f.clock.now().getTime() + 1_800_000) },
    { failed_login_count: 1, locked_until: null },
  ]).toContainEqual({ failed_login_count, locked_until });
}, 30_000);

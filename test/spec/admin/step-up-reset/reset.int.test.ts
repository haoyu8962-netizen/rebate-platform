import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { wrong } from '../../identity/sms-codes/kit.ts';
import {
  account,
  audits,
  failure,
  fixture,
  login,
  row,
  signedIn,
  totp,
  useHarness,
  wrongCode,
} from '../auth/kit.ts';
import { error, lastCode, ME, ok, SEND, setup, STEP } from '../step-up/kit.ts';

const h = useHarness();
type Scenario = Awaited<ReturnType<typeof setup>>;

async function wrongPassword({ f, a }: Scenario) {
  await failure(
    await f.post('/login', { username: a.username, password: `${a.password}x` }),
    '/login',
    10008,
  );
}

async function wrongTotp({ f, a, step }: Scenario) {
  await error(await step('totp', wrongCode(a.secret, f.clock)), STEP, 20002);
}

async function fourFailures(s: Scenario, smsCode: string, previousCode?: string) {
  const { f, a } = s;
  await wrongPassword(s);
  expect((await row(h, a)).failed_login_count).toBe(1);
  const { login_ticket } = await login(f, a);
  expect((await row(h, a)).failed_login_count).toBe(1);
  await failure(
    await f.post('/totp', { login_ticket, code: wrongCode(a.secret, f.clock) }),
    '/totp',
    20002,
    { reason: 'totp_invalid' },
  );
  expect((await row(h, a)).failed_login_count).toBe(2);
  await wrongTotp(s);
  expect((await row(h, a)).failed_login_count).toBe(3);
  // 错码若碰巧等于上一条已用短信码，会按 20003 处理。
  let bad = wrong(smsCode);
  if (bad === previousCode) bad = smsCode === '000002' ? '000003' : '000002';
  await error(await s.step('sms', bad), STEP, 20002);
  expect(await row(h, a)).toMatchObject({ failed_login_count: 4, locked_until: null });
}

async function fifthFailure(s: Scenario) {
  const until = new Date(s.f.clock.now().getTime() + 1_800_000);
  await wrongTotp(s);
  const locked = await row(h, s.a);
  expect(locked).toMatchObject({ failed_login_count: 5, locked_until: until });
  await error(await s.f.read(s.session.admin_token), ME, 10001);
  return locked;
}

it.each(['totp', 'sms'] as const)(
  '[AC-F1-06zy#1] %s 二次验证成功中断四次混合失败，重新连续失败五次才锁定半小时',
  async (tier) => {
    const s = await setup(h);
    s.f.clock.advanceMs(30_000);
    await ok(await s.send(), SEND);
    const smsCode = lastCode(s.f);
    await fourFailures(s, smsCode);

    const code = tier === 'sms' ? smsCode : totp(s.a.secret, s.f.clock);
    await ok(await s.step(tier, code), STEP);
    expect(await row(h, s.a)).toMatchObject({ failed_login_count: 0, locked_until: null });
    await ok(await s.f.read(s.session.admin_token), ME);

    if (tier === 'sms') {
      s.f.clock.advanceMs(60_000);
      await ok(await s.send(), SEND);
    }
    await fourFailures(s, lastCode(s.f), smsCode);
    await ok(await s.f.read(s.session.admin_token), ME);
    await fifthFailure(s);
  },
  30_000,
);

it('[AC-F1-06zy#2] 锁已到期时成功清零并保留原锁定时刻，再错五次才重新锁定', async () => {
  const s = await setup(h);
  s.f.clock.advanceMs(30_000);
  const expired = new Date(s.f.clock.now().getTime() - 1000);
  await h.db
    .updateTable('admin_users')
    .set({ failed_login_count: 5, locked_until: expired })
    .where('id', '=', s.a.id)
    .execute();
  await ok(await s.f.read(s.session.admin_token), ME);
  await ok(await s.step('totp', totp(s.a.secret, s.f.clock)), STEP);
  expect(await row(h, s.a)).toMatchObject({ failed_login_count: 0, locked_until: expired });
  for (let count = 1; count <= 4; count += 1) {
    await wrongTotp(s);
    expect(await row(h, s.a)).toMatchObject({ failed_login_count: count, locked_until: null });
  }
  await fifthFailure(s);
}, 30_000);

it('[AC-F1-06zy#3] 另一会话成功清零本账号，同应用和其他应用的旁人账号整行不变', async () => {
  const s = await setup(h);
  s.f.clock.advanceMs(30_000);
  const second = await signedIn(s.f, s.a);
  await wrongTotp(s);
  await wrongTotp(s);
  await wrongPassword(s);
  expect((await row(h, s.a)).failed_login_count).toBe(3);
  const b = await account(h, { failed_login_count: 3 });
  const c = await account(h, { app_id: 'other', failed_login_count: 3 });
  const beforeB = await row(h, b);
  const beforeC = await row(h, c);

  s.f.clock.advanceMs(30_000);
  await ok(
    await s.f.post(
      '/step-up',
      { tier: 'totp', code: totp(s.a.secret, s.f.clock) },
      { authorization: `Bearer ${second.admin_token}` },
    ),
    STEP,
  );
  expect((await row(h, s.a)).failed_login_count).toBe(0);
  expect(await row(h, b)).toEqual(beforeB);
  expect(await row(h, c)).toEqual(beforeC);
}, 30_000);

it('[AC-F1-06zy#4] 短信验证清零不改版本和锁定时刻，不新增审计，原登录凭证仍可用', async () => {
  const s = await setup(h);
  await wrongPassword(s);
  await wrongPassword(s);
  const { login_ticket } = await login(s.f, s.a);
  const before = await row(h, s.a);
  expect(before.failed_login_count).toBe(2);
  const auditCount = (await audits(h, s.a)).length;

  await ok(await s.send(), SEND);
  await ok(await s.step('sms', lastCode(s.f)), STEP);
  expect(await row(h, s.a)).toMatchObject({
    failed_login_count: 0,
    row_version: before.row_version,
    locked_until: before.locked_until,
  });
  expect(await audits(h, s.a)).toHaveLength(auditCount);

  s.f.clock.advanceMs(30_000);
  const response = await s.f.post('/totp', { login_ticket, code: totp(s.a.secret, s.f.clock) });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({ code: 0, data: { admin_token: expect.any(String) } });
}, 30_000);

it('[AC-F1-06zy#5] 动态码和短信码成功各清零一次，重放不计数，窗口外错码照常计数', async () => {
  const s = await setup(h);
  const { clock } = s.f;
  clock.advanceMs(30_000);
  // 排除同一组六位数恰好也匹配相邻步长或稍后的校验窗口。
  let code = totp(s.a.secret, clock);
  while ([-1, 1, 2, 3].some((delta) => totp(s.a.secret, clock, delta) === code)) {
    clock.advanceMs(30_000);
    code = totp(s.a.secret, clock);
  }
  await wrongTotp(s);
  await wrongTotp(s);
  expect((await row(h, s.a)).failed_login_count).toBe(2);
  await ok(await s.step('totp', code), STEP);
  expect((await row(h, s.a)).failed_login_count).toBe(0);

  // F1-06zz 已区分窗口内重放和窗口外错码，两个入口共用防重放记录。
  await error(await s.step('totp', code), STEP, 20003, { reason: 'totp_used' });
  expect((await row(h, s.a)).failed_login_count).toBe(0);
  const next = await fixture(h, { probes: true });
  next.clock.set(clock.now());
  const repeat = () => next.post('/step-up', { tier: 'totp', code }, s.headers);
  await error(await repeat(), STEP, 20003, { reason: 'totp_used' });
  expect((await row(h, s.a)).failed_login_count).toBe(0);

  clock.advanceMs(60_000);
  next.clock.set(clock.now());
  await error(await s.step('totp', code), STEP, 20002);
  expect((await row(h, s.a)).failed_login_count).toBe(1);
  await error(await repeat(), STEP, 20002);
  expect((await row(h, s.a)).failed_login_count).toBe(2);

  await ok(await s.send(), SEND);
  const smsCode = lastCode(s.f);
  await ok(await s.step('sms', smsCode), STEP);
  expect((await row(h, s.a)).failed_login_count).toBe(0);
  await wrongTotp(s);
  expect((await row(h, s.a)).failed_login_count).toBe(1);
  await error(await s.step('sms', smsCode), STEP, 20003);
  expect((await row(h, s.a)).failed_login_count).toBe(1);
}, 30_000);

async function expectTotpReset(s: Scenario) {
  s.f.clock.advanceMs(30_000);
  await ok(await s.step('totp', totp(s.a.secret, s.f.clock)), STEP);
  expect((await row(h, s.a)).failed_login_count).toBe(0);
}

it('[AC-F1-06zy#6] 清零后再锁定，两个会话交正确动态码和发短信都被拒，账号整行不变', async () => {
  const s = await setup(h);
  s.f.clock.advanceMs(30_000);
  const second = await signedIn(s.f, s.a);
  await wrongTotp(s);
  expect((await row(h, s.a)).failed_login_count).toBe(1);
  await expectTotpReset(s);

  await ok(await s.send(), SEND);
  await fourFailures(s, lastCode(s.f));
  const locked = await fifthFailure(s);

  s.f.clock.advanceMs(30_000);
  for (const token of [s.session.admin_token, second.admin_token]) {
    const headers = { authorization: `Bearer ${token}` };
    const body = { tier: 'totp', code: totp(s.a.secret, s.f.clock) };
    await error(await s.f.post('/step-up', body, headers), STEP, 10001);
    await error(await s.f.post('/step-up/sms-codes', {}, headers), SEND, 10001);
    expect(await row(h, s.a)).toEqual(locked);
  }
}, 30_000);

it('[AC-F1-06zy#9] 动态码验证清零后，短信二次验证成功不更新账号行', async () => {
  const s = await setup(h);
  await wrongTotp(s);
  expect((await row(h, s.a)).failed_login_count).toBe(1);
  await expectTotpReset(s);

  // 连原值写回也会生成新的行版本，单比业务字段看不出这类写入。
  const snapshot = h.db
    .selectFrom('admin_users')
    .selectAll()
    .select(sql<string>`xmin::text`.as('xmin'))
    .where('id', '=', s.a.id);
  const before = await snapshot.executeTakeFirstOrThrow();
  expect(before.failed_login_count).toBe(0);
  s.f.clock.advanceMs(1000);
  await ok(await s.send(), SEND);
  await ok(await s.step('sms', lastCode(s.f)), STEP);
  expect(await snapshot.executeTakeFirstOrThrow()).toEqual(before);
}, 30_000);

it('[AC-F1-06zy#10] 无待验短信码或未登记验证手机号时保留失败次数，动态码通过后清零', async () => {
  const rejected: Scenario[] = [];
  for (const hasPhone of [true, false]) {
    const s = await setup(h, hasPhone);
    await h.db
      .updateTable('admin_users')
      .set({ failed_login_count: 2 })
      .where('id', '=', s.a.id)
      .execute();
    const response = await s.step('sms', '000000');
    if (hasPhone) await error(response, STEP, 20003);
    else await error(response, STEP, 10003, { reason: 'verify_phone_missing' });
    expect((await row(h, s.a)).failed_login_count).toBe(2);
    rejected.push(s);
  }
  for (const s of rejected) await expectTotpReset(s);
}, 30_000);

import { expect, it } from 'vitest';
import {
  account,
  audits,
  binding,
  failure,
  fixture,
  login,
  row,
  signedIn,
  success,
  totp,
  useHarness,
  validate,
  wrongCode,
  type Account,
  type Fixture,
  type Session,
} from '../auth/kit.ts';
import { expectReplayLog, setVerifyPhone } from './security-log.ts';

const h = useHarness();

// 同一个六位数若还匹配未用的步长，按规则应当通过。只取窗口内三码各异的时刻。
function distinctWindow(f: Fixture, secret: string) {
  while (new Set([-1, 0, 1].map((delta) => totp(secret, f.clock, delta))).size < 3) {
    f.clock.advanceMs(30_000);
  }
}

async function afterLogin() {
  const f = await fixture(h);
  const a = await account(h);
  distinctWindow(f, a.secret);
  await signedIn(f, a);
  const { login_ticket } = await login(f, a);
  return { f, a, login_ticket, secret: a.secret };
}

async function replay(
  f: Fixture,
  a: Account,
  path: '/totp' | '/totp/bind',
  login_ticket: string,
  code: string,
) {
  const before = await row(h, a);
  const logCount = (await audits(h, a)).length;
  const response = await f.post(path, { login_ticket, code });
  expect(response.statusCode).toBe(400);
  expect(response.json()).toMatchObject({
    code: 20003,
    msg: '这个动态码刚刚已经用过，请等验证器换出下一个码后再输入',
  });
  expect(response.json().data).toEqual({ reason: 'totp_used' });
  expect(response.json()).not.toHaveProperty('admin_token');
  await validate(response, path);
  expect(await row(h, a)).toMatchObject({
    failed_login_count: before.failed_login_count,
    locked_until: null,
    totp_last_step: before.totp_last_step,
  });
  expect(await audits(h, a)).toHaveLength(logCount);
}

it('[AC-F1-06zz-REPLAY#1] 登录第二步重放：20003 totp_used，不计失败，凭证仍可用', async () => {
  const { f, a, login_ticket } = await afterLogin();
  const number = await setVerifyPhone(h, a.id, 'couli');
  const code = totp(a.secret, f.clock);
  const start = f.lines.length;
  await replay(f, a, '/totp', login_ticket, code);
  expectReplayLog(f.lines.slice(start), a.id, code, a.secret, number);
  f.clock.advanceMs(30_000);
  const response = await f.post('/totp', { login_ticket, code: totp(a.secret, f.clock) });
  expect((await success<Session>(response, '/totp')).admin_token).toBeTypeOf('string');
}, 30_000);

async function pendingBinding() {
  const f = await fixture(h);
  const a = await account(h, {
    totp_secret_cipher: null,
    totp_bound_at: null,
    failed_login_count: 2,
  });
  const { login_ticket } = await login(f, a, 'bind_totp');
  const { totp_secret } = await binding(f, login_ticket);
  distinctWindow(f, totp_secret);
  // 正常绑定成功即结束该步骤，重置又会清掉已用步长。模拟已记步长、尚未写入绑定的状态。
  await h.db
    .updateTable('admin_users')
    .set({ totp_last_step: BigInt(Math.floor(f.clock.now().getTime() / 30_000)) })
    .where('id', '=', a.id)
    .execute();
  return { f, a, login_ticket, secret: totp_secret };
}

it('[AC-F1-06zz-REPLAY#2] 首次绑定重放', async () => {
  const { f, a, login_ticket, secret: totp_secret } = await pendingBinding();
  const number = await setVerifyPhone(h, a.id, 'couli');
  const code = totp(totp_secret, f.clock);
  const start = f.lines.length;
  await replay(f, a, '/totp/bind', login_ticket, code);
  expectReplayLog(f.lines.slice(start), a.id, code, totp_secret, number);
  expect(await row(h, a)).toMatchObject({
    totp_bound_at: null,
    totp_secret_cipher: null,
    failed_login_count: 2,
  });
  f.clock.advanceMs(30_000);
  const response = await f.post('/totp/bind', { login_ticket, code: totp(totp_secret, f.clock) });
  expect((await success<Session>(response, '/totp/bind')).admin_token).toBeTypeOf('string');
  expect((await row(h, a)).totp_bound_at).toEqual(f.clock.now());
}, 30_000);

it('[AC-F1-06zz-REPLAY#3] 已有 4 次失败时，连续重放 3 次不锁定，之后一次真错码才锁', async () => {
  const { f, a, login_ticket } = await afterLogin();
  await h.db
    .updateTable('admin_users')
    .set({ failed_login_count: 4 })
    .where('id', '=', a.id)
    .execute();
  const code = totp(a.secret, f.clock);
  for (let i = 0; i < 3; i += 1) {
    await replay(f, a, '/totp', login_ticket, code);
    expect(await row(h, a)).toMatchObject({ failed_login_count: 4, locked_until: null });
  }
  const until = new Date(f.clock.now().getTime() + 1_800_000);
  const wrong = await f.post('/totp', { login_ticket, code: wrongCode(a.secret, f.clock) });
  await failure(wrong, '/totp', 10009, { locked_until: until.toISOString() });
  expect(await row(h, a)).toMatchObject({ failed_login_count: 5, locked_until: until });
}, 30_000);

it('[AC-F1-06zz-REPLAY#4] 更早步长的码也算已用', async () => {
  const { f, a, login_ticket } = await afterLogin();
  const previous = totp(a.secret, f.clock, -1);
  expect(previous).not.toBe(totp(a.secret, f.clock));
  await replay(f, a, '/totp', login_ticket, previous);
}, 30_000);

it('[AC-F1-06zz-REPLAY#8] 已锁定的账号交重放的码，登录第二步与首次绑定都先回 10009', async () => {
  for (const path of ['/totp', '/totp/bind'] as const) {
    const { f, a, login_ticket, secret } =
      path === '/totp' ? await afterLogin() : await pendingBinding();
    await h.db
      .updateTable('admin_users')
      .set({ failed_login_count: 4 })
      .where('id', '=', a.id)
      .execute();
    const code = totp(secret, f.clock);
    await replay(f, a, path, login_ticket, code);
    expect(await row(h, a), path).toMatchObject({ failed_login_count: 4, locked_until: null });

    const until = new Date(f.clock.now().getTime() + 1_800_000);
    const wrong = await f.post(path, { login_ticket, code: wrongCode(secret, f.clock) });
    await failure(wrong, path, 10009, { locked_until: until.toISOString() });
    const locked = { failed_login_count: 5, locked_until: until };
    expect(await row(h, a), path).toMatchObject(locked);

    // 仍在同一步长内，错开一秒也能发现重放意外延长锁定。
    f.clock.advanceMs(1_000);
    expect(totp(secret, f.clock), path).toBe(code);
    const response = await f.post(path, { login_ticket, code });
    await failure(response, path, 10009, { locked_until: until.toISOString() });
    expect(JSON.stringify(response.json()), path).not.toContain('totp_used');
    expect(await row(h, a), path).toMatchObject(locked);
  }
}, 30_000);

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
  return { f, a, login_ticket };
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
  await replay(f, a, '/totp', login_ticket, totp(a.secret, f.clock));
  f.clock.advanceMs(30_000);
  const response = await f.post('/totp', { login_ticket, code: totp(a.secret, f.clock) });
  expect((await success<Session>(response, '/totp')).admin_token).toBeTypeOf('string');
}, 30_000);

it('[AC-F1-06zz-REPLAY#2] 首次绑定重放', async () => {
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
  await replay(f, a, '/totp/bind', login_ticket, totp(totp_secret, f.clock));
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

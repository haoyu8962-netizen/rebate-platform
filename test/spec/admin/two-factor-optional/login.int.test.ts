import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { setup, text, ticketGone } from '../admins-write/kit.ts';
import { login, useHarness, wrongCode } from '../auth/kit.ts';
import {
  change,
  disableOther,
  exchange,
  open,
  passwordSession,
  passwordTicket,
  result,
  sessionTicket,
  switched,
} from './kit.ts';

const h = useHarness();

async function ready() {
  const f = await setup(h);
  const a = await f.target();
  await disableOther(f, a);
  return { f, a };
}

it('[AC-B1-34x#2] 默认开启，只有关闭的账号可以不绑定任何第二因子凭密码登录', async () => {
  const f = await setup(h);
  const a = await f.target({ bound: false });
  const b = await f.target({ bound: false });
  expect(await f.row(a.id)).toHaveProperty('login_2fa_enabled', true);
  await h.db
    .updateTable('admin_users')
    .set({ totp_secret_cipher: null })
    .where('id', 'in', [a.id, b.id])
    .execute();
  await disableOther(f, a);
  result(await f.post('/login', { username: a.username, password: a.password + 'x' }), 401, 10008);
  const token = await passwordSession(f, a);
  expect(switched(await f.read(token))).toMatchObject({ admin_id: a.id });
  await login(f, b, 'bind_totp');
});

it('[AC-B1-34x#3] 关闭后同一登录凭证并发兑换只能成功一次，用过后回 10001', async () => {
  const { f, a } = await ready();
  const ticket = await passwordTicket(f, a);
  const logins = async () => (await f.audits('admin.login')).filter((log) => log.admin_id === a.id);
  expect(await logins()).toHaveLength(0);
  const replies = await Promise.all([exchange(f, ticket), exchange(f, ticket)]);
  const [first, second] = replies.sort((x, y) => x.statusCode - y.statusCode);
  expect(switched(first!)).toHaveProperty('admin_token');
  ticketGone(second!);
  ticketGone(await exchange(f, ticket));
  const records = await logins();
  expect(records).toHaveLength(1);
  const token = first!.json<{ data: { admin_token: string } }>().data.admin_token;
  expect(text(records)).not.toContain(ticket);
  expect(text(records)).not.toContain(token);
});

it('[AC-B1-34x#4] 关闭后登录凭证满五分钟即失效', async () => {
  const { f, a } = await ready();
  const ticket = await passwordTicket(f, a);
  f.clock.advanceMs(300_000);
  ticketGone(await exchange(f, ticket));
});

it('[AC-B1-34x#5] 别人用于动态码的登录凭证不能换会话，即使本账号已关闭', async () => {
  const { f, a } = await ready();
  const own = await passwordTicket(f, a);
  const other = await login(f, f.actor);
  ticketGone(await exchange(f, other.login_ticket));
  expect(switched(await f.read(await open(f, own)))).toHaveProperty('admin_id', a.id);
});

it('[AC-B1-34x#6] 换会话拒绝夹带另一账号编号，两张有效凭证只能各自登录原账号', async () => {
  const { f, a } = await ready();
  const b = await f.target();
  await disableOther(f, b);
  const first = await passwordTicket(f, a);
  const second = await passwordTicket(f, b);
  const invalid = await f.post('/session', { login_ticket: first, admin_id: b.id });
  expect(result(invalid, 400, 20001)).toHaveProperty('fields', ['admin_id']);
  expect(switched(await f.read(await open(f, first)))).toHaveProperty('admin_id', a.id);
  expect(switched(await f.read(await open(f, second)))).toHaveProperty('admin_id', b.id);
});

it('[AC-B1-34x#7] 关闭后初始密码仍须先改，改完直接换会话，开启的账号仍须绑定', async () => {
  const f = await setup(h);
  const off = await f.onInitialPassword();
  const on = await f.onInitialPassword();
  await disableOther(f, off);
  for (const a of [off, on]) {
    const { login_ticket } = await login(f, a, 'change_password');
    ticketGone(await exchange(f, login_ticket));
    const new_password = randomBytes(24).toString('base64url');
    const changed = await f.post('/password', { login_ticket, new_password });
    if (a === off) {
      const token = await open(f, sessionTicket(f, changed));
      expect(switched(await f.read(token))).toHaveProperty('admin_id', a.id);
    } else {
      expect(switched(changed)).toHaveProperty('next', 'bind_totp');
    }
    expect(await f.row(a.id)).toHaveProperty('password_must_change', false);
    result(await f.post('/login', { username: a.username, password: a.password }), 401, 10008);
  }
});

it('[AC-B1-34x#8] 已过锁定期的关闭账号凭密码登录完成，清零失败次数并清空锁定时间', async () => {
  const { f, a } = await ready();
  const expired = new Date(f.clock.now().getTime() - 1_000);
  await h.db
    .updateTable('admin_users')
    .set({ failed_login_count: 5, locked_until: expired })
    .where('id', '=', a.id)
    .execute();
  expect(await f.row(a.id)).toMatchObject({ failed_login_count: 5, locked_until: expired });
  await passwordSession(f, a);
  expect(await f.row(a.id)).toMatchObject({ failed_login_count: 0, locked_until: null });
});

it('[AC-B1-34x#9] 关闭后仍锁定的账号输入正确密码回 10009，不发登录凭证', async () => {
  const f = await setup(h);
  const lockedUntil = new Date(f.clock.now().getTime() + 1_800_000).toISOString();
  const a = await f.target({ lockedUntil });
  await disableOther(f, a);
  const answer = await f.post('/login', { username: a.username, password: a.password });
  expect(result(answer, 403, 10009)).toEqual({ locked_until: lockedUntil });
});

it('[AC-B1-34x#10] 领到 session 凭证后账号被锁，兑换仍回 10009 且不给会话', async () => {
  const { f, a } = await ready();
  const ticket = await passwordTicket(f, a);
  const locked = new Date(f.clock.now().getTime() + 1_800_000);
  await h.db
    .updateTable('admin_users')
    .set({ failed_login_count: 5, locked_until: locked })
    .where('id', '=', a.id)
    .execute();
  expect(result(await exchange(f, ticket), 403, 10009)).toEqual({
    locked_until: locked.toISOString(),
  });
});

it('[AC-B1-34x#11] 关闭不豁免错码计数，密码和二次验证合计错五次锁定半小时', async () => {
  // BR-ID-34「锁定照旧」按编排裁定保守解释，主动提交的错误二次验证码同样计数。
  const { f, a } = await ready();
  const token = await passwordSession(f, a);
  result(await f.post('/login', { username: a.username, password: a.password + 'x' }), 401, 10008);
  for (let count = 2; count <= 5; count++) {
    const answer = await f.post(
      '/step-up',
      { method: 'totp', code: wrongCode(a.secret, f.clock) },
      { authorization: `Bearer ${token}` },
    );
    result(answer, 400, 20002);
    expect(await f.row(a.id)).toMatchObject({
      failed_login_count: count,
      locked_until: count === 5 ? new Date(f.clock.now().getTime() + 1_800_000) : null,
    });
  }
  result(await f.read(token), 401, 10001);
});

it('[AC-B1-34x#12] 重新开启时没绑定过第二因子，旧密码会话失效，下次先绑定', async () => {
  const f = await setup(h);
  const a = await f.target({ bound: false });
  await disableOther(f, a);
  const token = await passwordSession(f, a);
  f.clock.advanceMs(1_000);
  expect(switched(await change(f, token, 'enable'))).toEqual({});
  result(await f.read(token), 401, 10001);
  f.clock.advanceMs(1_000);
  await login(f, a, 'bind_totp');
});

it('[AC-B1-34x#29] 直接登录凭证兑换时重读所属账号的开关，不能沿用发证时的关闭状态', async () => {
  const { f, a } = await ready();
  const ticket = await passwordTicket(f, a);
  // 单改数据库状态，排除开关接口主动撤销旧凭证的影响。
  await sql`update app.admin_users set login_2fa_enabled = true
            where id = ${a.id}`.execute(h.db);
  expect(await f.row(a.id)).toHaveProperty('login_2fa_enabled', true);
  ticketGone(await exchange(f, ticket));
});

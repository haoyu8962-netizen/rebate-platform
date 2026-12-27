import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createAdminStepUpGate } from '../../../../apps/api/src/modules/admin/application/permission-guard.ts';
import { createAdminRevocations } from '../../../../apps/api/src/modules/admin/infra/admin-revocations.ts';
import { grant, type Seed } from '../accounts/kit.ts';
import { alive, dead, setup, ticketGone, type Setup } from '../admins-write/kit.ts';
import { login, signedIn, totp, useHarness } from '../auth/kit.ts';
import { redisOf } from '../step-up/kit.ts';
import { sessionId } from '../step-up-tiers/kit.ts';
import {
  change,
  disableOther,
  exchange,
  passwordSession,
  passwordTicket,
  reason,
  switched,
} from './kit.ts';

const h = useHarness();

// 直接复查同一枚已证实可用的二次验证凭证，避免旧会话的 10001 掩盖凭证未作废。
async function checkGrant(f: Setup, a: Seed, token: string) {
  const redis = await redisOf(f);
  const gate = createAdminStepUpGate({
    clock: f.clock,
    redis: redis.namespace('admin-step-up'),
    revocations: createAdminRevocations({ redis: redis.namespace('admin-auth') }),
  });
  const request = {
    traceId: randomUUID(),
    principal: { appId: f.appId, adminId: a.id, sessionId: sessionId(token) },
    tier: 'strict' as const,
    headers: { 'x-step-up-token': await f.issue(a, token) },
  };
  const business = vi.fn(async () => ({ statusCode: 409, body: { code: 20902 } }));
  expect(await gate.run(request, business)).toMatchObject({ statusCode: 409 });
  business.mockClear();
  return async () => {
    await expect(gate.run(request, business)).rejects.toMatchObject({ response: { code: 10003 } });
    expect(business).not.toHaveBeenCalled();
  };
}

it.each([
  { self: true, direction: 'disable' },
  { self: true, direction: 'enable' },
  { self: false, direction: 'disable' },
  { self: false, direction: 'enable' },
] as const)(
  '[AC-B1-34x#25] $direction（本人=$self，代办传大写编号）只作废目标的全部会话、登录及二次验证凭证',
  async ({ self, direction }) => {
    const f = await setup(h);
    const id = `ab${randomUUID().slice(2)}` as ReturnType<typeof randomUUID>;
    const a = await f.target({ id });
    const enabling = direction === 'enable';
    if (enabling) await disableOther(f, a);
    const signIn = async () =>
      enabling ? passwordSession(f, a) : (await signedIn(f, a)).admin_token;
    const first = await signIn();
    f.clock.advanceMs(30_000);
    const second = await signIn();
    const revoked = await checkGrant(f, a, second);
    const ticket = enabling ? await passwordTicket(f, a) : (await login(f, a)).login_ticket;
    f.clock.advanceMs(30_000);
    const caller = self ? first : f.token;
    const step = enabling ? undefined : await f.issue(self ? a : f.actor, caller);
    const target = self ? undefined : a.id.toUpperCase();
    const data = switched(await change(f, caller, direction, target, step));
    if (self) expect(data).toEqual({});
    else expect(data).toEqual(await f.detail(a.id));
    await dead(f, first);
    await dead(f, second);
    await alive(f, f.token);
    await revoked();
    ticketGone(
      enabling
        ? await exchange(f, ticket)
        : await f.post('/totp', { login_ticket: ticket, code: totp(a.secret, f.clock) }),
    );
    f.clock.advanceMs(1_000);
    if (enabling) await login(f, a, 'totp');
    else await passwordSession(f, a);
  },
  30_000,
);

it.each([
  { self: true, direction: 'disable' },
  { self: true, direction: 'enable' },
  { self: false, direction: 'disable' },
  { self: false, direction: 'enable' },
] as const)(
  '[AC-B1-34x#26] $direction（本人=$self）分别审计操作人、小写目标、改后值和代办原因，保留原有验证方式和权限',
  async ({ self, direction }) => {
    const f = await setup(h);
    const id = `cd${randomUUID().slice(2)}` as ReturnType<typeof randomUUID>;
    const a = await f.target({ id, phone: '13800000001' });
    await grant(h, a, f.actor, ['user.list']);
    const enabling = direction === 'enable';
    if (enabling) await disableOther(f, a);
    const own = enabling ? await passwordSession(f, a) : (await signedIn(f, a)).admin_token;
    const actor = self ? a : f.actor;
    const token = self ? own : f.token;
    const step = enabling ? undefined : await f.issue(actor, token);
    const before = await f.row(a.id);
    const target = self ? undefined : a.id.toUpperCase();
    const data = switched(await change(f, token, direction, target, step));
    expect(await f.row(a.id)).toMatchObject({
      login_2fa_enabled: enabling,
      row_version: before.row_version + 1,
      password_hash: before.password_hash,
      status: before.status,
      totp_bound_at: before.totp_bound_at,
      totp_secret_cipher: before.totp_secret_cipher,
      verify_phone_cipher: before.verify_phone_cipher,
      verify_phone_hmac: before.verify_phone_hmac,
    });
    expect(await f.permissionKeys(a.id)).toEqual(['user.list']);
    if (!self) {
      expect(data).toHaveProperty('admin_id', a.id);
      if (enabling) expect(data).not.toHaveProperty('two_factor_off');
      else expect(data).toHaveProperty('two_factor_off', true);
    }
    const logs = await f.audits(`admin_two_factor_${direction}`);
    expect(logs).toHaveLength(1);
    const audit = logs[0]!;
    expect(audit.admin_id).toBe(actor.id);
    expect(audit.target).toBe(`admin_users:${a.id}`);
    expect(audit.after).toHaveProperty('admin_id', a.id);
    if (!self) expect(audit.after).toHaveProperty('reason', reason);
    // 审计快照可以采用库列或接口字段，二者的布尔方向相反。
    const after = audit.after as Record<string, unknown>;
    if ('login_2fa_enabled' in after) expect(after['login_2fa_enabled']).toBe(enabling);
    else expect(after['two_factor_off']).toBe(!enabling);
  },
);

it('[AC-B1-34x#32] 超管先开启再关闭两步验证，原 session 凭证在五分钟内仍然作废', async () => {
  const f = await setup(h);
  const a = await f.target();
  await disableOther(f, a);
  const ticket = await passwordTicket(f, a);
  const issuedAt = f.clock.now().getTime();
  f.clock.advanceMs(1_000);
  switched(await change(f, f.token, 'enable', a.id));
  expect(await f.row(a.id)).toHaveProperty('login_2fa_enabled', true);
  // disableOther 申请新的 strict 凭证时会再推进 30 秒。
  await disableOther(f, a);
  expect(await f.row(a.id)).toHaveProperty('login_2fa_enabled', false);
  expect(f.clock.now().getTime() - issuedAt).toBeLessThan(300_000);
  const response = await exchange(f, ticket);
  ticketGone(response);
  expect(response.json().data).not.toHaveProperty('admin_token');
});

it('[AC-B1-34x#33] 账号停用后重新启用，原 session 凭证在五分钟内仍然作废', async () => {
  const f = await setup(h);
  const a = await f.target();
  await disableOther(f, a);
  const ticket = await passwordTicket(f, a);
  const issuedAt = f.clock.now().getTime();
  f.clock.advanceMs(1_000);
  switched(await f.send('disable', { token: f.token, id: a.id, body: { reason } }));
  expect(await f.row(a.id)).toHaveProperty('status', 'disabled');
  f.clock.advanceMs(1_000);
  switched(await f.send('enable', { token: f.token, id: a.id }));
  expect(await f.row(a.id)).toMatchObject({ status: 'active', login_2fa_enabled: false });
  f.clock.advanceMs(1_000);
  expect(f.clock.now().getTime() - issuedAt).toBeLessThan(300_000);
  const response = await exchange(f, ticket);
  ticketGone(response);
  expect(response.json().data).not.toHaveProperty('admin_token');
});

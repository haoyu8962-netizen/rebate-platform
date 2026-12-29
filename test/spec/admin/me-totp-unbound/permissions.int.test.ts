import { expect, it } from 'vitest';
import { createValidatorCompiler } from '../../../../apps/api/src/modules/platform/validation/index.ts';
import { phone } from '../../identity/sms-codes/kit.ts';
import { expectNoSensitive, type Seed } from '../accounts/kit.ts';
import { setup, type Setup } from '../admins-write/kit.ts';
import { signedIn, totp, useHarness } from '../auth/kit.ts';
import { contract, error, ok } from '../exports/kit.ts';
import { ME, STEP, type Grant, type Me } from '../step-up/kit.ts';
import { change, disableOther, passwordSession, switched } from '../two-factor-optional/kit.ts';

const h = useHarness();

async function readMe(f: Setup, account: Seed, token: string) {
  const response = await f.read(token, ME);
  const cipher = (await f.row(account.id)).totp_secret_cipher;
  const forbidden = [account.secret];
  if (cipher !== null) {
    forbidden.push(cipher.toString(), cipher.toString('hex'), cipher.toString('base64'));
  }
  expectNoSensitive(response.json(), forbidden);
  const me = await ok<Me>(response, ME, 'get');
  expect(me).toMatchObject({
    admin_id: account.id,
    username: account.username,
    is_super: account.expected.is_super,
    verify_phone_masked: account.expected.verify_phone_masked,
  });
  return me;
}

function stepUp(f: Setup, account: Seed, token: string) {
  // 避开登录或上一次验证已使用的时间步，未绑定时也提交该测试密钥的正确动态码。
  f.clock.advanceMs(30_000);
  return f.post(
    '/step-up',
    { method: 'totp', code: totp(account.secret, f.clock) },
    { authorization: `Bearer ${token}` },
  );
}

it('[AC-B1-34y-ME#1] 已绑定的超管省略标志，只登记手机的本人返回 true，均不泄露密钥', async () => {
  const f = await setup(h);
  // seed 的 bound: false 只清空绑定时间，纯短信账号还需清空密文。
  const sms = await f.target({ bound: false, phone: phone() });
  await h.db
    .updateTable('admin_users')
    .set({ totp_secret_cipher: null })
    .where('id', '=', sms.id)
    .execute();
  await disableOther(f, sms);
  const token = await passwordSession(f, sms);

  const me = await readMe(f, f.actor, f.token);
  expect(me).not.toHaveProperty('totp_unbound');
  expect(me.permissions.length).toBeGreaterThan(0);
  const grant = await ok<Grant>(await stepUp(f, f.actor, f.token), STEP);
  expect(grant).toMatchObject({ tier: 'totp', step_up_token: expect.any(String) });

  const other = await readMe(f, sms, token);
  await error(await stepUp(f, sms, token), 20002, undefined, STEP);
  expect(other).toMatchObject({
    permissions: [],
    two_factor_off: true,
    step_up_waived: true,
    totp_unbound: true,
  });
}, 60_000);

it.each([
  { label: '只有密钥', secret: true, timestamp: false },
  { label: '只有绑定时间', secret: false, timestamp: true },
  { label: '两者都没有', secret: false, timestamp: false },
])(
  '[AC-B1-34y-ME#2] $label 时提示未绑定，动态码不能换取二次验证凭证',
  async ({ secret, timestamp }) => {
    const f = await setup(h);
    const a = await f.target({ bound: timestamp });
    if (!secret) {
      await h.db
        .updateTable('admin_users')
        .set({ totp_secret_cipher: null })
        .where('id', '=', a.id)
        .execute();
    }
    await disableOther(f, a);
    const token = await passwordSession(f, a);
    const me = await readMe(f, a, token);
    await error(await stepUp(f, a, token), 20002, undefined, STEP);
    expect(me).toHaveProperty('totp_unbound', true);
  },
  60_000,
);

it('[AC-B1-34y-ME#3] 同一会话下一次读取就反映超管本人解绑和重新绑定，其他账号始终已绑定', async () => {
  const f = await setup(h);
  await f.target();
  switched(await change(f, f.token, 'disable', undefined, await f.issue()));
  f.clock.advanceMs(1_000);
  const token = await passwordSession(f, f.actor);
  const before = await readMe(f, f.actor, token);
  expect(before).not.toHaveProperty('totp_unbound');

  // 只变更测试库里的绑定资料，保持同一个登录会话和两步验证开关。
  const { totp_secret_cipher: cipher } = await f.row(f.actor.id);
  const update = () => h.db.updateTable('admin_users').where('id', '=', f.actor.id);
  await update().set({ totp_secret_cipher: null, totp_bound_at: null }).execute();
  const unbound = await readMe(f, f.actor, token);
  await error(await stepUp(f, f.actor, token), 20002, undefined, STEP);

  await update().set({ totp_secret_cipher: cipher, totp_bound_at: f.clock.now() }).execute();
  const rebound = await readMe(f, f.actor, token);
  const grant = await ok<Grant>(await stepUp(f, f.actor, token), STEP);
  expect(grant).toMatchObject({ tier: 'totp', step_up_token: expect.any(String) });
  expect(rebound).not.toHaveProperty('totp_unbound');
  expect(unbound).toHaveProperty('totp_unbound', true);
}, 60_000);

it('[AC-B1-34y-ME#4] 权限接口的成功响应契约允许省略标志，提供时只接受布尔值 true', async () => {
  const f = await setup(h);
  const both = await f.target({ phone: phone() });
  const session = await signedIn(f, both);
  const response = await f.read(session.admin_token, ME);
  const data = await ok<Me>(response, ME, 'get');
  expect(data).toEqual({
    admin_id: both.id,
    username: both.username,
    is_super: false,
    verify_phone_masked: both.expected.verify_phone_masked,
    permissions: [],
  });

  const operation = (await contract()).paths[ME]!['get']!;
  const schema = operation.responses['200']!.content['application/json']!.schema;
  const check = createValidatorCompiler()({ schema, httpPart: 'body' });
  const body = response.json();
  for (const value of [false, null, 'true', 1]) {
    expect(check({ ...body, data: { ...data, totp_unbound: value } })).toBe(false);
  }
  expect(check({ ...body, data: { ...data, totp_unbound: true } })).toBe(true);
}, 60_000);

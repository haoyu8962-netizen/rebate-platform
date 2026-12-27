import { sql } from 'kysely';
import { expect, it, vi } from 'vitest';
import { loadConfig } from '../../../../apps/api/src/modules/platform/config/index.ts';
import { detail, page, seed } from '../accounts/kit.ts';
import { alive, setup as accounts, ticketGone } from '../admins-write/kit.ts';
import { factory, row, signedIn, useHarness } from '../auth/kit.ts';
import { advancePastSudoWindow, denied, setup, success } from '../step-up-tiers/kit.ts';
import {
  change,
  exchange,
  forbidden,
  passwordSession,
  passwordTicket,
  result,
  snapshot,
  switched,
} from './kit.ts';

const h = useHarness();
const closedEnvironments = [
  { label: '正式', env: 'prod' },
  { label: '环境缺失', env: undefined },
  { label: '未知环境', env: 'unknown' },
  { label: '预发布', env: 'staging' },
];

// 只替换后台鉴权模块收到的环境名。测试库、Redis、测试密钥仍由测试环境装配，
// 不让平台启动校验先行拒绝未知值，也不启动正式环境的外部服务。
async function inEnvironment<T>(env: string | undefined, create: () => Promise<T>) {
  await factory();
  const modules = new URL('../../../../apps/api/src/modules/', import.meta.url);
  const platform = new URL('platform/platform.module.ts', modules);
  const admin = new URL('admin/admin-auth.module.ts', modules);
  const { APP_CONFIG } = (await import(platform.href)) as { APP_CONFIG: symbol };
  const { AdminAuthModule } = (await import(admin.href)) as {
    AdminAuthModule: { forRoot(options: unknown): { providers: unknown[] } };
  };
  const value: Record<string, unknown> = { ...loadConfig(h.env) };
  if (env === undefined) delete value['appEnv'];
  else value['appEnv'] = env;
  const original = AdminAuthModule.forRoot.bind(AdminAuthModule);
  const mount = vi.spyOn(AdminAuthModule, 'forRoot').mockImplementation((options) => {
    const module = original(options);
    module.providers.push({ provide: APP_CONFIG, useValue: value });
    return module;
  });
  try {
    const f = await create();
    expect(mount).toHaveBeenCalled();
    return f;
  } finally {
    mount.mockRestore();
  }
}

it.each(closedEnvironments)(
  '[AC-B1-34x#13] $label 即使库中已关，仍要第二步，sudo 和 strict 均须验证且不下发豁免字段',
  async ({ env }) => {
    const f = await inEnvironment(env, () => setup(h));
    const a = await seed(h, f.appId, { isSuper: true });
    // 先验证默认列，迁移前在断言处失败，避免向旧表发送引用缺列的 SQL。
    expect(await row(h, a)).toHaveProperty('login_2fa_enabled', true);
    await sql`update app.admin_users set login_2fa_enabled = false
              where id = ${a.id}`.execute(h.db);
    expect(await row(h, a)).toHaveProperty('login_2fa_enabled', false);
    const { admin_token: token } = await signedIn(f, a);
    const me = success(await f.read(token));
    expect(me).not.toHaveProperty('two_factor_off');
    expect(me).not.toHaveProperty('step_up_waived');
    expect(await detail(f, a.id)).not.toHaveProperty('two_factor_off');
    await advancePastSudoWindow(f.clock, () => f.read(token));
    const reveal = await f.send(
      'POST',
      `/admin/v1/users/${f.member.id}/reveal`,
      { field: 'phone', reason: '核验号码' },
      undefined,
      token,
    );
    denied(reveal, { tier: 'sudo' });
    denied(await f.savePermissions(undefined, 0, token), { tier: 'strict' });
  },
);

const refusals = closedEnvironments.flatMap((environment) => [
  { ...environment, who: '本人' },
  { ...environment, who: '超管代办' },
]);

it.each(refusals)(
  '[AC-B1-34x#14] $label $who 关闭回 50301，无 data，不改账号、审计或会话',
  async ({ env, who }) => {
    const f = await inEnvironment(env, () => accounts(h));
    const other = await f.target();
    const session = await signedIn(f, other);
    const target = who === '本人' ? f.actor : other;
    const step = await f.issue();
    const before = await snapshot(f, target);
    const id = who === '本人' ? undefined : target.id;
    const response = await change(f, f.token, 'disable', id, step);
    expect(result(response, 503, 50301)).toBeUndefined();
    expect(response.json()).not.toHaveProperty('data');
    expect(await snapshot(f, target)).toEqual(before);
    await alive(f, f.token);
    await alive(f, session.admin_token);
  },
);

it.each(['local', 'test'])(
  '[AC-B1-34x#15] %s 关闭后密码会话免 sudo 和 strict，权限与审计仍生效',
  async (env) => {
    const f = await inEnvironment(env, () => setup(h));
    const operator = await seed(h, f.appId, { isSuper: true });
    const ordinary = await seed(h, f.appId);
    switched(await change(f, f.token, 'disable', ordinary.id, await f.issue()));
    switched(await change(f, f.token, 'disable', operator.id, await f.issue()));
    f.clock.advanceMs(1_000);
    const token = await passwordSession(f, operator);
    expect(success(await f.read(token))).toMatchObject({
      admin_id: operator.id,
      two_factor_off: true,
      step_up_waived: true,
    });
    const reveal = (bearer: string) =>
      f.send(
        'POST',
        `/admin/v1/users/${f.member.id}/reveal`,
        { field: 'phone', reason: '核验号码' },
        undefined,
        bearer,
      );
    await advancePastSudoWindow(f.clock, () => f.read(token));
    expect(success(await reveal(token))).toMatchObject({ value: f.member.phone });
    success(await f.savePermissions(undefined, 0, token));
    expect((await detail({ ...f, token }, f.target.id)).permissions).toEqual(['user.list']);
    const logs = await h.db
      .selectFrom('audit_logs')
      .select('action')
      .where('admin_id', '=', operator.id)
      .execute();
    expect(logs).toContainEqual({ action: 'user_pii_reveal' });
    expect(logs).toContainEqual({ action: 'admin_permissions_save' });
    const limited = await passwordSession(f, ordinary);
    expect(result(await reveal(limited), 403, 10403)).toEqual(forbidden);
    result(await f.savePermissions(undefined, 1, limited), 403, 10403);
    const missing = await change(f, token, 'enable', ordinary.id, undefined, {});
    expect(result(missing, 400, 20001)).toEqual({ fields: ['reason'] });
  },
);

it('[AC-B1-34x#16] 账号列表、详情和本人信息只为已关闭的账号下发真值', async () => {
  const f = await accounts(h);
  const a = await f.target();
  switched(await change(f, f.token, 'disable', a.id, await f.issue()));
  f.clock.advanceMs(1_000);
  const items = (await page(f)).items;
  for (const who of [a, f.actor]) {
    const item = items.find((entry) => entry.admin_id === who.id);
    expect(item).toBeDefined();
    const token = who === a ? await passwordSession(f, who) : f.token;
    const me = success(await f.read(token));
    for (const view of [item, await detail(f, who.id), me]) {
      if (who === a) expect(view).toHaveProperty('two_factor_off', true);
      else expect(view).not.toHaveProperty('two_factor_off');
    }
    if (who === a) expect(me).toHaveProperty('step_up_waived', true);
    else expect(me).not.toHaveProperty('step_up_waived');
  }
});

it('[AC-B1-34x#17] 测试环境签发的直接登录凭证到正式环境重新判定，拒绝换会话', async () => {
  const f = await accounts(h);
  const a = await f.target();
  switched(await change(f, f.token, 'disable', a.id, await f.issue()));
  f.clock.advanceMs(1_000);
  const ticket = await passwordTicket(f, a);
  const prod = await inEnvironment('prod', () => accounts(h));
  prod.clock.advanceMs(32_000);
  ticketGone(await exchange(prod, ticket));
});

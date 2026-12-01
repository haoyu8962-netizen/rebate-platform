import { expect, it } from 'vitest';
import { seed } from '../accounts/kit.ts';
import { useHarness, signedIn } from '../auth/kit.ts';
import { watchStepUpRedis } from '../guard-any/kit.ts';
import { faultyDb } from '../step-up-commit-unknown/kit.ts';
import { redisOf } from '../step-up/kit.ts';
import {
  advancePastSudoWindow,
  denied,
  issueWithoutRefresh,
  MINUTE,
  sessionId,
  setup,
  success,
} from './kit.ts';

const h = useHarness();

it('[AC-B1-18l#2] 真实 none 写操作不要求、读取或核销二次验证凭证', async () => {
  const watch = watchStepUpRedis();
  try {
    const s = await setup(h);
    const switchPath = '/admin/v1/kill-switches/withdraw.enabled';
    const configPath = '/admin/v1/config-items/withdraw.payout_account_verify_per_day';
    const first = await seed(h, s.appId);
    const second = await seed(h, s.appId);
    const disable = (id: string, step?: string) =>
      s.send('POST', `/admin/v1/admins/${id}/disable`, { reason: '例行停用' }, step);
    await advancePastSudoWindow(s.clock, s.keepAlive);
    watch.touched.mockClear();

    success(await s.send('PUT', switchPath, { value: false, expected_version: 0 }));
    success(await s.send('PUT', configPath, { value: 2, expected_version: 0 }));
    success(await disable(first.id));
    expect(watch.touched).not.toHaveBeenCalled();

    const credential = await issueWithoutRefresh(s, s.issue);
    watch.touched.mockClear();
    success(await s.send('PUT', switchPath, { value: true, expected_version: 1 }, credential));
    success(await s.send('PUT', configPath, { value: 3, expected_version: 1 }, credential));
    success(await disable(second.id, credential));

    expect(watch.touched).not.toHaveBeenCalled();
    success(await s.savePermissions(credential));
  } finally {
    watch.restore();
  }
}, 30_000);

it('[AC-B1-18l#3] 登录开启 180 分钟窗口，窗口外凭证成功后核销并续窗', async () => {
  const s = await setup(h);
  await advancePastSudoWindow(s.clock, s.keepAlive, 179);
  success(await s.reveal());
  s.clock.advanceMs(2 * MINUTE);
  denied(await s.reveal(), { tier: 'sudo' });

  const credential = await issueWithoutRefresh(s, s.issue);
  success(await s.reveal(credential));
  success(await s.reveal());
  denied(await s.savePermissions(credential), { tier: 'strict' });
}, 30_000);

it('[AC-B1-18l#4] 旧会话按签发时刻计算 sudo 窗口，会话活动不会续窗', async () => {
  const s = await setup(h);
  const redis = (await redisOf(s)).namespace('admin-auth');
  const key = `session:${sessionId(s.token)}`;
  const raw = await redis.get(key);
  expect(raw).toBeTypeOf('string');
  const { adminId, appId, expiresAtMs, lastSeenMs } = JSON.parse(raw as string) as {
    adminId: string;
    appId: string;
    expiresAtMs: number;
    lastSeenMs: number;
  };
  await redis.set(key, JSON.stringify({ adminId, appId, expiresAtMs, lastSeenMs }), 1_860);

  await advancePastSudoWindow(s.clock, s.keepAlive, 179);
  success(await s.reveal());
  s.clock.advanceMs(2 * MINUTE);
  denied(await s.reveal(), { tier: 'sudo' });
}, 30_000);

it('[AC-B1-18l#5] HTTP 签发只给本会话续窗且窗口内 sudo 不核销凭证', async () => {
  const s = await setup(h);
  s.clock.advanceMs(30_000);
  const second = await signedIn(s, s.actor);
  const secondToken = second.admin_token;
  await advancePastSudoWindow(s.clock, async () => {
    expect((await s.read(secondToken)).statusCode).toBe(200);
    return s.keepAlive();
  });
  const credential = await s.issue();
  success(await s.reveal(credential));
  success(await s.reveal());
  const url = `/admin/v1/users/${s.member.id}/reveal`;
  const otherSession = await s.send(
    'POST',
    url,
    { field: 'phone', reason: '核验号码' },
    undefined,
    secondToken,
  );
  denied(otherSession, { tier: 'sudo' });
  success(await s.savePermissions(credential));
}, 30_000);

it('[AC-B1-18l#6] strict 每次都验证，拒绝跨会话及重放，并发只成功一次', async () => {
  const s = await setup(h);
  s.clock.advanceMs(30_000);
  const second = await signedIn(s, s.actor);
  const credential = await s.issue();
  denied(await s.savePermissions(), { tier: 'strict' });
  denied(await s.savePermissions(credential, 0, second.admin_token), { tier: 'strict' });
  const requests = [s.savePermissions(credential), s.savePermissions(credential)];
  const responses = await Promise.all(requests);
  const codes = responses.map((response) => response.json().code);
  expect(codes.sort((a, b) => a - b)).toEqual([0, 10003]);
  for (const response of responses) {
    if (response.json().code === 0) success(response);
    else denied(response, { tier: 'strict' });
  }
  denied(await s.savePermissions(credential, 1), { tier: 'strict' });
  denied(await s.savePermissions(undefined, 1), { tier: 'strict' });
  success(await s.savePermissions(await s.issue(), 1));
}, 30_000);

it('[AC-B1-18l#7] strict 首次占用绑定操作，明确失败后只能重试同一操作', async () => {
  const s = await setup(h);
  const switchPath = '/admin/v1/kill-switches/withdraw.auto_payout.enabled';
  const body = { value: false, expected_version: 0 };
  await advancePastSudoWindow(s.clock, s.keepAlive);
  const credential = await issueWithoutRefresh(s, s.issue);
  expect((await s.savePermissions(credential, 9)).json()).toMatchObject({ code: 20902 });
  denied(await s.send('PUT', switchPath, body, credential), { tier: 'strict' });
  denied(await s.reveal(credential), { tier: 'sudo' });
  success(await s.savePermissions(credential));
  success(await s.send('PUT', switchPath, body, await s.issue()));
}, 30_000);

it('[AC-B1-18l#8] strict 提交结果未知时凭证保持占用，过期后必须重新验证', async () => {
  const { db, fault } = faultyDb(h.db);
  const s = await setup({ ...h, db });
  const credential = await s.issue();
  fault.arm('commit_lost', 'admin_permissions_save');
  const outcome = await s.savePermissions(credential).then(
    (response) => response.json().code,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  expect(fault.tripped).toBe(1);
  expect([50001, 'response destroyed before completion']).toContain(outcome);
  denied(await s.savePermissions(credential, 1), { tier: 'strict' });
  s.clock.advanceMs(5 * MINUTE);
  denied(await s.savePermissions(credential, 1), { tier: 'strict' });
  success(await s.savePermissions(await s.issue(), 1));
}, 30_000);

it('[AC-B1-18l#9] 缺验证手机号的发码和签发只给 reason，strict 仍接受动态码凭证', async () => {
  const s = await setup(h);
  const headers = { authorization: `Bearer ${s.token}` };
  denied(await s.post('/step-up/sms-codes', {}, headers), { reason: 'verify_phone_missing' });
  denied(await s.post('/step-up', { method: 'sms', code: '000000' }, headers), {
    reason: 'verify_phone_missing',
  });
  success(await s.savePermissions(await s.issue()));
}, 30_000);

it('[AC-B1-18l#20] 未用过的 strict 凭证在满 5 分钟时失效', async () => {
  const s = await setup(h);
  const live = await s.issue();
  s.clock.advanceMs(5 * MINUTE - 1);
  success(await s.savePermissions(live));

  const expired = await s.issue();
  s.clock.advanceMs(5 * MINUTE);
  denied(await s.savePermissions(expired, 1), { tier: 'strict' });
}, 30_000);

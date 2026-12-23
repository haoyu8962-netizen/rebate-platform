import { expect, it } from 'vitest';
import { audits, row, totp, useHarness } from '../auth/kit.ts';
import { sessionId, setup, success } from '../step-up-tiers/kit.ts';
import { error, ok, redisOf, STEP, type Grant } from '../step-up/kit.ts';
import { expectReplayLog, setVerifyPhone } from './security-log.ts';

const h = useHarness();

it('[AC-F1-06zz-REPLAY#5][AC-F1-06zz-REPLAY#6] 二次验证重放：不签令牌、不计失败、不续 sudo 窗口、不写操作日志', async () => {
  // 包括锁定后的重放，排除同一六位数还匹配其他步长的情形。
  let s = await setup(h);
  while (new Set([-1, 0, 1, 2, 3].map((delta) => totp(s.actor.secret, s.clock, delta))).size < 5) {
    s = await setup(h);
  }
  const { actor, clock, token } = s;
  const number = await setVerifyPhone(h, actor.id, s.appId);
  const redis = (await redisOf(s)).namespace('admin-auth');
  const key = `session:${sessionId(token)}`;
  const verify = (code: string) =>
    s.post('/step-up', { method: 'totp', code }, { authorization: `Bearer ${token}` });

  for (const phase of ['登录后', 'strict 成功后']) {
    const verifiedAt = clock.now().getTime();
    const code = totp(actor.secret, clock);
    await h.db
      .updateTable('admin_users')
      .set({ failed_login_count: 2 })
      .where('id', '=', actor.id)
      .execute();
    const logCount = (await audits(h, actor)).length;
    // 在同一步长内错开一秒，若重放意外续窗，起点将发生变化。
    clock.advanceMs(1_000);
    const start = s.lines.length;
    const response = await verify(code);
    await error(response, STEP, 20003, { reason: 'totp_used' });
    expect(response.json(), phase).toMatchObject({
      msg: '这个动态码刚刚已经用过，请等验证器换出下一个码后再输入',
    });
    expect(response.json().data, phase).toEqual({ reason: 'totp_used' });
    expect(response.json(), phase).not.toHaveProperty('step_up_token');
    expect(await row(h, actor), phase).toMatchObject({ failed_login_count: 2, locked_until: null });
    expect(await audits(h, actor), phase).toHaveLength(logCount);
    expectReplayLog(s.lines.slice(start), actor.id, code, actor.secret, number);
    const session = await redis.get(key);
    expect(session, phase).toBeTypeOf('string');
    expect(JSON.parse(session as string), phase).toHaveProperty('secondFactorAtMs', verifiedAt);

    clock.advanceMs(29_000);
    const grant = await ok<Grant>(await verify(totp(actor.secret, clock)), STEP);
    expect(grant.step_up_token, phase).toBeTypeOf('string');
    if (phase === '登录后') success(await s.savePermissions(grant.step_up_token));
  }

  // 刚通过 strict 的同一码仍在窗口内，已锁定账号的旧会话应先被鉴权拦下。
  await h.db
    .updateTable('admin_users')
    .set({ failed_login_count: 5, locked_until: new Date(clock.now().getTime() + 1_800_000) })
    .where('id', '=', actor.id)
    .execute();
  await error(await verify(totp(actor.secret, clock)), STEP, 10001);
}, 30_000);

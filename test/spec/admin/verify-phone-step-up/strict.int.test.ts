import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { refused, saved, saver } from '../admins-permissions/kit.ts';
import {
  error,
  harness,
  mask,
  ok,
  SEND,
  setup,
  signInAgain,
  smsTo,
  STEP,
  stepOk,
  testPhone,
  wrong,
  type Grant,
  type Setup,
  type VerifyPhone,
} from '../admins-verify-phone/kit.ts';
import { advancePastSudoWindow } from '../step-up-tiers/kit.ts';

const h = harness(createTestDatabase, acquireTestRedis);
const strict = { tier: 'strict' };
const changeAudit = 'admin_verify_phone_change';

async function pending(f: Setup, token: string, phone: string) {
  await ok(await f.call('sendMine', { token, body: { phone } }), 'sendMine');
  return { token, body: { phone, code: f.lastCodeTo(phone) } };
}

it('[AC-B1-34u#1] 登录后首次登记缺凭证时不改账号、不写审计，同一新号验证码配动态码凭证可提交', async () => {
  const f = await setup(h);
  const s = await f.holder();
  const request = await pending(f, s.token, testPhone());
  const before = await f.snapshot();

  await error(await f.call('changeMine', request), 'changeMine', 10003, strict);
  expect(await f.snapshot()).toEqual(before);
  expect(f.storedPhone(await f.row(s.account.id))).toBeNull();

  const result = await ok<VerifyPhone>(
    await f.call('changeMine', { ...request, step: await s.issue() }),
    'changeMine',
  );
  expect(result.verify_phone_masked).toBe(mask(request.body.phone));
  expect(f.storedPhone(await f.row(s.account.id))).toBe(request.body.phone);
  expect(await f.audits(changeAudit)).toHaveLength(1);
});

it('[AC-B1-34u#2] 超管本人换号刚通过二次验证，sudo 窗口内仍须随提交带上凭证', async () => {
  const f = await setup(h);
  const old = testPhone();
  const s = await f.holder({ phone: old, isSuper: true });
  const request = await pending(f, s.token, testPhone(old));
  const step = await s.issue();
  const before = await f.snapshot();

  await error(await f.call('changeMine', request), 'changeMine', 10003, strict);
  expect(await f.snapshot()).toEqual(before);
  expect(f.storedPhone(await f.row(s.account.id))).toBe(old);
  await ok(await f.call('changeMine', { ...request, step }), 'changeMine');
  expect(f.storedPhone(await f.row(s.account.id))).toBe(request.body.phone);
});

it('[AC-B1-34u#3] 换号时二次验证短信只发旧号，凭证配新号验证码提交成功后不能重用', async () => {
  const f = await setup(h);
  const old = testPhone();
  const fresh = testPhone(old);
  const s = await f.holder({ phone: old });
  const request = await pending(f, s.token, fresh);
  await stepOk(await f.smsCode(s.token), SEND);
  expect(f.outbox()).toEqual([smsTo(f.appId, fresh), smsTo(f.appId, old)]);
  const grant = await stepOk<Grant>(await f.stepUp(s.token, 'sms', f.lastCodeTo(old)), STEP);
  expect(grant.tier).toBe('sms');
  expect(f.storedPhone(await f.row(s.account.id))).toBe(old);

  const submit = () => f.call('changeMine', { ...request, step: grant.step_up_token });
  await ok(await submit(), 'changeMine');
  expect(f.storedPhone(await f.row(s.account.id))).toBe(fresh);
  await error(await submit(), 'changeMine', 10003, strict);
  expect(await f.audits(changeAudit)).toHaveLength(1);
});

it('[AC-B1-34u#4] 先验凭证再验新号，错码返回 20002，改对后可沿用凭证，成功才消耗', async () => {
  const f = await setup(h);
  const old = testPhone();
  const s = await f.holder({ phone: old });
  const { token, body } = await pending(f, s.token, testPhone(old));
  const step = await s.issue();
  const before = await f.snapshot();
  const incorrect = { token, body: { ...body, code: wrong(body.code) } };
  await error(await f.call('changeMine', incorrect), 'changeMine', 10003, strict);
  await error(await f.call('changeMine', { ...incorrect, step }), 'changeMine', 20002);
  expect(await f.snapshot()).toEqual(before);
  expect(f.storedPhone(await f.row(s.account.id))).toBe(old);

  await ok(await f.call('changeMine', { token, body, step }), 'changeMine');
  expect(f.storedPhone(await f.row(s.account.id))).toBe(body.phone);
  await error(await f.call('changeMine', { token, body, step }), 'changeMine', 10003, strict);
  expect(await f.audits(changeAudit)).toHaveLength(1);
});

it('[AC-B1-34u#5] 首次登记成功即消耗凭证，即使下一次换号有新的有效验证码也须重新验证', async () => {
  const f = await setup(h);
  const s = await f.holder();
  const first = await pending(f, s.token, testPhone());
  const step = await s.issue();
  await ok(await f.call('changeMine', { ...first, step }), 'changeMine');

  f.clock.advanceMs(60_000);
  const next = await pending(f, s.token, testPhone(first.body.phone));
  await error(await f.call('changeMine', { ...next, step }), 'changeMine', 10003, strict);
  expect(f.storedPhone(await f.row(s.account.id))).toBe(first.body.phone);
  expect(await f.audits(changeAudit)).toHaveLength(1);
  await ok(await f.call('changeMine', { ...next, step: await s.issue() }), 'changeMine');
  expect(f.storedPhone(await f.row(s.account.id))).toBe(next.body.phone);
});

it('[AC-B1-34u#6] 保存权限遇到版本冲突后，凭证不能登记手机号，仍可重试保存权限', async () => {
  const f = await setup(h);
  const request = await pending(f, f.token, testPhone());
  const { id } = await f.target();
  const version = (await f.row(id)).row_version;
  const step = await f.issue();
  const save = saver(f.app);
  const put = (expected: number) =>
    save({
      token: f.token,
      id,
      step,
      body: { permissions: ['user.lookup'], expected_row_version: expected },
    });
  await refused(await put(version + 1), 20902, { resource: 'admin_account' });
  await error(await f.call('changeMine', { ...request, step }), 'changeMine', 10003, strict);
  expect(f.storedPhone(await f.row(f.actor.id))).toBeNull();
  expect(await f.audits(changeAudit)).toEqual([]);
  await saved(await put(version));
  expect(await f.permissionKeys(id)).toEqual(['user.lookup']);
});

it('[AC-B1-34u#7] 登记手机号遇到错码后，凭证不能保存权限，仍可重试登记', async () => {
  const f = await setup(h);
  const { token, body } = await pending(f, f.token, testPhone());
  const { id } = await f.target();
  const step = await f.issue();
  await error(
    await f.call('changeMine', { token, step, body: { ...body, code: wrong(body.code) } }),
    'changeMine',
    20002,
  );
  const save = saver(f.app);
  await refused(
    await save({
      token,
      id,
      step,
      body: { permissions: ['user.lookup'], expected_row_version: (await f.row(id)).row_version },
    }),
    10003,
    strict,
  );
  expect(await f.permissionKeys(id)).toEqual([]);
  await ok(await f.call('changeMine', { token, body, step }), 'changeMine');
  expect(f.storedPhone(await f.row(f.actor.id))).toBe(body.phone);
});

it('[AC-B1-34u#8] sudo 窗口外本人发码、超管代发和代改都免验证，只有本人提交需要 strict', async () => {
  const f = await setup(h);
  await advancePastSudoWindow(f.clock, () => f.read(f.token));
  const mine = await pending(f, f.token, testPhone());
  const { id } = await f.target();
  const phone = testPhone(mine.body.phone);
  await ok(await f.call('sendFor', { token: f.token, id, body: { phone } }), 'sendFor');
  await ok(
    await f.call('changeFor', {
      token: f.token,
      id,
      body: { phone, code: f.lastCodeTo(phone), reason: '本人委托代办登记' },
    }),
    'changeFor',
  );
  expect(f.storedPhone(await f.row(id))).toBe(phone);
  await error(await f.call('changeMine', mine), 'changeMine', 10003, strict);
  expect(f.storedPhone(await f.row(f.actor.id))).toBeNull();
  expect(await f.audits(changeAudit)).toHaveLength(1);
}, 30_000);

it('[AC-B1-34u#9] 同一账号的另一登录会话不能使用本人提交凭证，原会话仍可完成登记', async () => {
  const f = await setup(h);
  const second = await signInAgain(f, f.actor);
  const request = await pending(f, f.token, testPhone());
  const step = await f.issue();
  await error(
    await f.call('changeMine', { ...request, token: second.admin_token, step }),
    'changeMine',
    10003,
    strict,
  );
  expect(await f.audits(changeAudit)).toEqual([]);
  await ok(await f.call('changeMine', { ...request, step }), 'changeMine');
  expect(f.storedPhone(await f.row(f.actor.id))).toBe(request.body.phone);
});

it('[AC-B1-34u#10] 凭证恰满五分钟即失效，后发的新号验证码配新凭证仍有效', async () => {
  const f = await setup(h);
  const step = await f.issue();
  f.clock.advanceMs(60_000);
  const request = await pending(f, f.token, testPhone());
  f.clock.advanceMs(240_000);
  await error(await f.call('changeMine', { ...request, step }), 'changeMine', 10003, strict);
  expect(await f.audits(changeAudit)).toEqual([]);
  await ok(await f.call('changeMine', { ...request, step: await f.issue() }), 'changeMine');
  expect(f.storedPhone(await f.row(f.actor.id))).toBe(request.body.phone);
});

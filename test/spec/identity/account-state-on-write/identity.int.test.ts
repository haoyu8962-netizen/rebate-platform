import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { closeKit, fixture, openKit, type Kit } from '../bind-phone/http-kit.ts';
import {
  audits,
  oldPhones,
  primary,
  sendStepUp,
  verifyStepUp,
} from '../bind-phone-change/http-kit.ts';
import { BIND_PATH, INSTANT, scene, type Scene } from '../merge-account/kit.ts';
import { heldReview, reviewModule } from '../nickname/kit.ts';
import * as accounts from '../payout-account/kit.ts';
import { nickname, patch, personalize, stage } from './profile.ts';
import {
  bounded,
  cooling,
  deletion,
  duringDeletion,
  merged,
  ordered,
  processing,
  response,
  unstored,
  whileHeld,
} from './race.ts';

let kit: Kit;
let other: accounts.Kit;
let review: ReturnType<typeof heldReview> | undefined;
beforeAll(async () => {
  const reviews = await reviewModule();
  const original = reviews.createNicknameReview;
  const spy = vi.spyOn(reviews, 'createNicknameReview').mockImplementation((env) => {
    const normal = original(env);
    return { review: (input) => (review?.port ?? normal).review(input) };
  });
  try {
    kit = await openKit();
  } finally {
    spy.mockRestore();
  }
  other = await accounts.open(kit.suite.database, kit.suite.server);
  other.clock.set(INSTANT);
}, 180_000);
afterAll(async () => {
  try {
    await accounts.close(other);
  } finally {
    await closeKit(kit);
  }
});

async function afterMerge(s: Scene, send: () => Promise<{ json<T>(): T }>) {
  const ticket = await s.offer();
  const key = randomUUID();
  return ordered(s.db, s.source, s.appId, () => s.merge(ticket, { key }), send);
}

it('[AC-B1-15ze#1] 首绑前进入冷静期，撤回后原验证码与原键可绑定', async () => {
  const f = await fixture(kit);
  const key = randomUUID();
  const body = { phone: f.number, code: await f.send() };
  const resume = await duringDeletion(other, f, key, () => f.bind(body, { key }));
  expect(await f.user()).toMatchObject({ phone_hmac: null, phone_cipher: null });
  await resume();
  expect((await f.user()).phone_hmac).toBe(f.hmac());
});

it('[AC-B1-15ze#2] 首绑前并号，原账号不绑定、不核销验证码', async () => {
  const s = await scene(kit);
  const key = randomUUID();
  const phone = '13812340001';
  const code = await s.send(phone);
  const result = await afterMerge(s, () => s.post(BIND_PATH, { phone, code }, { key }));
  expect(result).toMatchObject(merged);
  expect(await s.user(s.source)).toMatchObject({ phone_hmac: null, phone_cipher: null });
  await unstored(s.db, s.appId, key);
  const check = await kit.sms.verifyAndConsume({ app_id: s.appId, phone, purpose: 'bind', code });
  expect(check.code).toBe(0);
});

for (const [n, active] of [
  [3, false],
  [4, true],
] as const) {
  it(`[AC-B1-15ze#${n}] 换绑前注销${active ? '处理中' : '冷静期'}，原号码、验证码和二次验证有效`, async () => {
    const f = await fixture(kit, { bound: true });
    const a = await primary(f);
    const token = await verifyStepUp(f, a, await sendStepUp(f, a, f.own!));
    const code = await f.send();
    const key = randomUUID();
    const send = () => a.bind(f.number, code, token, key);
    const before = await f.user();
    let resume: Awaited<ReturnType<typeof duringDeletion>> | undefined;
    if (active) {
      const result = await whileHeld(f.db, stage(f.appId, f.uid), send);
      expect(await response(send, result)).toMatchObject(processing);
      await unstored(f.db, f.appId, key);
      expect(await f.stillValid(code)).toBe(true);
    } else {
      resume = await duringDeletion(other, f, key, send);
    }
    expect(await f.user()).toMatchObject({
      phone_cipher: before.phone_cipher,
      phone_hmac: before.phone_hmac,
    });
    expect(await oldPhones(f)).toEqual([]);
    expect(await audits(f)).toEqual([]);
    const claims = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as {
      jti: string;
    };
    expect(await kit.redis.namespace('step_up').get(claims.jti)).toBeNull();
    if (resume) {
      await resume();
      expect((await f.user()).phone_hmac).toBe(f.hmac());
    }
  });
}

for (const [n, state] of [
  [5, '冷静期'],
  [6, '处理中'],
  [7, '并号'],
  [8, '审核期间进入冷静期'],
  [9, '注销完成'],
] as const) {
  it(`[AC-B1-15ze#${n}] 改昵称遇${state}，昵称与本月次数不变`, async () => {
    const s = await scene(kit);
    const before = await s.user(s.source);
    const send = () => patch(s);
    let cancel: Awaited<ReturnType<typeof deletion>>['cancel'] | undefined;
    if (state === '并号') {
      expect(await afterMerge(s, send)).toMatchObject(merged);
    } else if (state === '处理中' || state === '注销完成') {
      const result = await whileHeld(s.db, stage(s.appId, s.source, state === '注销完成'), send);
      expect(await response(send, result)).toMatchObject(processing);
    } else {
      const d = await deletion(other, s.appId, s.source);
      cancel = d.cancel;
      if (state === '冷静期') {
        expect(await ordered(s.db, s.source, s.appId, d.apply, send)).toMatchObject(cooling);
      } else {
        review = heldReview();
        const pending = response(send);
        try {
          await bounded(Promise.race([review.reached, pending]));
          expect(await response(d.apply)).toMatchObject({ code: 0 });
        } finally {
          review.answer('pass');
          review = undefined;
          await pending;
        }
        expect(await pending).toMatchObject(cooling);
      }
    }
    expect(await s.user(s.source)).toMatchObject({
      nickname: before.nickname,
      nickname_change_month: before.nickname_change_month,
      nickname_change_count: before.nickname_change_count,
    });
    if (cancel) {
      expect(await response(cancel)).toMatchObject({ code: 0 });
      expect(await response(send)).toMatchObject({ code: 0 });
      expect(await s.user(s.source)).toMatchObject({ nickname, nickname_change_count: 1 });
    }
  });
}

it('[AC-B1-15ze#10] 并号先提交，原账号个性化开关与同意记录不变', async () => {
  const s = await scene(kit);
  expect(await afterMerge(s, () => personalize(s))).toMatchObject(merged);
  expect((await s.user(s.source)).personalization_off).toBe(false);
  expect((await s.snapshot()).consents.filter((r) => r.user_id === s.source)).toEqual([]);
});

for (const [n, operation] of [
  [11, '申请'],
  [12, '撤回'],
] as const) {
  it(`[AC-B1-15ze#${n}] 并号先提交，原账号${operation}注销返回 10002，不建单`, async () => {
    const s = await scene(kit);
    const d = await deletion(other, s.appId, s.source);
    expect(await afterMerge(s, operation === '申请' ? d.apply : d.cancel)).toMatchObject(merged);
    expect((await s.snapshot()).deletions).toEqual([]);
    await unstored(s.db, s.appId, d.key);
    expect(await kit.redis.namespace('step_up').get(d.jti)).toBeNull();
  });
}

it('[AC-B1-15ze#13] 并号前源账号进入冷静期，两账号、身份、会话和并号凭据保持原状', async () => {
  const s = await scene(kit);
  const ticket = await s.offer();
  const d = await deletion(other, s.appId, s.source);
  const before = await s.snapshot();
  const key = randomUUID();
  const send = () => s.merge(ticket, { key });
  expect(await ordered(s.db, s.source, s.appId, d.apply, send)).toMatchObject(cooling);
  const after = await s.snapshot();
  expect(after.users).toEqual(before.users);
  expect(after.oauth).toEqual(before.oauth);
  expect(after.sessions).toEqual(before.sessions);
  expect(after.registrations).toEqual(before.registrations);
  await s.ticketKept(ticket);
  await unstored(s.db, s.appId, key);
  expect(await response(d.cancel)).toMatchObject({ code: 0 });
  expect(await response(send)).toMatchObject({ code: 0, data: { user_id: s.target } });
});

for (const [n, state] of [
  [14, '冷静期'],
  [15, '并号'],
] as const) {
  it(`[AC-B1-15ze#${n}] 无效并号凭据遇${state}，优先返回账号状态且不存 30411`, async () => {
    const s = await scene(kit);
    const key = randomUUID();
    const invalid = randomBytes(32).toString('hex');
    const send = () => s.merge(invalid, { key });
    if (state === '并号') {
      expect(await afterMerge(s, send)).toMatchObject(merged);
    } else {
      const d = await deletion(other, s.appId, s.source);
      expect(await ordered(s.db, s.source, s.appId, d.apply, send)).toMatchObject(cooling);
      await unstored(s.db, s.appId, key);
      expect(await response(d.cancel)).toMatchObject({ code: 0 });
      expect(await response(send)).toMatchObject({ code: 30411 });
      return;
    }
    await unstored(s.db, s.appId, key);
  });
}

it('[AC-B1-15ze#56] 首绑已占用号码遇冷静期，不发并号凭据，撤回后原验证码与原键可用', async () => {
  const s = await scene(kit);
  const d = await deletion(other, s.appId, s.source);
  const key = randomUUID();
  const body = { phone: s.number, code: await s.send() };
  const send = () => s.post(BIND_PATH, body, { key });
  const result = await ordered(s.db, s.source, s.appId, d.apply, send);
  expect(result).toMatchObject(cooling);
  expect(result).not.toHaveProperty('data.merge_ticket');
  await unstored(s.db, s.appId, key);
  expect(await s.user(s.source)).toMatchObject({ phone_hmac: null, phone_cipher: null });
  expect(await response(d.cancel)).toMatchObject({ code: 0 });
  expect(await response(send)).toMatchObject({ code: 30411 });
});

import { afterAll, beforeAll, expect, it } from 'vitest';
import { closeKit, openKit, type Kit } from '../bind-phone/http-kit.ts';
import { INSTANT, scene } from '../merge-account/kit.ts';
import * as accounts from '../payout-account/kit.ts';
import { nickname, patch, personalize } from './profile.ts';
import { bounded, deletion, interleave, ordered, queued, response, userLock } from './race.ts';

let kit: Kit;
let other: accounts.Kit;
beforeAll(async () => {
  kit = await openKit();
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

it('[AC-B1-15ze#42] 对照：等锁期间先申请再撤回注销，改昵称成功', async () => {
  const s = await scene(kit);
  const d = await deletion(other, s.appId, s.source);
  const calls = [d.apply, d.cancel, () => patch(s)];
  const requests: Promise<{ json<T>(): T }>[] = [];
  try {
    await s.db.transaction().execute(async (trx) => {
      await userLock(s.appId, s.source)(trx);
      for (const send of calls) {
        const pending = send();
        requests.push(pending);
        await queued(s.db, pending, requests.length);
      }
    });
  } finally {
    await bounded(Promise.allSettled(requests));
  }
  const results = await Promise.all(requests);
  for (const [index, result] of results.entries()) {
    expect(await response(calls[index]!, result)).toMatchObject({ code: 0 });
  }
  expect((await s.snapshot()).deletions).toMatchObject([{ status: 'cancelled' }]);
  expect((await s.user(s.source)).nickname).toBe(nickname);
});

it('[AC-B1-15ze#43] 对照：改昵称先提交，随后注销成功，修改有效', async () => {
  const s = await scene(kit);
  const d = await deletion(other, s.appId, s.source);
  expect(await ordered(s.db, s.source, s.appId, () => patch(s), d.apply)).toMatchObject({
    code: 0,
  });
  expect((await s.user(s.source)).nickname).toBe(nickname);
  expect((await s.snapshot()).deletions).toMatchObject([{ status: 'cooling' }]);
});

it('[AC-B1-15ze#45] 对照：冷静期内可以切换个性化，当前值与同意记录一致', async () => {
  const s = await scene(kit);
  const d = await deletion(other, s.appId, s.source);
  expect(await response(d.apply)).toMatchObject({ code: 0 });
  expect(await response(() => personalize(s))).toMatchObject({ code: 0 });
  expect((await s.user(s.source)).personalization_off).toBe(true);
  expect((await s.snapshot()).consents).toMatchObject([
    { user_id: s.source, type: 'personalization', accepted: false },
  ]);
});

it('[AC-B1-15ze#46] 对照：两份申请均通过入口，后到的返回同一张注销单', async () => {
  const s = await scene(kit);
  const a = await deletion(other, s.appId, s.source);
  const b = await deletion(other, s.appId, s.source);
  const [one, two] = await interleave(s.db, userLock(s.appId, s.source), a.apply, b.apply);
  const first = await response(a.apply, one);
  expect(first).toMatchObject({ code: 0, data: { status: 'cooling' } });
  expect(await response(b.apply, two)).toMatchObject({ code: 0, data: first.data });
  expect((await s.snapshot()).deletions).toHaveLength(1);
});

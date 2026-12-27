import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { alive, setup } from '../admins-write/kit.ts';
import { signedIn, useHarness, type Response } from '../auth/kit.ts';
import { denied } from '../step-up-tiers/kit.ts';
import {
  change,
  disableOther,
  forbidden,
  passwordSession,
  result,
  snapshot,
  switched,
} from './kit.ts';

const h = useHarness();
const directions = ['disable', 'enable'] as const;

it.each(['本人', '超管代关'])(
  '[AC-B1-34x#18] %s 关闭时即使在 sudo 窗口内也必须带 strict 凭证，否则无改动',
  async (who) => {
    const f = await setup(h);
    const a = await f.target();
    const { admin_token: own } = await signedIn(f, a);
    const before = await snapshot(f, a);
    const response =
      who === '本人' ? await change(f, own, 'disable') : await change(f, f.token, 'disable', a.id);
    denied(response, { tier: 'strict' });
    expect(await snapshot(f, a)).toEqual(before);
    await alive(f, own);
    await alive(f, f.token);
  },
);

it('[AC-B1-34x#19] 超管成功关闭一次即消耗 strict 凭证，重新开启后原凭证不能再关', async () => {
  const f = await setup(h);
  const a = await f.target();
  const step = await f.issue();
  switched(await change(f, f.token, 'disable', a.id, step));
  switched(await change(f, f.token, 'enable', a.id));
  const before = await snapshot(f, a);
  denied(await change(f, f.token, 'disable', a.id, step), { tier: 'strict' });
  expect(await snapshot(f, a)).toEqual(before);
});

const invalidReasons = directions.flatMap((direction) => [
  { direction, label: '缺失', body: {} },
  { direction, label: '空串', body: { reason: '' } },
  { direction, label: '全空白', body: { reason: ' \t\n　' } },
  { direction, label: '超过 200 字', body: { reason: '字'.repeat(201) } },
]);

it.each(invalidReasons)(
  '[AC-B1-34x#20] 超管代办 $direction 原因$label 拒绝且不改账号',
  async ({ direction, body }) => {
    const f = await setup(h);
    const a = await f.target();
    if (direction === 'enable') await disableOther(f, a);
    const step = direction === 'disable' ? await f.issue() : undefined;
    const before = await snapshot(f, a);
    const answer = await change(f, f.token, direction, a.id, step, body);
    expect(result(answer, 400, 20001)).toEqual({ fields: ['reason'] });
    expect(await snapshot(f, a)).toEqual(before);
  },
);

it.each(directions)(
  '[AC-B1-34x#21] 超管不能通过代办接口 %s 自己，拒绝后不写库、不写审计、保留会话',
  async (direction) => {
    const f = await setup(h);
    let bearer = f.token;
    if (direction === 'enable') {
      switched(await change(f, bearer, 'disable', undefined, await f.issue()));
      f.clock.advanceMs(1_000);
      bearer = await passwordSession(f, f.actor);
    }
    const step = direction === 'disable' ? await f.issue() : undefined;
    const before = await snapshot(f, f.actor);
    const answer = await change(f, bearer, direction, f.actor.id, step);
    expect(result(answer, 403, 10403)).toEqual(forbidden);
    expect(await snapshot(f, f.actor)).toEqual(before);
    await alive(f, bearer);
  },
);

it.each(directions)(
  '[AC-B1-34x#22] 普通账号无权代办 %s 他人，检查身份后拒绝且无改动',
  async (direction) => {
    const f = await setup(h);
    const ordinary = await f.target();
    const a = await f.target();
    if (direction === 'enable') await disableOther(f, a);
    const { admin_token: token } = await signedIn(f, ordinary);
    const step = direction === 'disable' ? await f.issue(ordinary, token) : undefined;
    const before = await snapshot(f, a);
    const answer = await change(f, token, direction, a.id, step);
    expect(result(answer, 403, 10403)).toEqual(forbidden);
    expect(await snapshot(f, a)).toEqual(before);
  },
);

it.each(directions)(
  '[AC-B1-34x#23] 超管代办 %s 目标不存在时指出 admin_id，不写审计',
  async (direction) => {
    const f = await setup(h);
    const step = direction === 'disable' ? await f.issue() : undefined;
    const before = await f.audits();
    const answer = await change(f, f.token, direction, randomUUID(), step);
    expect(result(answer, 400, 20001)).toEqual({ fields: ['admin_id'] });
    expect(await f.audits()).toEqual(before);
  },
);

it.each([
  { self: true, direction: 'enable' },
  { self: true, direction: 'disable' },
  { self: false, direction: 'enable' },
  { self: false, direction: 'disable' },
] as const)(
  '[AC-B1-34x#24] 重复 $direction（本人=$self）成功且不写账号和审计，所有登录继续有效',
  async ({ self, direction }) => {
    const f = await setup(h);
    const a = await f.target();
    const off = direction === 'disable';
    if (off) await disableOther(f, a);
    const signIn = async () => (off ? passwordSession(f, a) : (await signedIn(f, a)).admin_token);
    const first = await signIn();
    f.clock.advanceMs(30_000);
    const second = await signIn();
    const step = off ? await f.issue(self ? a : f.actor, self ? first : f.token) : undefined;
    const before = await snapshot(f, a);
    const target = self ? undefined : a.id;
    const answer = await change(f, self ? first : f.token, direction, target, step);
    const data = switched(answer);
    if (self) expect(data).toEqual({});
    else expect(data).toEqual(await f.detail(a.id));
    expect(await snapshot(f, a)).toEqual(before);
    await alive(f, first);
    await alive(f, second);
    await alive(f, f.token);
  },
);

async function waitForBoth(holder: number, requests: Promise<Response>[]) {
  const finished = Promise.race(requests).then(
    () => true,
    () => true,
  );
  const deadline = performance.now() + 5_000;
  let count = 0;
  while (performance.now() < deadline) {
    // 第一个请求等持锁事务，第二个可能在同一行上排在第一个请求后面。
    const { rows } = await sql<{ pid: number }>`
      with recursive waiting(pid) as (
        select pid from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
          and ${holder}::int = any(pg_blocking_pids(pid))
        union
        select a.pid from pg_stat_activity a
        join waiting w on w.pid = any(pg_blocking_pids(a.pid))
        where a.datname = current_database() and a.wait_event_type = 'Lock'
      )
      select pid from waiting`.execute(h.db);
    count = rows.length;
    if (count >= 2 || (await Promise.race([finished, delay(20, false)]))) break;
  }
  expect(count, '两个后台请求都应等待目标账号行锁').toBe(2);
}

it('[AC-B1-34x#34] 两位超管并发关闭同一账号，两次成功只更新一次并写一条审计', async () => {
  const f = await setup(h);
  const other = await f.target({ isSuper: true });
  const { admin_token: token } = await signedIn(f, other);
  const first = await f.issue();
  const second = await f.issue(other, token);
  const a = await f.target();
  const before = await f.row(a.id);
  const requests: Promise<Response>[] = [];
  const holder = await h.db.startTransaction().execute();
  try {
    const { pid } = await holder
      .selectFrom('admin_users')
      .select(sql<number>`pg_backend_pid()`.as('pid'))
      .where('id', '=', a.id)
      .forUpdate()
      .executeTakeFirstOrThrow();
    requests.push(
      Promise.resolve(change(f, f.token, 'disable', a.id, first)),
      Promise.resolve(change(f, token, 'disable', a.id, second)),
    );
    await waitForBoth(pid, requests);
  } finally {
    await holder.rollback().execute();
    await Promise.allSettled(requests);
  }
  for (const response of await Promise.all(requests)) switched(response);
  expect(await f.row(a.id)).toMatchObject({
    row_version: before.row_version + 1,
    login_2fa_enabled: false,
  });
  expect(await f.audits('admin_two_factor_disable')).toMatchObject([
    { target: `admin_users:${a.id}` },
  ]);
}, 30_000);

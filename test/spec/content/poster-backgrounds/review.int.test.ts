import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { picture } from './fixtures.ts';
import {
  APPROVE,
  CONFLICT,
  disable,
  list,
  listed,
  make,
  member,
  otherApp,
  poster,
  REJECT,
  rejected,
  review,
  rows,
  setup,
  signIn,
  tick,
  writesNothing,
} from './kit.ts';

const h = useHarness();
const BLANKS = ['', '   ', ' \t\n ', '\u3000\u3000'];

it.each(['普通账号', '超管'])('[AC-B1-15zg#16] %s上传后自己审核通过即启用', async (kind) => {
  const site = await setup(h);
  const f = kind === '超管' ? await signIn(site, site.owner) : site;
  const pending = await make(f, 'pending');
  const at = tick(f);
  const active = await poster(await review(f, pending.id, APPROVE));
  expect(active).toEqual({
    ...pending,
    status: 'active',
    reviewed_by: f.actor.username,
    reviewed_at: at.toISOString(),
  });
  expect(active).toMatchObject({ uploaded_by: f.actor.username, review_note: null });
  expect(await listed(await list(f))).toMatchObject({
    items: [active],
    active_version: active.version,
  });
  expect((await rows(h, f.appId))[0]).toMatchObject({
    review_result: 'approved',
    reviewed_by: f.actor.username,
    reviewed_by_admin_id: f.actor.id,
    reviewed_at: at,
    review_note: null,
    disabled_at: null,
  });
});

it('[AC-B1-15zg#17] 通过 B 时原来启用的 A 同时停用，A 原来的审核信息不变', async () => {
  const f = await setup(h);
  const a = await make(f, 'active', picture(1));
  const b = await make(f, 'pending', picture(2));
  const other = await member(h, f, ['content.poster']);
  const at = tick(f).toISOString();
  const active = await poster(await review(other, b.id, APPROVE));
  expect(active).toMatchObject({
    status: 'active',
    uploaded_by: f.actor.username,
    reviewed_by: other.actor.username,
    reviewed_at: at,
  });
  const after = await listed(await list(f));
  const replaced = { status: 'disabled', disabled_by: other.actor.username, disabled_at: at };
  expect(after.items).toEqual([active, { ...a, ...replaced }]);
  expect(after.active_version).toBe(b.version);
  const [first, second] = await rows(h, f.appId);
  expect(first).toMatchObject({
    review_result: 'approved',
    reviewed_by_admin_id: f.actor.id,
    disabled_by_admin_id: other.actor.id,
  });
  expect(second).toMatchObject({
    review_result: 'approved',
    uploaded_by_admin_id: f.actor.id,
    reviewed_by: other.actor.username,
    reviewed_by_admin_id: other.actor.id,
    reviewed_at: new Date(at),
    disabled_by_admin_id: null,
    disabled_at: null,
  });
});

it('[AC-B1-15zg#18] 驳回：记下原因、审核人与时间，启用中的那张不变', async () => {
  const f = await setup(h);
  const active = await make(f, 'active', picture(1));
  const pending = await make(f, 'pending', picture(2));
  const at = tick(f);
  const refused = await poster(await review(f, pending.id, REJECT));
  expect(refused).toEqual({
    ...pending,
    status: 'rejected',
    reviewed_by: f.actor.username,
    reviewed_at: at.toISOString(),
    review_note: REJECT.note,
  });
  const after = await listed(await list(f));
  expect(after.items).toEqual([refused, active]);
  expect(after.active_version).toBe(active.version);
});

it('[AC-B1-15zg#48] 由另一个账号驳回：审核人记的是驳回的账号，上传人不变，启用中的那张不停用', async () => {
  const f = await setup(h);
  await make(f, 'active', picture(1));
  const pending = await make(f, 'pending', picture(2));
  const other = await member(h, f, ['content.poster']);
  const at = tick(f);
  expect(await poster(await review(other, pending.id, REJECT))).toMatchObject({
    status: 'rejected',
    uploaded_by: f.actor.username,
    reviewed_by: other.actor.username,
  });
  const untouched = { disabled_by: null, disabled_by_admin_id: null, disabled_at: null };
  const [first, second] = await rows(h, f.appId);
  expect(first).toMatchObject({ version: 1, review_result: 'approved', ...untouched });
  expect(second).toMatchObject({
    version: 2,
    review_result: 'rejected',
    uploaded_by_admin_id: f.actor.id,
    reviewed_by: other.actor.username,
    reviewed_by_admin_id: other.actor.id,
    reviewed_at: at,
    review_note: REJECT.note,
    ...untouched,
  });
});

it('[AC-B1-15zg#19] 通过与驳回的备注都去掉首尾空白后存', async () => {
  const f = await setup(h);
  const note = '看过 了';
  for (const result of ['approved', 'rejected']) {
    const pending = await make(f, 'pending');
    const sent = await review(f, pending.id, { result, note: ` \n${note} \t` });
    expect((await poster(sent, result)).review_note, result).toBe(note);
  }
  const stored = await rows(h, f.appId);
  expect(stored.map((row) => row['review_note'])).toEqual([note, note]);
});

it.each(['active', 'rejected', 'disabled'] as const)(
  '[AC-B1-15zg#20] 已是 %s 的再通过、再驳回都是 20902，什么都没变',
  async (status) => {
    const f = await setup(h);
    const done = await make(f, status);
    tick(f);
    await writesNothing(h, f, async () => {
      for (const body of [APPROVE, REJECT]) {
        await rejected(await review(f, done.id, body), 20902, CONFLICT, body.result);
      }
    });
    expect((await listed(await list(f))).items).toEqual([done]);
  },
);

it('[AC-B1-15zg#21] result 缺失、不在两个取值里、是数字 → 20001 [result]，什么都没写', async () => {
  const f = await setup(h);
  const pending = await make(f, 'pending');
  const { note } = REJECT;
  await writesNothing(h, f, async () => {
    for (const body of [{ note }, { result: 'disabled', note }, { result: 1, note }]) {
      const sent = await review(f, pending.id, body);
      const data = { fields: expect.arrayContaining(['result']) };
      await rejected(sent, 20001, data, JSON.stringify(body));
    }
  });
  expect(await poster(await review(f, pending.id, REJECT))).toMatchObject({ status: 'rejected' });
});

it('[AC-B1-15zg#22] 驳回必须写原因：缺失、空、全空白、201 字 → 20001 [note]；1 字与 200 字可以', async () => {
  const f = await setup(h);
  const pending = await make(f, 'pending', picture(0));
  const notes = [undefined, ...BLANKS, '字'.repeat(201)];
  await writesNothing(h, f, async () => {
    for (const note of notes) {
      const sent = await review(f, pending.id, { result: 'rejected', note });
      const data = { fields: expect.arrayContaining(['note']) };
      await rejected(sent, 20001, data, JSON.stringify(note));
    }
  });
  for (const note of ['差', '字'.repeat(200)]) {
    const next = await make(f, 'pending', picture(1));
    const refused = await poster(await review(f, next.id, { result: 'rejected', note }));
    expect(refused).toMatchObject({ status: 'rejected', review_note: note });
  }
});

it('[AC-B1-15zg#23] 通过时备注可以不带，但不许空、全空白或 201 字 → 20001 [note]', async () => {
  const f = await setup(h);
  const pending = await make(f, 'pending', picture(1));
  await writesNothing(h, f, async () => {
    for (const note of [...BLANKS, '字'.repeat(201)]) {
      const sent = await review(f, pending.id, { result: 'approved', note });
      const data = { fields: expect.arrayContaining(['note']) };
      await rejected(sent, 20001, data, JSON.stringify(note));
    }
  });
  const active = await poster(await review(f, pending.id, APPROVE));
  expect(active).toMatchObject({ status: 'active', review_note: null });
  const next = await make(f, 'pending', picture(2));
  const note = '字'.repeat(200);
  const noted = await poster(await review(f, next.id, { result: 'approved', note }));
  expect(noted).toMatchObject({ status: 'active', review_note: note });
});

it('[AC-B1-15zg#24] 停用启用中的：记下停用人与时间，审核信息不变，active_version 变 null', async () => {
  const f = await setup(h);
  const active = await make(f, 'active');
  const other = await member(h, f, ['content.poster']);
  const at = tick(f);
  const stopped = await poster(await disable(other, active.id));
  expect(stopped).toEqual({
    ...active,
    status: 'disabled',
    disabled_by: other.actor.username,
    disabled_at: at.toISOString(),
  });
  expect(await listed(await list(f))).toMatchObject({ items: [stopped], active_version: null });
  expect((await rows(h, f.appId))[0]).toMatchObject({
    reviewed_by_admin_id: f.actor.id,
    disabled_by: other.actor.username,
    disabled_by_admin_id: other.actor.id,
    disabled_at: at,
  });
});

it.each(['pending', 'rejected', 'disabled'] as const)(
  '[AC-B1-15zg#25] %s 的不能停用 → 20902，什么都没写；启用中的那张可以',
  async (status) => {
    const f = await setup(h);
    const target = await make(f, status, picture(1));
    const active = await make(f, 'active', picture(2));
    tick(f);
    await writesNothing(h, f, async () => {
      await rejected(await disable(f, target.id), 20902, CONFLICT);
    });
    expect(await poster(await disable(f, active.id))).toMatchObject({ status: 'disabled' });
  },
);

it.each(['disabled', 'rejected'] as const)(
  '[AC-B1-15zg#26] %s 之后重传同一张图再通过：得到新版本并启用，旧记录不变',
  async (status) => {
    const f = await setup(h);
    const old = await make(f, status);
    const active = await make(f, 'active');
    expect(active).toMatchObject({ version: old.version + 1, url: old.url });
    expect(active.id).not.toBe(old.id);
    const after = await listed(await list(f));
    expect(after.items).toEqual([active, old]);
    expect(after.active_version).toBe(active.version);
  },
);

it.each(['review', 'disable'] as const)(
  '[AC-B1-15zg#27] %s 找不到的 id：不存在、不是 UUID、大写写法、别的 App 的 → 30701，什么都没写',
  async (op) => {
    const f = await setup(h);
    const g = await otherApp(h, f);
    const act = (id: string) => (op === 'review' ? review(f, id, APPROVE) : disable(f, id));
    const ready = op === 'review' ? 'pending' : 'active';
    // A real id works first, so 30701 below cannot be a route that is not there.
    await poster(await act((await make(f, ready, picture(1))).id));
    const target = await make(f, ready, picture(2));
    const foreign = await make(g, ready, picture(3));
    const upper = target.id.toUpperCase();
    expect(upper).not.toBe(target.id);
    const absent = '01890000-0000-7000-8000-000000000000';
    tick(f);
    await writesNothing(h, f, async () => {
      for (const id of [absent, 'not-a-uuid', upper, foreign.id]) {
        await rejected(await act(id), 30701, undefined, id);
      }
    });
    await poster(await act(target.id));
    expect((await listed(await list(g))).items).toEqual([foreign]);
  },
);

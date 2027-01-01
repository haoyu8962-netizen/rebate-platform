// Real requests sent together; only the final result is checked, never the order or the locking.
import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { picture } from './fixtures.ts';
import {
  APPROVE,
  CONFLICT,
  list,
  listed,
  logged,
  make,
  member,
  poster,
  REJECT,
  rejected,
  review,
  rows,
  setup,
  tick,
  upload,
  type Sent,
} from './kit.ts';

const h = useHarness();
const codeOf = (sent: Sent) => sent.response.json().code;

it('[AC-B1-15zg#31] 并发上传 5 张：都成功，版本号互不相同', async () => {
  const f = await setup(h);
  const { result, logs } = await logged(h, f, () =>
    Promise.all([1, 2, 3, 4, 5].map((n) => upload(f, picture(n)))),
  );
  const saved = await Promise.all(result.map((sent) => poster(sent)));
  expect(new Set(saved.map(({ version }) => version)).size).toBe(5);
  expect(await rows(h, f.appId)).toHaveLength(5);
  expect(logs).toHaveLength(5);
});

it.each([
  { name: '两次通过', second: APPROVE },
  { name: '通过与驳回', second: REJECT },
])('[AC-B1-15zg#32] 同一张图同时$name：恰好一个成功，只有一条日志', async ({ second }) => {
  const f = await setup(h);
  const other = await member(h, f, ['content.poster']);
  const pending = await make(f, 'pending');
  tick(f);
  const { result, logs } = await logged(h, f, () =>
    Promise.all([review(f, pending.id, APPROVE), review(other, pending.id, second)]),
  );
  expect(result.map(codeOf).sort((a, b) => a - b)).toEqual([0, 20902]);
  const firstWon = codeOf(result[0]) === 0;
  const winner = await poster(firstWon ? result[0] : result[1]);
  await rejected(firstWon ? result[1] : result[0], 20902, CONFLICT);
  const status = firstWon || second === APPROVE ? 'active' : 'rejected';
  const reviewer = firstWon ? f.actor : other.actor;
  expect(winner).toMatchObject({ status, reviewed_by: reviewer.username });
  const after = await listed(await list(f));
  expect(after.items).toEqual([winner]);
  expect(after.active_version).toBe(status === 'active' ? winner.version : null);
  expect(logs).toHaveLength(1);
  expect(logs[0]).toMatchObject({ action: 'poster_background_review', admin_id: reviewer.id });
});

it.each([false, true])(
  '[AC-B1-15zg#33] 两张待审核的同时通过（原来有启用中的=%s）：结束时恰好一张启用',
  async (existing) => {
    const f = await setup(h);
    const old = existing ? await make(f, 'active', picture(0)) : undefined;
    const pending = [await make(f, 'pending', picture(1)), await make(f, 'pending', picture(2))];
    tick(f);
    const { result, logs } = await logged(h, f, () =>
      Promise.all(pending.map(({ id }) => review(f, id, APPROVE))),
    );
    const after = await listed(await list(f));
    const active = after.items.filter(({ status }) => status === 'active');
    expect(active).toHaveLength(1);
    expect(after.active_version).toBe(active[0]!.version);
    expect(pending.map(({ id }) => id)).toContain(active[0]!.id);
    for (const [index, sent] of result.entries()) {
      const final = after.items.find(({ id }) => id === pending[index]!.id);
      if (codeOf(sent) === 0) {
        await poster(sent);
        expect(['active', 'disabled']).toContain(final?.status);
      } else {
        await rejected(sent, 20902, CONFLICT);
        expect(final).toEqual(pending[index]);
      }
    }
    if (old !== undefined) {
      expect(after.items.find(({ id }) => id === old.id)?.status).toBe('disabled');
    }
    expect(logs).toHaveLength(result.filter((sent) => codeOf(sent) === 0).length);
  },
);

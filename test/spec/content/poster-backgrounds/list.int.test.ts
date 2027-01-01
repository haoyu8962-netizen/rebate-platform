import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { client, seed, success, withHttp } from '../../growth/invites-me/kit.ts';
import { picture } from './fixtures.ts';
import {
  list,
  listed,
  make,
  otherApp,
  poster,
  rejected,
  setup,
  upload,
  writesNothing,
  type Poster,
} from './kit.ts';

const h = useHarness();

it('[AC-B1-15zg#11] 默认第 1 页、每页 20，按版本从大到小；没有启用中的时 active_version 为 null', async () => {
  const f = await setup(h);
  const empty = { items: [], page: 1, page_size: 20, total: 0, active_version: null };
  expect(await listed(await list(f))).toEqual(empty);
  const saved: Poster[] = [];
  for (let n = 1; n <= 21; n++) saved.unshift(await poster(await upload(f, picture(n))));
  expect(await listed(await list(f))).toEqual({ ...empty, items: saved.slice(0, 20), total: 21 });
  const second = await listed(await list(f, '?page=2'));
  expect(second).toEqual({ ...empty, items: saved.slice(20), page: 2, total: 21 });
  expect(second.items.map(({ version }) => version)).toEqual([1]);
});

it('[AC-B1-15zg#12] 启用中的不在当前页，active_version 仍是它的版本号', async () => {
  const f = await setup(h);
  const active = await make(f, 'active', picture(1));
  const pending = await make(f, 'pending', picture(2));
  const paging = { page_size: 1, total: 2, active_version: 1 };
  expect(await listed(await list(f, '?page_size=1'))).toEqual({
    ...paging,
    items: [pending],
    page: 1,
  });
  expect(await listed(await list(f, '?page=2&page_size=1'))).toEqual({
    ...paging,
    items: [active],
    page: 2,
  });
});

it('[AC-B1-15zg#13] page_size 最大 200，201 → 20001 [page_size]', async () => {
  const f = await setup(h);
  const saved = await poster(await upload(f));
  const largest = await listed(await list(f, '?page_size=200'));
  expect(largest).toMatchObject({ items: [saved], page_size: 200 });
  await writesNothing(h, f, async () => {
    await rejected(await list(f, '?page_size=201'), 20001, { fields: ['page_size'] });
  });
});

it('[AC-B1-15zg#14] 只见本 App 的记录，两个 App 各有各的启用中', async () => {
  const f = await setup(h);
  const g = await otherApp(h, f);
  const older = await make(f, 'pending', picture(1));
  const mine = await make(f, 'active', picture(2));
  const theirs = await make(g, 'pending', picture(3));
  expect(await listed(await list(f))).toMatchObject({ items: [mine, older], active_version: 2 });
  expect(await listed(await list(g))).toMatchObject({ items: [theirs], active_version: null });
  const next = await make(g, 'active', picture(4));
  expect(await listed(await list(g))).toMatchObject({ items: [next, theirs], active_version: 2 });
  expect(await listed(await list(f))).toMatchObject({ items: [mine, older], active_version: 2 });
});

it('[AC-B1-15zg#15] 启用背景图之后 GET /v1/invites/me 的 poster_url 仍是 null', async () => {
  await withHttp(h.db, h.redis.url, async (api) => {
    const f = await setup(h, api.appId);
    const user = await seed(api);
    const active = await make(f, 'active');
    expect((await listed(await list(f))).active_version).toBe(active.version);
    // The invitation kit compares the whole answer, poster_url: null included.
    success(api, await (await client(api, user)).get(), user.code);
  });
});

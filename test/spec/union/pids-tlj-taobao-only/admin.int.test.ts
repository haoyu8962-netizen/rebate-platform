import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import {
  accepted,
  current,
  rejected,
  seedAccount,
  seedPid,
  setup,
  snapshot,
} from '../admin-pids/kit.ts';

const h = useHarness();

it.each(['jd', 'pdd'] as const)(
  '[AC-B1-22zf#1] 后台 POST 拒绝 %s 淘礼金推广位，其他场景照常登记',
  async (platform) => {
    const s = await setup(h, { isSuper: true });
    const account = await seedAccount(s, { platform });
    const body = { platform, union_account_id: account.id, site_id: null };
    const before = await snapshot(s);

    const response = await s.write('create', '', { ...body, pid: '4002', pid_scene: 'taolijin' });
    await rejected(response, 20001, { fields: ['pid_scene'] });
    expect(await snapshot(s)).toEqual(before);

    const scenes = ['self_buy', 'share', 'agent', 'fallback', 'query'] as const;
    for (const [index, pidScene] of scenes.entries()) {
      const pid = String(4002 + index);
      const registered = await accepted(
        await s.write('create', '', { ...body, pid, pid_scene: pidScene }),
      );
      expect(await current(s, registered.pid_id)).toMatchObject({
        ...body,
        pid,
        pid_scene: pidScene,
        status: 'pending',
      });
    }
  },
);

it('[AC-B1-22zf#2] 后台 PATCH 拒绝把京东推广位改成淘礼金 [AC-B1-22zf#3] 淘宝照常登记和修改', async () => {
  const s = await setup(h, { isSuper: true });
  const jd = await seedPid(s, { platform: 'jd', pid_scene: 'self_buy' });
  const before = await snapshot(s);

  await rejected(
    await s.write('update', jd.id, { expected_row_version: jd.row_version, pid_scene: 'taolijin' }),
    20001,
    { fields: ['pid_scene'] },
  );
  expect(await snapshot(s)).toEqual(before);

  const account = await seedAccount(s, { platform: 'taobao' });
  const body = {
    platform: 'taobao',
    union_account_id: account.id,
    site_id: '3001',
    pid: '2002',
    pid_scene: 'taolijin',
  };
  const registered = await accepted(await s.write('create', '', body));
  expect(await current(s, registered.pid_id)).toMatchObject({ ...body, status: 'pending' });

  const taobao = await seedPid(s, {
    platform: 'taobao',
    union_account_id: account.id,
    pid_scene: 'self_buy',
  });
  const updated = await accepted(
    await s.write('update', taobao.id, {
      expected_row_version: taobao.row_version,
      pid_scene: 'taolijin',
    }),
  );
  const expected = { platform: 'taobao', pid_scene: 'taolijin', status: 'pending' };
  expect(updated).toMatchObject({ ...expected, pid_id: taobao.id });
  expect(await current(s, taobao.id)).toMatchObject(expected);
});

it('[AC-B1-22zf#2] 后台 PATCH 拒绝把淘宝淘礼金推广位移到京东，行、版本和审计不变', async () => {
  const s = await setup(h, { isSuper: true });
  const taobao = await seedPid(s, { platform: 'taobao', pid_scene: 'taolijin' });
  const jd = await seedAccount(s, { platform: 'jd' });
  const before = await snapshot(s);

  await rejected(
    await s.write('update', taobao.id, {
      expected_row_version: taobao.row_version,
      platform: 'jd',
      union_account_id: jd.id,
      site_id: null,
    }),
    20001,
    { fields: ['pid_scene'] },
  );
  expect(await snapshot(s)).toEqual(before);
});

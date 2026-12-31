import { expect, it } from 'vitest';
import { grant } from '../../admin/accounts/kit.ts';
import { useHarness } from '../../admin/auth/kit.ts';
import { picture, PNG, posterPng } from './fixtures.ts';
import {
  APPROVE,
  disable,
  list,
  listed,
  make,
  member,
  poster,
  rejected,
  review,
  rows,
  setup,
  signIn,
  upload,
  writesNothing,
} from './kit.ts';

const h = useHarness();
const DENIED = { reason: 'admin_permission_denied' };

// No request here carries a step-up token.
it.each(['content.poster', '超管'])('[AC-B1-15zg#28] %s 四个接口都能用', async (kind) => {
  const site = await setup(h);
  const f = kind === '超管' ? await signIn(site, site.owner) : site;
  const saved = await poster(await upload(f, PNG));
  expect(await poster(await review(f, saved.id, APPROVE))).toMatchObject({ status: 'active' });
  expect((await listed(await list(f))).active_version).toBe(saved.version);
  expect(await poster(await disable(f, saved.id))).toMatchObject({ status: 'disabled' });
});

it('[AC-B1-15zg#29] 没有登录 10001，只有 content.page 10403：四个接口都一样，什么都没写', async () => {
  const f = await setup(h);
  const active = await make(f, 'active', picture(1));
  const pending = await make(f, 'pending', picture(2));
  const outsider = await member(h, f, ['content.page']);
  await writesNothing(h, f, async () => {
    for (const { caller, code, data } of [
      { caller: { ...f, token: null }, code: 10001, data: undefined },
      { caller: outsider, code: 10403, data: DENIED },
    ]) {
      // Each request would succeed for an account that holds content.poster.
      await rejected(await upload(caller, picture(3)), code, data, 'upload');
      await rejected(await list(caller), code, data, 'list');
      await rejected(await review(caller, pending.id, APPROVE), code, data, 'review');
      await rejected(await disable(caller, active.id), code, data, 'disable');
    }
  });
  expect(await poster(await disable(f, active.id))).toMatchObject({ status: 'disabled' });
  expect(await poster(await review(f, pending.id, APPROVE))).toMatchObject({ status: 'active' });
});

it('[AC-B1-15zg#30] 先过权限再看文件：没有权限传不合格文件是 10403，授权后同一文件才是 20001', async () => {
  const f = await setup(h);
  const outsider = await member(h, f, ['content.page']);
  const bad = posterPng(2, { width: 1079 });
  await writesNothing(h, f, async () => {
    await rejected(await upload(outsider, bad), 10403, DENIED);
  });
  await grant(h, outsider.actor, f.owner, ['content.poster']);
  await writesNothing(h, f, async () => {
    const data = { fields: ['file'], reason: 'dimensions' };
    await rejected(await upload(outsider, bad), 20001, data);
  });
  await poster(await upload(outsider, PNG));
  expect(await rows(h, f.appId)).toHaveLength(1);
});

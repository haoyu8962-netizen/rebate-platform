// B2-03zc (claude-independent) · BR-CALC-22, BR-CALC-11: the console's commission rule list on a
// fresh database (migrations, then the seed files) over the real admin HTTP application: sign-in,
// guard, controller, store and the contract's response schema.
import { expect, it } from 'vitest';
import { account, fixture, signedIn, useHarness } from '../../admin/auth/kit.ts';
import { accepted } from '../admin-rules/kit.ts';
import { PLACEHOLDER, runSeeds } from './kit.ts';

const h = useHarness();

it('[AC-B2-03zc#4] 全新库上后台分佣规则列表回 200、code 0，第一项是版本号 1 的占位版本', async () => {
  await runSeeds(h.db);
  const f = await fixture(h);
  const { admin_token: token } = await signedIn(f, await account(h, { is_super: true }));

  const page = await accepted(await f.read(token, '/admin/v1/commission-rules'), 'list');
  expect(page.total).toBe(1);
  expect(page.items).toHaveLength(1);
  expect(page.items[0]).toMatchObject({
    rule_version_id: PLACEHOLDER,
    version_no: 1,
    status: 'published',
    in_effect: true,
  });
});

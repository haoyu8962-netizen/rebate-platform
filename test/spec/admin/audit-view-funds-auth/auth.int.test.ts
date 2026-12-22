import { it } from 'vitest';
import { setup as accountsSetup, ok as accountOk } from '../admins-write/kit.ts';
import { useHarness } from '../auth/kit.ts';
import {
  setup as copiesSetup,
  inApp,
  member,
  user,
  register,
  ok as copyOk,
} from '../../identity/data-copies-register/kit.ts';
import { expectView, windowAt } from './kit.ts';

const h = useHarness();

it('[AC-B1-34v-AUTH#1] 停用后台账号：列表、详情及对象、编号筛选，超管专属操作没有单一权限点', async () => {
  const f = await accountsSetup(h);
  const account = await f.target();
  await accountOk(await f.act('disable', account.id), 'disable');
  // admin_account_disable → admin/infra/admin-account-writes.ts:323 (admin_users:<id>, :110)
  // → admin/http/admin/admins.controller.ts:227 and admin/application/admin-check.ts:151 (super) → null.
  await expectView(f, windowAt(f.clock.now()), {
    action: 'admin_account_disable',
    target_type: 'admin_user',
    target_id: account.id,
    permission: null,
  });
}, 60_000);

it('[AC-B1-34v-AUTH#2] 个人信息副本登记成功：列表、详情及对象、编号、权限独立筛选', async () => {
  const f = await copiesSetup(h);
  const target = await user(f);
  const caller = await member(f, ['user.data_export']);
  const result = await copyOk(await register(f, target.id, inApp(), { as: caller }));
  // user_data_copy_request → identity/application/admin-data-copies.ts:192,374
  // (identity/infra/personal-data-copies.ts:37, personal_data_copies:<id>)
  // → identity/http/admin/user-data-exports.controller.ts:217 (route guard) → user.data_export.
  // This successful in_app_sms path needs only that point (admin-data-copies.ts:307–310).
  await expectView(f, windowAt(f.clock.now()), {
    action: 'user_data_copy_request',
    target_type: 'personal_data_copy',
    target_id: result.export_id,
    permission: 'user.data_export',
  });
}, 60_000);

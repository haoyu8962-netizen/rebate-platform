import { expect, it } from 'vitest';
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import { member, rejected, request, setup, success, useHarness } from '../content-wrapup/kit.ts';
import { keys } from './groups.ts';

const h = useHarness(() => import('@couli/db/testing'));
const path = '/admin/v1/dict-items';

it('[AC-B1-34y-DICT#3] 仅有资金术语权限逐键被拒，仅有普通配置权限可保存全部 14 个键', async () => {
  const f = await setup(h, { h5: false });
  const fund = await member(h, f, ['content.fund_terms']);
  const general = await member(h, f, ['config.general']);
  const changes = keys.map((key, index) => ({ key, text: `测试名称${index + 1}` }));

  // 逐个尝试，避免批量请求中一个没有权限的键掩盖其他键的越权。
  for (const change of changes) {
    const denied = await request(f.app, fund.token, 'PUT', path, {
      expected_version: '0',
      changes: [change],
    });
    await rejected(denied, 'dictSave', 10403, { reason: 'admin_permission_denied' });
  }

  const saved = await request(f.app, general.token, 'PUT', path, {
    expected_version: '0',
    changes,
  });
  expect(await success<Schema<'AdminDictSaveResult'>>(saved, 'dictSave')).toEqual({
    version: '1',
    keys,
  });
  for (const { key, text } of changes) {
    const url = `${path}?key_prefix=${key}`;
    const page = await request(f.app, general.token, 'GET', url);
    const { items } = await success<Schema<'AdminDictItemPage'>>(page, 'dictList');
    expect(items, key).toContainEqual(expect.objectContaining({ key, text, class: 'general' }));
  }
}, 60_000);

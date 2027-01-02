import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import * as items from '../config-items/kit.ts';
import { seedConfig } from '../config/kit.ts';
import * as switches from '../kill-switches/kit.ts';
import { LEGACY_ITEMS, LEGACY_ROWS } from './legacy.ts';

const h = useHarness();

it('[AC-F1-10kg#23] [BR-PROD-10] 库中还有旧行时，紧急开关和配置项列表都不再显示这些键', async () => {
  const f = await switches.setup(h);
  await seedConfig(h.db, f.appId, LEGACY_ROWS);
  const keys = (await switches.listAll(f, f.token)).map((row) => row.key);
  for (const key of Object.keys(LEGACY_ROWS)) expect(keys).not.toContain(key);

  const configKeys = (await items.listAll(f)).map((row) => row.key);
  for (const key of Object.keys(LEGACY_ROWS)) expect(configKeys).not.toContain(key);
});

it('[AC-F1-10kg#24] [BR-PROD-10] 管理员修改已删除的开关会收到 20001，旧行、版本和审计都不变', async () => {
  const f = await switches.setup(h);
  await seedConfig(h.db, f.appId, LEGACY_ROWS);
  const caller = switches.owner(f);
  const token = await switches.stepUp(f, caller);
  const before = await switches.snapshot(h, f.appId);
  for (const [key, old] of Object.entries(LEGACY_ROWS)) {
    const value = typeof old === 'string' ? 'not_launched' : typeof old === 'number' ? 2 : !old;
    const body = { value, expected_version: 1 };
    const sent = await switches.put(f.app, caller, key, body, token);
    await switches.rejected(sent, 'update', 20001, { fields: ['key'] });
    expect(await switches.snapshot(h, f.appId), key).toEqual(before);
  }
});

it('[AC-F1-10kg#25] [BR-PROD-10] 从配置项接口改淘宝分享或预取设置也返回 20001，不写库', async () => {
  const f = await items.setup(h);
  await seedConfig(h.db, f.appId, LEGACY_ITEMS);
  const stepUp = await items.stepUp(f);
  const before = await items.snapshot(h, f.appId);
  for (const [key, old] of Object.entries(LEGACY_ITEMS)) {
    const value = typeof old === 'number' ? 2 : !old;
    const body = { value, expected_version: 1, reason: '验证已下线的配置' };
    await items.keyInvalid(await items.update(f, key, body, { stepUp }), 'update');
    expect(await items.snapshot(h, f.appId), key).toEqual(before);
  }
});

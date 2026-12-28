import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { listAll, setup, snapshot } from '../../content/kill-switches/kit.ts';

const h = useHarness();

it('[AC-B1-38#359] 未写入时只列六个分平台开关和一条提醒，默认关闭且不新增配置或版本', async () => {
  const f = await setup(h);
  const before = await snapshot(h, f.appId);
  expect(before.items).toHaveLength(0);
  expect(before.versions).toHaveLength(0);
  const rows = await listAll(f, f.token);
  const campaign = rows.filter(({ key }) => key.startsWith('campaign.'));
  const expected = [
    'campaign.collect.enabled.jd',
    'campaign.collect.enabled.pdd',
    'campaign.collect.enabled.taobao',
    'campaign.open.enabled.jd',
    'campaign.open.enabled.pdd',
    'campaign.open.enabled.taobao',
    'campaign.remind.enabled',
  ];
  expect(campaign.map(({ key }) => key)).toEqual(expected);
  for (const entry of campaign) {
    expect(entry, entry.key).toEqual({
      key: entry.key,
      default: false,
      value: null,
      value_type: 'boolean',
      permissions: ['switch.all'],
      options: null,
      version: 0,
      admin_editable: true,
      updated_by: null,
      updated_at: null,
    });
  }
  const keys = rows.map(({ key }) => key);
  expect(keys).toContain('tlj.enabled');
  expect(keys).toContain('growth.invite_bind.enabled');
  expect(keys.indexOf('tlj.enabled')).toBeLessThan(keys.indexOf('campaign.collect.enabled.jd'));
  expect(keys.indexOf('campaign.remind.enabled')).toBeLessThan(
    keys.indexOf('growth.invite_bind.enabled'),
  );
  const after = await snapshot(h, f.appId);
  expect(after.items).toEqual(before.items);
  expect(after.versions).toEqual(before.versions);
});

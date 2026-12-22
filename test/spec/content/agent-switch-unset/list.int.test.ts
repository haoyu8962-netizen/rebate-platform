import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { listAll, owner, seedSwitch, setup } from '../kill-switches/kit.ts';

const h = useHarness();
const agentSwitches = [
  ['agent.enabled', 3],
  ['agent.page_guide.enabled', 5],
] as const;

it('[AC-F1-10ke#1] 没有任何行时，助手总开关与页面引导显示默认关、未写过，且不列出工具开关', async () => {
  const f = await setup(h);
  const items = h.db.selectFrom('config_items').where('app_id', '=', f.appId);
  expect(await items.select('key').execute()).toHaveLength(0);

  const rows = await listAll(f, owner(f).token);
  const unset = { value: null, version: 0, updated_by: null, updated_at: null, default: false };
  expect(rows.filter(({ key }) => key.startsWith('agent.tools.'))).toEqual([]);
  for (const [key] of agentSwitches) {
    const matching = rows.filter((row) => row.key === key);
    expect(matching, key).toMatchObject([unset]);
  }
});

it('[AC-F1-10ke#2] 已写成开的行照常显示开和原版本，默认仍为关', async () => {
  const f = await setup(h);
  for (const [key, version] of agentSwitches) {
    await seedSwitch(h, f.appId, key, true, version);
  }

  const rows = await listAll(f, owner(f).token);
  for (const [key, version] of agentSwitches) {
    const enabled = { value: true, version, updated_by: 'f1-10d-seed', default: false };
    const matching = rows.filter((row) => row.key === key);
    expect(matching, key).toMatchObject([enabled]);
  }
});

it('[AC-F1-10ke#3] 写过的工具开关列出来，默认为关', async () => {
  const f = await setup(h);
  const key = 'agent.tools.get_my_earnings.enabled';
  await seedSwitch(h, f.appId, key, true, 2);

  const rows = await listAll(f, owner(f).token);
  const matching = rows.filter((row) => row.key === key);
  expect(matching).toMatchObject([{ value: true, default: false }]);
});

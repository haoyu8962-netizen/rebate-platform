import { expect, it } from 'vitest';
import {
  KEYS,
  batch,
  member,
  putRow,
  putVersion,
  rollback,
  setup as configSetup,
  success,
  update,
  type Item,
} from '../../content/config-items/kit.ts';
import { registered, setup as inviteSetup } from '../../content/invite-reward-eligibility/kit.ts';
import { AMOUNT, KEY as ELIGIBILITY } from '../../content/invite-reward-eligibility/oracle.ts';
import {
  member as switchMember,
  put,
  setup as switchSetup,
  updated,
} from '../../content/kill-switches/kit.ts';
import {
  KEY as SETTLE_SWITCH,
  fixture as systemSwitchFixture,
} from '../../content/system-switch/kit.ts';
import { useHarness } from '../auth/kit.ts';
import { advancePastSudoWindow } from './kit.ts';
import { TIMEOUT, expectAudit } from './none-harness.ts';

const h = useHarness();

it.each([
  { key: KEYS.risk, point: 'config.risk', value: 300 },
  { key: KEYS.business, point: 'config.business', value: 2 },
  { key: 'settle.bill_day', point: 'config.business', value: 22 },
  { key: ELIGIBILITY, point: 'config.business', value: 45 },
  { key: AMOUNT, point: 'config.business', value: 45 },
])(
  '[AC-B1-18l#22] adminUpdateConfigItem $key 窗口外无凭证可更新并写审计',
  async ({ key, point, value }) => {
    const f = await inviteSetup(h);
    if (key === ELIGIBILITY || key === AMOUNT) await registered(f);
    const version = key === 'settle.bill_day' ? 1 : 0;
    if (version === 1) await putRow(h, f.appId, key, 24);
    const { who, token } = await member(h, f, [point]);
    await advancePastSudoWindow(f.clock, () => f.read(token));

    const response = await update({ ...f, token }, key, { value, expected_version: version });
    const item = await success<Item>(response, 'update');
    expect(item).toMatchObject({ key, value, version: version + 1 });
    await expectAudit(h.db, f.appId, 'config_item_change', who.id);
  },
  TIMEOUT,
);

it(
  '[AC-B1-18l#23] adminBatchUpdateConfigItems 整批普通键窗口外无凭证可更新并写审计',
  async () => {
    const f = await configSetup(h);
    const { who, token } = await member(h, f, ['config.risk']);
    await advancePastSudoWindow(f.clock, () => f.read(token));

    const response = await batch(
      { ...f, token },
      { items: [{ key: KEYS.risk, value: 300, expected_version: 0 }] },
    );
    expect(await success<{ items: Item[] }>(response, 'batch')).toMatchObject({
      items: [{ key: KEYS.risk, value: 300, version: 1 }],
    });
    await expectAudit(h.db, f.appId, 'config_item_change', who.id);
  },
  TIMEOUT,
);

it(
  '[AC-B1-18l#24] adminRollbackConfigItem 普通键窗口外无凭证可回滚并写审计',
  async () => {
    const f = await configSetup(h);
    const key = KEYS.risk;
    await putVersion(h, f.appId, key, 1, 300, f.actor);
    await putVersion(h, f.appId, key, 2, 600, f.actor);
    await putRow(h, f.appId, key, 600, 2);
    const { who, token } = await member(h, f, ['config.risk']);
    await advancePastSudoWindow(f.clock, () => f.read(token));

    const response = await rollback({ ...f, token }, key, { to_version: 1, expected_version: 2 });
    expect(await success<Item>(response, 'rollback')).toMatchObject({
      key,
      value: 300,
      version: 3,
    });
    await expectAudit(h.db, f.appId, 'config_item_rollback', who.id);
  },
  TIMEOUT,
);

it.each([
  { key: 'withdraw.enabled', point: 'switch.payout', value: false },
  { key: 'payout.queue_paused', point: 'switch.payout', value: true },
  { key: 'pay.enabled', point: 'switch.pay', value: false },
  { key: 'growth.invite_bind.enabled', point: 'switch.all', value: false },
  { key: 'claims.enabled', point: 'switch.all', value: false },
  { key: 'parse.tpwd.enabled', point: 'switch.all', value: false },
  { key: SETTLE_SWITCH, point: 'switch.all', value: true },
])(
  '[AC-B1-18l#25] adminUpdateKillSwitch $key 窗口外无凭证可更新并写审计',
  async ({ key, point, value }) => {
    const f = await switchSetup(h);
    const caller = await switchMember(h, f, [point]);
    const version = key === SETTLE_SWITCH ? 1 : 0;
    if (key === SETTLE_SWITCH) {
      const system = systemSwitchFixture(f.appId);
      const result = await h.db
        .transaction()
        .execute((trx) => system.writer.turnOff(trx, system.input));
      expect(result).toMatchObject({ changed: true, version });
    }
    await advancePastSudoWindow(f.clock, () => f.read(caller.token));

    const sent = await put(f.app, caller, key, { value, expected_version: version }, null);
    expect(await updated(sent)).toMatchObject({ key, value, version: version + 1 });
    await expectAudit(h.db, f.appId, 'kill_switch_change', caller.account.id);
  },
  TIMEOUT,
);

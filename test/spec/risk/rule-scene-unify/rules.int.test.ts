import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { closeKit, openKit, RULE, setup, trio, type Kit } from '../same-device/kit.ts';

let kit: Kit;
beforeAll(async () => {
  kit = await openKit();
}, 180_000);
afterAll(async () => {
  await closeKit(kit);
});

it('[AC-B1-03zp#1] 同设备多账号规则登记的场景是 withdraw', async () => {
  const db = kit.db.withSchema('app');
  const registrations = [];
  for (const ref of [
    { type: 'withdrawal', id: randomUUID() },
    { type: 'invite_reward', id: randomUUID(), party: 'invitee' },
  ] as const) {
    const f = setup(kit);
    const { c } = await trio(f);
    await f.service.judge(kit.db, { app_id: f.appId, user_id: c, ref });

    for (const table of ['risk_judgements', 'risk_hits'] as const) {
      const records = await db
        .selectFrom(table)
        .select('ref_type')
        .where('app_id', '=', f.appId)
        .where('rule_id', '=', RULE)
        .execute();
      expect(records, table).toEqual([{ ref_type: ref.type }]);
    }
    const rules = await db
      .selectFrom('risk_rules')
      .select('scene')
      .where('app_id', '=', f.appId)
      .where('rule_id', '=', RULE)
      .execute();
    registrations.push(rules);
  }
  expect(registrations).toEqual([[{ scene: 'withdraw' }], [{ scene: 'withdraw' }]]);
});

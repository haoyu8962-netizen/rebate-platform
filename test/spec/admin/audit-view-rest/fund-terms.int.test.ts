import { expect, it } from 'vitest';
import { append, detail, page, setup } from '../audit-query/kit.ts';
import { windowAt } from '../audit-view-funds-auth/kit.ts';
import { useHarness } from '../auth/kit.ts';

const h = useHarness();
const FUND_TERMS = 'content.fund_terms';
const SMS_CHANNELS = 'notify.channels';

async function expectFundTerms(notifyAction: string, dictAction: string) {
  const f = await setup(h);
  f.clock.advanceMs(1000);
  const window = windowAt(f.clock.now());
  const actions = [
    {
      action: notifyAction,
      targetType: 'notify_template',
      target: 'WD_FAILED:default',
      whenFalse: SMS_CHANNELS,
    },
    { action: dictAction, targetType: 'dict_item', target: 'dict_items', whenFalse: null },
  ] as const;
  const expected = [];
  for (const { action, target, targetType, whenFalse } of actions) {
    const cases = [
      { after: { fund_terms: true }, permission: FUND_TERMS },
      { after: { fund_terms: false }, permission: whenFalse },
      { after: { fund_terms: 'true' }, permission: null },
      { after: { fund_terms: 1 }, permission: null },
      { after: {}, permission: null },
      { after: null, permission: null },
      { after: { fund_terms: null }, permission: null },
    ] as const;

    for (const { after, permission } of cases) {
      // Each row has its own instant so the list can identify it via public fields.
      const at = f.clock.now();
      f.clock.advanceMs(1);
      await append(h, f.actor, { action, target, at, after });
      expected.push({
        action,
        at: at.toISOString(),
        target_type: targetType,
        target_id: target,
        permission,
      });
    }
  }

  const all = await page(f, window);
  expect(all.total).toBe(expected.length);
  expect(all.items).toHaveLength(expected.length);
  for (const view of expected) {
    const row = all.items.find((item) => item.at === view.at);
    expect(row, `${view.action} at=${view.at}`).toMatchObject(view);
    expect(await detail(f, row!.id)).toMatchObject(view);
  }

  for (const [permission, total] of [
    [FUND_TERMS, 2],
    [SMS_CHANNELS, 1],
  ] as const) {
    const result = await page(f, { ...window, permission });
    expect(result.total).toBe(total);
    expect(result.items).toEqual(all.items.filter((row) => row.permission === permission));
  }
}

it('[AC-B1-34w-BOOL#1] 注册通知模板和保存字典时，权限推导与筛选都只认布尔值', async () => {
  await expectFundTerms('notify_sms_register', 'dict_items_save');
});

it('[AC-B1-34w-BOOL#2] 启用通知模板和回滚字典时，权限推导与筛选都只认布尔值', async () => {
  await expectFundTerms('notify_sms_enable', 'dict_items_rollback');
});

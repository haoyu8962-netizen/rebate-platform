import { expect, it } from 'vitest';
import * as rules from '../../risk/admin-risk-rules/kit.ts';
import { body as riskBody } from '../../risk/admin-risk-state/kit.ts';
import { useHarness } from '../auth/kit.ts';
import { advancePastSudoWindow, setup, success } from './kit.ts';
import { TIMEOUT, expectAudit } from './none-harness.ts';

const h = useHarness();

it.each([
  { ac: 56, action: 'ban', from: 'normal', to: 'banned' },
  { ac: 57, action: 'unban', from: 'banned', to: 'normal' },
] as const)(
  '[AC-B1-18l#$ac] adminUpdateUserRiskState $action 窗口外无凭证可变更状态并写审计',
  async ({ action, from, to }) => {
    const s = await setup(h);
    const version = 7;
    await h.db
      .insertInto('user_risk_state')
      .values({
        app_id: s.appId,
        user_id: s.member.id,
        state: from,
        reason_category: from === 'banned' ? 'other' : null,
        reason: '调整前的风控状态',
        frozen_until: null,
        changed_by: s.actor.username,
        changed_at: s.clock.now(),
        row_version: version,
      })
      .execute();
    await advancePastSudoWindow(s.clock, s.keepAlive);

    const path = `/admin/v1/users/${s.member.id}/risk-state`;
    const response = await s.send('PUT', path, riskBody(action, version));
    expect(success(response)).toMatchObject({ state: to });
    const rows = await h.db
      .selectFrom('user_risk_state')
      .select('state')
      .where('app_id', '=', s.appId)
      .where('user_id', '=', s.member.id)
      .execute();
    expect(rows).toEqual([{ state: to }]);
    const audits = await h.db
      .selectFrom('audit_logs')
      .select(['admin_id', 'before', 'after'])
      .where('app_id', '=', s.appId)
      .where('target', '=', s.member.id)
      .where('action', '=', 'user_risk_state_change')
      .execute();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      admin_id: s.actor.id,
      before: { state: from },
      after: { state: to, action },
    });
  },
  TIMEOUT,
);

it.each([
  { ac: 59, operationId: 'adminEnableRiskRule', change: 'enable' },
  { ac: 60, operationId: 'adminDisableRiskRule', change: 'disable' },
] as const)(
  '[AC-B1-18l#$ac] $operationId 窗口外无凭证可启停规则并写审计',
  async ({ change }) => {
    const s = await rules.setup(h);
    const row = await rules.seedRule(s, {
      rule_id: rules.unlistedId(),
      status: rules.otherOf(change),
    });
    await advancePastSudoWindow(s.f.clock, s.list);

    const input = { expected_version: row.version };
    const response = await s.change(change, row.rule_id, input, { token: null });
    const changed = { status: rules.targetOf(change), version: row.version + 1 };
    expect(success(response)).toMatchObject(changed);
    expect(await rules.ruleRow(s, row.rule_id)).toMatchObject(changed);
    await expectAudit(h.db, s.appId, `risk_rule_${change}`, s.a.id);
  },
  TIMEOUT,
);

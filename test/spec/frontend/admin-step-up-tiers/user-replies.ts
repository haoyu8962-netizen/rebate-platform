import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import * as bindings from '../admin-user-bindings/bindings-fixtures.ts';
import * as risk from '../admin-user-risk-state/risk-fixtures.ts';

// 旧夹具默认先查凭证。只为指定的下一笔 none 操作提供响应，保留原始请求日志。
export function replyBinding(
  server: bindings.Server,
  platform: bindings.Platform,
  action: 'disable' | 'enable',
  gate?: Promise<void>,
) {
  server.once('POST', bindings.bindingPath(platform, action), async ({ body }) => {
    await gate;
    const input = body as Schema<'AdminUserUnionBindingActionRequest'> | undefined;
    const reason = input?.reason?.trim();
    if (!reason || reason.length > bindings.REASON_MAX)
      return bindings.failure(20001, { fields: ['reason'] });
    const row = server.row(platform)!;
    if (input?.expected_row_version !== row.row_version)
      return bindings.failure(20902, { resource: 'union_binding' });
    row.status = action === 'disable' ? 'blocked' : platform === 'taobao' ? 'invalid' : 'active';
    row.blocked_reason = action === 'disable' ? 'admin_disable' : null;
    row.row_version += 1;
    row.reason = reason;
    return bindings.ok(row);
  });
}

export function replyRisk(server: risk.Server, gate?: Promise<void>) {
  server.once('PUT', risk.RISK_PATH, async ({ body }) => {
    await gate;
    const input = body as Schema<'AdminUserRiskStateUpdateRequest'> | undefined;
    if (!input) return risk.failure(20001, { fields: ['body'] });
    const { action, reason, reason_category, frozen_until } = input;
    if (action !== 'freeze' && action !== 'ban' && action !== 'unban')
      return risk.failure(20001, { fields: ['action'] });
    if (!reason || reason.length > risk.REASON_MAX)
      return risk.failure(20001, { fields: ['reason'] });
    if (
      action === 'unban'
        ? Object.hasOwn(input, 'reason_category')
        : !reason_category || !risk.CATEGORIES.includes(reason_category)
    )
      return risk.failure(20001, { fields: ['reason_category'] });
    if (action !== 'freeze' && Object.hasOwn(input, 'frozen_until'))
      return risk.failure(20001, { fields: ['frozen_until'] });
    if (
      frozen_until != null &&
      (!risk.hasZone(frozen_until) || Date.parse(frozen_until) <= Date.parse(risk.WRITE_TIME))
    )
      return risk.failure(20001, { fields: ['frozen_until'] });
    const version = server.risk().row_version;
    if (input.expected_row_version !== version)
      return risk.failure(20902, { resource: 'user_risk_state' });
    server.state.risk = {
      state: action === 'freeze' ? 'frozen' : action === 'ban' ? 'banned' : 'normal',
      reason,
      reason_category: reason_category ?? null,
      frozen_until: frozen_until ?? null,
      row_version: (version ?? -1) + 1,
      changed_by: risk.OPERATOR,
      changed_at: risk.WRITE_TIME,
    };
    return risk.ok(server.risk());
  });
}

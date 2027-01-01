// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { compareUserSudo } from '../admin-step-up-tiers/optional-users.ts';
import { EXPORTS, FAILED, exportRow } from '../admin-audit-logs/audit-fixtures.ts';
import { USER, dialog, field, fill, ok, page, press } from './helpers.ts';

it('[AC-F1-08czm#60] 重试完整手机号导出免验仍须确认新原因，取消不重试，保留原任务', async () => {
  const task = exportRow(FAILED, 'failed', {
    resource: 'users',
    masked: false,
    created_by: USER.admin_id,
    created_by_name: USER.username,
    filters_summary: '风控状态：正常',
  });
  const path = `${EXPORTS}/${task.id}/retry`;
  const reason = '重新核对注册资料，重试上次失败导出';
  const body = await compareUserSudo({
    route: '/exports',
    path,
    keyed: false,
    reply: (call) => {
      if (call.path === EXPORTS) return page([task], call.url);
      if (call.path !== path) return undefined;
      return ok({ ...task, status: 'pending', failure_reason: null, progress: null });
    },
    open: async () => {
      await press(/^重\s*试$/);
      const box = await dialog('重试未脱敏导出');
      expect(box.textContent).toContain('完整手机号');
      await fill(await field(box, /导出原因/), reason);
      return box;
    },
    submit: /重\s*试|重新生成|确\s*认/,
    normalSubmit: /^确认重试$/,
  });
  expect(body).toEqual({ reason });
});

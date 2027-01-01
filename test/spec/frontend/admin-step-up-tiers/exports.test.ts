// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { EXPORTS, FAILED, exportRow } from '../admin-audit-logs/audit-fixtures.ts';
import {
  USER,
  dialog,
  field,
  fill,
  ok,
  page,
  press,
} from '../admin-two-factor-optional/helpers.ts';
import { bothMethods, smsOnly, type Operation } from './factors.ts';

const reason = '重新核对注册资料，重试上次失败导出';

function retryExport(): Operation {
  const task = exportRow(FAILED, 'failed', {
    resource: 'users',
    masked: false,
    created_by: USER.admin_id,
    created_by_name: USER.username,
    filters_summary: '风控状态：正常',
  });
  const path = `${EXPORTS}/${task.id}/retry`;
  return {
    tier: 'sudo',
    replayKey: 'absent',
    route: '/exports',
    path,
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
    submit: /^确认重试$/,
  };
}

it('[AC-F1-08czr#8] 重试完整手机号导出，只开短信时按本人方式提交', async () => {
  expect(await smsOnly(retryExport())).toEqual({ reason });
});

it('[AC-F1-08czr#46] 重试完整手机号导出，动态码和短信都开启时可选短信或切回动态码', async () => {
  expect(await bothMethods(retryExport())).toEqual({ reason });
});

// @vitest-environment jsdom
import { act, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { exportRow } from '../admin-exports-filters/exports-fixtures.ts';
import * as users from '../admin-user-relations/relations-fixtures.ts';
import * as exports from '../admin-users-export/export-fixtures.ts';
import {
  USER,
  click,
  dialog,
  field,
  fill,
  ok,
  page,
  press,
  visible,
  type Call,
} from '../admin-two-factor-optional/helpers.ts';
import * as bindings from '../admin-user-bindings/bindings-fixtures.ts';
import * as bindingForm from '../admin-user-bindings/bindings-helpers.ts';
import * as risk from '../admin-user-risk-state/risk-fixtures.ts';
import * as riskForm from '../admin-user-risk-state/risk-helpers.ts';
import { bothMethods, smsOnly, type Operation } from './factors.ts';
import { changeRebate } from './user-bindings.ts';
import { changeRisk } from './user-risk.ts';
import { expectNoVerification } from './user-submit.ts';

function detail(user: users.UserDetail, path: string, result: object) {
  const { user_id, nickname, phone_masked, level, created_at } = user;
  const row = { user_id, nickname, phone_masked, level, created_at, risk_state: user.risk.state };
  return {
    route: `/users?user_id=${user.user_id}`,
    path,
    reply: (call: Call) => {
      if (call.path === users.LIST) return page([row], call.url);
      if (call.path === `${users.LIST}/${user.user_id}`) return ok(user);
      if (call.path === path) return ok(result);
      return undefined;
    },
  };
}

async function reasonForm(entry: RegExp, title: string, reason: string, root = document.body) {
  await press(entry, root);
  const box = await dialog(title);
  await fill(await field(box, /原因/), reason);
  return box;
}

function exportPhones(): Operation {
  const task = exportRow(undefined, 'pending', {
    resource: 'users',
    filters_summary: '风控状态：正常',
    masked: false,
    created_by: USER.admin_id,
    created_by_name: USER.username,
  });
  return {
    tier: 'sudo',
    replayKey: 'absent',
    route: '/users?risk_state=normal',
    path: exports.EXPORTS,
    reply: (call) => {
      if (call.path === users.LIST) return page([users.rows()[0]], call.url);
      if (call.path === exports.EXPORTS) return exports.ok(task, 202);
      return undefined;
    },
    open: async () => {
      await press(/^导\s*出$/);
      const box = await dialog('导出用户列表');
      await click(await field(box, /导出完整手机号/));
      await fill(await field(box, /原因/), exports.REASON);
      return box;
    },
    submit: /^确认导出$/,
  };
}

function unfreeze(): Operation {
  const result = risk.riskRow('normal', risk.ROW.frozen + 1, { reason: risk.REASON });
  return {
    ...detail(risk.userIn('frozen'), risk.RISK_PATH, result),
    tier: 'sudo',
    replayKey: 'absent',
    method: 'PUT',
    open: async () => {
      const box = await riskForm.openDialog('unfreeze');
      await fill(riskForm.reasonField(box), risk.REASON);
      return box;
    },
    submit: /^确认解冻$/,
  };
}

function resetTaobao(): Operation {
  const path = bindings.bindingPath('taobao', 'reset');
  const result = {
    ...bindings.binding('taobao', 'released'),
    row_version: bindings.ROW_VERSION.taobao + 1,
    reason: bindings.REASON,
  };
  return {
    ...detail(bindings.activeUser(), path, result),
    tier: 'sudo',
    replayKey: 'absent',
    open: async () => {
      const box = await bindingForm.open(await bindingForm.entry('taobao', 'reset'));
      await fill(bindingForm.reasonField(box), bindings.REASON);
      return box;
    },
    submit: /^确认重置$/,
  };
}

const exported = {
  resource: 'users',
  filters: { risk_state: 'normal' },
  unmasked: true,
  reason: exports.REASON,
};
const thawed = { action: 'unfreeze', reason: risk.REASON, expected_row_version: risk.ROW.frozen };
const reset = { reason: bindings.REASON, expected_row_version: bindings.ROW_VERSION.taobao };

it('[AC-F1-08czr#2] 导出完整手机号默认动态码，可改用短信并切回动态码', async () => {
  expect(await bothMethods(exportPhones())).toEqual(exported);
});

it('[AC-F1-08czr#3] 解冻默认动态码，可改用短信并切回动态码', async () => {
  expect(await bothMethods(unfreeze())).toEqual(thawed);
});

it('[AC-F1-08czr#4] 重置淘宝授权默认动态码，可改用短信并切回动态码', async () => {
  expect(await bothMethods(resetTaobao())).toEqual(reset);
});

it('[AC-F1-08czr#5] 导出完整手机号只开短信时自动发一次码，无动态码入口', async () => {
  expect(await smsOnly(exportPhones())).toEqual(exported);
});

it('[AC-F1-08czr#6] 解冻只开短信时自动发一次码，无动态码入口', async () => {
  expect(await smsOnly(unfreeze())).toEqual(thawed);
});

it('[AC-F1-08czr#7] 重置淘宝授权只开短信时自动发一次码，无动态码入口', async () => {
  expect(await smsOnly(resetTaobao())).toEqual(reset);
});

it('[AC-F1-08czr#10] 查看完整手机号，只开短信时按本人方式提交', async () => {
  const body = await smsOnly(
    {
      tier: 'sudo',
      replayKey: 'absent',
      ...detail(users.detail(), users.REVEAL, {
        user_id: users.UID,
        field: 'phone',
        value: users.PHONE,
      }),
      open: async () => {
        const main = await visible(() => screen.queryByRole('main'), '用户详情主内容区');
        const entry = /^(?:loading\s*)?查看(?:完整手机号)?$/;
        return reasonForm(entry, '查看完整手机号', users.REASON, main);
      },
      submit: /^确认查看$/,
    },
    true,
  );
  expect(body).toEqual({ field: 'phone', reason: users.REASON });
});

async function expectNoRetry(server: risk.Server | bindings.Server) {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  expectNoVerification(server);
  expect(server.writes()).toHaveLength(1);
}

it.each([
  { name: '冻结', action: 'freeze' },
  { name: '封禁', action: 'ban' },
  { name: '解封', action: 'unban' },
  { name: '停用返利', action: 'disable' },
  { name: '恢复返利', action: 'enable' },
] as const)(
  '[AC-F1-08czr#36] $name 属于 none，确认后直接提交一次，收到 10003 也不验证、不重发',
  async ({ action }) => {
    if (action === 'disable' || action === 'enable') {
      const row = bindings.binding('pdd', action === 'disable' ? 'active' : 'blocked');
      const server = bindings.createServer(bindings.userDetail([row]), {
        writes: [`pdd/${action}`],
      });
      server.once('POST', bindings.bindingPath('pdd', action), () =>
        bindings.failure(10003, { tier: 'sudo' }),
      );
      const { directFetch } = await bindingForm.openUser(server);
      const { write } = await changeRebate(server, 'pdd', action, bindings.REASON);
      expect(server.answerOf(write)).toBe(10003);
      await expectNoRetry(server);
      expect(directFetch).not.toHaveBeenCalled();
      return;
    }

    const user = risk.userIn(action === 'unban' ? 'banned' : 'normal');
    const server = risk.createServer(user, { writes: [action] });
    server.once('PUT', risk.RISK_PATH, () => risk.failure(10003, { tier: 'sudo' }));
    const { directFetch } = await riskForm.openUser(server);
    const { write } = await changeRisk(server, action, {
      reason: risk.REASON,
      ...(action === 'unban' ? {} : { category: 'abnormal_trade' as const }),
      ...(action === 'freeze' ? { period: 'none' as const } : {}),
    });
    expect(write.body).toMatchObject({ action });
    expect(server.answerOf(write)).toBe(10003);
    await expectNoRetry(server);
    expect(directFetch).not.toHaveBeenCalled();
  },
);

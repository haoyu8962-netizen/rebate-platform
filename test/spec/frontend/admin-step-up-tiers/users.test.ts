// @vitest-environment jsdom
import { screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { rejected } from '../admin-auth/fixtures.ts';
import { exportRow } from '../admin-exports-filters/exports-fixtures.ts';
import * as users from '../admin-user-relations/relations-fixtures.ts';
import * as exports from '../admin-users-export/export-fixtures.ts';
import {
  PERMISSIONS,
  USER,
  VERIFY,
  challenge,
  click,
  dialog,
  error,
  expectStableWrites,
  field,
  fill,
  mount,
  ok,
  operator,
  page,
  press,
  visible,
  type Call,
} from '../admin-two-factor-optional/helpers.ts';
import * as bindings from '../admin-user-bindings/bindings-fixtures.ts';
import * as bindingForm from '../admin-user-bindings/bindings-helpers.ts';
import * as risk from '../admin-user-risk-state/risk-fixtures.ts';
import * as riskForm from '../admin-user-risk-state/risk-helpers.ts';
import {
  bothMethods,
  inputs,
  smsOnly,
  switches,
  verificationDialog,
  type Operation,
} from './factors.ts';
import { SHORT } from './union-requests.ts';
import { afterResponse, ordinaryButton } from './union-submit.ts';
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

function unfreeze() {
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
  } satisfies Operation;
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

function revealPhone(): Operation {
  return {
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
  };
}

it('[AC-F1-08czr#10] 查看完整手机号，只开短信时按本人方式提交', async () => {
  const body = await smsOnly(revealPhone(), true);
  expect(body).toEqual({ field: 'phone', reason: users.REASON });
});

it('[AC-F1-08czr#45] 查看完整手机号，动态码和短信都开启时可选短信或切回动态码', async () => {
  const body = await bothMethods(revealPhone());
  expect(body).toEqual({ field: 'phone', reason: users.REASON });
});

async function expectFailure(prior: bindingForm.Before) {
  await waitFor(() => {
    const messages = [...screen.queryAllByRole('alert'), ...screen.queryAllByRole('status')];
    const text = messages.map((node) => bindingForm.freshIn(prior, node)).join('');
    expect(text, '页面应显示新的失败提示').toMatch(/\S/);
  }, SHORT);
}

async function expectNoRetry(server: risk.Server | bindings.Server, prior: bindingForm.Before) {
  await expectFailure(prior);
  await afterResponse();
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
      const { write, prior } = await changeRebate(server, 'pdd', action, bindings.REASON);
      expect(server.answerOf(write)).toBe(10003);
      await expectNoRetry(server, prior);
      expect(bindingForm.freshText(prior)).not.toMatch(bindingForm.HINT[action]);
      expect(directFetch).not.toHaveBeenCalled();
      return;
    }

    const user = risk.userIn(action === 'unban' ? 'banned' : 'normal');
    const server = risk.createServer(user, { writes: [action] });
    server.once('PUT', risk.RISK_PATH, () => risk.failure(10003, { tier: 'sudo' }));
    const { directFetch } = await riskForm.openUser(server);
    const { write, prior } = await changeRisk(server, action, {
      reason: risk.REASON,
      ...(action === 'unban' ? {} : { category: 'abnormal_trade' as const }),
      ...(action === 'freeze' ? { period: 'none' as const } : {}),
    });
    expect(write.body).toMatchObject({ action });
    expect(server.answerOf(write)).toBe(10003);
    await expectNoRetry(server, prior);
    riskForm.expectNoSuccess(prior);
    expect(directFetch).not.toHaveBeenCalled();
  },
);

it.each([429, 500])(
  '[AC-F1-08czr#49] 仅短信账号解冻自动发码遇到 HTTP %i，保留弹窗并提示失败，服务端出错后可重发完成解冻',
  async (status) => {
    const action = unfreeze();
    const sms = VERIFY + '/sms-codes';
    const proof = 'example-unfreeze-sms-proof';
    const firstSend = Promise.withResolvers<Response>();
    let sends = 0;
    let completed = false;
    const app = await mount(action.route, (call) => {
      if (call.path === PERMISSIONS) {
        return ok({ ...operator(false), totp_unbound: true, verify_phone_masked: '138****5678' });
      }
      if (call.path === sms) {
        if (++sends === 1) return firstSend.promise;
        return ok({ resend_after_sec: 60, expires_in_sec: 300 });
      }
      if (call.path === VERIFY) {
        return ok({ step_up_token: proof, tier: 'sms', expire_at: '2099-01-01T00:00:00Z' });
      }
      if (call.path === action.path) {
        if (call.token !== proof) return challenge('sudo');
        completed = true;
      }
      if (completed && call.path === risk.DETAIL) {
        return ok(risk.userDetail(risk.riskRow('normal', risk.ROW.frozen + 1)));
      }
      return action.reply(call);
    });
    const writes = () => app.at(action.path);
    const form = await action.open();
    let prior: bindingForm.Before;
    try {
      await click(ordinaryButton(form, action.submit));
      await waitFor(() => expect(app.at(sms)).toHaveLength(1), SHORT);
      expect(writes()).toHaveLength(1);
      expect(writes()[0]).toMatchObject({ method: 'PUT', token: null });
      expect(writes()[0]!.body).toStrictEqual(thawed);
      expect(app.calls.indexOf(writes()[0]!)).toBeLessThan(app.calls.indexOf(app.at(sms)[0]!));
      prior = bindingForm.before();
    } finally {
      firstSend.resolve(
        status === 429 ? rejected(42901, undefined, { 'Retry-After': '17' }) : error(500, 50001),
      );
    }
    await expectFailure(prior);
    await afterResponse();
    const modal = verificationDialog();
    expect(inputs('sms')).toHaveLength(1);
    expect(inputs('totp')).toHaveLength(0);
    expect(switches('totp')).toHaveLength(0);
    expect(writes()).toHaveLength(1);
    expect(app.at(VERIFY)).toHaveLength(0);
    expect(app.at(sms).map((call) => call.method)).toEqual(['POST']);
    if (status === 429) return;

    await press(/重新发送/, modal);
    await waitFor(() => expect(app.at(sms)).toHaveLength(2), SHORT);
    expect(app.at(VERIFY)).toHaveLength(0);
    expect(writes()).toHaveLength(1);
    expect(inputs('sms')).toHaveLength(1);
    await fill(inputs('sms')[0]!, '654321');
    await press('验证并继续', verificationDialog());
    await expectStableWrites(writes, 2);
    await waitFor(() => expect(riskForm.headerState()).toMatch(riskForm.STATE_SHOWN.normal), SHORT);
    expect(app.at(sms).map((call) => call.method)).toEqual(['POST', 'POST']);
    expect(app.at(VERIFY)).toHaveLength(1);
    expect(app.at(VERIFY)[0]).toMatchObject({
      method: 'POST',
      body: { tier: 'sms', code: '654321' },
    });
    const verification = app.at(VERIFY)[0]!.body as { method?: string; tier: string };
    expect(verification.method ?? verification.tier).toBe('sms');
    const sent = app.calls.filter((call) => call.method !== 'GET');
    expect(sent.map((call) => call.path)).toEqual([action.path, sms, sms, VERIFY, action.path]);
    expect(writes()).toHaveLength(2);
    expect(writes()[1]).toMatchObject({ method: 'PUT', token: proof });
    expect(writes()[1]!.body).toStrictEqual(thawed);
  },
);

// @vitest-environment jsdom
import { act, fireEvent } from '@testing-library/react';
import { expect, it } from 'vitest';
import { compareUserSudo } from '../admin-step-up-tiers/optional-users.ts';
import { exportRow } from '../admin-exports-filters/exports-fixtures.ts';
import * as users from '../admin-user-relations/relations-fixtures.ts';
import * as exports from '../admin-users-export/export-fixtures.ts';
import {
  USER,
  button,
  click,
  compare,
  dialog,
  field,
  fill,
  ok,
  page,
  press,
  visible,
  type Call,
} from './helpers.ts';

function detail(user: users.UserDetail, path: string, result: object) {
  const { user_id, nickname, phone_masked, level, created_at } = user;
  const row = { user_id, nickname, phone_masked, level, created_at, risk_state: user.risk.state };
  return {
    route: `/users?user_id=${user.user_id}`,
    path,
    keyed: false,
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

type FormCase = Omit<Parameters<typeof compare>[0], 'open'> & {
  open: () => Promise<HTMLElement>;
  submit: RegExp;
};

function compareSubmitLabel(test: FormCase) {
  // compare 先免验再对照，每组只 prepare 一次，免验组取消后会再次打开表单。
  let group = 0;
  return compare({
    ...test,
    prepare: async () => {
      group += 1;
      await test.prepare?.();
    },
    open: async () => {
      const box = await test.open();
      const submit = await button(test.submit, box);
      if (group === 1) expect(submit.textContent).not.toContain('验证');
      // 对照组允许直接写的用例属 none 档（BR-ID-34），按钮文案不限。
      else if (!test.allowDirectWrite) expect(submit.textContent).toContain('验证');
      return box;
    },
  });
}

it('[AC-F1-08czm#37] 查看完整手机号免验仍须确认查看原因，取消不调取', async () => {
  const body = await compareUserSudo({
    ...detail(users.detail(), users.REVEAL, {
      user_id: users.UID,
      field: 'phone',
      value: users.PHONE,
    }),
    open: async () => {
      const main = await visible(() => document.querySelector('main'), '用户详情主内容区');
      const entry = /^(?:loading\s*)?查看(?:完整手机号)?$/;
      return reasonForm(entry, '查看完整手机号', users.REASON, main);
    },
    submit: /查\s*看|确\s*认/,
    normalSubmit: /^确认查看$/,
  });
  expect(body).toEqual({ field: 'phone', reason: users.REASON });
});

it('[AC-F1-08czm#38] 导出完整手机号免验只确认一次，取消不创建，保留筛选和原因', async () => {
  const task = exportRow(undefined, 'pending', {
    resource: 'users',
    filters_summary: '风控状态：正常',
    masked: false,
    created_by: USER.admin_id,
    created_by_name: USER.username,
  });
  const body = await compareUserSudo({
    route: '/users?risk_state=normal',
    path: exports.EXPORTS,
    keyed: false,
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
    submit: /导\s*出$/,
    normalSubmit: /^确认导出$/,
    checkLabel: true,
  });
  expect(body).toEqual({
    resource: 'users',
    filters: { risk_state: 'normal' },
    unmasked: true,
    reason: exports.REASON,
  });
});

it('[AC-F1-08czm#41] 改邀请人免验只确认原表单，取消不写，仍指定同一新上级', async () => {
  const change = { inviter_user_id: users.NEW_PARENT, reason: users.CHANGE_REASON };
  const body = await compareSubmitLabel({
    ...detail(users.detail(), users.INVITER, {
      ...users.detail(),
      inviter_user_id: users.NEW_PARENT,
    }),
    allowDirectWrite: true,
    open: async () => {
      const box = await reasonForm(/^改上级$/, '改上级', change.reason);
      await fill(await field(box, /新上级 UID/), change.inviter_user_id);
      return box;
    },
    submit: /保\s*存|确\s*认/,
  });
  expect(body).toEqual(change);
});

it('[AC-F1-08czm#42] 调等级免验只确认原表单，取消不写，保留目标等级和原因', async () => {
  const level = 'L3';
  const body = await compareSubmitLabel({
    ...detail(users.detail(), users.LEVEL, { ...users.detail(), level }),
    allowDirectWrite: true,
    open: async () => {
      const box = await reasonForm(/^调等级$/, '调等级', users.CHANGE_REASON);
      const input = await field(box, /新等级/);
      await act(async () => {
        fireEvent.mouseDown(input);
      });
      const option = await visible(() => {
        const options = document.querySelectorAll<HTMLElement>('.ant-select-item-option-content');
        return Array.from(options).find((node) => node.textContent === level);
      }, level);
      await click(option);
      return box;
    },
    submit: /保\s*存|确\s*认/,
  });
  expect(body).toEqual({ level, reason: users.CHANGE_REASON });
});

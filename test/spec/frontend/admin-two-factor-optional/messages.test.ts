// @vitest-environment jsdom
import { screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  LIST,
  PHONE,
  PREVIEW,
  SIGN,
  TEMPLATE,
  active,
  channelPath,
  enablePath,
  items,
  pending,
  retestPath,
  type ChannelItem,
} from '../admin-messages/fixtures.ts';
import {
  PERMISSIONS,
  VERIFY,
  click,
  dialog,
  expectNoVerification,
  expectStableWrites,
  mount,
  ok,
  operator,
  press,
  queryDialog,
  tab,
  unmount,
  verifyIfPrompted,
  visible,
} from './helpers.ts';

interface Action {
  path: string;
  item: ChannelItem;
  result: object;
  // 从开关直接触发的请求是 PATCH，从短信页签提交的是 POST。
  method: 'PATCH' | 'POST';
  start: () => Promise<void>;
  confirmation: Ordinary | Existing;
}

interface Ordinary {
  operation: string;
  details?: string[];
}

interface Existing {
  title: string;
  detail: string;
  submit: string;
}

async function run(action: Action, waived: boolean) {
  const app = await mount('/messages', (call) => {
    if (call.path === PERMISSIONS) {
      return ok({ ...operator(waived), verify_phone_masked: PHONE });
    }
    if (call.path === LIST) return ok({ items: [action.item] });
    if (call.path === action.path && call.method === action.method) return ok(action.result);
    return undefined;
  });
  const writes = () =>
    app.calls.filter((call) => call.method !== 'GET' && !call.path.startsWith(VERIFY));
  const pending = () => {
    expectNoVerification(app);
    expect(writes()).toEqual([]);
  };
  if (action.method === 'POST') await tab(/^短信$/);

  const confirm = action.confirmation;
  async function open() {
    await action.start();
    if ('title' in confirm) {
      const box = await dialog(confirm.title);
      expect(box.textContent).toContain(confirm.detail);
      return box;
    }
    expectNoVerification(app);
    const box = await dialog('确认操作');
    expect(box.textContent).toContain(`本次操作：${confirm.operation}`);
    for (const detail of confirm.details ?? []) {
      expect(box.textContent).toContain(detail);
    }
    return box;
  }

  if (waived) {
    const first = await open();
    pending();
    await press(/取\s*消/, first);
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
    pending();
  }

  if (waived || 'title' in confirm) {
    const box = await open();
    pending();
    await press('submit' in confirm ? confirm.submit : '确认执行', box);
  } else {
    await action.start();
  }

  if (waived) {
    expectNoVerification(app);
    await waitFor(() => expect(queryDialog('确认操作')).toBeNull());
  } else {
    await verifyIfPrompted(writes);
  }
  await expectStableWrites(writes);
  const sent = writes()[0]!;
  expect(sent.path).toBe(action.path);
  expect(sent.method).toBe(action.method);
  if (waived) {
    expect(sent.token).toBeNull();
    expectNoVerification(app);
  }
  const query = Object.fromEntries(sent.url.searchParams);
  if (action.method === 'POST') {
    expect({ variant: 'default', ...query }).toEqual({ variant: 'default' });
  } else {
    expect(query).toEqual({});
  }
  return { body: sent.body, query };
}

async function compareMessage(action: Action) {
  const waived = await run(action, true);
  unmount();
  expect(await run(action, false)).toStrictEqual(waived);
  return waived.body;
}

async function toggle(name: RegExp) {
  await click(await visible(() => screen.queryByRole('switch', { name }), String(name)));
}

it('[AC-F1-08czm#56] 关闭推送免验先确认模板和渠道，取消不改，确认只改推送', async () => {
  const item = items().find((row) => row.code === 'WD_FAILED')!;
  const body = await compareMessage({
    item,
    path: channelPath(item.code),
    method: 'PATCH',
    result: { ...item, channels: ['inbox', 'sms'], row_version: item.row_version + 1 },
    start: () => toggle(/^推送 WD_FAILED/),
    confirmation: { operation: '关闭「提现失败」的推送' },
  });
  expect(body).toEqual({ push: false, row_version: item.row_version });
});

it('[AC-F1-08czm#57] 打开计费短信免验只问一次按条计费，取消不改，确认保留计费标志', async () => {
  const item = items().find((row) => row.code === 'WD_SUCCESS')!;
  const body = await compareMessage({
    item,
    path: channelPath(item.code),
    method: 'PATCH',
    result: {
      ...item,
      channels: [...item.channels, 'sms'],
      sms_state: 'enabled',
      row_version: item.row_version + 1,
    },
    start: () => toggle(/^短信 WD_SUCCESS/),
    confirmation: {
      title: '打开「提现成功」的短信？',
      detail: '按条计费',
      submit: '确认打开',
    },
  });
  expect(body).toEqual({ sms: true, confirm_sms_billing: true, row_version: item.row_version });
});

it('[AC-F1-08czm#58] 启用短信配置免验先确认新模板和即时影响，取消不启用', async () => {
  const item = items().find((row) => row.code === 'UNION_AUTH_EXPIRING')!;
  const next = active(TEMPLATE.unionPending, PREVIEW.unionPending);
  const body = await compareMessage({
    item,
    path: enablePath(item.code),
    method: 'POST',
    result: {
      ...item,
      sms_registrations: [{ ...item.sms_registrations[0], active: next, pending: null }],
      row_version: item.row_version + 1,
    },
    start: () => press('启用 站长授权即将到期 的新配置'),
    confirmation: {
      operation: '启用「站长授权即将到期」的新配置',
      details: [`新配置：【${SIGN}】${TEMPLATE.unionPending}`, '给用户的短信立即改用新配置'],
    },
  });
  expect(body).toEqual({ row_version: item.row_version });
});

it('[AC-F1-08czm#59] 发送测试短信免验只确认一次验证手机号，取消不发，确认只发一次', async () => {
  const item = items().find((row) => row.code === 'WD_FAILED')!;
  const next = pending(TEMPLATE.wdFailedPending, PREVIEW.wdFailedPending, 'accepted');
  const body = await compareMessage({
    item,
    path: retestPath(item.code),
    method: 'POST',
    result: {
      item: {
        ...item,
        sms_registrations: [{ ...item.sms_registrations[0], pending: next }],
        row_version: item.row_version + 1,
      },
      test_send_phone_masked: PHONE,
    },
    start: () => press('重新测试 提现失败'),
    confirmation: { title: '测试发送：提现失败', detail: PHONE, submit: '发送测试短信' },
  });
  expect(body).toEqual({ row_version: item.row_version });
});

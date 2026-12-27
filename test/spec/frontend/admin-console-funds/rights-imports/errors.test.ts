// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { TRACE_ID, denied, failure, rejected } from '../../admin-fund-ledger/fixtures.ts';
import { fieldError, fillWindow, textbox } from '../../admin-orders-sync/helpers.ts';
import { fileInput } from '../../admin-platform-icons-upload/helpers.ts';
import { JD_ACCOUNT } from '../../admin-union-pids/fixtures.ts';
import { observe } from '../../admin-write-outcome-unknown/replies.ts';
import { CHANNEL, PUNISH, RIGHTS, checkPost, queued, service } from './fixtures.ts';
import { ACCOUNT, CONFIRM, FIRST, button, dialog, next, pick, ready, submit } from './flows.ts';

function tooLarge(): Response {
  return Response.json(
    { code: 20001, msg: '参数错误', data: { fields: ['body'] }, trace_id: TRACE_ID },
    { status: 413 },
  );
}

function limited(): Response {
  return Response.json(
    { code: 42901, msg: '请求过于频繁', trace_id: TRACE_ID },
    { status: 429, headers: { 'Retry-After': '5' } },
  );
}

// 优先读控件关联的错误说明，也接受同一字段下紧邻的可见文字，不能用整张表单兜底。
function messageAt(input: HTMLElement, form: HTMLElement): string {
  const error = fieldError(input);
  if (error) return error;
  let node = input.parentElement;
  let text = '';
  while (node && node !== form) {
    const fields = node.querySelectorAll('input:not([type="hidden"]):not([type="radio"]),select');
    if (fields.length > (input.matches('input[type="radio"]') ? 0 : 1)) break;
    text = node.textContent ?? '';
    node = node.parentElement;
  }
  return text;
}

function choice(form: HTMLElement, label: RegExp, selected: RegExp): HTMLElement {
  const ui = within(form);
  const inputs = [
    ...ui.queryAllByRole('combobox', { name: label }),
    ...ui.queryAllByRole('radio', { name: selected }),
  ];
  expect(inputs, String(label)).toHaveLength(1);
  return inputs[0]!;
}

it.each([
  [42, 'file', '文件读不出来，或超过 1 万行，请检查后重新选择'],
  [43, 'body', '文件太大，请拆分后分次导入'],
  [44, 'reason_sub', '原因细分不正确，请重新选择'],
  [45, 'kind', /类型(?:不正确|不支持)，请重新选择/],
  [46, 'platform', /平台(?:不正确|不支持)，请重新选择/],
] as const)(
  '[AC-F1-10m-RIGHTS#%i] 20001 指向 %s（body 为 413），返回首步在对应字段提示并保留文件与选择',
  { timeout: 60_000 },
  async (_, field, message) => {
    const api = service();
    const { root, file } = await ready(api, '违规单');
    await pick(root, /原因细分/, /虚假交易/);
    await next(api);
    api.state.submit = field === 'body' ? tooLarge : () => rejected([field]);
    await submit(api);
    checkPost(api, file, { ...PUNISH, reason_sub: 'FAKE_TRADE' });
    const form = dialog(FIRST);
    expect(screen.queryAllByRole('dialog', { name: CONFIRM })).toEqual([]);
    const inputs = {
      file: () => fileInput(form),
      body: () => fileInput(form),
      kind: () => choice(form, /类型/, /违规单/),
      platform: () => choice(form, /平台/, /京东/),
      reason_sub: () => choice(form, /原因细分/, /虚假交易/),
    };
    expect(messageAt(inputs[field](), form)).toMatch(message);
    expect(form.textContent).toContain(file.name);
    expect(form.textContent).toContain('京东');
    expect(form.textContent).toContain('违规单');
    expect(form.textContent).toContain('虚假交易');
  },
);

it(
  '[AC-F1-10m-RIGHTS#47] 20001 指向联盟账号，回到账号下提示并保留完整 ID 与文件',
  { timeout: 60_000 },
  async () => {
    const api = service(CHANNEL);
    const { file } = await ready(api, '渠道单');
    await next(api);
    api.state.submit = () => rejected(['union_account_id']);
    await submit(api);
    checkPost(api, file, { kind: 'channel', platform: 'jd', union_account_id: JD_ACCOUNT });
    const form = dialog(FIRST);
    const input = textbox(form, ACCOUNT);
    expect(messageAt(input, form)).toContain('联盟账号不存在，或不属于所选平台');
    expect(input.value).toBe(JD_ACCOUNT);
    expect(form.textContent).toContain(file.name);
  },
);

it.each([
  [48, 'time_basis', /筛选方式(?:不正确|不支持)，请重新选择/],
  [49, 'from', /开始时间(?:不正确|不支持)，请重新选择/],
  [50, 'to', /结束时间(?:不正确|不支持)，请重新选择/],
] as const)(
  '[AC-F1-10m-RIGHTS#%i] 20001 指向 %s，在对应控件下提示，保留所选时间窗与文件',
  { timeout: 60_000 },
  async (_, field, message) => {
    const api = service();
    const { root, file } = await ready(api);
    await pick(root, /按时间筛选/, /付款时间/);
    await fillWindow(root, '2026-12-03 10:21', '2026-12-06 13:18');
    await next(api);
    api.state.submit = () => rejected([field]);
    await submit(api);
    checkPost(api, file, {
      ...RIGHTS,
      time_basis: 'paid',
      from: expect.stringMatching(/^2026-12-03T(?:10:21:00(?:\.000)?\+08:00|02:21:00(?:\.000)?Z)$/),
      to: expect.stringMatching(/^2026-12-06T(?:13:18:00(?:\.000)?\+08:00|05:18:00(?:\.000)?Z)$/),
    });
    const form = dialog(FIRST);
    const from = textbox(form, /开始时间/);
    const to = textbox(form, /结束时间/);
    const inputs = { from, to, time_basis: choice(form, /按时间筛选/, /付款时间/) };
    expect(messageAt(inputs[field], form)).toMatch(message);
    expect(from.value.replace('T', ' ')).toContain('2026-12-03 10:21');
    expect(to.value.replace('T', ' ')).toContain('2026-12-06 13:18');
    expect(form.textContent).toContain(file.name);
  },
);

// 只观察页面收到拒绝后的反馈。和订单页替身一样，统一登录跳转由注入的 onError 隔离。
it.each([
  [51, 10403, denied, '没有权限，未导入。请联系超级管理员开通。'],
  [52, 42901, limited, '操作太频繁，请稍后再试。未导入。'],
  [53, 10001, () => failure(10001, undefined, '请先登录'), '导入没有提交成功，请稍后再试。'],
] as const)(
  '[AC-F1-10m-RIGHTS#%i] 确定拒绝 %i 时留在确认框，明确提示未提交，不自动重发',
  { timeout: 60_000 },
  async (_, _code, reply, message) => {
    const api = service();
    const { file } = await ready(api);
    await next(api);
    api.state.submit = reply;
    await submit(api);
    await observe();
    const review = dialog(CONFIRM);
    expect(review.textContent).toContain(message);
    expect(review.textContent).not.toContain('可能已经提交');
    expect(button(review, CONFIRM)).toBeDefined();
    checkPost(api, file, RIGHTS);
  },
);

it(
  '[AC-F1-10m-RIGHTS#67] 原因细分被拒后只改原因，原文件和平台随第二次确认发出',
  { timeout: 60_000 },
  async () => {
    const api = service();
    const { root, file } = await ready(api, '违规单');
    await pick(root, /原因细分/, /虚假交易/);
    await next(api);
    api.state.submit = () => rejected(['reason_sub']);
    await submit(api);
    checkPost(api, file, { ...PUNISH, reason_sub: 'FAKE_TRADE' });
    await pick(dialog(FIRST), /原因细分/, /^无$/);
    await next(api, 1);
    api.state.submit = queued;
    await submit(api);
    checkPost(api, file, { ...PUNISH, reason_sub: 'none' }, 2);
  },
);

it(
  '[AC-F1-10m-RIGHTS#68] 权限拒绝后留在原确认框，人工再点确认才再次提交',
  { timeout: 60_000 },
  async () => {
    const api = service();
    const { file } = await ready(api);
    await next(api);
    api.state.submit = denied;
    await submit(api);
    checkPost(api, file, RIGHTS);
    expect(dialog(CONFIRM).textContent).toContain(file.name);
    api.state.submit = queued;
    await submit(api);
    checkPost(api, file, RIGHTS, 2);
  },
);

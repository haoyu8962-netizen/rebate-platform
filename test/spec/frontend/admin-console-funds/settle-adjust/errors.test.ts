// @vitest-environment jsdom
import { screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { fieldError } from '../../admin-fund-ledger/helpers.ts';
import { TRACE_ID, denied, rejected } from '../../admin-settle-bills/fixtures.ts';
import { main, textbox } from '../../admin-settle-bills/helpers.ts';
import { LIST, PATH, conflict, service } from './fixtures.ts';
import { checkWrite, dialog, send } from './flows.ts';

function limited(): Response {
  return Response.json(
    { code: 42901, msg: '请求过于频繁', trace_id: TRACE_ID },
    { status: 429, headers: { 'Retry-After': '5' } },
  );
}

const errors = [
  [10403, denied, '当前账号没有这项操作的权限，请联系超级管理员开通。'],
  [20901, () => conflict(20901), '这次提交与之前的内容不一致，请关闭后重新打开再提交。'],
  [42901, limited, '操作太频繁，请稍后再试。'],
] as const;
const cases = (['生成', '批准', '驳回'] as const).flatMap((action, i) =>
  errors.map(
    ([code, reply, message], j) =>
      [36 + i * errors.length + j, action, code, reply, message] as const,
  ),
);

it.each(cases)(
  '[AC-F1-10m-ADJ#%i] %s收到 %i 显示对应的确定拒绝提示，不引导按结果未知重试',
  { timeout: 60_000 },
  async (_, action, _code, reply, message) => {
    const api = service();
    api.server.once('POST', PATH[action], reply);
    await send(api, action);
    await waitFor(() => expect(document.body.textContent).toContain(message));
    expect(document.body.textContent).not.toContain('没有收到确定的结果');
    checkWrite(api, action);
  },
);

it.each([
  [45, '驳回', 'reason', /原因/, '原因不符合要求，请核对'],
  [46, '生成', 'bill_date', /月结账单日/, '月结账单日不能晚于今天'],
] as const)(
  '[AC-F1-10m-ADJ#%i] %s遇 20001 指向 %s，保留对话框并在对应字段下显示提示',
  { timeout: 60_000 },
  async (_, action, field, label, message) => {
    const api = service();
    api.server.once('POST', PATH[action], () => rejected([field]));
    await send(api, action);
    await waitFor(() => expect(fieldError(textbox(dialog(action), label))).toContain(message));
    checkWrite(api, action);
  },
);

it(
  '[AC-F1-10m-ADJ#47] 生成候选遇 20001 指向平台时提示核对提交内容，不误报账单日错误',
  { timeout: 60_000 },
  async () => {
    const api = service();
    api.server.once('POST', PATH.生成, () => rejected(['platform']));
    await send(api, '生成');
    expect(document.body.textContent).toContain('提交内容不符合要求，请核对后再提交。');
    expect(document.body.textContent).not.toContain('月结账单日不能晚于今天');
  },
);

it.each([
  [48, '批准', 20001],
  [49, '驳回', 20001],
  [50, '批准', 20902],
  [51, '驳回', 20902],
] as const)(
  '[AC-F1-10m-ADJ#%i] %s遇批次错误 %i，关闭确认框并重新读取列表，区分不可见和已处理',
  { timeout: 60_000 },
  async (_, action, code) => {
    const api = service();
    api.server.once('POST', PATH[action], () =>
      code === 20001 ? rejected(['batch_id']) : conflict(20902),
    );
    await send(api, action);
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
    const message =
      code === 20001
        ? '补差批次不存在或已不可见，列表已重新读取。'
        : '这个批次已处理过，列表已重新读取，请核对。';
    expect(main().textContent).toContain(message);
    const after = api.server.log.slice(api.server.log.indexOf(api.writes()[0]!) + 1);
    expect(after).toContainEqual(
      expect.objectContaining({ method: 'GET', path: LIST, query: api.reads()[0]!.query }),
    );
    checkWrite(api, action);
  },
);

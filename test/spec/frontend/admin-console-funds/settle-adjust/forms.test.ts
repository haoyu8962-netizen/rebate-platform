// @vitest-environment jsdom
import { screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { fillDay } from '../../admin-fund-ledger/helpers.ts';
import { choose, click, main, settle, settled, textbox } from '../../admin-settle-bills/helpers.ts';
import { fill } from '../../admin-settle-bills-write/helpers.ts';
import { PATH, TODAY, service, success } from './fixtures.ts';
import { button, checkWrite, enter, open, prepare, send, submit } from './flows.ts';

it.each([
  [15, '空原因', '', '请填写原因'],
  [16, '全空白', ' 　  ', '请填写原因'],
  [17, '201 字', '核'.repeat(201), '原因最多 200 字'],
] as const)(
  '[AC-F1-10m-ADJ#%i] 整批驳回遇%s显示对应的原因提示，不发出任何写请求',
  { timeout: 60_000 },
  async (_, _name, reason, message) => {
    const api = service();
    const root = await prepare(api, '驳回', reason);
    await click(button(root, '确认驳回'));
    await waitFor(() => expect(root.textContent).toContain(message));
    await settled(api.server);
    expect(api.writes()).toEqual([]);
  },
);

it(
  '[AC-F1-10m-ADJ#18] 驳回原因恰好 200 字可提交，保留首尾和中间空格，仅提交 reason',
  { timeout: 60_000 },
  async () => {
    const api = service();
    const reason = ' 复核  账单' + '差'.repeat(192) + ' ';
    const root = await prepare(api, '驳回', reason);
    api.server.once('POST', PATH.驳回, () => success('驳回'));
    await submit(root, '驳回');
    await settled(api.server);
    checkWrite(api, '驳回', 1, reason);
    expect(main().textContent).toContain('已驳回整批，共 1 条候选');
  },
);

it(
  '[AC-F1-10m-ADJ#19] 生成候选时必须选择平台，只填正确的月结账单日也要提示且不发请求',
  { timeout: 60_000 },
  async () => {
    const api = service();
    await enter(api);
    const root = await open('生成');
    await fillDay(textbox(root, /月结账单日/), TODAY);
    await click(button(root, '确认生成'));
    await waitFor(() => expect(root.textContent).toContain('请选择平台'));
    await settle();
    expect(api.writes()).toEqual([]);
  },
);

it.each([
  [20, '未填', '', '请选择月结账单日'],
  [21, '日期不存在', '2026-02-30', '请选择正确的月结账单日'],
  [22, '北京明天', '2026-10-08', '月结账单日不能晚于今天'],
] as const)(
  '[AC-F1-10m-ADJ#%i] 生成候选时账单日为%s，提示核对月结账单日并拦截提交',
  { timeout: 60_000 },
  async (_, _name, day, message) => {
    const api = service();
    await enter(api);
    const root = await open('生成');
    await choose(root, /平台/, /京东/);
    await fill(textbox(root, /月结账单日/), day);
    await click(button(root, '确认生成'));
    await waitFor(() => expect(root.textContent).toContain(message));
    await settle();
    expect(api.writes()).toEqual([]);
  },
);

it(
  '[AC-F1-10m-ADJ#23] UTC 仍是 6 日，北京已是 7 日，允许仅提交平台和 7 日，成功只提示已提交任务',
  { timeout: 60_000 },
  async () => {
    const api = service();
    api.server.once('POST', PATH.生成, () => success('生成'));
    await send(api, '生成');
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
    const message = '已提交生成任务，完成后候选会出现在列表，请稍后点【查询】刷新。';
    expect(main().textContent).toContain(message);
  },
);

// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { fill, fillTime, fillWindow, textbox } from '../../admin-orders-sync/helpers.ts';
import { chooseFile } from '../../admin-platform-icons-upload/helpers.ts';
import { JD_ACCOUNT } from '../../admin-union-pids/fixtures.ts';
import { CHANNEL, PUNISH, checkPost, sample, service } from './fixtures.ts';
import {
  ACCOUNT,
  FIRST,
  blocked,
  dialog,
  next,
  pick,
  press,
  ready,
  start,
  submit,
} from './flows.ts';

it.each([
  [18, '清单.xlsx', 0, '这个文件是空的，请重新选择'],
  [19, '超限.xlsx', 1024 * 1024 + 1, '文件超过 1 MB，请拆分后分次导入'],
  [20, '旧格式.xls', 128, '只能导入 xlsx 文件'],
  [21, '清单.xlsx.csv', 256, '只能导入 xlsx 文件'],
] as const)(
  '[AC-F1-10m-RIGHTS#%i] %s（%i 字节）在第一步拦截，不请求服务端',
  { timeout: 60_000 },
  async (_, name, size, message) => {
    const api = service();
    const root = await start(api);
    await pick(root, /平台/, /京东/);
    await chooseFile(root, sample(name, size));
    await blocked(api, message);
  },
);

it(
  '[AC-F1-10m-RIGHTS#22] 未选文件时第一步提示请选择文件，不发请求',
  { timeout: 60_000 },
  async () => {
    const api = service();
    await pick(await start(api), /平台/, /京东/);
    await blocked(api, '请选择文件');
  },
);

it(
  '[AC-F1-10m-RIGHTS#23] 未选平台时第一步提示请选择平台，不发请求',
  { timeout: 60_000 },
  async () => {
    const api = service();
    await chooseFile(await start(api), sample());
    await blocked(api, '请选择平台');
  },
);

it(
  '[AC-F1-10m-RIGHTS#24] 文件大小恰好达到上限可进入确认，下一步不发请求',
  { timeout: 60_000 },
  async () => {
    const api = service();
    const root = await start(api);
    await pick(root, /平台/, /京东/);
    await chooseFile(root, sample('边界.xlsx', 1024 * 1024));
    const review = await next(api);
    expect(review.textContent).toContain('边界.xlsx');
    expect(api.server.log).toEqual(api.reads());
  },
);

it.each([
  [25, '维权单', '开始时间', '结束时间'],
  [26, '违规单', '结束时间', '开始时间'],
] as const)(
  '[AC-F1-10m-RIGHTS#%i] %s只填%s而缺%s，不允许提交单端窗口',
  { timeout: 60_000 },
  async (...[, kind, label, ,]) => {
    const api = service();
    const { root } = await ready(api, kind);
    await pick(root, /按时间筛选/, /付款时间/);
    await fillTime(textbox(root, new RegExp(label)), '2026-12-01 16:34');
    await blocked(api, '请选择时间');
  },
);

it.each([
  [27, '2026-12-01 08:08'],
  [28, '2026-12-01 08:07'],
] as const)(
  '[AC-F1-10m-RIGHTS#%i] 收货窗口结束于 %s，不晚于 08:08 时拒绝进入确认',
  { timeout: 60_000 },
  async (_, end) => {
    const api = service();
    const { root } = await ready(api, '违规单');
    await pick(root, /按时间筛选/, /收货时间/);
    await fillWindow(root, '2026-12-01 08:08', end);
    await blocked(api, '结束时间须晚于开始时间');
  },
);

it.each([
  [29, '空白', '', '请选择联盟账号'],
  [30, '不完整', JD_ACCOUNT.slice(-8), '请填写完整的联盟账号 ID'],
] as const)(
  '[AC-F1-10m-RIGHTS#%i] 渠道单联盟账号%s时不发请求',
  { timeout: 60_000 },
  async (_, _label, value, message) => {
    const api = service(CHANNEL);
    const root = await start(api);
    await pick(root, /类型/, /渠道单/);
    await pick(root, /平台/, /京东/);
    if (value) await fill(textbox(root, ACCOUNT), value);
    await chooseFile(root, sample());
    await blocked(api, message);
  },
);

it.each([
  [31, '维权单', '命中的订单按维权处理：返利会减少或作废，已经到余额的会扣回。'],
  [32, '违规单', '命中的订单按违规处理：返利会作废，已经到余额的会扣回。'],
  [
    33,
    '渠道单',
    '文件里的渠道立即进入黑名单：之后命中的订单，未到余额的返利作废，已经到余额的转人工复核。',
  ],
] as const)(
  '[AC-F1-10m-RIGHTS#%i] %s确认前列明文件、类型、平台、具体影响和不可撤回提示',
  { timeout: 60_000 },
  async (_, kind, impact) => {
    const api = service(CHANNEL);
    const { file } = await ready(api, kind);
    const review = await next(api);
    expect(review.textContent).toContain(file.name);
    expect(review.textContent).toMatch(/2(?:\.0+)?\s*Ki?B|2,?048\s*(?:B|字节)/i);
    expect(review.textContent).toContain(kind);
    expect(review.textContent).toContain('京东');
    expect(review.textContent).toContain(impact);
    expect(review.textContent).toContain('提交后不能撤回，请核对文件和类型。');
    expect(api.server.log).toEqual(api.reads());
  },
);

it(
  '[AC-F1-10m-RIGHTS#34] 确认后返回修改保留文件、平台、类型与子原因，再确认才发一次',
  { timeout: 60_000 },
  async () => {
    const api = service();
    const { root, file } = await ready(api, '违规单');
    await pick(root, /原因细分/, /虚假交易/);
    await press(await next(api), '返回修改');
    expect(dialog(FIRST).textContent).toContain(file.name);
    const review = await next(api);
    expect(review.textContent).toContain('虚假交易');
    expect(api.server.log).toEqual(api.reads());
    await submit(api);
    checkPost(api, file, { ...PUNISH, reason_sub: 'FAKE_TRADE' });
  },
);

it('[AC-F1-10m-RIGHTS#35] 第一步取消关闭对话框，不创建任务', { timeout: 60_000 }, async () => {
  const api = service();
  const { root } = await ready(api);
  await press(root, /^取\s*消$/);
  expect(screen.queryAllByRole('dialog')).toEqual([]);
  expect(api.server.log).toEqual(api.reads());
});

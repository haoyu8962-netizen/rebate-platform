// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { unavailable } from '../../admin-fund-ledger/fixtures.ts';
import { nextPage, settled } from '../../admin-orders/orders-helpers.ts';
import { click, isDisabled, main, settle } from '../../admin-orders-sync/helpers.ts';
import { chooseFile, fileInput } from '../../admin-platform-icons-upload/helpers.ts';
import { badGateway, observe } from '../../admin-write-outcome-unknown/replies.ts';
import { PUNISH, RIGHTS, checkList, checkPost, queued, row, sample, service } from './fixtures.ts';
import {
  CONFIRM,
  FIRST,
  NEXT,
  button,
  dialog,
  enter,
  next,
  pick,
  press,
  ready,
  submit,
} from './flows.ts';

it(
  '[AC-F1-10m-RIGHTS#36] 确认导入只发一次，响应未到前重复点击也不再提交',
  { timeout: 60_000 },
  async () => {
    const api = service();
    const { file } = await ready(api);
    const review = await next(api);
    expect(api.server.log).toEqual(api.reads());
    const gate = Promise.withResolvers<void>();
    api.state.submit = () => gate.promise.then(queued);
    try {
      await press(review, CONFIRM);
      checkPost(api, file, RIGHTS);
      expect(api.server.pending).toBe(1);
      const confirm = button(dialog(CONFIRM), CONFIRM);
      expect(isDisabled(confirm)).toBe(true);
      await click(confirm);
      await settle();
      checkPost(api, file, RIGHTS);
    } finally {
      await act(async () => gate.resolve());
    }
    await settled(api.server);
    checkPost(api, file, RIGHTS);
  },
);

it(
  '[AC-F1-10m-RIGHTS#37] 第二页新建成功只说已提交，关闭对话框并重新读取第一页',
  { timeout: 60_000 },
  async () => {
    const items = Array.from({ length: 21 }, (_, i) =>
      row({ import_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f' + String(6500 - i) }),
    );
    const api = service(undefined, items);
    await enter(api);
    expect(within(main()).queryAllByRole('button', { name: /^查\s*看/ })).toHaveLength(20);
    await nextPage();
    await settled(api.server);
    checkList(api, [1, 2]);
    expect(within(main()).queryAllByRole('button', { name: /^查\s*看/ })).toHaveLength(1);
    await press(main(), FIRST);
    const root = dialog(FIRST);
    await pick(root, /平台/, /京东/);
    const file = sample();
    await chooseFile(root, file);
    await next(api);
    checkList(api, [1, 2]);
    api.state.submit = () => {
      const import_id = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6c98';
      items.unshift(row({ import_id, created_by_name: '新提交人' }));
      return queued();
    };
    await submit(api);
    checkPost(api, file, RIGHTS);
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
    expect(document.body.textContent).toContain('已提交导入，处理完成后可在这里查看结果');
    checkList(api, [1, 2, 1]);
    expect(main().textContent).toContain('新提交人');
  },
);

const UNKNOWN =
  '没有收到确定的结果，可能已经提交。请关闭后先核对导入记录，确认没有这次导入再重新上传。';
const NOTICE = '没有收到确定的结果，可能已经提交。请先核对下面的导入记录，不要重复上传。';
const offline = () => Promise.reject(new Error('网络连接中断'));

it.each([
  [38, '断线', offline],
  [39, 'HTTP 500', unavailable],
  [40, 'HTTP 502', badGateway],
] as const)(
  '[AC-F1-10m-RIGHTS#%i] %s结果未知时只可关闭，不称未导入，不重发，自动重读一次供核对',
  { timeout: 60_000 },
  async (_, _label, reply) => {
    const api = service();
    const { file } = await ready(api);
    await next(api);
    api.state.submit = () => {
      api.state.items = [row({ created_by_name: '待核对的提交人' })];
      return reply();
    };
    await submit(api);
    await observe();
    checkPost(api, file, RIGHTS);
    const root = dialog(CONFIRM);
    expect(root.textContent).toContain(UNKNOWN);
    const failed = /未导入|未提交|导入失败|没有提交成功|没有导入成功/;
    expect(document.body.textContent).not.toMatch(failed);
    const ui = within(root);
    const close = /^关\s*闭$/;
    expect(ui.queryAllByRole('button', { name: /重\s*试|确认导入|返回修改/ })).toEqual([]);
    const closers = ui.queryAllByRole('button', { name: close });
    expect(closers.length).toBeGreaterThan(0);
    expect(ui.queryAllByRole('button').filter((node) => !closers.includes(node))).toEqual([]);
    checkList(api, [1, 1]);
    expect(main().textContent).toContain(NOTICE);
    expect(main().textContent).toContain('待核对的提交人');
    await click(closers[0]!);
    await observe();
    expect(screen.queryAllByRole('dialog')).toEqual([]);
    expect(main().textContent).toContain(NOTICE);
    checkList(api, [1, 1]);
    checkPost(api, file, RIGHTS);
  },
);

it(
  '[AC-F1-10m-RIGHTS#41] 未知结果关闭核对后重新新建，清除提示与旧表单，空表单不能重发',
  { timeout: 60_000 },
  async () => {
    const api = service();
    const { root, file } = await ready(api, '违规单');
    await pick(root, /原因细分/, /虚假交易/);
    await next(api);
    api.state.submit = offline;
    await submit(api);
    await press(dialog(CONFIRM), /^关\s*闭$/);
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
    expect(main().textContent).toContain(NOTICE);
    expect(main().textContent).toContain('还没有导入记录');
    await press(main(), FIRST);
    expect(main().textContent).not.toContain(NOTICE);
    const fresh = dialog(FIRST);
    expect(fresh.textContent).not.toContain(file.name);
    expect(fresh.textContent).not.toMatch(/原因细分|虚假交易|开始时间|结束时间/);
    expect(fileInput(fresh).files?.length).toBe(0);
    await click(button(fresh, NEXT));
    await settle();
    expect(dialog(FIRST).textContent).toContain('请选择平台');
    await pick(fresh, /平台/, /京东/);
    await click(button(fresh, NEXT));
    await settle();
    expect(dialog(FIRST).textContent).toContain('请选择文件');
    expect(screen.queryAllByRole('dialog', { name: CONFIRM })).toEqual([]);
    checkPost(api, file, { ...PUNISH, reason_sub: 'FAKE_TRADE' });
  },
);

it(
  '[AC-F1-10m-RIGHTS#66] 断线核对后允许重选同一文件，仍须再次确认才提交新任务',
  { timeout: 60_000 },
  async () => {
    const api = service();
    const { file } = await ready(api);
    await next(api);
    api.state.submit = offline;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await submit(api);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      checkPost(api, file, RIGHTS);
      checkList(api, [1, 1]);
    } finally {
      vi.useRealTimers();
    }
    await press(dialog(CONFIRM), /^关\s*闭$/);
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
    checkList(api, [1, 1]);
    expect(main().textContent).toContain('还没有导入记录');
    await press(main(), FIRST);
    const root = dialog(FIRST);
    await pick(root, /平台/, /京东/);
    await chooseFile(root, file);
    await next(api, 1);
    checkPost(api, file, RIGHTS);
    api.state.submit = queued;
    await submit(api);
    checkPost(api, file, RIGHTS, 2);
    expect(document.body.textContent).toContain('已提交导入，处理完成后可在这里查看结果');
  },
);

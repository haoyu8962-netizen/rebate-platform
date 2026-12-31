// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ok, rejected, unavailable } from '../../admin-fund-ledger/fixtures.ts';
import { click, isDisabled, main, settled, textbox } from '../../admin-fund-ledger/helpers.ts';
import { fill } from '../../admin-settle-bills-write/helpers.ts';
import {
  ENTRY,
  PATH,
  REASON,
  conflict,
  created,
  receipt,
  reversed,
  service,
  success,
} from './fixtures.ts';
import {
  REVERSE,
  blocked,
  button,
  checkReads,
  checkWrite,
  enter,
  open,
  prepare,
  refreshed,
  send,
  submit,
} from './flows.ts';

it(
  '[AC-F1-10m-RCPT#29] 红冲前按记录号重新读取，使用本次读到的整笔金额，只提交原因',
  { timeout: 60_000 },
  async () => {
    const api = service();
    await enter(api);
    expect(main().textContent).toContain('¥1,234.56');
    const fresh = receipt({ amount_fen: 1999 });
    const other = created({ ...ENTRY, receipt_date: fresh.receipt_date });
    api.state.rows = [other, fresh];
    const since = api.server.log.length;
    const root = await open('红冲');
    await settled(api.server);
    checkReads(api, since);
    for (const text of [
      '回款记录',
      '京东',
      '2026-10-06',
      '企业支付宝',
      '原凭证号',
      '财务甲',
      '红冲金额（整笔）',
      '¥19.99',
      '红冲后整笔冲回，不能撤销；要改金额，请红冲后重新录入。',
    ]) {
      expect(root.textContent).toContain(text);
    }
    expect(root.textContent).not.toContain('¥1,234.56');
    expect(root.textContent).not.toContain('¥1.13');
    const reason = textbox(root, /原因/);
    const fields = ['textbox', 'spinbutton', 'slider', 'combobox'].flatMap((role) =>
      within(root).queryAllByRole(role),
    );
    const editable = fields.filter((node) => !isDisabled(node) && !node.hasAttribute('readonly'));
    expect(editable).toEqual([reason]);
    await fill(reason, REASON);
    api.server.once('POST', PATH.红冲, () => {
      api.state.rows = [other, reversed(fresh)];
      return success(reversed(fresh));
    });
    await submit(root, '红冲');
    await refreshed(api);
    checkWrite(api, '红冲');
    expect(main().textContent).toContain('已红冲联盟回款 ¥19.99');
    expect(isDisabled(button(main(), REVERSE))).toBe(true);
  },
);

it(
  '[AC-F1-10m-RCPT#30] R1 对账确认的回款也能按整笔红冲，原因允许 200 字',
  { timeout: 60_000 },
  async () => {
    const row = receipt({ method: 'R1_RECON', created_by: null, created_by_name: null });
    const api = service([row]);
    const root = await prepare(api, '红冲');
    const reason = '核'.repeat(200);
    await fill(textbox(root, /原因/), reason);
    api.server.once('POST', PATH.红冲, () => success(reversed(row)));
    await submit(root, '红冲');
    checkWrite(api, '红冲', { reason });
  },
);

it.each([
  [31, '空', '', '请填写原因'],
  [32, '全空白', ' 　  ', '请填写原因'],
  [33, '201 字', '核'.repeat(201), '原因最多 200 字'],
] as const)(
  '[AC-F1-10m-RCPT#%i] 红冲原因为%s时说明原因要求，不发写请求',
  { timeout: 60_000 },
  async (_, _kind, value, message) => {
    const api = service();
    const root = await prepare(api, '红冲');
    await fill(textbox(root, /原因/), value);
    await click(button(root, '确认红冲'));
    await waitFor(() => expect(root.textContent).toContain(message));
    await settled(api.server);
    expect(api.writes()).toEqual([]);
  },
);

it('[AC-F1-10m-RCPT#34] 重新读取回款期间不可确认红冲', { timeout: 60_000 }, async () => {
  const api = service();
  await enter(api);
  const since = api.server.log.length;
  const gate = Promise.withResolvers<void>();
  api.state.intercept = (page) => gate.promise.then(() => ok(page));
  try {
    const root = await open('红冲');
    checkReads(api, since);
    expect(api.server.pending).toBeGreaterThan(0);
    expect(root.textContent).toContain('正在读取这条回款…');
    await blocked(api, root, '红冲');
  } finally {
    await act(async () => gate.resolve());
  }
  await settled(api.server);
  expect(api.writes()).toEqual([]);
});

it.each([
  [35, '读取失败'],
  [36, '只剩另一条回款'],
] as const)(
  '[AC-F1-10m-RCPT#%i] 红冲前%s时不能提交，重试必须重新读到原记录',
  { timeout: 60_000 },
  async (_, kind) => {
    const api = service();
    await enter(api);
    const since = api.server.log.length;
    if (kind === '读取失败') api.state.intercept = () => unavailable();
    else api.state.rows = [created({ ...ENTRY, receipt_date: '2026-10-06' })];
    const root = await open('红冲');
    await settled(api.server);
    checkReads(api, since);
    expect(root.textContent).toContain('回款记录加载失败');
    await blocked(api, root, '红冲');
    delete api.state.intercept;
    api.state.rows = [receipt({ amount_fen: 7 })];
    const retry = api.server.log.length;
    await click(button(root, /^重\s*试$/));
    await settled(api.server);
    checkReads(api, retry);
    expect(root.textContent).toContain('¥0.07');
    await fill(textbox(root, /原因/), REASON);
    expect(isDisabled(button(root, '确认红冲'))).toBe(false);
    expect(api.writes()).toEqual([]);
  },
);

it('[AC-F1-10m-RCPT#37] 打开时已被红冲不可提交，关闭后重读列表', { timeout: 60_000 }, async () => {
  const api = service();
  await enter(api);
  const since = api.server.log.length;
  api.state.rows = [reversed()];
  const root = await open('红冲');
  await settled(api.server);
  checkReads(api, since);
  expect(root.textContent).toContain('这条回款已红冲，不能再次红冲');
  await blocked(api, root, '红冲');
  const beforeClose = api.server.log.length;
  await click(button(root, /^取\s*消$/));
  await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
  await settled(api.server);
  checkReads(api, beforeClose);
  expect(isDisabled(button(main(), REVERSE))).toBe(true);
  expect(api.writes()).toEqual([]);
});

it.each([
  [38, 20902, '这条回款已被红冲，列表已重新读取，请核对。'],
  [39, 20001, '回款记录不存在或已不可见，列表已重新读取。'],
] as const)(
  '[AC-F1-10m-RCPT#%i] 提交红冲时记录发生变化，收到 %i 后关闭对话框并重新读取',
  { timeout: 60_000 },
  async (_, code, message) => {
    const api = service();
    api.server.once('POST', PATH.红冲, () => {
      api.state.rows = code === 20902 ? [reversed()] : [];
      return code === 20902 ? conflict(20902) : rejected(['receipt_id']);
    });
    await send(api, '红冲');
    await refreshed(api);
    expect(main().textContent).toContain(message);
    if (code === 20902) {
      expect(isDisabled(button(main(), REVERSE))).toBe(true);
      expect(main().textContent).toContain('财务乙');
    } else {
      expect(within(main()).queryAllByRole('button', { name: REVERSE })).toHaveLength(0);
    }
    checkWrite(api, '红冲');
  },
);

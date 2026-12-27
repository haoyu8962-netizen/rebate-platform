// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ok, unavailable } from '../../admin-fund-ledger/fixtures.ts';
import { click, fillDay, isDisabled, settled, textbox } from '../../admin-fund-ledger/helpers.ts';
import { choose } from '../../admin-settle-bills/helpers.ts';
import { fill } from '../../admin-settle-bills-write/helpers.ts';
import {
  ENTRY,
  LIST,
  START,
  TODAY,
  created,
  many,
  receipt,
  reversed,
  service,
  success,
  type Service,
} from './fixtures.ts';
import {
  blocked,
  button,
  checkReads,
  checkWrite,
  enter,
  form,
  open,
  refreshed,
  submit,
} from './flows.ts';

const WARNING = '已有同平台、同日期、同金额的回款，再次录入会记成另一笔。';

function recent(api: Service, since: number, start = START): void {
  const reads = checkReads(api, since);
  for (const { query } of reads) {
    expect(query.platform).toBe('jd');
    expect(query.date_from).toBe(start);
    expect(query.date_to ?? TODAY).toBe(TODAY);
  }
  expect(reads[0]!.query.page ?? '1').toBe('1');
}

it(
  '[AC-F1-10m-RCPT#19] 选平台即按含今天的 30 个北京自然日核对回款',
  { timeout: 60_000 },
  async () => {
    const api = service([receipt({ receipt_date: START })]);
    await enter(api);
    const root = await open('录入');
    const since = api.server.log.length;
    await choose(root, /平台/, /京东/);
    await settled(api.server);
    recent(api, since);
    expect(root.textContent).toContain('京东 2026-09-08 以来已录入的回款');
    expect(root.textContent).toContain('¥1,234.56');
    expect(api.writes()).toEqual([]);
  },
);

it(
  '[AC-F1-10m-RCPT#20] 回款日期早于近 30 天时从选中当天起重查，原日期入账',
  { timeout: 60_000 },
  async () => {
    const day = '2025-12-31';
    const api = service([receipt({ receipt_date: day })]);
    await enter(api);
    const root = await open('录入');
    await form(root);
    await settled(api.server);
    expect(root.textContent).not.toContain('¥1,234.56');
    const since = api.server.log.length;
    await fillDay(textbox(root, /回款日期/), day);
    await settled(api.server);
    recent(api, since, day);
    expect(root.textContent).toContain('京东 2025-12-31 以来已录入的回款');
    expect(root.textContent).toContain('¥1,234.56');
    const body = { ...ENTRY, receipt_date: day };
    api.server.once('POST', LIST, () => success(created(body)));
    await submit(root, '录入');
    checkWrite(api, '录入', body);
  },
);

it(
  '[AC-F1-10m-RCPT#21] 切换平台后新平台的核对结果未返回，旧结果不能放行',
  { timeout: 60_000 },
  async () => {
    const api = service([]);
    await enter(api);
    const root = await open('录入');
    await form(root);
    await settled(api.server);
    expect(isDisabled(button(root, '确认录入'))).toBe(false);
    const since = api.server.log.length;
    const gate = Promise.withResolvers<void>();
    api.state.intercept = (page) => gate.promise.then(() => ok(page));
    try {
      await choose(root, /平台/, /淘宝/);
      expect(api.server.pending).toBeGreaterThan(0);
      const reads = checkReads(api, since);
      expect(reads[0]!.query).toMatchObject({ platform: 'taobao', date_from: START });
      await blocked(api, root, '录入');
    } finally {
      await act(async () => gate.resolve());
    }
    await settled(api.server);
    const body = { ...ENTRY, platform: 'taobao' } as const;
    api.server.once('POST', LIST, () => success(created(body)));
    await submit(root, '录入');
    checkWrite(api, '录入', body);
  },
);

it(
  '[AC-F1-10m-RCPT#22] 查重失败不允许录入，重试读到回款后才能提交',
  { timeout: 60_000 },
  async () => {
    const api = service();
    await enter(api);
    const root = await open('录入');
    const since = api.server.log.length;
    api.state.intercept = () => unavailable();
    await form(root);
    await settled(api.server);
    recent(api, since);
    expect(root.textContent).toContain('已录入的回款加载失败');
    await blocked(api, root, '录入');
    delete api.state.intercept;
    const retry = api.server.log.length;
    await click(button(root, /^重\s*试$/));
    await settled(api.server);
    recent(api, retry);
    expect(root.textContent).toContain('¥1,234.56');
    expect(isDisabled(button(root, '确认录入'))).toBe(false);
    expect(api.writes()).toEqual([]);
  },
);

it(
  '[AC-F1-10m-RCPT#23] 未红冲的同平台同日期同金额记录只提醒，不拦截新录入',
  { timeout: 60_000 },
  async () => {
    const api = service([receipt(ENTRY)]);
    await enter(api);
    const root = await open('录入');
    const since = api.server.log.length;
    await form(root);
    await settled(api.server);
    recent(api, since);
    expect(root.textContent).toContain(WARNING);
    api.server.once('POST', LIST, () => success(created(ENTRY)));
    await submit(root, '录入');
    checkWrite(api, '录入');
  },
);

it(
  '[AC-F1-10m-RCPT#78] 录入成功后另开对话框确认同一平台同日同额的另一笔回款，须换幂等键',
  { timeout: 60_000 },
  async () => {
    const api = service([]);
    await enter(api);
    for (const n of [1, 2]) {
      const root = await open('录入');
      await form(root);
      await settled(api.server);
      if (n === 2) expect(root.textContent).toContain(WARNING);
      api.server.once('POST', LIST, () => {
        const row = n === 1 ? receipt(ENTRY) : created(ENTRY);
        api.state.rows.push(row);
        return success(row);
      });
      await submit(root, '录入');
      await refreshed(api);
      checkWrite(api, '录入', ENTRY, n);
    }
    const keys = api.writes().map((request) => request.headers.get('Idempotency-Key'));
    expect(keys[0]).not.toBe(keys[1]);
  },
);

it.each([
  [24, '已红冲', reversed(receipt(ENTRY))],
  [25, '日期不同', receipt({ amount_fen: 113 })],
  [26, '差一分', receipt({ ...ENTRY, amount_fen: 112 })],
  [27, '平台不同', receipt({ ...ENTRY, platform: 'taobao' })],
] as const)(
  '[AC-F1-10m-RCPT#%i] 核对时遇到%s的回款记录不触发重复提醒，确认录入仍然可用',
  { timeout: 60_000 },
  async (_, kind, row) => {
    const api = service([row]);
    await enter(api);
    const root = await open('录入');
    const since = api.server.log.length;
    await form(root);
    await settled(api.server);
    recent(api, since);
    expect(root.textContent).not.toContain(WARNING);
    if (kind === '已红冲') expect(root.textContent).toContain('已红冲');
    expect(isDisabled(button(root, '确认录入'))).toBe(false);
    expect(api.writes()).toEqual([]);
  },
);

it(
  '[AC-F1-10m-RCPT#28] 第 201 条回款还未读完不能提交，末页的同日同额记录也要提醒',
  { timeout: 60_000 },
  async () => {
    const api = service([...many(200, 'jd'), receipt({ amount_fen: 113 })]);
    await enter(api);
    const root = await open('录入');
    const since = api.server.log.length;
    const gate = Promise.withResolvers<void>();
    api.state.intercept = (page) => {
      if (page.items.at(-1)?.amount_fen === 113) return gate.promise.then(() => ok(page));
      return undefined;
    };
    try {
      await fillDay(textbox(root, /回款日期/), '2026-10-06');
      await fill(textbox(root, /回款金额/), '1.13');
      await choose(root, /平台/, /京东/);
      await waitFor(() => expect(api.server.pending).toBeGreaterThan(0));
      recent(api, since);
      expect(api.server.log.slice(since).length).toBeGreaterThan(1);
      await blocked(api, root, '录入');
    } finally {
      await act(async () => gate.resolve());
    }
    await settled(api.server);
    expect(root.textContent).toContain(WARNING);
    expect(isDisabled(button(root, '确认录入'))).toBe(false);
    expect(api.writes()).toEqual([]);
  },
);

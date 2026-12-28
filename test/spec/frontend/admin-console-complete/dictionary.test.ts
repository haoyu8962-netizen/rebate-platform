// @vitest-environment jsdom
import { fireEvent } from '@testing-library/react';
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import {
  APPEALS,
  APPEAL_ID,
  ORDER,
  STATEMENT,
  SUB_ORDER_ID,
  appeal,
  appealPage,
  openForm,
  pickOption,
  type Appeal,
} from './fixtures.ts';
import {
  ADMIN_ID,
  FLOW_TIMEOUT,
  actions,
  createServer,
  dialog,
  main,
  ok,
  open,
  pageOf,
  press,
  seen,
  settle,
  tab,
  text,
  type,
} from './helpers.ts';

// ---- 枚举的显示名取自后台字典（BR-TEXT-25）----
/** Keys are written without their `admin_dict.` here: `platform.taobao`. */
const dictionary = vi.hoisted(() => ({
  groups: [
    'pay_refund_status',
    'pay_refund_target_type',
    'pay_refund_reason',
    'platform',
    'appeal_status',
    'risk_state',
    'rebate_status',
  ],
  /** Taken out, so that the page has only the code to show. */
  missing: ['pay_refund_status.FAILED', 'platform.pdd', 'appeal_status.revoked'],
  /** The names of the real file. */
  real: {} as Record<string, string>,
  /** The names the pages are given instead. */
  names: {} as Record<string, string>,
}));
vi.mock('../../../../contracts/texts.admin.default.json', async (importOriginal) => {
  const actual = await importOriginal<{ default: { texts: Record<string, string> } }>();
  const texts = { ...actual.default.texts };
  for (const [full, name] of Object.entries(actual.default.texts)) {
    const key = full.replace(/^admin_dict\./, '');
    if (!dictionary.groups.some((group) => key.startsWith(`${group}.`))) continue;
    dictionary.real[key] = name;
    if (dictionary.missing.includes(key)) {
      delete texts[full];
      continue;
    }
    const given = `字典测试${Object.keys(dictionary.names).length + 1}号`;
    dictionary.names[key] = given;
    texts[full] = given;
  }
  return { default: { ...actual.default, texts } };
});

/** The pieces of text under `root`, one by one: neighbours in a row do not run together. */
function pieces(root: Element): string[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const found: string[] = [];
  while (walker.nextNode() !== null) found.push((walker.currentNode.nodeValue ?? '').trim());
  return found.filter((piece) => piece !== '');
}
const codeOf = (key: string): string => key.slice(key.indexOf('.') + 1);
/** The code by itself: not a part of a longer word nor the head of a key like `pdd:123`. */
const asCode = (key: string) => new RegExp(`(?<![\\w.:-])${codeOf(key)}(?![\\w.:-])`);
/** `root` shows the name the dictionary gives `key`, or its code where it gives none. */
function expectNamed(root: Element, key: string): void {
  const given = dictionary.names[key];
  const shown = pieces(root);
  expect(dictionary.real[key], `${key} is a key of the real file`).toBeDefined();
  if (given === undefined) expect(shown.join(' '), key).toMatch(asCode(key));
  else expect(shown.join(' '), key).toContain(given);
  expect(shown, `${key} by a name of the page's own`).not.toContain(dictionary.real[key]);
}
function rowWith(words: string): Element {
  const found = [...main().querySelectorAll('tbody tr')].filter((row) => text(row).includes(words));
  expect(found, `row ${words}`).toHaveLength(1);
  return found[0]!;
}

// ---- 退款单 ----
type Refund = Schema<'AdminPayRefund'>;
const refund = (serial: number, over: Partial<Refund> = {}): Refund => ({
  pay_refund_id: `0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7c2${serial}`,
  target_type: 'pay_order',
  target_id: `0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7d2${serial}`,
  out_refund_no: `R2026102109000000002${serial}`,
  amount_fen: 1900,
  reason_code: 'USER_REQUEST',
  note: null,
  status: 'PROCESSING',
  channel_refund_no: null,
  operator: ADMIN_ID,
  created_at: '2026-10-21T09:00:00+08:00',
  succeeded_at: null,
  ...over,
});
const expectRefund = (root: Element, one: Refund): void => {
  expectNamed(root, `pay_refund_status.${one.status}`);
  expectNamed(root, `pay_refund_target_type.${one.target_type}`);
  expectNamed(root, `pay_refund_reason.${one.reason_code}`);
};
async function openRefunds(rows: readonly Refund[], read?: Refund): Promise<void> {
  const server = createServer(
    { permissions: ['pay.view'] },
    {
      'GET /admin/v1/pay-orders': ok(pageOf()),
      'GET /admin/v1/pay-refunds': ok(pageOf(...rows)),
      ...(read && { [`GET /admin/v1/pay-refunds/${read.pay_refund_id}`]: ok(read) }),
    },
  );
  await open(server, '/pay-orders');
  await tab('退款单');
  await seen(rows.at(-1)!.out_refund_no, main());
}
/** What the filters of the page offer, drawn as selects or as radios. */
async function filterOptions(): Promise<string> {
  const visible = (node: Element) => node.closest('[aria-hidden="true"], .ant-pagination') === null;
  const labels = [...main().querySelectorAll('label')].filter(visible).map((node) => text(node));
  for (const box of [...main().querySelectorAll('[role="combobox"]')].filter(visible)) {
    await act(async () => {
      fireEvent.mouseDown(box);
    });
    await settle();
    const items = [...document.querySelectorAll('.ant-select-item-option')];
    labels.push(...items.map((node) => text(node)));
  }
  return labels.join('|');
}

it(
  '[AC-F1-10n-NAMES#1] 退款单列表与筛选项：状态、退款对象、原因显示字典里的名字，字典没有的显示编码',
  async () => {
    const rows = [
      refund(1, { status: 'SUCCESS', succeeded_at: '2026-10-21T09:05:00+08:00' }),
      refund(2, { target_type: 'pay_anomaly', reason_code: 'ANOMALY_RECEIPT' }),
      refund(3, { status: 'FAILED', reason_code: 'OTHER' }),
    ];
    await openRefunds(rows);
    for (const row of rows) expectRefund(rowWith(row.out_refund_no), row);
    const offered = await filterOptions();
    const filtered = Object.keys(dictionary.real).filter((key) => key.startsWith('pay_refund_'));
    expect(filtered).toHaveLength(10);
    for (const key of filtered) {
      expect(offered, key).toContain(dictionary.names[key] ?? codeOf(key));
    }
  },
  FLOW_TIMEOUT,
);

it.each(['SUCCESS', 'FAILED'] as const)(
  '[AC-F1-10n-NAMES#2] 列表里还在处理的退款单，详情重新读到 %s：详情按读到的状态显示字典里的名字（没有就显示编码）',
  async (status) => {
    const listed = refund(1);
    const read = refund(1, { status });
    await openRefunds([listed], read);
    expectRefund(rowWith(listed.out_refund_no), listed);
    await press(new RegExp(`^详情 .*${listed.out_refund_no}$`), main());
    const drawer = await dialog(`退款单 ${listed.out_refund_no}`);
    await seen(dictionary.names[`pay_refund_status.${status}`] ?? status, drawer);
    expectRefund(drawer, read);
    expect(text(drawer)).not.toContain(dictionary.names['pay_refund_status.PROCESSING']);
  },
  FLOW_TIMEOUT,
);

// ---- 平台名 ----
it(
  '[AC-F1-10n-NAMES#3] 商品反馈的平台显示字典里的名字，字典没有的显示编码',
  async () => {
    const row = (
      serial: number,
      platform: 'taobao' | 'pdd',
    ): Schema<'AdminProductFeedbackListItem'> => ({
      id: `0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7a2${serial}`,
      platform,
      product_key: `${platform === 'pdd' ? 'pdd' : 'tb'}:654321${serial}`,
      item_ref: null,
      link_id: `0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7b2${serial}`,
      shown_final_price_fen: 1990,
      shown_rebate_fen: 120,
      quoted_at: '2026-11-05T10:20:00+08:00',
      reason: 'price',
      note: `第 ${serial} 条说明`,
      user_id: null,
      created_at: '2026-11-05T10:21:00+08:00',
    });
    const server = createServer(
      { permissions: ['feedback.view'] },
      { 'GET /admin/v1/product-feedbacks': ok(pageOf(row(1, 'taobao'), row(2, 'pdd'))) },
    );
    const range = new URLSearchParams({
      fb_from: '2026-11-05 10:20:00',
      fb_to: '2026-11-05 10:22:00',
    });
    await open(server, `/agent-traces?${range.toString()}`);
    await seen('第 2 条说明', main());
    expectNamed(rowWith('第 1 条说明'), 'platform.taobao');
    expectNamed(rowWith('第 2 条说明'), 'platform.pdd');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-NAMES#4] 商品池里商品的平台显示字典里的名字，字典没有的显示编码',
  async () => {
    const pool = {
      pool_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7a01',
      name: '首页爆款',
      status: 'active',
      revision: 3,
      created_at: '2026-10-20T10:00:00+08:00',
      updated_at: '2026-10-22T10:00:00+08:00',
    };
    const item = (platform: 'taobao' | 'pdd', title: string): Schema<'AdminPoolItem'> => ({
      product_key: platform === 'pdd' ? 'pdd:8Kq9LmN3pQ' : 'tb:7Kq9LmN3pQ',
      platform,
      title,
      image: null,
      price_fen: 12900,
      coupon_fen: 1000,
      final_price_fen: 11900,
      quoted_at: '2026-10-22T10:00:00+08:00',
      status: 'online',
      sort: 10,
      start_at: null,
      end_at: null,
      invalid_reason: null,
      tags: [],
      created_by: ADMIN_ID,
      created_at: '2026-10-20T10:00:00+08:00',
      updated_at: '2026-10-22T10:00:00+08:00',
    });
    const one = `GET /admin/v1/product-pools/${pool.pool_id}`;
    const items = pageOf(item('taobao', '降噪蓝牙耳机'), item('pdd', '保温水杯'));
    const server = createServer(
      { permissions: ['content.pool'] },
      { [one]: ok(pool), [`${one}/items`]: ok(items) },
    );
    await open(server, `/pools/${pool.pool_id}`);
    await seen('保温水杯', main());
    const rowOf = (title: string): Element => {
      const [entry] = actions(`编辑 ${title}`, main());
      expect(entry?.closest('tr') ?? null, `row ${title}`).not.toBeNull();
      return entry!.closest('tr')!;
    };
    expectNamed(rowOf('降噪蓝牙耳机'), 'platform.taobao');
    expectNamed(rowOf('保温水杯'), 'platform.pdd');
  },
  FLOW_TIMEOUT,
);

// ---- 申诉 ----
it(
  '[AC-F1-10n-NAMES#5] 申诉列表的状态显示字典里的名字，字典没有的显示编码',
  async () => {
    const statuses = ['processing', 'upheld', 'revoked'] as const;
    const phone = (index: number) => `138****000${index}`;
    const rows = statuses.map((status, index) =>
      appeal({
        appeal_id: `0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5d2${index}`,
        user: {
          user_id: `0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c2${index}`,
          phone_masked: phone(index),
        },
        status,
      }),
    );
    const server = createServer(
      { permissions: ['risk.appeal'] },
      { [`GET ${APPEALS}`]: ok(appealPage(...rows)) },
    );
    await open(server, '/risk?tab=appeals');
    await seen(phone(2), main());
    for (const [index, status] of statuses.entries()) {
      expectNamed(rowWith(phone(index)), `appeal_status.${status}`);
    }
  },
  FLOW_TIMEOUT,
);

const CLOSED: Partial<Appeal> = {
  claimed_at: null,
  closed_at: '2026-11-05T15:00:00+08:00',
  row_version: 8,
};
it.each([
  {
    status: 'upheld',
    // Still banned: the state now and the one appealed against have the same name.
    first: appeal({ ...CLOSED, status: 'upheld', risk_state: 'banned' }),
    keys: ['appeal_status.upheld', 'risk_state.banned'],
  },
  {
    status: 'revoked',
    first: appeal({ ...CLOSED, status: 'revoked', risk_state: 'normal' }),
    keys: ['appeal_status.revoked'],
  },
])(
  '[AC-F1-10n-NAMES#6] 申诉详情（$status）：状态与处罚显示字典里的名字，字典没有的显示编码',
  async ({ first, keys }) => {
    const server = createServer(
      { permissions: ['risk.appeal'] },
      { [`GET ${APPEALS}/${APPEAL_ID}`]: ok(first) },
    );
    await open(server, `/risk/appeals/${APPEAL_ID}`);
    await seen(STATEMENT, main());
    for (const key of keys) expectNamed(main(), key);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-NAMES#7] 代登记时查到的订单：平台与返利状态不写页面自带的名字，也不把有名字的编码直接摆出来',
  async () => {
    const server = createServer(
      { permissions: ['risk.appeal', 'order.view'] },
      { [`GET ${APPEALS}`]: ok(appealPage()), 'GET /admin/v1/orders': ok(pageOf(ORDER)) },
    );
    const form = await openForm(server);
    await pickOption(form, '申诉对象', '订单');
    await type(form, /订单号/, SUB_ORDER_ID);
    await press('查找', form);
    await seen('降噪蓝牙耳机', form);
    const shown = pieces(form).join(' ');
    for (const key of [`platform.${ORDER.platform}`, `rebate_status.${ORDER.rebate_status}`]) {
      expect(shown, key).not.toContain(dictionary.real[key]);
      expect(shown, key).not.toMatch(asCode(key));
    }
  },
  FLOW_TIMEOUT,
);

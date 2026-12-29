// @vitest-environment jsdom
import { fireEvent, isInaccessible, waitFor, within } from '@testing-library/react';
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import { detail } from '../admin-users/fixtures.ts';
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
  click,
  createServer,
  dialog,
  main,
  ok,
  only,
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
    'agreements.type',
    'personal_data_copy_status',
    'personal_data_copy_delivery',
  ],
  /** Keys of BR-TEXT-25 that the real file may not have yet: given a name here all the same. */
  added: [
    'agreements.type.privacy',
    'agreements.type.agreement',
    'agreements.type.labor_agreement',
    'agreements.type.sdk_list',
    'agreements.type.collect_list',
    'personal_data_copy_status.pending',
    'personal_data_copy_status.running',
    'personal_data_copy_status.ready',
    'personal_data_copy_status.delivered',
    'personal_data_copy_status.failed',
    'personal_data_copy_status.expired',
    'personal_data_copy_status.cancelled',
    'personal_data_copy_delivery.in_app_sms',
    'personal_data_copy_delivery.wecom_session',
  ],
  /** Taken out, so that the page has only the code to show. */
  missing: [
    'pay_refund_status.FAILED',
    'platform.pdd',
    'appeal_status.revoked',
    'agreements.type.sdk_list',
    'personal_data_copy_status.cancelled',
    'personal_data_copy_delivery.in_app_sms',
  ],
  /** The names of the real file. */
  real: {} as Record<string, string>,
  /** The names the pages are given instead. */
  names: {} as Record<string, string>,
}));
vi.mock('../../../../contracts/texts.admin.default.json', async (importOriginal) => {
  const actual = await importOriginal<{ default: { texts: Record<string, string> } }>();
  const file = actual.default.texts;
  const texts = { ...file };
  const added = dictionary.added.map((key) => `admin_dict.${key}`);
  for (const full of new Set([...Object.keys(file), ...added])) {
    const key = full.replace(/^admin_dict\./, '');
    if (!dictionary.groups.some((group) => key.startsWith(`${group}.`))) continue;
    const name = file[full];
    if (name !== undefined) dictionary.real[key] = name;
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
/** `agreements.type.privacy` is the code `privacy`: a group may have a dot of its own. */
const codeOf = (key: string): string => key.slice(key.lastIndexOf('.') + 1);
/** What a page has to show for `key`. */
const labelOf = (key: string): string => dictionary.names[key] ?? codeOf(key);
/** The code by itself: not a part of a longer word nor the head of a key like `pdd:123`. */
const asCode = (key: string) => new RegExp(`(?<![\\w.:-])${codeOf(key)}(?![\\w.:-])`);
/** `root` shows the name the dictionary gives `key`, or its code where it gives none. */
function expectNamed(root: Element, key: string): void {
  const given = dictionary.names[key];
  const shown = pieces(root);
  const real = dictionary.real[key];
  if (!dictionary.added.includes(key)) {
    expect(real, `${key} is a key of the real file`).toBeDefined();
  }
  if (given === undefined) expect(shown.join(' '), key).toMatch(asCode(key));
  else expect(shown.join(' '), key).toContain(given);
  if (real !== undefined) expect(shown, `${key} by a name of the page's own`).not.toContain(real);
}
function rowWith(words: string, root: Element = main()): Element {
  const found = [...root.querySelectorAll('tbody tr')].filter((row) => text(row).includes(words));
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

/** The order found: its row of a table, or all of the result that has no box to write in. */
function foundOrder(form: HTMLElement, title: string): Element {
  const cell = [...form.querySelectorAll('*')].findLast((node) => text(node).includes(title));
  expect(cell, `order ${title}`).toBeDefined();
  const inTable = cell!.closest('thead + tbody > tr');
  if (inTable !== null) return inTable;
  const boxes = 'textarea, input:not([type="radio"]):not([type="checkbox"])';
  let row = cell!;
  while (row.parentElement !== null && row.parentElement.querySelector(boxes) === null) {
    row = row.parentElement;
  }
  return row;
}

it(
  '[AC-F1-10n-NAMES#7] 代登记时查到的订单：这一行的平台与返利状态都显示字典里的名字，不写页面自带的名字，也不把有名字的编码直接摆出来',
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
    const row = foundOrder(form, '降噪蓝牙耳机');
    expectNamed(row, `platform.${ORDER.platform}`);
    expectNamed(row, `rebate_status.${ORDER.rebate_status}`);
    const shown = pieces(form).join(' ');
    for (const key of [`platform.${ORDER.platform}`, `rebate_status.${ORDER.rebate_status}`]) {
      expect(shown, key).not.toContain(dictionary.real[key]);
      expect(shown, key).not.toMatch(asCode(key));
    }
  },
  FLOW_TIMEOUT,
);

// ---- 协议 ----
const AGREEMENTS = '/admin/v1/agreements';
const AGREEMENT_TYPES = [
  'privacy',
  'agreement',
  'labor_agreement',
  'sdk_list',
  'collect_list',
] as const satisfies readonly Schema<'AgreementType'>[];
/** The first version of a type. No text of it has the name or the code of the type. */
const agreement = (
  kind: Schema<'AgreementType'>,
  serial: number,
): Schema<'AdminAgreementVersion'> => ({
  type: kind,
  version: 1,
  min_version: 1,
  requires_resign: kind === 'labor_agreement',
  article_id: `0199a3b4-0000-7000-8000-00000000000${serial}`,
  article_version: 1,
  text_sha256: '0'.repeat(64),
  url: `https://cdn.example.test/legal/${serial}.html`,
  legal_confirmed_by: 'legal-zhang',
  legal_confirm_note: '已核对全文',
  published_at: `2026-10-0${serial}T09:00:00+08:00`,
  published_by: ADMIN_ID,
});
async function openAgreements(): Promise<void> {
  const rows = AGREEMENT_TYPES.map((kind, index) => agreement(kind, index + 1));
  const body = JSON.stringify({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: '第一版正文' }] }],
  });
  const server = createServer(
    { permissions: ['content.agreement'] },
    {
      [`GET ${AGREEMENTS}`]: (request) => {
        const { type: wanted } = request.query;
        const found = rows.filter((row) => (wanted ?? row.type) === row.type);
        return ok(pageOf(...found.toReversed()))(request);
      },
      ...Object.fromEntries(
        rows.map((row) => [
          `GET ${AGREEMENTS}/${row.type}/versions/1`,
          ok({ ...row, title: '条款标题', body }),
        ]),
      ),
    },
  );
  await open(server, '/content');
  // An account that may only publish agreements can land on the list itself.
  const tabs = () => within(main()).queryAllByRole('tab', { name: '协议' });
  const entries = () => actions(/^查看/, main());
  await waitFor(() => expect(tabs().length + entries().length, '「协议」').toBeGreaterThan(0));
  if (entries().length === 0) await click(tabs()[0]!);
  await waitFor(() => expect(entries().length, 'agreements listed').toBeGreaterThan(0));
}

it(
  '[AC-F1-10n-NAMES#8] 协议列表：五类协议都显示字典里的名字，字典没有的显示编码',
  async () => {
    await openAgreements();
    for (const kind of AGREEMENT_TYPES) {
      const key = `agreements.type.${kind}`;
      const entry = await only(() => actions(`查看 ${labelOf(key)}`, main()), `entry of ${kind}`);
      const row = entry.closest('tr');
      expect(row, `row of ${kind}`).not.toBeNull();
      expectNamed(row!, key);
    }
  },
  FLOW_TIMEOUT,
);

/** The headings of the page that name a type of agreement, once the list has left the page. */
async function agreementTitles(): Promise<HTMLElement[]> {
  const labels = AGREEMENT_TYPES.map((kind) => labelOf(`agreements.type.${kind}`));
  const listed = () => {
    const entries = labels.flatMap((label) => actions(`查看 ${label}`, main()));
    return entries.filter((node) => !isInaccessible(node));
  };
  await waitFor(() => expect(listed(), 'entries of the list').toHaveLength(0));
  const headings = within(main()).queryAllByRole('heading');
  return headings.filter((node) => labels.some((label) => text(node).includes(label)));
}

it.each(['privacy', 'sdk_list'] as const)(
  '[AC-F1-10n-NAMES#9] 打开 %s 协议、再发布新版本：页面与编辑页标题用字典里的名字，字典没有的用编码',
  async (kind) => {
    const key = `agreements.type.${kind}`;
    await openAgreements();
    await press(`查看 ${labelOf(key)}`, main());
    await waitFor(() => expect(actions(/发布新版本/)).toHaveLength(1));
    const titles = await agreementTitles();
    expect(titles.length, `title ${labelOf(key)}`).toBeGreaterThan(0);
    // A heading with the name of another type is wrong, whatever else the page says.
    for (const heading of titles) expectNamed(heading, key);
    await press(/发布新版本/);
    const title = `发布${labelOf(key)}第2版`;
    await waitFor(() => expect(text().replace(/\s/g, '')).toContain(title));
  },
  FLOW_TIMEOUT,
);

// ---- 个人信息副本 ----
type Copy = Schema<'AdminUserDataExport'>;
const USER = detail();
/** One request; no two are registered in the same minute, which is what a row is found by. */
const copy = (serial: number, over: Partial<Copy>): Copy => ({
  export_id: `0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5d3${serial}`,
  user_id: USER.user_id,
  delivery: 'wecom_session',
  status: 'pending',
  requested_by: ADMIN_ID,
  requested_by_name: '运营小狸',
  created_at: `2026-11-05T10:0${serial}:00+08:00`,
  due_at: '2026-11-26T00:00:00+08:00',
  retry_of: null,
  generated_at: null,
  delivered_at: null,
  expires_at: null,
  failure_reason: null,
  ...over,
});
const GENERATED = {
  generated_at: '2026-11-05T11:30:00+08:00',
  expires_at: '2026-11-06T11:30:00+08:00',
};

// A user has at most one unfinished request, so each unfinished status has a list of its own.
it.each([
  { status: 'pending', over: {} },
  { status: 'running', over: {} },
  { status: 'ready', over: GENERATED },
] as const)(
  '[AC-F1-10n-NAMES#10] 个人信息副本列表（最新一条 $status）：状态与交付方式两列显示字典里的名字，字典没有的显示编码',
  async ({ status, over }) => {
    const rows = [
      copy(5, { status, ...over }),
      copy(4, {
        status: 'delivered',
        delivery: 'in_app_sms',
        ...GENERATED,
        delivered_at: '2026-11-05T11:31:00+08:00',
      }),
      copy(3, { status: 'failed', failure_reason: '文件没有生成' }),
      copy(2, {
        status: 'expired',
        created_at: '2026-11-03T10:02:00+08:00',
        generated_at: '2026-11-03T11:30:00+08:00',
        expires_at: '2026-11-04T11:30:00+08:00',
      }),
      copy(1, {
        status: 'cancelled',
        delivery: 'in_app_sms',
        created_at: '2026-11-03T10:01:00+08:00',
      }),
    ];
    const one = `GET /admin/v1/users/${USER.user_id}`;
    const server = createServer(
      { permissions: ['user.list', 'user.lookup', 'user.data_export'] },
      {
        'GET /admin/v1/users': ok(pageOf()),
        [one]: ok(USER),
        [`${one}/data-exports`]: ok(pageOf(...rows)),
      },
    );
    await open(server, `/users?user_id=${USER.user_id}`);
    await press('个人信息副本');
    const drawer = await dialog('个人信息副本');
    const shownAt = (row: Copy) => row.created_at.slice(0, 16).replace('T', ' ');
    await seen(shownAt(rows.at(-1)!), drawer);
    for (const row of rows) {
      const line = rowWith(shownAt(row), drawer);
      expectNamed(line, `personal_data_copy_status.${row.status}`);
      expectNamed(line, `personal_data_copy_delivery.${row.delivery}`);
    }
  },
  FLOW_TIMEOUT,
);

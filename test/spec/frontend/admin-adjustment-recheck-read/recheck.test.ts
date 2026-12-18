// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  ADJ,
  ADJUSTMENTS,
  ADJUSTMENT_ORDER,
  ALL_FUND,
  COLUMN,
  LABEL,
  NOTE,
  READ_TEXT,
  SUPER_ADMIN,
  TEXT,
  USER,
  WRITEOFFS,
  createWriteServer,
  createdId,
  reasonName,
} from '../admin-adjustment-create/fixtures.ts';
import {
  assertUnknown,
  button,
  buttons,
  choose,
  click,
  combobox,
  createDrawer,
  dialogsTitled,
  fillForm,
  hasText,
  idemOf,
  main,
  mount,
  nextPage,
  nonReadsSince,
  openCreate,
  panel,
  query,
  refRows,
  settle,
  settled,
  shows,
  submitWithSms,
  textbox,
  usable,
  valueOf,
  waitColumn,
  type NewForm,
  type WriteServer,
} from '../admin-adjustment-create/helpers.ts';
import {
  FILTER_LABEL,
  PAGE_SIZE,
  WRITEOFF_COLUMN,
  WRITEOFF_ORDER,
  fillerIds,
  statusName,
  tableRead,
  unavailable,
  withFiller,
} from '../admin-adjustments-readonly/fixtures.ts';
import { mount as mountBrowserRouter } from '../admin-planned/kit.ts';
import { selectedTab } from '../admin-small-links/ledger-helpers.ts';

const FLOW = { timeout: 120_000 };
const FIRST_FORM: NewForm = {
  user: USER.service,
  direction: '调增',
  amount: '0.05',
  reason: reasonName('OTHER'),
  note: NOTE.service,
  subject: '联盟应收',
  platform: '拼多多',
};
const RELOAD = '重新读取';
const LIST_READ = tableRead(ADJUSTMENTS);

function readCount(server: WriteServer): number {
  return server.tableReads(ADJUSTMENTS).length;
}

async function answeredRead(server: WriteServer, before: number): Promise<void> {
  await waitFor(() => expect(readCount(server)).toBeGreaterThan(before));
  await settled(server);
}

async function ready(server: WriteServer): Promise<void> {
  await mount(server);
  await waitColumn(COLUMN.id, ADJUSTMENT_ORDER);
  await settled(server);
}

async function submitUnknown(server: WriteServer, root: HTMLElement) {
  await fillForm(root, FIRST_FORM);
  server.lose('POST', ADJUSTMENTS);
  const request = await submitWithSms(server, root);
  await waitFor(() => expect(hasText(createDrawer(), TEXT.unknown)).toBe(true));
  assertUnknown(root);
  await settled(server);
  return request;
}

/** Follow the reconciliation entry, allowing the caller to inspect either read outcome. */
async function checkList(server: WriteServer, root: HTMLElement): Promise<void> {
  const before = readCount(server);
  const since = server.log.length;
  await click(button(root, TEXT.check));
  await waitFor(() => expect(dialogsTitled(TEXT.createTitle)).toEqual([]));
  await waitFor(() => expect(selectedTab()).toBe(READ_TEXT.adjustmentsTab));
  await answeredRead(server, before);
  expect(nonReadsSince(server, since)).toEqual([]);
}

async function checkUnknown(server: WriteServer) {
  const root = await openCreate();
  const first = await submitUnknown(server, root);
  await checkList(server, root);
  await waitColumn(COLUMN.id, [createdId(1), ...ADJUSTMENT_ORDER]);
  expect(server.writes()).toHaveLength(1);
  return first;
}

function formsShown(): HTMLElement[] {
  return dialogsTitled(TEXT.createTitle).filter(
    (node) => within(node).queryAllByLabelText(LABEL.user).length > 0,
  );
}

function recheckNotice(): HTMLElement[] {
  const mentionsRecheck = (text: string) =>
    text.includes('结果未知') && text.includes('调账单列表');
  const scope = within(main());
  return [
    ...scope.queryAllByText(mentionsRecheck),
    ...scope.queryAllByRole('alert').filter((notice) => mentionsRecheck(notice.textContent ?? '')),
  ];
}

async function expectFailedReopen(): Promise<void> {
  await waitFor(() =>
    expect(hasText(panel(), READ_TEXT.adjustmentsFailed) || recheckNotice().length > 0).toBe(true),
  );
  expect(formsShown(), '列表读取失败后仍不能新建调账').toEqual([]);
  await waitFor(() => {
    expect(recheckNotice().length).toBeGreaterThan(0);
    expect(within(main()).queryAllByRole('button', { name: RELOAD })).toHaveLength(1);
  });
}

async function failReopen(server: WriteServer): Promise<void> {
  server.once('GET', ADJUSTMENTS, unavailable, LIST_READ);
  const before = readCount(server);
  const since = server.log.length;
  await click(button(main(), TEXT.createEntry));
  await answeredRead(server, before);
  expect(readCount(server)).toBe(before + 1);
  await expectFailedReopen();
  expect(nonReadsSince(server, since)).toEqual([]);
  expect(server.writes()).toHaveLength(1);
}

async function blankForm(): Promise<HTMLElement> {
  await waitFor(() => expect(formsShown()).toHaveLength(1));
  const root = createDrawer();
  expect(valueOf(root, LABEL.user)).toBe('');
  expect(valueOf(root, LABEL.amount)).toBe('');
  expect(valueOf(root, LABEL.note)).toBe('');
  expect(within(root).queryAllByRole('radio', { checked: true })).toEqual([]);
  expect(refRows(root)).toEqual([]);
  expect(hasText(root, TEXT.unknown)).toBe(false);
  expect(buttons(root, TEXT.retry)).toEqual([]);
  expect(usable(root, TEXT.submit)).toHaveLength(1);
  await waitFor(() => expect(recheckNotice()).toEqual([]));
  return root;
}

/** A successful read on its own clears the prompt; only another click can open a form. */
async function retryRead(server: WriteServer, entry: HTMLElement): Promise<void> {
  const before = readCount(server);
  const since = server.log.length;
  await click(entry);
  await answeredRead(server, before);
  await waitColumn(COLUMN.id, [createdId(1), ...ADJUSTMENT_ORDER]);
  await waitFor(() => expect(recheckNotice()).toEqual([]));
  expect(buttons(main(), RELOAD)).toEqual([]);
  expect(formsShown()).toEqual([]);
  expect(readCount(server)).toBe(before + 1);
  expect(nonReadsSince(server, since)).toEqual([]);
  expect(server.writes()).toHaveLength(1);
}

async function failRetryRead(server: WriteServer, entry: HTMLElement): Promise<void> {
  server.once('GET', ADJUSTMENTS, unavailable, LIST_READ);
  const before = readCount(server);
  const since = server.log.length;
  await click(entry);
  await answeredRead(server, before);
  await expectFailedReopen();
  expect(readCount(server)).toBe(before + 1);
  expect(nonReadsSince(server, since)).toEqual([]);
  expect(server.writes()).toHaveLength(1);
}

async function reopenAfterRead(server: WriteServer): Promise<HTMLElement> {
  const before = readCount(server);
  const since = server.log.length;
  const release = server.hold('GET', ADJUSTMENTS, LIST_READ);
  try {
    await click(button(main(), TEXT.createEntry));
    await waitFor(() => expect(readCount(server)).toBe(before + 1));
    await settle();
    expect(formsShown(), '列表读成功之前不能显示表单').toEqual([]);
  } finally {
    release();
  }
  await answeredRead(server, before);
  const root = await blankForm();
  expect(readCount(server)).toBe(before + 1);
  expect(nonReadsSince(server, since)).toEqual([]);
  expect(server.writes()).toHaveLength(1);
  return root;
}

it(
  '[AC-F1-08cr-READ-FAILED#1] 核对成功后再新建时列表读失败，保留核对提示；【重新读取】成功不出表单，再新建读成功后才给空白表单，用新幂等键提交',
  FLOW,
  async () => {
    const server = createWriteServer();
    await ready(server);
    const first = await checkUnknown(server);
    await failReopen(server);

    await failRetryRead(server, button(main(), RELOAD));
    await retryRead(server, button(main(), RELOAD));
    const again = await reopenAfterRead(server);
    await fillForm(again, { ...FIRST_FORM, amount: '0.08' });
    const second = await submitWithSms(server, again);
    expect(idemOf(second)).not.toBe(idemOf(first));
    await waitFor(() => expect(shows(TEXT.created(createdId(2)))).toBe(true));
    await waitFor(() => expect(dialogsTitled(TEXT.createTitle)).toEqual([]));
    await waitColumn(COLUMN.id, [createdId(2), createdId(1), ...ADJUSTMENT_ORDER]);
    await settled(server);
    expect(server.forms).toHaveLength(ADJUSTMENT_ORDER.length + 2);
    expect(server.writes()).toHaveLength(2);
  },
);

it(
  '[AC-F1-08cr-READ-FAILED#2] 去列表核对与再次新建的两次列表读都失败，不出表单；列表自带【重试】成功后提示消失，再新建读成功才出表单',
  FLOW,
  async () => {
    const server = createWriteServer();
    await ready(server);
    const root = await openCreate();
    await submitUnknown(server, root);
    server.once('GET', ADJUSTMENTS, unavailable, LIST_READ);
    await checkList(server, root);
    await waitFor(() => expect(hasText(panel(), READ_TEXT.adjustmentsFailed)).toBe(true));
    expect(server.writes()).toHaveLength(1);

    await failReopen(server);
    await failRetryRead(server, button(panel(), READ_TEXT.retry));
    await retryRead(server, button(panel(), READ_TEXT.retry));
    await reopenAfterRead(server);
  },
);

it(
  '[AC-F1-08cr-READ-FAILED#3] 无未核对标记时列表读失败也可直接新建；有未核对标记且新建前读失败后，再按新建须等新的列表读成功才出表单',
  FLOW,
  async () => {
    const server = createWriteServer();
    server.once('GET', ADJUSTMENTS, unavailable, LIST_READ);
    await mount(server);
    await answeredRead(server, 0);
    await waitFor(() => expect(hasText(panel(), READ_TEXT.adjustmentsFailed)).toBe(true));
    const before = readCount(server);
    const root = await openCreate();
    await settled(server);
    expect(readCount(server)).toBe(before);
    expect(formsShown()).toHaveLength(1);
    expect(server.writes()).toEqual([]);

    await submitUnknown(server, root);
    await checkList(server, root);
    await waitColumn(COLUMN.id, [createdId(1), ...ADJUSTMENT_ORDER]);
    await failReopen(server);
    await reopenAfterRead(server);
  },
);

/** Include a loading or disabled entry and ignore the accessible name of its icon. */
function headerEntry(): HTMLElement {
  const entries = buttons(main(), TEXT.createEntry);
  expect(entries).toHaveLength(1);
  return entries[0]!;
}

it(
  '[AC-F1-08cr-READING#1] 新建前读取列表时页头按钮显示加载态，连点不重复读，成功出空白表单、失败出核对提示时均恢复按钮',
  FLOW,
  async () => {
    const server = createWriteServer();
    await ready(server);
    await checkUnknown(server);
    const before = readCount(server);
    const since = server.log.length;
    const release = server.hold('GET', ADJUSTMENTS, LIST_READ);
    try {
      await click(headerEntry());
      await waitFor(() => expect(readCount(server)).toBe(before + 1));
      await settle();
      expect(headerEntry().classList.contains('ant-btn-loading')).toBe(true);
      expect(formsShown()).toEqual([]);
      await click(headerEntry());
      await click(headerEntry());
      await settle();
      expect(readCount(server)).toBe(before + 1);
      expect(nonReadsSince(server, since)).toEqual([]);
    } finally {
      release();
    }
    await answeredRead(server, before);
    const again = await blankForm();
    expect(headerEntry().classList.contains('ant-btn-loading')).toBe(false);
    expect(readCount(server)).toBe(before + 1);
    expect(nonReadsSince(server, since)).toEqual([]);

    await submitUnknown(server, again);
    await checkList(server, again);
    await waitColumn(COLUMN.id, [createdId(2), createdId(1), ...ADJUSTMENT_ORDER]);
    const next = readCount(server);
    const after = server.log.length;
    // hold() releases the ordinary success response. Hold a 5xx envelope with the same gate.
    const gate = Promise.withResolvers<void>();
    server.once(
      'GET',
      ADJUSTMENTS,
      async () => {
        await gate.promise;
        return unavailable();
      },
      LIST_READ,
    );
    try {
      await click(headerEntry());
      await waitFor(() => expect(readCount(server)).toBe(next + 1));
      await settle();
      expect(headerEntry().classList.contains('ant-btn-loading')).toBe(true);
      expect(formsShown()).toEqual([]);
    } finally {
      gate.resolve();
    }
    await answeredRead(server, next);
    await expectFailedReopen();
    expect(headerEntry().classList.contains('ant-btn-loading')).toBe(false);
    expect(readCount(server)).toBe(next + 1);
    expect(nonReadsSince(server, after)).toEqual([]);
    expect(server.writes()).toHaveLength(2);
  },
);

function address(): URLSearchParams {
  return new URLSearchParams(window.location.search);
}

function expectResetAddress(): void {
  for (const key of ['status', 'reason_code', 'user_id', 'page', 'tab']) {
    expect(address().has(key), `地址已清除 ${key}`).toBe(false);
  }
}

function expectFullReads(server: WriteServer, before: number): void {
  const reads = server.tableReads(ADJUSTMENTS).slice(before);
  expect(reads.length).toBeGreaterThan(0);
  for (const read of reads) {
    expect(read.query).toEqual({ page: '1', page_size: PAGE_SIZE });
  }
}

function expectClearFilters(): void {
  for (const label of [FILTER_LABEL.status, FILTER_LABEL.reason]) {
    const control = combobox(panel(), label);
    const select = control.closest('.ant-select');
    expect(select).not.toBeNull();
    expect(select!.querySelector('.ant-select-selection-item')).toBeNull();
    expect(select!.querySelector('.ant-select-selection-placeholder')?.textContent).toBe('全部');
  }
  expect(textbox(panel(), FILTER_LABEL.user).value).toBe('');
}

it(
  '[AC-F1-08cr-RESET#1] 带调账单筛选与第二页地址从坏账核销进入，结果未知后去列表核对，清空条件与页码、第一页全量读出新单',
  FLOW,
  async () => {
    const server = createWriteServer({ permissions: ALL_FUND });
    await mountBrowserRouter({
      route: `/adjustments?tab=writeoffs&status=PENDING&reason_code=ACCOUNT_CLOSED&user_id=${USER.deleting}&page=2`,
      fetch: server.fetch,
      snapshot: SUPER_ADMIN,
    });
    await waitFor(() => expect(selectedTab()).toBe(READ_TEXT.writeoffsTab));
    await waitColumn(WRITEOFF_COLUMN.id, WRITEOFF_ORDER);
    await settled(server);
    expect(server.tableReads(WRITEOFFS).length).toBeGreaterThan(0);
    expect(server.tableReads(ADJUSTMENTS)).toEqual([]);
    expect(Object.fromEntries(address())).toMatchObject({
      tab: 'writeoffs',
      status: 'PENDING',
      reason_code: 'ACCOUNT_CLOSED',
      user_id: USER.deleting,
      page: '2',
    });
    const root = await openCreate();
    await submitUnknown(server, root);
    const before = readCount(server);
    await checkList(server, root);
    expectFullReads(server, before);
    await waitColumn(COLUMN.id, [createdId(1), ...ADJUSTMENT_ORDER]);
    await waitFor(expectResetAddress);
    expectClearFilters();
    expect(server.writes()).toHaveLength(1);
  },
);

it(
  '[AC-F1-08cr-RESET#2] 从调账单页签筛选后新建结果未知，去列表核对仍在调账单页签且地址无 tab，清除筛选并读取第一页全量',
  FLOW,
  async () => {
    const server = createWriteServer({ permissions: ALL_FUND });
    await mountBrowserRouter({ route: '/adjustments', fetch: server.fetch, snapshot: SUPER_ADMIN });
    await waitFor(() => expect(selectedTab()).toBe(READ_TEXT.adjustmentsTab));
    await waitColumn(COLUMN.id, ADJUSTMENT_ORDER);
    await settled(server);
    await choose(panel(), FILTER_LABEL.status, statusName('PENDING'));
    const filteredBefore = readCount(server);
    await query();
    await answeredRead(server, filteredBefore);
    expect(server.tableReads(ADJUSTMENTS).at(-1)?.query).toEqual({
      page: '1',
      page_size: PAGE_SIZE,
      status: 'PENDING',
    });
    await waitColumn(COLUMN.id, [ADJ.prefilled]);
    await waitFor(() => expect(address().get('status')).toBe('PENDING'));

    const root = await openCreate();
    await submitUnknown(server, root);
    const before = readCount(server);
    await checkList(server, root);
    expect(address().has('tab')).toBe(false);
    expectFullReads(server, before);
    await waitColumn(COLUMN.id, [createdId(1), ...ADJUSTMENT_ORDER]);
    await waitFor(expectResetAddress);
    expectClearFilters();
    expect(server.writes()).toHaveLength(1);
  },
);

it(
  '[AC-F1-08cr-RESET#3] 在已挂载的调账单第二页新建结果未知，去列表核对时每次均读取第一页全量，分页与地址也回到第一页',
  FLOW,
  async () => {
    const server = createWriteServer({
      permissions: ALL_FUND,
      extra: withFiller(30).slice(ADJUSTMENT_ORDER.length),
    });
    await mountBrowserRouter({ route: '/adjustments', fetch: server.fetch, snapshot: SUPER_ADMIN });
    await waitFor(() => expect(selectedTab()).toBe(READ_TEXT.adjustmentsTab));
    await waitColumn(COLUMN.id, [...ADJUSTMENT_ORDER, ...fillerIds(30, 19)]);
    await settled(server);

    const pagedBefore = readCount(server);
    await nextPage(panel());
    await answeredRead(server, pagedBefore);
    expect(server.tableReads(ADJUSTMENTS).at(-1)?.query).toEqual({
      page: '2',
      page_size: PAGE_SIZE,
    });
    await waitColumn(COLUMN.id, fillerIds(18, 1));
    await waitFor(() => expect(address().get('page')).toBe('2'));
    expect(panel().querySelector('.ant-pagination-item-active')?.textContent?.trim()).toBe('2');

    const root = await openCreate();
    await submitUnknown(server, root);
    const before = readCount(server);
    await checkList(server, root);
    expectFullReads(server, before);
    await waitColumn(COLUMN.id, [createdId(1), ...ADJUSTMENT_ORDER, ...fillerIds(30, 20)]);
    await waitFor(expectResetAddress);
    await waitFor(() =>
      expect(panel().querySelector('.ant-pagination-item-active')?.textContent?.trim()).toBe('1'),
    );
    await settled(server);
    expectFullReads(server, before);
    expect(server.writes()).toHaveLength(1);
  },
);

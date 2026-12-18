// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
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
  click,
  createDrawer,
  dialogsTitled,
  fillForm,
  hasText,
  idemOf,
  main,
  nonReadsSince,
  openCreate,
  openTab,
  refRows,
  settle,
  settled,
  shows,
  submitWithSms,
  usable,
  valueOf,
  waitColumn,
  type NewForm,
  type WriteServer,
} from '../admin-adjustment-create/helpers.ts';
import { WRITEOFF_COLUMN, WRITEOFF_ORDER } from '../admin-adjustments-readonly/fixtures.ts';
import {
  ANY_SUMMARY,
  LEDGER,
  ROUTE as LEDGER_ROUTE,
  UID,
  createServer as createLedgerServer,
  ok,
} from '../admin-ledger-readonly/fixtures.ts';
import { mount, routes } from '../admin-planned/kit.ts';
import { LINKED_ENTRIES, LINKED_WRITEOFF } from '../admin-small-links/fixtures.ts';
import {
  bizLink,
  bizLinks,
  landedOn,
  queryUser,
  selectedTab,
} from '../admin-small-links/ledger-helpers.ts';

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

/** Both entry routes must start with only the write-off table read and shown. */
async function readyOnWriteoffs(server: WriteServer): Promise<void> {
  await waitFor(() => expect(selectedTab()).toBe(READ_TEXT.writeoffsTab));
  await waitColumn(WRITEOFF_COLUMN.id, WRITEOFF_ORDER);
  await settled(server);
  expect(server.tableReads(WRITEOFFS).length).toBeGreaterThan(0);
  expect(server.tableReads(ADJUSTMENTS)).toEqual([]);
}

async function mountWriteoffs(server: WriteServer): Promise<void> {
  // The existing browser-router jsdom mount lets us observe the actual query string.
  await mount({
    route: '/adjustments?tab=writeoffs',
    fetch: server.fetch,
    snapshot: SUPER_ADMIN,
  });
  await readyOnWriteoffs(server);
  expect(new URLSearchParams(window.location.search).get('tab')).toBe('writeoffs');
}

/** Lose the answer to a successful write, then follow 【去列表核对】. */
async function checkUnknown(server: WriteServer) {
  const entry = button(main(), TEXT.createEntry);
  const root = await openCreate();
  await fillForm(root, FIRST_FORM);
  server.lose('POST', ADJUSTMENTS);
  const first = await submitWithSms(server, root);
  await waitFor(() => expect(hasText(createDrawer(), TEXT.unknown)).toBe(true));
  assertUnknown(root);
  await settled(server);
  expect(server.forms).toHaveLength(ADJUSTMENT_ORDER.length + 1);
  const reads = server.tableReads(ADJUSTMENTS).length;
  const since = server.log.length;

  await click(button(root, TEXT.check));
  await waitFor(() => expect(dialogsTitled(TEXT.createTitle)).toEqual([]));
  await waitFor(() => expect(document.activeElement).toBe(entry));
  await waitFor(() => expect(selectedTab()).toBe(READ_TEXT.adjustmentsTab));
  await waitFor(() => expect(server.tableReads(ADJUSTMENTS).length).toBeGreaterThan(reads));
  await waitColumn(COLUMN.id, [createdId(1), ...ADJUSTMENT_ORDER]);
  await settled(server);
  expect(nonReadsSince(server, since)).toEqual([]);
  expect(server.writes()).toHaveLength(1);
  return first;
}

/** As in ERROR#12, the next form waits for a fresh read even if the list is now hidden. */
async function reopenAfterRead(server: WriteServer): Promise<HTMLElement> {
  const before = server.tableReads(ADJUSTMENTS).length;
  const since = server.log.length;
  const release = server.hold('GET', ADJUSTMENTS, (request) => request.query['page_size'] !== '1');
  try {
    await click(button(main(), TEXT.createEntry));
    await waitFor(() => expect(server.tableReads(ADJUSTMENTS).length).toBeGreaterThan(before));
    await settle();
    const formsShown = dialogsTitled(TEXT.createTitle).filter(
      (node) => within(node).queryAllByLabelText(LABEL.user).length > 0,
    );
    expect(formsShown, 'no form before the list read answers').toEqual([]);
  } finally {
    release();
  }
  await settled(server);
  await waitFor(() => expect(dialogsTitled(TEXT.createTitle)).toHaveLength(1));
  const again = createDrawer();
  await waitFor(() => expect(valueOf(again, LABEL.user)).toBe(''));
  expect(valueOf(again, LABEL.amount)).toBe('');
  expect(valueOf(again, LABEL.note)).toBe('');
  expect(within(again).queryAllByRole('radio', { checked: true })).toEqual([]);
  expect(refRows(again)).toEqual([]);
  expect(hasText(again, TEXT.unknown)).toBe(false);
  expect(buttons(again, TEXT.retry)).toEqual([]);
  expect(usable(again, TEXT.submit)).toHaveLength(1);
  expect(nonReadsSince(server, since)).toEqual([]);
  expect(server.writes()).toHaveLength(1);
  return again;
}

it(
  '[AC-F1-08cq-RECHECK-TAB#1] 从 ?tab=writeoffs 进入，结果未知后【去列表核对】关抽屉、焦点回入口，切到调账单并清掉 tab 参数，读列表显示新单，不再写入',
  FLOW,
  async () => {
    const server = createWriteServer({ permissions: ALL_FUND });
    await mountWriteoffs(server);
    await checkUnknown(server);
    await waitFor(() => expect(new URLSearchParams(window.location.search).has('tab')).toBe(false));
  },
);

it(
  '[AC-F1-08cq-RECHECK-TAB#2] 从坏账核销直达并核对后再次【新建调账】，先等新列表读完才给空白表单，正常提交使用新幂等键并生效，全程恰好两次写入',
  FLOW,
  async () => {
    const server = createWriteServer({ permissions: ALL_FUND });
    await mountWriteoffs(server);
    const first = await checkUnknown(server);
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
  '[AC-F1-08cq-RECHECK-TAB#3] 从余额流水的核销链接进入坏账核销，结果未知后【去列表核对】切到调账单并读出新单，再次新建读完列表后出现空白表单',
  FLOW,
  async () => {
    const server = createWriteServer({ permissions: ALL_FUND });
    const ledger = createLedgerServer({ isSuper: true });
    ledger.always('GET', LEDGER, () =>
      ok({ items: LINKED_ENTRIES, page: 1, page_size: 20, total: LINKED_ENTRIES.length }),
    );
    await mount({
      route: LEDGER_ROUTE,
      snapshot: SUPER_ADMIN,
      fetch: routes([
        [/^\/admin\/v1\/ledger$/, ledger.fetch],
        [ANY_SUMMARY, ledger.fetch],
        [/^\/admin\/v1\//, server.fetch],
      ]),
    });
    await settle();
    await queryUser(ledger, UID);
    await waitFor(() => expect(bizLinks(1)).toEqual([LINKED_WRITEOFF]));
    await click(bizLink(1));
    await landedOn('/adjustments');
    await readyOnWriteoffs(server);
    await checkUnknown(server);
    expect(new URLSearchParams(window.location.search).has('tab')).toBe(false);
    await reopenAfterRead(server);
    expect(ledger.writes()).toEqual([]);
    expect(server.writes()).toHaveLength(1);
  },
);

it(
  '[AC-F1-08cq-RECHECK-TAB#4] 核对调账单后手动切回坏账核销，再点【新建调账】仍发起列表读，读完后显示空白表单，不再写入',
  FLOW,
  async () => {
    const server = createWriteServer({ permissions: ALL_FUND });
    await mountWriteoffs(server);
    await checkUnknown(server);
    await openTab(READ_TEXT.writeoffsTab);
    await waitFor(() => expect(selectedTab()).toBe(READ_TEXT.writeoffsTab));
    await settled(server);
    expect(new URLSearchParams(window.location.search).get('tab')).toBe('writeoffs');
    await reopenAfterRead(server);
    expect(server.writes()).toHaveLength(1);
  },
);

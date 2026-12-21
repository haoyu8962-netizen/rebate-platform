// @vitest-environment jsdom
import { act, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  ADJUSTMENTS,
  ADJUSTMENT_ORDER,
  ALL_FUND,
  COLUMN,
  NOTE,
  LABEL,
  READ_TEXT,
  SUPER_ADMIN,
  TEXT,
  USER,
  createWriteServer,
  createdId,
  reasonName,
} from '../admin-adjustment-create/fixtures.ts';
import {
  assertUnknown,
  button,
  click,
  createDrawer,
  dialogsTitled,
  fillForm,
  hasText,
  idemOf,
  main,
  openCreate,
  openTab,
  settled,
  submitWithSms,
  waitColumn,
  type NewForm,
  type WriteServer,
} from '../admin-adjustment-create/helpers.ts';
import {
  WRITEOFF_COLUMN,
  WRITEOFF_ORDER,
  tableRead,
} from '../admin-adjustments-readonly/fixtures.ts';
import { mount } from '../admin-planned/kit.ts';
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

async function unknown(server: WriteServer) {
  const root = await openCreate();
  await fillForm(root, FIRST_FORM);
  server.lose('POST', ADJUSTMENTS);
  const request = await submitWithSms(server, root);
  await waitFor(() => expect(hasText(createDrawer(), TEXT.unknown)).toBe(true));
  assertUnknown(root);
  await settled(server);
  return { root, request };
}

async function check(root: HTMLElement): Promise<void> {
  await click(button(root, TEXT.check));
  await waitFor(() => expect(selectedTab()).toBe(READ_TEXT.adjustmentsTab));
}

it('[AC-F1-08cza-ADJUST#1] 从坏账核销起步，核对前保留tab，核对后清除并换键', FLOW, async () => {
  const server = createWriteServer({ permissions: ALL_FUND });
  await mount({ route: '/adjustments?tab=writeoffs', fetch: server.fetch, snapshot: SUPER_ADMIN });
  await waitColumn(WRITEOFF_COLUMN.id, WRITEOFF_ORDER);
  const { root, request } = await unknown(server);
  expect(new URLSearchParams(window.location.search).get('tab')).toBe('writeoffs');
  await check(root);
  await waitColumn(COLUMN.id, [createdId(1), ...ADJUSTMENT_ORDER]);
  expect(new URLSearchParams(window.location.search).has('tab')).toBe(false);
  const again = await openCreate();
  await fillForm(again, { ...FIRST_FORM, amount: '0.08' });
  const second = await submitWithSms(server, again);
  expect(idemOf(second)).not.toBe(idemOf(request));
  await waitColumn(COLUMN.id, [createdId(2), createdId(1), ...ADJUSTMENT_ORDER]);
});

it('[AC-F1-08cza-ADJUST#2] 浏览器路由从调账单起步核对后仍在调账单且无tab', FLOW, async () => {
  const server = createWriteServer({ permissions: ALL_FUND });
  await mount({ route: '/adjustments', fetch: server.fetch, snapshot: SUPER_ADMIN });
  await waitColumn(COLUMN.id, ADJUSTMENT_ORDER);
  const { root } = await unknown(server);
  await check(root);
  await waitColumn(COLUMN.id, [createdId(1), ...ADJUSTMENT_ORDER]);
  expect(selectedTab()).toBe(READ_TEXT.adjustmentsTab);
  expect(new URLSearchParams(window.location.search).has('tab')).toBe(false);
});

it.each([false, true])(
  '[AC-F1-08cza-ADJUST#3] 隐藏列表读成功后是否先手动露出列表：%s',
  FLOW,
  async (showBeforeCreate) => {
    const server = createWriteServer({ permissions: ALL_FUND });
    await mount({ route: '/adjustments', fetch: server.fetch, snapshot: SUPER_ADMIN });
    await waitColumn(COLUMN.id, ADJUSTMENT_ORDER);
    const { root } = await unknown(server);
    const before = server.tableReads(ADJUSTMENTS).length;
    const release = server.hold('GET', ADJUSTMENTS, tableRead(ADJUSTMENTS));
    try {
      await check(root);
      await waitFor(() => expect(server.tableReads(ADJUSTMENTS).length).toBeGreaterThan(before));
      await openTab(READ_TEXT.writeoffsTab);
      await waitColumn(WRITEOFF_COLUMN.id, WRITEOFF_ORDER);
      expect(selectedTab()).toBe(READ_TEXT.writeoffsTab);
    } finally {
      await act(async () => release());
    }
    await settled(server);
    if (showBeforeCreate) {
      await openTab(READ_TEXT.adjustmentsTab);
      await waitColumn(COLUMN.id, [createdId(1), ...ADJUSTMENT_ORDER]);
    } else {
      await click(button(main(), TEXT.createEntry));
      await waitFor(() => expect(selectedTab()).toBe(READ_TEXT.adjustmentsTab));
      await waitColumn(COLUMN.id, [createdId(1), ...ADJUSTMENT_ORDER]);
      await waitFor(() => expect(main().textContent).toContain('请先核对'));
      expect(dialogsTitled(TEXT.createTitle)).toEqual([]);
    }
    const again = await openCreate();
    expect(within(again).getByLabelText(LABEL.user)).toBeDefined();
    expect(server.writes()).toHaveLength(1);
  },
);

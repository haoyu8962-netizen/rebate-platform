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
  isDisabled,
  main,
  mount,
  nonReadsSince,
  openCreate,
  openTab,
  refRows,
  settle,
  settled,
  submitWithSms,
  usable,
  valueOf,
  waitColumn,
  type NewForm,
  type WriteServer,
} from '../admin-adjustment-create/helpers.ts';
import { tableRead, unavailable } from '../admin-adjustments-readonly/fixtures.ts';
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
  await mount(server, SUPER_ADMIN);
  await waitColumn(COLUMN.id, ADJUSTMENT_ORDER);
  await settled(server);
}

async function submitUnknown(server: WriteServer, root: HTMLElement) {
  await fillForm(root, FIRST_FORM);
  server.lose('POST', ADJUSTMENTS);
  await submitWithSms(server, root);
  await waitFor(() => expect(hasText(createDrawer(), TEXT.unknown)).toBe(true));
  assertUnknown(root);
  await settled(server);
}

async function checkList(server: WriteServer, root: HTMLElement): Promise<void> {
  const before = readCount(server);
  const since = server.log.length;
  await click(button(root, TEXT.check));
  await waitFor(() => expect(dialogsTitled(TEXT.createTitle)).toEqual([]));
  await waitFor(() => expect(selectedTab()).toBe(READ_TEXT.adjustmentsTab));
  await answeredRead(server, before);
  expect(nonReadsSince(server, since)).toEqual([]);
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

function checkFirstNotice(): HTMLElement[] {
  return [
    ...new Set(
      within(main())
        .queryAllByText(/请先核对/)
        .map((node) => node.closest<HTMLElement>('.ant-alert'))
        .filter((node): node is HTMLElement => node !== null),
    ),
  ];
}

function unreadAlert(): HTMLElement {
  const alerts = new Set(
    recheckNotice()
      .map((node) => node.closest<HTMLElement>('.ant-alert'))
      .filter((node): node is HTMLElement => node !== null),
  );
  expect(alerts.size, '一条结果未知且列表未读出提示').toBe(1);
  return [...alerts][0]!;
}

async function checkUnknown(server: WriteServer, failRead: boolean): Promise<void> {
  const root = await openCreate();
  await submitUnknown(server, root);
  if (failRead) server.once('GET', ADJUSTMENTS, unavailable, LIST_READ);
  await checkList(server, root);
  if (failRead) {
    await waitFor(() => expect(unreadAlert()).toBeDefined());
  } else {
    await waitColumn(COLUMN.id, [createdId(1), ...ADJUSTMENT_ORDER]);
  }
  expect(server.writes()).toHaveLength(1);
}

async function readBeforeCreate(server: WriteServer): Promise<void> {
  const before = readCount(server);
  await click(button(main(), TEXT.createEntry));
  await answeredRead(server, before);
  expect(readCount(server)).toBe(before + 1);
}

async function showCheckFirst(server: WriteServer): Promise<void> {
  // 去列表核对时未读到列表，下一次新建读成功只显示列表和请先核对提示。
  await checkUnknown(server, true);
  await readBeforeCreate(server);
  await waitColumn(COLUMN.id, [createdId(1), ...ADJUSTMENT_ORDER]);
  await waitFor(() => expect(checkFirstNotice()).toHaveLength(1));
  expect(formsShown()).toEqual([]);
  expect(recheckNotice()).toEqual([]);
}

it(
  '[AC-F1-08cy-ADJUST#1] 新建调账结果未知后列表未读出为警告样式，已读出时请先核对为信息样式',
  FLOW,
  async () => {
    const server = createWriteServer({ permissions: ALL_FUND });
    await ready(server);
    await checkUnknown(server, true);
    expect(unreadAlert().classList.contains('ant-alert-warning')).toBe(true);
    await readBeforeCreate(server);
    await waitColumn(COLUMN.id, [createdId(1), ...ADJUSTMENT_ORDER]);
    await waitFor(() => expect(checkFirstNotice()).toHaveLength(1));
    const notice = checkFirstNotice()[0]!;
    expect(notice.classList.contains('ant-alert-warning')).toBe(false);
    expect(notice.classList.contains('ant-alert-info')).toBe(true);
    expect(recheckNotice()).toEqual([]);
    expect(formsShown()).toEqual([]);
  },
);

it(
  '[AC-F1-08cy-ADJUST#2] 从已读出调账单列表的状态切到坏账核销页签，请先核对提示消失或可关闭',
  FLOW,
  async () => {
    const server = createWriteServer({ permissions: ALL_FUND });
    await ready(server);
    await showCheckFirst(server);
    await openTab(READ_TEXT.writeoffsTab);
    await waitFor(() => expect(selectedTab()).toBe(READ_TEXT.writeoffsTab));
    await settled(server);
    const notices = checkFirstNotice();
    if (notices.length > 0) {
      expect(notices).toHaveLength(1);
      const control =
        within(notices[0]!).queryByRole('button', { name: /关闭|close/i }) ??
        notices[0]!.querySelector<HTMLElement>('.ant-alert-close-icon');
      expect(control).not.toBeNull();
      await click(control!);
    }
    await waitFor(() => expect(checkFirstNotice()).toEqual([]));
  },
);

it(
  '[AC-F1-08cy-ADJUST#2] 从未读出调账单列表的状态切到坏账核销页签，结果未知提示不再指向列表里的重试',
  FLOW,
  async () => {
    const server = createWriteServer({ permissions: ALL_FUND });
    await ready(server);
    await checkUnknown(server, true);
    await openTab(READ_TEXT.writeoffsTab);
    await waitFor(() => expect(selectedTab()).toBe(READ_TEXT.writeoffsTab));
    await settled(server);
    const text = unreadAlert().textContent ?? '';
    expect(text).not.toMatch(/列表里的\s*【\s*重试\s*】/);
  },
);

it(
  '[AC-F1-08cy-ADJUST#3] 新建前重读列表在途时提示的重新读取不能重复读，成功后才打开空白表单',
  FLOW,
  async () => {
    const server = createWriteServer({ permissions: ALL_FUND });
    await ready(server);
    // 核对成功后再次新建时读失败：留下 unread，且此前列表已读出过。
    await checkUnknown(server, false);
    server.once('GET', ADJUSTMENTS, unavailable, LIST_READ);
    await readBeforeCreate(server);
    await waitFor(() => expect(unreadAlert()).toBeDefined());
    expect(formsShown()).toEqual([]);
    const before = readCount(server);
    const since = server.log.length;
    const release = server.hold('GET', ADJUSTMENTS, LIST_READ);
    try {
      await click(button(main(), TEXT.createEntry));
      await waitFor(() => expect(readCount(server)).toBe(before + 1));
      await settle();
      expect(formsShown()).toEqual([]);
      const retries = buttons(unreadAlert(), RELOAD);
      expect(retries).toHaveLength(1);
      const retry = retries[0]!;
      const locked =
        isDisabled(retry) ||
        retry.classList.contains('ant-btn-loading') ||
        retry.getAttribute('aria-busy') === 'true';
      await click(retry);
      await settle();
      expect(readCount(server), '不能发第二次列表读取').toBe(before + 1);
      expect(locked, '重新读取处于加载或不可用状态').toBe(true);
      expect(formsShown()).toEqual([]);
    } finally {
      release();
    }
    await answeredRead(server, before);
    await waitFor(() => expect(formsShown()).toHaveLength(1));
    const root = createDrawer();
    expect(valueOf(root, LABEL.user)).toBe('');
    expect(valueOf(root, LABEL.amount)).toBe('');
    expect(valueOf(root, LABEL.note)).toBe('');
    expect(within(root).queryAllByRole('radio', { checked: true })).toEqual([]);
    expect(refRows(root)).toEqual([]);
    expect(buttons(root, TEXT.retry)).toEqual([]);
    expect(usable(root, TEXT.submit)).toHaveLength(1);
    expect(recheckNotice()).toEqual([]);
    expect(readCount(server)).toBe(before + 1);
    expect(nonReadsSince(server, since)).toEqual([]);
    expect(server.writes()).toHaveLength(1);
  },
);

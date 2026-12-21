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
  settle,
  settled,
  submitWithSms,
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

function unreadAlert(): HTMLElement {
  const alerts = new Set(
    recheckNotice()
      .map((node) => node.closest<HTMLElement>('.ant-alert'))
      .filter((node): node is HTMLElement => node !== null),
  );
  expect(alerts.size, '一条结果未知且列表未读出提示').toBe(1);
  return [...alerts][0]!;
}

async function checkUnknown(server: WriteServer): Promise<void> {
  const root = await openCreate();
  await fillForm(root, FIRST_FORM);
  server.lose('POST', ADJUSTMENTS);
  await submitWithSms(server, root);
  await waitFor(() => expect(hasText(createDrawer(), TEXT.unknown)).toBe(true));
  assertUnknown(root);
  await settled(server);
  const before = readCount(server);
  await click(button(root, TEXT.check));
  await waitFor(() => expect(dialogsTitled(TEXT.createTitle)).toEqual([]));
  await waitFor(() => expect(selectedTab()).toBe(READ_TEXT.adjustmentsTab));
  await answeredRead(server, before);
  await waitColumn(COLUMN.id, [createdId(1), ...ADJUSTMENT_ORDER]);
  expect(server.writes()).toHaveLength(1);
}

function retryButton(): HTMLElement {
  const retries = buttons(unreadAlert(), RELOAD);
  expect(retries).toHaveLength(1);
  return retries[0]!;
}

function locked(entry: HTMLElement): boolean {
  return (
    isDisabled(entry) ||
    entry.classList.contains('ant-btn-loading') ||
    entry.getAttribute('aria-busy') === 'true'
  );
}

it(
  '[AC-F1-08cz-ADJUST#1] 重新读取自己发出的列表读取在途时不可点，连点只发一次，失败后恢复',
  FLOW,
  async () => {
    const server = createWriteServer({ permissions: ALL_FUND });
    await mount(server);
    await waitColumn(COLUMN.id, ADJUSTMENT_ORDER);
    await settled(server);
    await checkUnknown(server);

    server.once('GET', ADJUSTMENTS, unavailable, LIST_READ);
    const reopen = readCount(server);
    await click(button(main(), TEXT.createEntry));
    await answeredRead(server, reopen);
    await waitFor(() => expect(unreadAlert()).toBeDefined());
    expect(formsShown()).toEqual([]);

    const before = readCount(server);
    const since = server.log.length;
    // Fail the held read so the prompt stays visible and the same control must become usable again.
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
      const retry = retryButton();
      expect(locked(retry)).toBe(false);
      await click(retry);
      await waitFor(() => expect(readCount(server)).toBe(before + 1));
      await settle();
      const during = retryButton();
      const inFlightLocked = locked(during);
      await click(during);
      await click(during);
      await settle();
      expect(readCount(server), '重新读取在途时不能发第二次列表读取').toBe(before + 1);
      expect(inFlightLocked, '重新读取在途时按钮不可用').toBe(true);
      expect(formsShown()).toEqual([]);
    } finally {
      gate.resolve();
    }
    await answeredRead(server, before);
    await waitFor(() => expect(locked(retryButton())).toBe(false));
    expect(readCount(server)).toBe(before + 1);
    expect(formsShown()).toEqual([]);
    expect(nonReadsSince(server, since)).toEqual([]);
    expect(server.writes()).toHaveLength(1);
  },
);

// @vitest-environment jsdom
import { act, cleanup, waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import {
  type Account,
  AT,
  createConsole,
  expectBanner,
  expectNothingStored,
  moveClock,
  noticeShown,
  startClock,
  takeBaseline,
} from '../admin-unknown-relogin-marker/helpers.ts';
import {
  MANUAL,
  approvedRows,
  fillRows,
  main,
  notice,
  open,
  rowsOf,
  select,
  serverFor,
  settled,
  writes,
  type Server,
  type Withdrawal,
} from '../admin-withdrawal-manual-paid/helpers.ts';
import { BASE_URL } from '../admin-withdrawals/fixtures.ts';
import {
  AFTER_ANSWERS,
  UNKNOWN_AT,
  expectStoredMarker,
} from '../admin-unknown-marker-multi-submit/helpers.ts';
import { assertReplay, confirm } from './manual-paid.ts';
import { startRetry } from './unknown-manual.ts';

const PAGE = 'withdrawals';

export async function leaveDuringManualRetry(
  account: Account,
  answer: (server: Server, row: Withdrawal) => Response,
) {
  startClock();
  const rows = approvedRows(2);
  const row = rows[0]!;
  const otherRow = rows[1]!;
  const server = serverFor(rows);
  const app = createConsole({ baseUrl: BASE_URL, fetch: server.fetch, accounts: [account] });
  const ready = () => waitFor(() => expect(rowsOf(main(), otherRow.out_biz_no)).toHaveLength(1));
  await app.signIn(account);
  await app.render(PAGE);
  await ready();
  await settled(server);
  takeBaseline();

  server.once('POST', MANUAL, () => {
    throw new Error('连接中断，未收到首次录入回答');
  });
  await select([row]);
  const dialog = await open();
  const body = await fillRows(dialog, [row]);
  await confirm(server, dialog);
  await notice('上次提交结果未知', dialog);
  await settled(server);
  expectStoredMarker(PAGE, AT);

  const release = server.hold('POST', MANUAL, () => answer(server, row));
  await startRetry(server, dialog);
  expect(writes(server)).toHaveLength(2);
  assertReplay(server, body, 2);
  cleanup();
  await app.render(PAGE);
  await ready();
  await waitFor(() => expect(server.pending).toBe(1));
  await expectBanner([]);
  return { app, ready, release, server };
}

export async function expectSettledManualRetry(
  account: Account,
  answer: (server: Server, row: Withdrawal) => Response,
) {
  const { app, ready, release, server } = await leaveDuringManualRetry(account, answer);
  moveClock(UNKNOWN_AT);
  await act(async () => release());
  await settled(server);
  expectNothingStored();

  moveClock(AFTER_ANSWERS);
  await app.expire();
  await app.loginWith(account);
  await ready();
  await settled(server);
  expectNothingStored();
  expect(noticeShown()).toBe(false);
  expect(writes(server), '重新登录没有重发').toHaveLength(2);
}

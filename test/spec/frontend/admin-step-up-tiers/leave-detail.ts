// @vitest-environment jsdom
import { act, cleanup, waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import {
  AT,
  type Account,
  LATER,
  createConsole,
  expectBanner,
  expectNothingStored,
  moveClock,
  noticeShown,
  readSince,
  startClock,
  takeBaseline,
} from '../admin-unknown-relogin-marker/helpers.ts';
import {
  BATCHES,
  MANUAL,
  NAME,
  NUMBER,
  TEXT,
  WID,
  fillEntry,
  main,
  networkDown,
  notice,
  openExecute,
  openManual,
  serverFor,
  settled,
  submit,
  verify,
  writes,
  button,
  click,
  disabled,
  stepDialogs,
  VERIFY,
  type Withdrawal,
} from '../admin-withdrawal-detail-payout/helpers.ts';
import { BASE_URL, LIST, detailRoute } from '../admin-withdrawals/fixtures.ts';
import {
  AFTER_ANSWERS,
  UNKNOWN_AT,
  dismissBanner,
  expectNewBanner,
  expectStoredMarker,
} from '../admin-unknown-marker-multi-submit/helpers.ts';

const PAGE = 'withdrawals';

export async function expectUnknownManualAfterLeaving(account: Account, earlier: Withdrawal) {
  startClock();
  const server = serverFor();
  server.state.push(structuredClone(earlier));
  const app = createConsole({ baseUrl: BASE_URL, fetch: server.fetch, accounts: [account] });
  await app.signIn(account);
  await app.render(detailRoute(earlier.withdrawal_id));
  await waitFor(() => expect(main().textContent).toContain(earlier.out_biz_no));
  await settled(server);
  takeBaseline();

  server.once('POST', BATCHES, networkDown);
  const first = await openExecute(server);
  await submit(server, first, NAME.executeSubmit);
  await verify();
  await notice(TEXT.unknown, first);
  await settled(server);
  expectStoredMarker(PAGE, AT);

  cleanup();
  await app.render(detailRoute(WID));
  await waitFor(() => expect(main().textContent).toContain(NUMBER));
  const second = await openManual(server);
  await fillEntry(second);
  const drop = server.hold('POST', MANUAL, networkDown);
  const start = server.log.length;
  const submitManual = button(second, NAME.manualSubmit);
  expect(disabled(submitManual)).toBe(false);
  await click(submitManual);
  expect(stepDialogs()).toEqual([]);
  const paths = () => writes(server).map(({ path }) => path);
  await waitFor(() => expect(paths()).toEqual([BATCHES, MANUAL]), { timeout: 1500 });
  expect(server.log.slice(start).filter((call) => call.path.startsWith(VERIFY))).toEqual([]);
  expect(writes(server)[1]!.headers.has('X-Step-Up-Token')).toBe(false);

  cleanup();
  const sinceLeave = server.log.length;
  await app.render(PAGE);
  await waitFor(() => expect(readSince(server.log, sinceLeave, LIST)).toBe(true));
  await waitFor(() => expect(main().textContent).toContain(NUMBER));
  await expectBanner([]);
  moveClock(LATER);
  await dismissBanner();
  await waitFor(() => expect(server.pending).toBe(1));
  expectNothingStored();
  expect(noticeShown()).toBe(false);

  moveClock(UNKNOWN_AT);
  await act(async () => drop());
  await settled(server);
  moveClock(AFTER_ANSWERS);
  await app.expire();
  const sinceExpiry = server.log.length;
  await app.loginWith(account);
  await waitFor(() => expect(readSince(server.log, sinceExpiry, LIST)).toBe(true));
  await settled(server);
  expect(writes(server), '重新登录没有重发').toHaveLength(2);
  expectStoredMarker(PAGE, UNKNOWN_AT);
  await expectNewBanner();
}

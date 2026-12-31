// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  expectSettledManualRetry,
  leaveDuringManualRetry,
} from '../admin-step-up-tiers/leave-retry.ts';
import {
  ADMIN_ID,
  LATER,
  accountOf,
  expectNothingStored,
  loggedOut,
  moveClock,
  noticeShown,
} from '../admin-unknown-relogin-marker/helpers.ts';
import {
  GRANTS,
  failure,
  paid,
  reply,
  settled,
  writes,
} from '../admin-withdrawal-manual-paid/helpers.ts';
import { TRACE_ID } from '../admin-withdrawals/fixtures.ts';
import {
  AFTER_ANSWERS,
  UNKNOWN_AT,
  dismissBanner,
  expectNewBanner,
  expectStoredMarker,
} from './helpers.ts';

const PAGE = 'withdrawals';
const ACCOUNT = accountOf('finance-jia', ADMIN_ID.first, GRANTS);

// 主干上红在重试成功后的空存储断言，ManualPaid 卸载后提前返回，原未知标记没有释放。
it('[AC-F1-08atb-MANUAL-RETRY#1] 批量手动打款结果未知后重试，在途时离页，收到成功即清标记，重新登录无提示', async () => {
  await expectSettledManualRetry(ACCOUNT, (server, row) => reply(server, paid([row])));
}, 180_000);

// 主干上红在重新登录后的三项存储断言，ManualPaid 卸载后忽略 10001，关闭旧提示后没有新标记。
it('[AC-F1-08atb-MANUAL-RETRY#2] 批量手动打款重试在途时离页，回来关闭旧提示后收到 10001，重新登录显示该笔及会话失效时刻', async () => {
  const { app, ready, release, server } = await leaveDuringManualRetry(ACCOUNT, () =>
    Response.json({ code: 10001, msg: '未登录', trace_id: TRACE_ID }, { status: 401 }),
  );
  moveClock(LATER);
  await dismissBanner();
  expect(server.pending).toBe(1);
  expectNothingStored();
  expect(noticeShown()).toBe(false);

  moveClock(UNKNOWN_AT);
  await act(async () => release());
  await waitFor(() => expect(loggedOut()).toBe(true));
  await settled(server);
  moveClock(AFTER_ANSWERS);
  await app.loginWith(ACCOUNT);
  await ready();
  await settled(server);
  expect(writes(server), '重新登录没有重发').toHaveLength(2);
  expectStoredMarker(PAGE, UNKNOWN_AT);
  await expectNewBanner();
}, 180_000);

// 主干上红在重试确定拒绝后的空存储断言，ManualPaid 卸载后跳过拒绝分支，原未知标记没有释放。
it('[AC-F1-08atb-MANUAL-RETRY#3] 批量手动打款结果未知后重试，在途时离页，收到确定拒绝即清标记，重新登录无提示', async () => {
  await expectSettledManualRetry(ACCOUNT, () => failure(20001, { fields: ['items'] }));
}, 180_000);

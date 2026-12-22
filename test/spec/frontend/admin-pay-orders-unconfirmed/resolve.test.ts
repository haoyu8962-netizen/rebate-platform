// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { namePattern } from '../admin-pay-orders-write/fixtures.ts';
import { FLOW_TIMEOUT, RESOLVE_ENTRY, actions, main } from '../admin-pay-orders-write/helpers.ts';
import {
  FAILED,
  UNCONFIRMED,
  WAIT,
  acceptThenReply,
  commonUnknown,
  dependencyTimeout,
  resolveAndRead,
  resolveCase,
  serverError,
  unexpectedStatus,
  wrongEnvelope,
} from './scenarios.ts';

it.each([
  ...commonUnknown.map((scenario) => ({ ...scenario, outcome: 'paid' as const })),
  { name: '50401', answer: dependencyTimeout, outcome: 'paid' },
  { name: 'HTTP 200 非统一信封', answer: wrongEnvelope, outcome: 'paid' },
  { name: 'HTTP 201 且 code=0', answer: unexpectedStatus, outcome: 'paid' },
  { name: '50001（支付单仍待支付）', answer: serverError, outcome: 'unknown' },
] as const)(
  '[AC-F1-13d#7] 立即查询收到 $name，提示未确认，只查询一次并按重新读取的状态显示查询入口',
  async ({ answer, outcome }) => {
    const { server, path, reads, open } = resolveCase();
    server.setResolveOutcome(outcome);
    await open();
    const pending = namePattern('payStatus', 'PENDING', true);
    const paid = namePattern('payStatus', 'PAID', true);
    expect(within(main()).queryAllByText(pending).length).toBeGreaterThan(0);

    const readsBefore = reads();
    const { pagePosts, assertAccepted } = acceptThenReply(server, path, answer);
    const reply = await resolveAndRead(server, pagePosts);
    assertAccepted();

    const isPaid = outcome === 'paid';
    await waitFor(
      () =>
        expect({
          reply,
          saysFailed: FAILED.test(reply),
          readAgain: reads() > readsBefore,
          showsPaid: within(main()).queryAllByText(paid).length > 0,
          showsPending: within(main()).queryAllByText(pending).length > 0,
          queryEntries: actions(main(), RESOLVE_ENTRY).length,
          queries: pagePosts().length,
        }).toEqual({
          reply: expect.stringMatching(UNCONFIRMED),
          saysFailed: false,
          readAgain: true,
          showsPaid: isPaid,
          showsPending: !isPaid,
          queryEntries: isPaid ? 0 : 1,
          queries: 1,
        }),
      WAIT,
    );
  },
  FLOW_TIMEOUT,
);

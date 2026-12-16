// @vitest-environment jsdom
// BR-ID-34 sudo window on the withdrawal detail page: approving (adminBatchApproveWithdrawals with
// this one id) and rejecting (adminRejectWithdrawal) are sudo. Within 180 minutes of the session's
// last second factor the server runs them without a step-up token, so the console sends them
// straight away and asks for no dynamic code; outside the window the server answers 403 / 10003
// data.tier=sudo before doing anything (contracts/error-codes.yaml 10003), and only then does the
// console ask for the dynamic code and replay with the token, the same Idempotency-Key and the same
// body. The console cannot know the window: it learns it from the server's answer.
import { cleanup, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  ID,
  SUBMIT,
  VERIFY,
  assertRequest,
  button,
  choose,
  click,
  confirm,
  dialogs,
  disabled,
  mount,
  notices,
  open,
  pathFor,
  probes,
  refreshed,
  serverFor,
  settle,
  settled,
  squash,
  step,
  stepDialogs,
  succeed,
  sudoRequired,
  verify,
  writes,
  type Action,
} from '../admin-withdrawal-review/helpers.ts';

const ACTIONS: readonly Action[] = ['approve', 'reject'];
const BODY: Record<Action, unknown> = {
  approve: { withdrawal_ids: [ID.pending] },
  reject: { reason_code: 'OTHER' },
};
const AFTER: Record<Action, RegExp> = { approve: /已通过待打款/, reject: /已驳回/ };

/** Open the confirmation of `action` (reject: reason OTHER) and return it. */
async function prepare(action: Action): Promise<HTMLElement> {
  const modal = await open(action);
  if (action === 'reject') await choose(modal, 'OTHER');
  return modal;
}

it(
  '[AC-ADMUX-C-2#1] 窗口内审核通过与驳回：确认后直接完成，不出现动态码框、不调 /auth/step-up，只发一次写且不带 X-Step-Up-Token，带幂等键与原 body，随后按服务端结果刷新',
  { timeout: 90_000 },
  async () => {
    for (const action of ACTIONS) {
      const server = serverFor(undefined, 'inside');
      server.once('POST', pathFor(action), () => succeed(server, action));
      await mount(server);
      const before = server.detailReads(ID.pending).length;
      const modal = await prepare(action);
      await click(button(modal, SUBMIT));
      expect(stepDialogs(), `${action}: no dynamic code within the window`).toEqual([]);
      await waitFor(() => expect(writes(server)).toHaveLength(1));
      await refreshed(server, before, AFTER[action]);
      await settled(server);
      expect(stepDialogs()).toEqual([]);
      expect(server.requests('POST', VERIFY)).toEqual([]);
      const sent = writes(server);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.path).toBe(pathFor(action));
      expect(sent[0]!.query).toEqual({});
      expect(sent[0]!.body).toEqual(BODY[action]);
      expect(sent[0]!.headers.get('Authorization')).toBe('Bearer example-admin-token');
      expect(sent[0]!.headers.get('X-Step-Up-Token')).toBeNull();
      expect(sent[0]!.headers.get('Idempotency-Key')).toEqual(expect.stringMatching(/\S/));
      expect(probes(server)).toEqual([]);
      cleanup();
    }
  },
);

it(
  '[AC-ADMUX-C-2#2] 窗口外审核通过与驳回：确认后先发一次不带令牌的写、收到 10003 tier=sudo 才弹动态码框（不提示凭证失效），验证后第二次与第一次同幂等键、同 body 并带令牌，只成功写一次',
  { timeout: 90_000 },
  async () => {
    for (const action of ACTIONS) {
      const server = serverFor();
      server.once('POST', pathFor(action), () => succeed(server, action));
      await mount(server);
      const before = server.detailReads(ID.pending).length;
      // confirm(): exactly one attempt without a token, and no verification before its 10003.
      await confirm(server, await prepare(action));
      const first = probes(server);
      expect(first).toHaveLength(1);
      expect(first[0]!.path).toBe(pathFor(action));
      expect(first[0]!.body).toEqual(BODY[action]);
      expect(first[0]!.headers.get('Authorization')).toBe('Bearer example-admin-token');
      expect(first[0]!.headers.get('X-Step-Up-Token')).toBeNull();
      // The first prompt is not a stale credential: none was ever issued.
      expect(squash((await step()).textContent)).not.toMatch(/失效|过期/);
      expect(notices()).not.toMatch(/失效|过期/);
      expect(writes(server)).toEqual([]);
      await verify();
      await waitFor(() => expect(writes(server)).toHaveLength(1));
      await refreshed(server, before, AFTER[action]);
      await settled(server);
      assertRequest(server, action, BODY[action]);
      const second = writes(server)[0]!;
      expect(second.headers.get('Idempotency-Key')).toBe(first[0]!.headers.get('Idempotency-Key'));
      expect(second.body).toEqual(first[0]!.body);
      expect(probes(server)).toHaveLength(1);
      expect(stepDialogs()).toEqual([]);
      cleanup();
    }
  },
);

it(
  '[AC-ADMUX-C-2#3] 窗口外取消动态码：不验证、不再发任何写（含不带令牌的重试），关掉对话框后也不补发',
  { timeout: 90_000 },
  async () => {
    for (const action of ACTIONS) {
      const server = serverFor();
      await mount(server);
      await confirm(server, await prepare(action));
      await click(button(await step(), /^取消$/));
      await waitFor(() => expect(stepDialogs()).toEqual([]));
      await settled(server);
      for (const remaining of dialogs()) await click(button(remaining, /^取消$/));
      await waitFor(() => expect(dialogs()).toEqual([]));
      await settled(server);
      await settle();
      expect(writes(server)).toEqual([]);
      expect(server.requests('POST', VERIFY)).toEqual([]);
      expect(probes(server), 'only the refused first attempt').toHaveLength(1);
      expect(stepDialogs()).toEqual([]);
      cleanup();
    }
  },
);

it(
  '[AC-ADMUX-C-2#4] 窗口外验证后带令牌的写仍被 10003 拒绝：重新要动态码、等待期间不重发，再验证后沿用原幂等键与原 body、换新令牌',
  { timeout: 90_000 },
  async () => {
    for (const action of ACTIONS) {
      const server = serverFor();
      server.once('POST', pathFor(action), () => sudoRequired());
      server.once('POST', pathFor(action), () => succeed(server, action));
      await mount(server);
      const before = server.detailReads(ID.pending).length;
      await confirm(server, await prepare(action));
      await verify();
      await waitFor(() => expect(writes(server)).toHaveLength(1));
      await step();
      await settled(server);
      expect(writes(server)).toHaveLength(1);
      expect(server.requests('POST', VERIFY)).toHaveLength(1);
      await verify();
      await waitFor(() => expect(writes(server)).toHaveLength(2));
      await refreshed(server, before, AFTER[action]);
      await settled(server);
      assertRequest(server, action, BODY[action], 2);
      const key = probes(server)[0]!.headers.get('Idempotency-Key');
      expect(key).toEqual(expect.stringMatching(/\S/));
      const sent = writes(server);
      expect(sent.map((one) => one.headers.get('Idempotency-Key'))).toEqual([key, key]);
      expect(sent.map((one) => one.body)).toEqual([BODY[action], BODY[action]]);
      expect(sent.map((one) => one.headers.get('X-Step-Up-Token'))).toEqual([
        'review-pass-1',
        'review-pass-2',
      ]);
      expect(probes(server)).toHaveLength(1);
      cleanup();
    }
  },
);

it(
  '[AC-ADMUX-C-2#5] 连点确认只有一次在途请求：窗口内双击确认及在途再点只发一次写；窗口外双击确认只发一次不带令牌的写、双击验证只验一次并只发一次带令牌的写',
  { timeout: 120_000 },
  async () => {
    for (const action of ACTIONS) {
      const inside = serverFor(undefined, 'inside');
      const release = inside.hold('POST', pathFor(action), () => succeed(inside, action));
      await mount(inside);
      try {
        const modal = await prepare(action);
        const submit = button(modal, SUBMIT);
        await click(submit, true);
        await waitFor(() => expect(writes(inside)).toHaveLength(1));
        await waitFor(() => expect(disabled(submit)).toBe(true));
        await click(submit, true);
        await settle();
        expect(writes(inside)).toHaveLength(1);
        expect(inside.pending).toBe(1);
        expect(stepDialogs()).toEqual([]);
      } finally {
        release();
      }
      await settled(inside);
      expect(writes(inside)).toHaveLength(1);
      expect(inside.requests('POST', VERIFY)).toEqual([]);
      cleanup();

      const outside = serverFor();
      outside.once('POST', pathFor(action), () => succeed(outside, action));
      await mount(outside);
      await confirm(outside, await prepare(action), true);
      await verify(true);
      await waitFor(() => expect(writes(outside)).toHaveLength(1));
      await settled(outside);
      expect(writes(outside)).toHaveLength(1);
      expect(probes(outside)).toHaveLength(1);
      assertRequest(outside, action, BODY[action]);
      cleanup();
    }
  },
);

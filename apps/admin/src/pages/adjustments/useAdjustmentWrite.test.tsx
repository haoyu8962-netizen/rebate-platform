import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StepUpModalProps } from '../../components/step-up/index.ts';
import { StepUpWaiverContext } from '../../components/step-up/waiver.ts';
import { clearUnknown, markUnknown, readUnknown } from '../../components/unknown-marker/index.ts';
import { AdminApiError, type AdminApiErrorDetails } from '../../providers/data/index.ts';
import { adjustmentsTexts } from '../../texts/adjustments.ts';
import { componentsTexts } from '../../texts/components.ts';
import { stepUpTexts } from '../../texts/step-up.ts';
import { ApproveDialog } from './ApproveDialog.tsx';
import type { Adjustment } from './model.ts';
import { ReverseDialog } from './ReverseDialog.tsx';
import { useAdjustmentWrite } from './useAdjustmentWrite.tsx';

// F1-08at: the hook's result-unknown marker (D10-2075). The data provider answers from `answers`;
// the login guard's identity is admin-1. The write is the reject (no step-up) to keep it short.
const answers: (() => Promise<unknown>)[] = [];
const custom = vi.fn(() => {
  const next = answers.shift();
  if (next === undefined) throw new Error('unexpected request');
  return next();
});
const getIdentity = () => Promise.resolve({ admin_id: 'admin-1' });
vi.mock('@refinedev/core', () => ({
  useDataProvider: () => () => ({ custom }),
  useActiveAuthProvider: () => ({ getIdentity }),
}));
// F1-08ch: the dialogs below read the form through useRead (no request through `custom`).
const read = vi.fn<(...args: unknown[]) => unknown>(() => ({ status: 'idle' }));
vi.mock('./useRead.ts', () => ({ useRead: (...args: unknown[]) => read(...args) }));

const SCOPE = { page: 'adjustments', account: 'admin-1' } as const;
const AT = Date.parse('2026-11-18T04:00:00.000Z');
let now = AT;
const clock = { now: () => now };

function fail(details: Partial<AdminApiErrorDetails>): () => Promise<unknown> {
  return () =>
    Promise.reject(
      new AdminApiError({ code: 0, msg: '', data: null, httpStatus: 200, kind: 'api', ...details }),
    );
}
const SERVER_ERROR = fail({ code: 50000, httpStatus: 500 });
const NETWORK = fail({ code: -1, httpStatus: 0, kind: 'network' });
const SETTLED = fail({ code: 20001, httpStatus: 409 });
const SESSION_ENDED = fail({ code: 10001, httpStatus: 401 });
const DONE = () => Promise.resolve({ data: { id: 'adj_1' } });
const FORBIDDEN: Partial<AdminApiErrorDetails> = { code: 10403, httpStatus: 403 };
const ENDED: Partial<AdminApiErrorDetails> = { code: 10001, httpStatus: 401 };
const KEY_CONFLICT: Partial<AdminApiErrorDetails> = { code: 20901, httpStatus: 409 };

/** An answer held back until `answer()` (the request is under way meanwhile). */
function held(details: Partial<AdminApiErrorDetails>) {
  let answer: () => void = () => {};
  const reply = () =>
    new Promise<unknown>((_, reject) => {
      answer = () =>
        reject(
          new AdminApiError({
            code: 0,
            msg: '',
            data: null,
            httpStatus: 200,
            kind: 'api',
            ...details,
          }),
        );
    });
  return { reply, answer: () => answer() };
}
function keysSent(): string[] {
  return custom.mock.calls.map(
    (call) => (call as unknown as [{ meta: { idempotencyKey: string } }])[0].meta.idempotencyKey,
  );
}

beforeEach(() => {
  now = AT;
});
afterEach(() => {
  cleanup();
  clearUnknown(SCOPE);
  answers.length = 0;
  custom.mockClear();
  window.sessionStorage.clear();
});

async function mounted() {
  const failed = vi.fn();
  const hook = renderHook(() =>
    useAdjustmentWrite<{ reason: string }, { id: string }>({
      operation: 'reject',
      url: '/admin/v1/adjustments/adj_1/reject',
      verify: false,
      onDone: () => {},
      onFailed: failed,
      clock,
    }),
  );
  // The login guard answers first (the account of the marker).
  await act(async () => {});
  return { hook, failed };
}

async function submit(
  hook: { result: { current: { submit: (b: { reason: string }) => void } } },
  reason = 'r',
) {
  await act(async () => {
    hook.result.current.submit({ reason });
  });
}
function bodiesSent(): unknown[] {
  return custom.mock.calls.map((call) => (call as unknown as [{ payload: unknown }])[0].payload);
}

it('[AC-F1-08at-UNIT#11] an enveloped 5xx keeps the key and the marker; the settled replay drops it', async () => {
  const { hook, failed } = await mounted();
  answers.push(SERVER_ERROR);
  await submit(hook);
  expect(failed).toHaveBeenCalledTimes(1);
  expect(readUnknown(SCOPE)).toEqual({
    page: 'adjustments',
    unknown: true,
    at: '2026-11-18T04:00:00.000Z',
  });
  now = AT + 60_000;
  answers.push(DONE);
  await submit(hook);
  const keys = custom.mock.calls.map(
    (call) => (call as unknown as [{ meta: { idempotencyKey: string } }])[0].meta.idempotencyKey,
  );
  expect(keys[1]).toBe(keys[0]);
  expect(readUnknown(SCOPE)).toBeUndefined();
});

it('[AC-F1-08at-UNIT#12] a 5xx then a settled refusal: the marker goes; a 5xx then 10001: it stays', async () => {
  const { hook } = await mounted();
  answers.push(SERVER_ERROR, SETTLED);
  await submit(hook);
  await submit(hook);
  expect(readUnknown(SCOPE)).toBeUndefined();
  answers.push(SERVER_ERROR, SESSION_ENDED, DONE);
  await submit(hook);
  await submit(hook);
  expect(readUnknown(SCOPE)?.at).toBe('2026-11-18T04:00:00.000Z');
  // A later new submission's success does not drop the marker of the one given up at 10001.
  await submit(hook);
  expect(readUnknown(SCOPE)?.at).toBe('2026-11-18T04:00:00.000Z');
});

it('[AC-F1-08at-UNIT#13] a second write entering unknown keeps the first moment; its success leaves the first marker', async () => {
  const first = await mounted();
  answers.push(NETWORK);
  await submit(first.hook);
  expect(first.hook.result.current.unknown).toBe(true);
  now = AT + 60_000;
  const second = await mounted();
  answers.push(NETWORK);
  await submit(second.hook);
  expect(readUnknown(SCOPE)?.at).toBe('2026-11-18T04:00:00.000Z');
  answers.push(DONE);
  await act(async () => {
    second.hook.result.current.retry();
  });
  expect(readUnknown(SCOPE)?.at).toBe('2026-11-18T04:00:00.000Z');
  answers.push(DONE);
  await act(async () => {
    first.hook.result.current.retry();
  });
  expect(readUnknown(SCOPE)).toBeUndefined();
});

it('[AC-F1-08atb-UNIT#5] an enveloped 5xx, then the same key refused 10403 before the replay: still unknown, the key and the marker stay', async () => {
  const { hook, failed } = await mounted();
  answers.push(SERVER_ERROR, fail(FORBIDDEN));
  await submit(hook);
  now = AT + 60_000;
  await submit(hook);
  expect(failed).toHaveBeenCalledTimes(2);
  expect(failed.mock.calls[1]?.[1], 'the earlier result under this key is still unknown').toBe(
    true,
  );
  expect(readUnknown(SCOPE)?.at).toBe('2026-11-18T04:00:00.000Z');
  // The next submission replays the same key; its settled success drops the marker.
  answers.push(DONE);
  await submit(hook);
  const keys = keysSent();
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).toBe(keys[0]);
  expect(readUnknown(SCOPE)).toBeUndefined();
});

it('[AC-F1-08atb-UNIT#6] an enveloped 5xx, then the same key refused 10403 after the dialog was left: the marker stays', async () => {
  const { hook, failed } = await mounted();
  const refusal = held(FORBIDDEN);
  answers.push(SERVER_ERROR, refusal.reply);
  await submit(hook);
  await submit(hook);
  hook.unmount();
  now = AT + 60_000;
  await act(async () => {
    refusal.answer();
  });
  const keys = keysSent();
  expect(keys[1]).toBe(keys[0]);
  expect(failed, 'the left dialog is not told').toHaveBeenCalledTimes(1);
  expect(readUnknown(SCOPE)).toEqual({
    page: 'adjustments',
    unknown: true,
    at: '2026-11-18T04:00:00.000Z',
  });
});

it('[AC-F1-08atb-UNIT#7] a first send under way at 【关闭】 answered 10001: the marker is kept at the moment of the 10001', async () => {
  // The prompt of an earlier submission (before this dialog opened).
  markUnknown(SCOPE, { now: () => AT - 3_600_000 });
  const { hook } = await mounted();
  const ended = held(ENDED);
  answers.push(ended.reply);
  await submit(hook);
  now = AT + 60_000;
  act(() => clearUnknown(SCOPE));
  expect(readUnknown(SCOPE), 'closed: nothing until the answer').toBeUndefined();
  now = AT + 120_000;
  await act(async () => {
    ended.answer();
  });
  expect(readUnknown(SCOPE)).toEqual({
    page: 'adjustments',
    unknown: true,
    at: '2026-11-18T04:02:00.000Z',
  });
});

it('[AC-F1-08atb-UNIT#8] an enveloped 5xx, then the body edited and sent under the same key, refused 20901 after the dialog was left: the marker stays at the moment of the 5xx', async () => {
  const { hook, failed } = await mounted();
  const conflict = held(KEY_CONFLICT);
  answers.push(SERVER_ERROR, conflict.reply);
  await submit(hook);
  now = AT + 60_000;
  await submit(hook, 'edited');
  hook.unmount();
  now = AT + 120_000;
  await act(async () => {
    conflict.answer();
  });
  const keys = keysSent();
  expect(keys[1], 'the edited body went out under the key of the 5xx').toBe(keys[0]);
  expect(bodiesSent()).toEqual([{ reason: 'r' }, { reason: 'edited' }]);
  expect(failed, 'the left dialog is not told').toHaveBeenCalledTimes(1);
  expect(readUnknown(SCOPE)).toEqual({
    page: 'adjustments',
    unknown: true,
    at: '2026-11-18T04:00:00.000Z',
  });
});

it('[AC-F1-08atb-UNIT#9] after the edited body was refused 20901 the next submission takes a new key and holds on its own: its success keeps the marker of the 5xx, 【关闭】 drops it', async () => {
  const { hook, failed } = await mounted();
  answers.push(SERVER_ERROR, fail(KEY_CONFLICT), DONE);
  await submit(hook);
  now = AT + 60_000;
  await submit(hook, 'edited');
  expect(failed).toHaveBeenCalledTimes(2);
  expect(readUnknown(SCOPE)?.at).toBe('2026-11-18T04:00:00.000Z');
  now = AT + 120_000;
  await submit(hook, 'edited');
  const keys = keysSent();
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2], '20901: the next submission takes a new key').not.toBe(keys[0]);
  expect(readUnknown(SCOPE)).toEqual({
    page: 'adjustments',
    unknown: true,
    at: '2026-11-18T04:00:00.000Z',
  });
  act(() => clearUnknown(SCOPE));
  expect(readUnknown(SCOPE)).toBeUndefined();
});

it('[AC-F1-08atb-UNIT#10] an enveloped 5xx, then the body edited under the same key and a settled refusal or a success: none of them drops the marker of the 5xx', async () => {
  const { hook } = await mounted();
  answers.push(SERVER_ERROR, SETTLED, DONE);
  await submit(hook);
  now = AT + 60_000;
  await submit(hook, 'edited');
  expect(readUnknown(SCOPE)?.at, 'a settled refusal of the edited body').toBe(
    '2026-11-18T04:00:00.000Z',
  );
  await submit(hook, 'edited again');
  expect(readUnknown(SCOPE)?.at, 'a success of a later body').toBe('2026-11-18T04:00:00.000Z');
});

it('[AC-ADMUI-FIX-money-out#9] undetermined: set by an enveloped 5xx, kept over a 10403 and over the refusal of an edited body, dropped by its own settled answer', async () => {
  const { hook } = await mounted();
  expect(hook.result.current.undetermined).toBe(false);
  answers.push(SETTLED);
  await submit(hook);
  expect(hook.result.current.undetermined, 'a plain refusal').toBe(false);
  answers.push(SERVER_ERROR, fail(FORBIDDEN), SETTLED);
  await submit(hook);
  expect(hook.result.current.undetermined, 'an enveloped 5xx').toBe(true);
  expect(hook.result.current.unknown).toBe(false);
  await submit(hook);
  expect(hook.result.current.undetermined, '10403').toBe(true);
  await submit(hook);
  expect(hook.result.current.undetermined, 'its own refusal').toBe(false);
  answers.push(SERVER_ERROR, SETTLED);
  await submit(hook);
  await submit(hook, 'edited');
  expect(hook.result.current.undetermined, 'the refusal of an edited body').toBe(true);
});

it('[AC-ADMUI-FIX-money-out#15] undetermined: an unanswered submission outlives its key — a settled answer under a new key says nothing about it', async () => {
  const { hook } = await mounted();
  answers.push(SERVER_ERROR, fail(KEY_CONFLICT), SERVER_ERROR, SETTLED);
  await submit(hook);
  await submit(hook, 'edited');
  await submit(hook, 'edited');
  await submit(hook, 'edited');
  expect(hook.result.current.undetermined).toBe(true);
});

it('[AC-F1-08atb-UNIT#11] an enveloped 5xx, then the same body under the same key answered 20901: not settled, the marker stays; an unedited replay of a 5xx still settles it', async () => {
  const first = await mounted();
  answers.push(SERVER_ERROR, fail(KEY_CONFLICT));
  await submit(first.hook);
  now = AT + 60_000;
  await submit(first.hook);
  expect(readUnknown(SCOPE)?.at).toBe('2026-11-18T04:00:00.000Z');
  first.hook.unmount();
  act(() => clearUnknown(SCOPE));
  // Control: the same body replayed after a 5xx and settled drops the marker (as before).
  const second = await mounted();
  answers.push(SERVER_ERROR, DONE);
  await submit(second.hook);
  expect(readUnknown(SCOPE)?.at).toBe('2026-11-18T04:01:00.000Z');
  await submit(second.hook);
  expect(readUnknown(SCOPE)).toBeUndefined();
});

// F1-08atb money r3 S1 (state table §10 C4–C7): a submission is (Idempotency-Key, body). The sms
// tier (adminCreateAdjustment) below: every submission sends a code first, the verification is
// driven through the props of the returned StepUpModal.
type Amount = { amount: string };
const CODE_SENT = () => Promise.resolve({ data: {} });
const VERIFY_EXPIRED = fail({ code: 10003, httpStatus: 403 });
const PHONE_MISSING = fail({
  code: 10003,
  httpStatus: 403,
  data: { reason: 'verify_phone_missing' },
});

async function mountedSms() {
  const failed = vi.fn();
  const hook = renderHook(() =>
    useAdjustmentWrite<Amount, { id: string }>({
      operation: 'create',
      url: '/admin/v1/adjustments',
      onDone: () => {},
      onFailed: failed,
      clock,
    }),
  );
  await act(async () => {});
  return { hook, failed };
}
type SmsHook = Awaited<ReturnType<typeof mountedSms>>['hook'];

function modal(hook: SmsHook): StepUpModalProps {
  return hook.result.current.stepUp.props as StepUpModalProps;
}
/** Submits `amount`: the code goes out and the verification opens (nothing written yet). */
async function submitSms(hook: SmsHook, amount: string) {
  answers.push(CODE_SENT);
  await act(async () => {
    hook.result.current.submit({ amount });
  });
  expect(modal(hook).open, 'the verification is open').toBe(true);
}
/** Passes the open verification: the write goes out and gets `reply`. */
async function verified(hook: SmsHook, reply: () => Promise<unknown>) {
  answers.push(reply);
  await act(async () => {
    modal(hook).onVerified('token');
  });
}
/** The writes sent (the code requests carry no Idempotency-Key). */
function writesSent(): { key: string; body: unknown }[] {
  return custom.mock.calls.flatMap((call) => {
    const request = (
      call as unknown as [{ payload?: unknown; meta?: { idempotencyKey: string } }]
    )[0];
    return request.meta === undefined
      ? []
      : [{ key: request.meta.idempotencyKey, body: request.payload }];
  });
}
const AT_5XX = '2026-11-18T04:00:00.000Z';

it('[AC-F1-08atb-UNIT#12] C4: an enveloped 5xx, the body edited and submitted but the verification cancelled (nothing sent), then the first body replayed under its key and settled: the marker goes', async () => {
  const { hook } = await mountedSms();
  await submitSms(hook, '880');
  await verified(hook, SERVER_ERROR);
  expect(readUnknown(SCOPE)?.at).toBe(AT_5XX);
  now = AT + 60_000;
  await submitSms(hook, '900');
  act(() => modal(hook).onClose());
  expect(modal(hook).open).toBe(false);
  expect(readUnknown(SCOPE)?.at, 'cancelling the edited body changes nothing').toBe(AT_5XX);
  await submitSms(hook, '880');
  await verified(hook, DONE);
  const writes = writesSent();
  expect(writes.map((w) => w.body)).toEqual([{ amount: '880' }, { amount: '880' }]);
  expect(writes[1]?.key).toBe(writes[0]?.key);
  expect(readUnknown(SCOPE), 'the replay settled the first submission').toBeUndefined();
});

it('[AC-F1-08atb-UNIT#13] C5: an enveloped 5xx, the edited body sent and refused 10403 before the replay, then the first body replayed and settled: the marker goes', async () => {
  const { hook, failed } = await mountedSms();
  await submitSms(hook, '880');
  await verified(hook, SERVER_ERROR);
  now = AT + 60_000;
  await submitSms(hook, '900');
  await verified(hook, fail(FORBIDDEN));
  expect(failed.mock.calls[1]?.[1], 'the key is still unknown').toBe(true);
  expect(readUnknown(SCOPE)?.at, 'the refusal of the edited body keeps the marker').toBe(AT_5XX);
  await submitSms(hook, '880');
  await verified(hook, DONE);
  const writes = writesSent();
  expect(writes.map((w) => w.body)).toEqual([
    { amount: '880' },
    { amount: '900' },
    { amount: '880' },
  ]);
  expect(new Set(writes.map((w) => w.key)).size, 'one key throughout').toBe(1);
  expect(readUnknown(SCOPE)).toBeUndefined();
});

it('[AC-F1-08atb-UNIT#14] C5: the edited body answered 10003 (no verify phone: the marker stays, nothing more is sent), or 10003 verification expired and, verified again, still the edited body refused 10403: the first body replayed and settled drops the marker', async () => {
  // 10003 verify_phone_missing on the edited body: it settles nothing; this dialog sends nothing
  // more (phoneMissing), so the first submission's marker stays until 【关闭】.
  const first = await mountedSms();
  await submitSms(first.hook, '880');
  await verified(first.hook, SERVER_ERROR);
  now = AT + 60_000;
  await submitSms(first.hook, '900');
  await verified(first.hook, PHONE_MISSING);
  expect(first.hook.result.current.phoneMissing).toBe(true);
  expect(readUnknown(SCOPE)?.at).toBe(AT_5XX);
  first.hook.unmount();
  act(() => clearUnknown(SCOPE));
  custom.mockClear();

  // 10003 verification expired on the edited body: verified again, the edited body goes again.
  now = AT;
  const second = await mountedSms();
  await submitSms(second.hook, '880');
  await verified(second.hook, SERVER_ERROR);
  now = AT + 60_000;
  await submitSms(second.hook, '900');
  answers.push(VERIFY_EXPIRED, CODE_SENT);
  await act(async () => {
    modal(second.hook).onVerified('token');
  });
  expect(modal(second.hook).open, 'verify again').toBe(true);
  expect(readUnknown(SCOPE)?.at).toBe(AT_5XX);
  await verified(second.hook, fail(FORBIDDEN));
  expect(readUnknown(SCOPE)?.at).toBe(AT_5XX);
  await submitSms(second.hook, '880');
  await verified(second.hook, DONE);
  const writes = writesSent();
  expect(writes.map((w) => w.body)).toEqual([
    { amount: '880' },
    { amount: '900' },
    { amount: '900' },
    { amount: '880' },
  ]);
  expect(new Set(writes.map((w) => w.key)).size).toBe(1);
  expect(readUnknown(SCOPE)).toBeUndefined();
});

it('[AC-F1-08atb-UNIT#15] C6: an enveloped 5xx, 【关闭】, then the edited body refused 20901: the prompt does not come back', async () => {
  const { hook, failed } = await mountedSms();
  await submitSms(hook, '880');
  await verified(hook, SERVER_ERROR);
  act(() => clearUnknown(SCOPE));
  now = AT + 60_000;
  await submitSms(hook, '900');
  await verified(hook, fail(KEY_CONFLICT));
  expect(failed).toHaveBeenCalledTimes(2);
  expect(readUnknown(SCOPE)).toBeUndefined();
});

it('[AC-F1-08atb-UNIT#17] money r4 S1: the first body and the edited body both answered an enveloped 5xx under one key, 【关闭】, then the edited body refused 20901: the prompt does not come back; without 【关闭】 the 20901 keeps the first body’s marker', async () => {
  const first = await mountedSms();
  await submitSms(first.hook, '880');
  await verified(first.hook, SERVER_ERROR);
  expect(readUnknown(SCOPE)?.at).toBe(AT_5XX);
  now = AT + 60_000;
  await submitSms(first.hook, '900');
  await verified(first.hook, SERVER_ERROR);
  expect(readUnknown(SCOPE)?.at, 'the edited body joined the marker').toBe(AT_5XX);
  act(() => clearUnknown(SCOPE));
  expect(readUnknown(SCOPE)).toBeUndefined();
  now = AT + 120_000;
  await submitSms(first.hook, '900');
  await verified(first.hook, fail(KEY_CONFLICT));
  const writes = writesSent();
  expect(writes.map((w) => w.body)).toEqual([
    { amount: '880' },
    { amount: '900' },
    { amount: '900' },
  ]);
  expect(new Set(writes.map((w) => w.key)).size, 'one key throughout').toBe(1);
  expect(first.failed).toHaveBeenCalledTimes(3);
  expect(readUnknown(SCOPE), '20901 settles the edited body: nothing written back').toBeUndefined();
  first.hook.unmount();
  custom.mockClear();

  // Without 【关闭】: the edited body's 20901 releases only its own holding; the first body's
  // marker stays at the moment it entered the unknown state.
  now = AT;
  const second = await mountedSms();
  await submitSms(second.hook, '880');
  await verified(second.hook, SERVER_ERROR);
  now = AT + 60_000;
  await submitSms(second.hook, '900');
  await verified(second.hook, SERVER_ERROR);
  now = AT + 120_000;
  await submitSms(second.hook, '900');
  await verified(second.hook, fail(KEY_CONFLICT));
  expect(new Set(writesSent().map((w) => w.key)).size).toBe(1);
  expect(readUnknown(SCOPE)).toEqual({ page: 'adjustments', unknown: true, at: AT_5XX });
});

it('[AC-F1-08atb-UNIT#16] C7: an answer coming after the dialog was left acts on the handle of its own (key, body): the first body settled drops the marker, the edited body settled keeps it', async () => {
  // The first body's replay answered after unmount.
  const first = await mounted();
  answers.push(SERVER_ERROR, fail(FORBIDDEN));
  await submit(first.hook);
  await submit(first.hook, 'edited');
  let answer: () => void = () => {};
  answers.push(
    () =>
      new Promise<unknown>((resolve) => {
        answer = () => resolve({ data: { id: 'adj_1' } });
      }),
  );
  await submit(first.hook);
  first.hook.unmount();
  expect(readUnknown(SCOPE)?.at).toBe('2026-11-18T04:00:00.000Z');
  await act(async () => {
    answer();
  });
  expect(readUnknown(SCOPE), 'the first submission settled').toBeUndefined();

  // The edited body's success answered after unmount: the first submission is still unknown.
  const second = await mounted();
  answers.push(SERVER_ERROR);
  await submit(second.hook);
  answers.push(
    () =>
      new Promise<unknown>((resolve) => {
        answer = () => resolve({ data: { id: 'adj_1' } });
      }),
  );
  now = AT + 60_000;
  await submit(second.hook, 'edited');
  second.hook.unmount();
  await act(async () => {
    answer();
  });
  expect(readUnknown(SCOPE)?.at).toBe('2026-11-18T04:00:00.000Z');
});

// F1-08ch (BR-ID-34「只开一种的用那一种」): the code send refused 10003 verify_phone_missing outside
// the result-unknown state switches this form to the totp tier; every later verification of it
// opens the totp dialog without sending a code. Below: the hook alone, then 红冲 and 批准调账 as
// rendered dialogs (the rule tests pin 新建 and 核销 for the cancel-and-submit-again case).
const SMS_CODES = '/admin/v1/auth/step-up/sms-codes';
const STEP_UP = '/admin/v1/auth/step-up';
const TOTP_TITLE = '二次验证 · 动态码';
const TOTP_CODE = '135790';
const tokenOf = (token: string) => () => Promise.resolve({ data: { step_up_token: token } });

type Sent = { url: string; payload?: unknown; meta?: Record<string, unknown> };
function requests(): Sent[] {
  return custom.mock.calls.map((call) => (call as unknown as [Sent])[0]);
}
const codeSends = () => requests().filter((request) => request.url === SMS_CODES);
const verifications = () => requests().filter((request) => request.url === STEP_UP);
const writeRequests = () =>
  requests().filter((request) => request.meta?.idempotencyKey !== undefined);

it('[AC-F1-08ch-UNIT#1] 钩子：发码回 verify_phone_missing 改用动态码；取消后再提交、写入回 10003、结果未知后【重试】都直接弹动态码，发码只一次，原键原体', async () => {
  const { hook, failed } = await mountedSms();
  answers.push(PHONE_MISSING);
  await act(async () => {
    hook.result.current.submit({ amount: '880' });
  });
  expect(modal(hook).open).toBe(true);
  expect(modal(hook).tier).toBe('totp');
  expect(modal(hook).onResend, 'no code to send again').toBeUndefined();
  expect(modal(hook).details?.join('')).toContain('没有登记验证手机号');
  expect(modal(hook).details?.join('')).toContain('动态码');
  expect(hook.result.current.phoneMissing, 'no 先登记手机号 notice').toBe(false);
  expect(failed).not.toHaveBeenCalled();
  expect(writeRequests()).toEqual([]);

  // Cancel, then submit again: the totp dialog at once, no code send.
  act(() => modal(hook).onClose());
  expect(modal(hook).open).toBe(false);
  await act(async () => {
    hook.result.current.submit({ amount: '880' });
  });
  expect(modal(hook).open).toBe(true);
  expect(modal(hook).tier).toBe('totp');
  expect(codeSends()).toHaveLength(1);

  // A wrong code (20002) and a verification lost on the network: no write, the dialog stays.
  answers.push(fail({ code: 20002, httpStatus: 400 }), NETWORK);
  let result: unknown;
  await act(async () => {
    result = await modal(hook).onSubmit('000000');
  });
  expect(result).toEqual({ ok: false, code: 20002 });
  await act(async () => {
    result = await modal(hook).onSubmit(TOTP_CODE);
  });
  expect(result).toMatchObject({ ok: false });
  expect(modal(hook).open).toBe(true);
  expect(writeRequests()).toEqual([]);

  answers.push(tokenOf('token-1'));
  await act(async () => {
    result = await modal(hook).onSubmit(TOTP_CODE);
  });
  expect(result).toEqual({ ok: true, stepUpToken: 'token-1' });
  expect(verifications().map((request) => request.payload)).toEqual([
    { tier: 'totp', code: '000000' },
    { tier: 'totp', code: TOTP_CODE },
    { tier: 'totp', code: TOTP_CODE },
  ]);

  // The write answers 10003 (the token not accepted): the totp dialog again, no code send.
  answers.push(VERIFY_EXPIRED);
  await act(async () => {
    modal(hook).onVerified('token-1');
  });
  expect(modal(hook).open).toBe(true);
  expect(modal(hook).tier).toBe('totp');
  expect(codeSends()).toHaveLength(1);

  // The replay gets no answer: unknown; 【重试】 opens the totp dialog without a code send.
  answers.push(NETWORK);
  await act(async () => {
    modal(hook).onVerified('token-2');
  });
  expect(hook.result.current.unknown).toBe(true);
  expect(modal(hook).open).toBe(false);
  await act(async () => {
    hook.result.current.retry();
  });
  expect(modal(hook).open).toBe(true);
  expect(modal(hook).tier).toBe('totp');
  expect(codeSends()).toHaveLength(1);
  answers.push(DONE);
  await act(async () => {
    modal(hook).onVerified('token-3');
  });
  expect(hook.result.current.unknown).toBe(false);

  const sent = writeRequests();
  expect(sent.map((request) => request.meta?.stepUpToken)).toEqual([
    'token-1',
    'token-2',
    'token-3',
  ]);
  expect(sent.map((request) => request.payload)).toEqual([
    { amount: '880' },
    { amount: '880' },
    { amount: '880' },
  ]);
  expect(sent[1]?.payload, 'the same body object').toBe(sent[0]?.payload);
  expect(sent[2]?.payload).toBe(sent[0]?.payload);
  expect(new Set(sent.map((request) => request.meta?.idempotencyKey)).size).toBe(1);
  expect(codeSends()).toHaveLength(1);
});

it('[AC-F1-08ch-UNIT#2] 钩子：一次打开一个实例，另一次打开（新实例）重新先发码，换新幂等键', async () => {
  const first = await mountedSms();
  answers.push(PHONE_MISSING);
  await act(async () => {
    first.hook.result.current.submit({ amount: '880' });
  });
  expect(modal(first.hook).tier).toBe('totp');
  answers.push(DONE);
  await act(async () => {
    modal(first.hook).onVerified('token-1');
  });
  first.hook.unmount();

  const second = await mountedSms();
  answers.push(PHONE_MISSING);
  await act(async () => {
    second.hook.result.current.submit({ amount: '880' });
  });
  expect(codeSends(), 'the new opening sends a code first').toHaveLength(2);
  expect(modal(second.hook).tier).toBe('totp');
  answers.push(DONE);
  await act(async () => {
    modal(second.hook).onVerified('token-2');
  });
  const keys = writeRequests().map((request) => request.meta?.idempotencyKey);
  expect(keys).toHaveLength(2);
  expect(keys[1]).not.toBe(keys[0]);
});

it('[AC-F1-08ch-UNIT#3] 钩子：结果未知时【重试】发码回 verify_phone_missing 照旧——仍结果未知、不改用动态码、不弹验证；再【重试】仍先发短信码', async () => {
  const { hook, failed } = await mountedSms();
  await submitSms(hook, '880');
  await verified(hook, NETWORK);
  expect(hook.result.current.unknown).toBe(true);

  answers.push(PHONE_MISSING);
  await act(async () => {
    hook.result.current.retry();
  });
  expect(failed).toHaveBeenCalledTimes(1);
  expect(failed.mock.calls[0]?.[1], 'still unknown').toBe(true);
  expect(hook.result.current.unknown).toBe(true);
  expect(modal(hook).open).toBe(false);
  expect(modal(hook).tier, 'no switch to the totp tier').toBe('sms');
  expect(hook.result.current.phoneMissing).toBe(false);

  answers.push(CODE_SENT);
  await act(async () => {
    hook.result.current.retry();
  });
  expect(codeSends()).toHaveLength(3);
  expect(modal(hook).open).toBe(true);
  expect(modal(hook).tier).toBe('sms');
  answers.push(tokenOf('token-2'));
  await act(async () => {
    await modal(hook).onSubmit('246802');
  });
  expect(verifications().map((request) => request.payload)).toEqual([
    { tier: 'sms', code: '246802' },
  ]);
});

it('[AC-F1-08ch-UNIT#4] 钩子：已登记验证手机号的账号照旧先发短信、验 tier sms；写入回 10003 重新发短信码', async () => {
  const { hook } = await mountedSms();
  await submitSms(hook, '880');
  expect(modal(hook).tier).toBe('sms');
  expect(modal(hook).maskedPhone).toBe(adjustmentsTexts.write.verifyPhone);
  expect(modal(hook).onResend).toBeTypeOf('function');
  expect(modal(hook).details).toBeUndefined();
  answers.push(tokenOf('token-1'));
  await act(async () => {
    await modal(hook).onSubmit('112233');
  });
  expect(verifications().map((request) => request.payload)).toEqual([
    { tier: 'sms', code: '112233' },
  ]);
  answers.push(VERIFY_EXPIRED, CODE_SENT);
  await act(async () => {
    modal(hook).onVerified('token-1');
  });
  expect(codeSends(), 'a new code for the new verification').toHaveLength(2);
  expect(modal(hook).open).toBe(true);
  expect(modal(hook).tier).toBe('sms');
});

// ---- 红冲 and 批准调账 as rendered dialogs --------------------------------------------------

function stubMatchMedia(): void {
  // antd Descriptions reads breakpoints through matchMedia, which jsdom does not provide.
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  }));
}
afterEach(() => {
  vi.unstubAllGlobals();
  read.mockReset();
  read.mockImplementation(() => ({ status: 'idle' }));
});

function formOf(status: string, direction: string, reason: string): Adjustment {
  return {
    adjust_id: 'adj_example_1',
    user_id: 'u_example_1',
    direction,
    amount_fen: 2000,
    reason_code: reason,
    contra_subject: 'COMMISSION_REVENUE',
    contra_platform: null,
    refs: [],
    status,
    reversed_by_adjust_id: null,
    reverses_adjust_id: null,
    created_by: null,
    created_at: '2026-11-18T00:00:00+08:00',
  } as unknown as Adjustment;
}
function readReady(item: Adjustment): void {
  read.mockImplementation(() => ({
    status: 'ready',
    data: {
      adjustment: item,
      balance_preview: { available_before_fen: 5000, available_after_fen: 3000, amount_fen: 2000 },
    },
  }));
}
/**
 * Open dialogs titled 动态码. antd gives every modal title the same id under test, so the dialog's
 * accessible name cannot tell two stacked modals apart: read the title inside the dialog.
 */
function totpDialogs(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).filter((node) => {
    for (let at: Element | null = node; at !== null; at = at.parentElement)
      if (at instanceof HTMLElement && at.style.display === 'none') return false;
    return node.querySelector('.ant-modal-title')?.textContent === TOTP_TITLE;
  });
}
async function press(node: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(node);
  });
}
function control(root: HTMLElement, name: string): HTMLElement {
  return within(root).getByRole('button', { name, hidden: true });
}

/** Press 【submit】: the code send is refused, then cancel and press again: the totp dialog at once. */
async function cancelAndSubmitAgain(root: HTMLElement, submitLabel: string): Promise<void> {
  answers.push(PHONE_MISSING);
  await press(control(root, submitLabel));
  await waitFor(() => expect(totpDialogs()).toHaveLength(1));
  expect(screen.queryByText(stepUpTexts.verifyPhoneMissing)).toBeNull();
  expect(totpDialogs()[0]?.textContent).toContain('没有登记验证手机号');
  expect(codeSends()).toHaveLength(1);
  expect(verifications()).toEqual([]);
  expect(writeRequests()).toEqual([]);

  await press(control(totpDialogs()[0]!, stepUpTexts.cancel));
  await waitFor(() => expect(totpDialogs()).toEqual([]));
  expect(writeRequests()).toEqual([]);

  await press(control(root, submitLabel));
  await waitFor(() => expect(totpDialogs()).toHaveLength(1));
  expect(codeSends(), 'no second code send').toHaveLength(1);
  expect(verifications()).toEqual([]);
  expect(writeRequests()).toEqual([]);
  expect(screen.queryByText(stepUpTexts.verifyPhoneMissing)).toBeNull();
}

/** Types the totp code and verifies: the write goes out once, answered by `reply`. */
async function verifyTotp(reply: () => Promise<unknown>): Promise<void> {
  const dialog = totpDialogs()[0]!;
  answers.push(tokenOf('token-1'), reply);
  fireEvent.change(within(dialog).getByLabelText(stepUpTexts.totp.label, { exact: true }), {
    target: { value: TOTP_CODE },
  });
  await press(control(dialog, stepUpTexts.submit));
  await waitFor(() => expect(writeRequests()).toHaveLength(1));
  expect(verifications().map((request) => request.payload)).toEqual([
    { tier: 'totp', code: TOTP_CODE },
  ]);
}

it(
  '[AC-F1-08ch-UNIT#5] 红冲：发码回 verify_phone_missing 弹动态码，取消后再提交直接弹动态码、发码仍只一次；验过只写一次',
  { timeout: 30_000 },
  async () => {
    stubMatchMedia();
    const item = formOf('APPROVED', 'increase', 'RECON_FIX');
    readReady(item);
    const onReversed = vi.fn();
    render(
      <ReverseDialog
        item={item}
        planned={false}
        clock={clock}
        onClose={() => {}}
        onReversed={onReversed}
        onStale={() => {}}
        onCheck={() => {}}
      />,
    );
    await act(async () => {});
    const root = screen.getByRole('dialog', { name: adjustmentsTexts.write.reverse.title });
    fireEvent.change(within(root).getByLabelText(adjustmentsTexts.write.reverse.noteLabel), {
      target: { value: '假数据：红冲原因' },
    });
    await cancelAndSubmitAgain(root, adjustmentsTexts.write.submit);
    await verifyTotp(() => Promise.resolve({ data: { adjust_id: 'adj_example_2' } }));
    await waitFor(() => expect(onReversed).toHaveBeenCalledTimes(1));
    const [write] = writeRequests();
    expect(write?.url).toBe('/admin/v1/adjustments');
    expect(write?.payload).toEqual({
      reverses_adjust_id: 'adj_example_1',
      note: '假数据：红冲原因',
    });
    expect(write?.meta?.stepUpToken).toBe('token-1');
    expect(write?.meta?.idempotencyKey).toEqual(expect.stringMatching(/\S/));
    expect(codeSends()).toHaveLength(1);
  },
);

it(
  '[AC-F1-08ch-UNIT#6] 批准调账：发码回 verify_phone_missing 弹动态码，取消后再按【批准并短信验证】直接弹动态码、发码仍只一次；验过只批准一次、请求体 {}',
  { timeout: 30_000 },
  async () => {
    stubMatchMedia();
    const item = formOf('PENDING', 'decrease', 'ACCOUNT_CLOSED');
    readReady(item);
    const onApproved = vi.fn();
    render(
      <ApproveDialog
        item={item}
        approvePlanned={false}
        rejectPlanned={false}
        clock={clock}
        onClose={() => {}}
        onApproved={onApproved}
        onRejected={() => {}}
        onStale={() => {}}
        onCheck={() => {}}
      />,
    );
    await act(async () => {});
    const root = screen.getByRole('dialog', { name: adjustmentsTexts.approve.title });
    await cancelAndSubmitAgain(root, adjustmentsTexts.approve.approve);
    await verifyTotp(() => Promise.resolve({ data: { adjust_id: 'adj_example_1' } }));
    await waitFor(() => expect(onApproved).toHaveBeenCalledTimes(1));
    const [write] = writeRequests();
    expect(write?.url).toBe('/admin/v1/adjustments/adj_example_1/approve');
    expect(write?.payload).toEqual({});
    expect(write?.meta?.stepUpToken).toBe('token-1');
    expect(write?.meta?.idempotencyKey).toEqual(expect.stringMatching(/\S/));
    expect(codeSends()).toHaveLength(1);
  },
);

it(
  '[AC-ADMUI-FIX-adjustments#2] 红冲：原因甲收到 5xx 后直接关；改成乙再提交、发码失败（乙没发出）时【取消】先问；乙真的发出并收到 5xx 才直接关',
  { timeout: 30_000 },
  async () => {
    stubMatchMedia();
    const item = formOf('APPROVED', 'increase', 'RECON_FIX');
    readReady(item);
    const onClose = vi.fn();
    render(
      <ReverseDialog
        item={item}
        planned={false}
        clock={clock}
        onClose={onClose}
        onReversed={() => {}}
        onStale={() => {}}
        onCheck={() => {}}
      />,
    );
    await act(async () => {});
    const w = adjustmentsTexts.write;
    const root = screen.getByRole('dialog', { name: w.reverse.title });
    const type = (value: string) =>
      fireEvent.change(within(root).getByLabelText(w.reverse.noteLabel), { target: { value } });
    const send = async (sent: number) => {
      answers.push(CODE_SENT);
      await press(control(root, w.submit));
      const code = await screen.findByLabelText(stepUpTexts.sms.label, { exact: true });
      const dialog = code.closest<HTMLElement>('[role="dialog"]')!;
      answers.push(tokenOf(`token-${sent}`), SERVER_ERROR);
      fireEvent.change(code, { target: { value: '246802' } });
      await press(control(dialog, stepUpTexts.submit));
      await waitFor(() => expect(writeRequests()).toHaveLength(sent));
    };
    const cancel = () => press(control(root, w.cancel));

    type('甲');
    await send(1);
    await cancel();
    expect(onClose, '甲 was sent').toHaveBeenCalledTimes(1);

    type('乙');
    answers.push(NETWORK);
    await press(control(root, w.submit));
    expect(codeSends()).toHaveLength(2);
    expect(writeRequests(), '乙 was not sent').toHaveLength(1);
    await cancel();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(componentsTexts.discard.title)).not.toBeNull();

    await send(2);
    await cancel();
    expect(onClose, '乙 was sent').toHaveBeenCalledTimes(2);
  },
);

it(
  '[AC-ADMUI-FIX-adjustments#3] 批准调账单：驳回收到 5xx 后重新读取失败时，按钮上方写明读取失败并给唯一的【重新读取】；读回仍待批准才放开',
  { timeout: 30_000 },
  async () => {
    stubMatchMedia();
    const item = formOf('PENDING', 'decrease', 'ACCOUNT_CLOSED');
    readReady(item);
    render(
      <ApproveDialog
        item={item}
        approvePlanned={false}
        rejectPlanned={false}
        clock={clock}
        onClose={() => {}}
        onApproved={() => {}}
        onRejected={() => {}}
        onStale={() => {}}
        onCheck={() => {}}
      />,
    );
    await act(async () => {});
    const a = adjustmentsTexts.approve;
    const root = screen.getByRole('dialog', { name: a.title });
    fireEvent.change(within(root).getByLabelText(a.reasonLabel), { target: { value: '不符' } });
    read.mockImplementation(() => ({ status: 'failed', cause: undefined }));
    answers.push(SERVER_ERROR);
    await press(control(root, a.reject));
    expect(within(root).getByText(adjustmentsTexts.write.unsettled)).toBeTruthy();
    expect(within(root).queryByText(a.rechecking)).toBeNull();
    const notice = within(root).getByText(a.recheckFailed).closest<HTMLElement>('[role="alert"]')!;
    const reread = within(root).getAllByRole('button', { name: a.reread });
    expect(reread).toHaveLength(1);
    expect(notice.contains(reread[0]!)).toBe(true);
    expect(control(root, a.reject).hasAttribute('disabled')).toBe(true);

    readReady(item);
    await press(reread[0]!);
    expect(within(root).queryByText(a.recheckFailed)).toBeNull();
    expect(control(root, a.reject).hasAttribute('disabled')).toBe(false);
    expect(writeRequests()).toHaveLength(1);
  },
);

it(
  '[AC-ADMUI-FIX-adjustments#4] 批准调账单：填了驳回原因再按批准、发码失败（什么都没发出）：不写「可能已经生效」，点右上角关闭先问',
  { timeout: 30_000 },
  async () => {
    stubMatchMedia();
    const item = formOf('PENDING', 'decrease', 'ACCOUNT_CLOSED');
    readReady(item);
    const onClose = vi.fn();
    render(
      <ApproveDialog
        item={item}
        approvePlanned={false}
        rejectPlanned={false}
        clock={clock}
        onClose={onClose}
        onApproved={() => {}}
        onRejected={() => {}}
        onStale={() => {}}
        onCheck={() => {}}
      />,
    );
    await act(async () => {});
    const a = adjustmentsTexts.approve;
    const root = screen.getByRole('dialog', { name: a.title });
    fireEvent.change(within(root).getByLabelText(a.reasonLabel), { target: { value: '不符' } });
    answers.push(NETWORK);
    await press(control(root, a.approve));
    expect(codeSends()).toHaveLength(1);
    expect(writeRequests()).toHaveLength(0);
    expect(within(root).queryByText(adjustmentsTexts.write.unsettled)).toBeNull();
    await press(root.querySelector<HTMLElement>('.ant-modal-close')!);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByText(componentsTexts.discard.title)).not.toBeNull();
  },
);

const urls = () => custom.mock.calls.map((call) => (call as unknown as [{ url: string }])[0].url);

/** The hook under a waiver that `lose` ends; its modal is only read, not rendered. */
async function waivedHook(confirmed: boolean) {
  let waived = true;
  const hook = renderHook(
    () =>
      useAdjustmentWrite<{ reason: string }, { id: string }>({
        operation: 'create',
        confirmed,
        confirmDetails: ['what'],
        onDone: () => {},
        onFailed: () => {},
        clock,
      }),
    {
      wrapper: ({ children }) => (
        <StepUpWaiverContext value={waived}>{children}</StepUpWaiverContext>
      ),
    },
  );
  await act(async () => {});
  const dialog = () => hook.result.current.stepUp.props as StepUpModalProps;
  const lose = () =>
    act(async () => {
      waived = false;
      hook.rerender();
    });
  return { hook, dialog, lose };
}

it('免二次验证、对话框已写明操作：不发短信码、不再问，连点只写一次；服务端仍要验证时才发码', async () => {
  const { hook } = await waivedHook(true);
  answers.push(DONE);
  await act(async () => {
    hook.result.current.submit({ reason: 'r' });
    hook.result.current.submit({ reason: 'r' });
  });
  expect(urls()).toEqual(['/admin/v1/adjustments']);
  expect(custom.mock.calls.at(-1)).toMatchObject([
    { meta: { idempotencyKey: expect.any(String) } },
  ]);
  expect(hook.result.current.busy).toBe(false);

  answers.push(fail({ code: 10003, httpStatus: 403, data: { tier: 'strict' } }), DONE);
  await submit(hook);
  expect(urls()).toEqual(['/admin/v1/adjustments', '/admin/v1/adjustments', SMS_CODES]);
});

it('免二次验证、表单自己没有确认：先确认，不发短信码；取消不写，确认连点只写一次', async () => {
  const { hook, dialog } = await waivedHook(false);
  await submit(hook);
  expect(dialog()).toMatchObject({ open: true, operation: 'create', details: ['what'] });
  await act(async () => dialog().onClose());
  expect(hook.result.current.busy).toBe(false);
  await submit(hook);
  expect(custom).not.toHaveBeenCalled();
  answers.push(DONE);
  const { onVerified } = dialog();
  await act(async () => {
    onVerified('');
    onVerified('');
  });
  expect(custom.mock.calls).toMatchObject([
    [{ url: '/admin/v1/adjustments', meta: { idempotencyKey: expect.any(String) } }],
  ]);
  expect((custom.mock.calls as unknown as [{ meta: object }][])[0]![0].meta).not.toHaveProperty(
    'stepUpToken',
  );
});

it('确认框打开期间不再免二次验证：先发短信码再验证，不直接写', async () => {
  const { hook, dialog, lose } = await waivedHook(false);
  await submit(hook);
  answers.push(DONE);
  await lose();
  expect(urls()).toEqual([SMS_CODES]);
  expect(dialog()).toMatchObject({ open: true, tier: 'sms' });
  expect(dialog().details).toBeUndefined();
});

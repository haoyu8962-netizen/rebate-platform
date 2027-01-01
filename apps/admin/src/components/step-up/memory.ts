// What the step-up dialogs of one signed-in account remember after they are gone: when a code may
// be asked for and checked again. The server limits the account, not the form the dialog stood in.
// The dialogs keep no copy: they read this record, and every request for a code goes through `send`.
import { createContext, useContext } from 'react';
import type { StepUpMemory, StepUpResult, StepUpWait } from './types.ts';

/** Seconds before an SMS code may be requested again (design-hifi sample-data「验证码重发 60 秒」). */
export const RESEND_INTERVAL_SECONDS = 60;

/** Wait after 42901 when the response carries no usable Retry-After (08 §13.11). */
const RETRY_AFTER_DEFAULT_SECONDS = 5;

const ERROR_TOO_FREQUENT = 42901;

/** Milliseconds a 42901 asks to wait (Retry-After, 5 seconds when unusable); undefined otherwise. */
export function throttled(result: StepUpResult): number | undefined {
  if (result.ok || result.code !== ERROR_TOO_FREQUENT) return undefined;
  const seconds = result.retryAfterSeconds;
  return seconds !== undefined && Number.isFinite(seconds) && seconds > 0
    ? Math.ceil(seconds) * 1000
    : RETRY_AFTER_DEFAULT_SECONDS * 1000;
}

const NOTHING: StepUpWait = { resendAt: 0, throttleAt: 0, sends: 0, unlockAt: 0, at: 0 };

export function createStepUpMemory(initial: Partial<StepUpWait> = {}): StepUpMemory {
  let wait: StepUpWait = { ...NOTHING, ...initial };
  let sending: Promise<StepUpResult> | undefined;
  const listeners = new Set<() => void>();

  const update: StepUpMemory['update'] = (next) => {
    wait = { ...wait, ...next(wait) };
    for (const listener of listeners) listener();
  };

  const ask = async (
    request: () => Promise<StepUpResult>,
    clock: () => number,
  ): Promise<StepUpResult> => {
    let result: StepUpResult;
    try {
      result = await request();
    } catch {
      result = { ok: false, code: 0 };
    }
    const at = clock();
    const pause = throttled(result);
    if (result.ok)
      update(({ sends }) => ({
        at,
        sends: sends + 1,
        resendAt: at + RESEND_INTERVAL_SECONDS * 1000,
      }));
    else if (pause !== undefined)
      update(({ throttleAt }) => ({ at, throttleAt: Math.max(throttleAt, at + pause) }));
    return result;
  };

  return {
    get: () => wait,
    update,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send(request, clock) {
      if (sending !== undefined) return sending;
      if (Math.max(wait.resendAt, wait.throttleAt) > clock()) return undefined;
      // The answer is on record before `sending` is cleared: no moment in between to ask again.
      sending = ask(request, clock).finally(() => {
        sending = undefined;
      });
      return sending;
    },
  };
}

/** Given by StepUpPhoneContext; without it a dialog remembers for itself, while it is mounted. */
export const StepUpMemoryContext = createContext<StepUpMemory | undefined>(undefined);

export function useStepUpMemory(): StepUpMemory | undefined {
  return useContext(StepUpMemoryContext);
}

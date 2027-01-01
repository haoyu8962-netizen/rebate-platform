// What the step-up dialogs of one signed-in account remember after they are gone: when a code may
// be asked for and checked again. The server limits the account, not the form the dialog stood in.
import { createContext, useContext } from 'react';
import type { StepUpMemory, StepUpResult, StepUpWait } from './types.ts';

export function createStepUpMemory(): StepUpMemory {
  let wait: StepUpWait = { resendAt: 0, throttleAt: 0, sent: false, unlockAt: 0 };
  let sending: Promise<StepUpResult> | undefined;
  const listeners = new Set<() => void>();
  return {
    get: () => wait,
    update(next) {
      wait = next(wait);
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sendOnce(send) {
      sending ??= send().finally(() => {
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

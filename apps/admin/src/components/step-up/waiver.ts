// Whether the server runs this account's step-up operations without a code (/me/permissions
// `step_up_waived`). App provides it; without a provider nothing is waived and every dialog asks.
import { createContext, useContext } from 'react';

export const StepUpWaiverContext = createContext(false);

/** Read it when an operation starts; the server still decides (10003 opens the dialog). */
export function useStepUpWaived(): boolean {
  return useContext(StepUpWaiverContext);
}

/**
 * The signed-in account's own verification phone, masked (/me/permissions `verify_phone_masked`);
 * null when none is registered or it is not known: the SMS method is then not offered.
 */
export const StepUpPhoneContext = createContext<string | null>(null);

export function useStepUpPhone(): string | null {
  return useContext(StepUpPhoneContext);
}

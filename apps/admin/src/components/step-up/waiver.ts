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

/** The signed-in account has no authenticator bound (/me/permissions `totp_unbound`). */
export const StepUpTotpUnboundContext = createContext(false);

/**
 * SMS is the account's only method (BR-ID-34: only what is turned on): the dialog starts with it
 * and offers no dynamic code, where every try would count as a wrong one.
 */
export function useStepUpSmsOnly(): boolean {
  const phone = useStepUpPhone();
  return useContext(StepUpTotpUnboundContext) && phone !== null;
}

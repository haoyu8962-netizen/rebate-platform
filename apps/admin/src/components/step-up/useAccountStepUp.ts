// StepUpModal in the signed-in account's own methods (BR-ID-34: only what is turned on). Without an
// authenticator, and with a verified phone, that is the SMS code alone: sent as the dialog opens,
// sent again on demand, verified as `sms`, no way to a dynamic code. With both, the dynamic code
// first and SMS on demand, chosen anew at every opening. Every other account gets the dynamic code
// and nothing about SMS. The page still verifies and writes; it is told the tier to verify with.
import { useDataProvider } from '@refinedev/core';
import { AdminApiError } from '../../providers/data/index.ts';
import { useStepUpMemory } from './memory.ts';
import type { StepUpModalProps, StepUpResult, StepUpTier } from './types.ts';
import { useStepUpPhone, useStepUpSmsOnly } from './waiver.ts';

const SMS_CODES_URL = '/admin/v1/auth/step-up/sms-codes';

/** POST /admin/v1/auth/step-up with this very tier. */
export type SubmitStepUp = (code: string, tier: StepUpTier) => Promise<StepUpResult>;

/** What these props decide; the page gives the rest. */
export type AccountStepUpProps = Pick<
  StepUpModalProps,
  'tier' | 'onSubmit' | 'smsOption' | 'memory'
>;

export function useAccountStepUp(submit: SubmitStepUp): AccountStepUpProps {
  const getProvider = useDataProvider();
  const phone = useStepUpPhone();
  const smsOnly = useStepUpSmsOnly();
  const memory = useStepUpMemory();

  const sendCode = async (): Promise<StepUpResult> => {
    const custom = getProvider().custom;
    if (custom === undefined) return { ok: false, code: 0 };
    try {
      await custom({ url: SMS_CODES_URL, method: 'post' });
      return { ok: true };
    } catch (cause) {
      if (!(cause instanceof AdminApiError)) return { ok: false, code: 0 };
      return cause.retryAfterSeconds === undefined
        ? { ok: false, code: cause.code }
        : { ok: false, code: cause.code, retryAfterSeconds: cause.retryAfterSeconds };
    }
  };
  return {
    tier: 'totp',
    onSubmit: (code) => submit(code, 'totp'),
    ...(memory === undefined ? {} : { memory }),
    ...(phone === null
      ? {}
      : {
          smsOption: {
            maskedPhone: phone,
            onSend: sendCode,
            onSubmit: (code: string) => submit(code, 'sms'),
            only: smsOnly,
          },
        }),
  };
}

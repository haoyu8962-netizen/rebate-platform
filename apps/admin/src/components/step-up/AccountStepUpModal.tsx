// StepUpModal with the account's own method already worked out (useAccountStepUp).
import type { ReactElement } from 'react';
import { StepUpModal } from './StepUpModal.tsx';
import type { StepUpModalProps } from './types.ts';
import { useAccountStepUp, type SubmitStepUp } from './useAccountStepUp.ts';

export interface AccountStepUpModalProps extends Omit<
  StepUpModalProps,
  | 'tier'
  | 'onSubmit'
  | 'smsOption'
  | 'memory'
  | 'maskedPhone'
  | 'onResend'
  | 'sendOnOpen'
  | 'smsSentAt'
  | 'alternative'
> {
  readonly onSubmit: SubmitStepUp;
}

export function AccountStepUpModal({ onSubmit, ...modal }: AccountStepUpModalProps): ReactElement {
  return <StepUpModal {...modal} {...useAccountStepUp(onSubmit)} />;
}

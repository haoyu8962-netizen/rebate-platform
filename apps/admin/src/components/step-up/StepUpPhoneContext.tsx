// The signed-in account's verification phone, and what its step-up dialogs remember. App mounts it
// with the signed-in shell, so signing out (the only way to another account) forgets both.
import { useState, type ReactElement, type ReactNode } from 'react';
import { createStepUpMemory, StepUpMemoryContext } from './memory.ts';
import { PhoneContext } from './waiver.ts';

export interface StepUpPhoneContextProps {
  /** Masked (/me/permissions `verify_phone_masked`); null when none is registered or known. */
  readonly value: string | null;
  readonly children: ReactNode;
}

export function StepUpPhoneContext({ value, children }: StepUpPhoneContextProps): ReactElement {
  const [memory] = useState(createStepUpMemory);
  return (
    <StepUpMemoryContext value={memory}>
      <PhoneContext value={value}>{children}</PhoneContext>
    </StepUpMemoryContext>
  );
}

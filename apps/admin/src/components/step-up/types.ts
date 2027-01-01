import type { ReactNode } from 'react';

export type StepUpTier = 'totp' | 'sms';

export type StepUpResult =
  { ok: true; stepUpToken?: string } | { ok: false; code: number; retryAfterSeconds?: number };

/** The account's other method (BR-ID-34: with both turned on, either one, chosen each time). */
export interface StepUpAlternative {
  readonly label: string;
  /** The caller then shows the other tier; a refusal stays in this dialog. */
  onSelect(): Promise<StepUpResult>;
}

/**
 * SMS as the second method of an account that verifies with the dynamic code: the dialog keeps the
 * choice itself, so every opening starts with the dynamic code again.
 */
export interface StepUpSmsOption {
  readonly maskedPhone: string;
  /** Sends a code: as the operator switches to SMS, and on 「重新发送」. */
  onSend(): Promise<StepUpResult>;
  onSubmit(code: string): Promise<StepUpResult>;
  /** The account's one method: SMS from the start, a code sent on opening, no dynamic code. */
  readonly only?: boolean;
}

/** Times are ms on the dialog's clock; 0 when nothing has to be waited for. */
export interface StepUpWait {
  /** 60 seconds after a code went out. */
  readonly resendAt: number;
  /** The Retry-After of a 42901: no code can be asked for before. */
  readonly throttleAt: number;
  /** Codes that have gone out. */
  readonly sends: number;
  /** The Retry-After of a refused check: both methods are checked by the same request. */
  readonly unlockAt: number;
  /** When this was last changed: a countdown is never counted from an earlier moment. */
  readonly at: number;
}

export interface StepUpMemory {
  get(): StepUpWait;
  /** Changes what `next` returns; the rest stays. */
  update(next: (wait: StepUpWait) => Partial<StepUpWait>): void;
  subscribe(listener: () => void): () => void;
  /**
   * The one way to ask for a code. An earlier request without an answer yet is waited for instead;
   * within the wait after a code or a 42901 nothing is asked and the result is undefined.
   */
  send(
    request: () => Promise<StepUpResult>,
    clock: () => number,
  ): Promise<StepUpResult> | undefined;
}

export interface StepUpModalProps {
  open: boolean;
  tier: StepUpTier;
  /** Operation name shown after「本次操作：」. */
  operation: string;
  /** Secondary description lines from the caller (object, audit note…). */
  details?: readonly string[];
  /** Set off from the details in the waived account's plain confirmation (cannot be undone …). */
  warning?: string;
  /** Masked verification phone; required for the SMS tier. */
  maskedPhone?: string;
  onSubmit(code: string): Promise<StepUpResult>;
  /** SMS tier: send a new code. Opening the dialog counts as the first send, unless `sendOnOpen`. */
  onResend?(): Promise<StepUpResult>;
  /** SMS tier: nothing was sent yet; the dialog asks `onResend` for the first code as it opens. */
  sendOnOpen?: boolean;
  /**
   * SMS tier: when the code still on its way was sent (ms on `clock`), for a dialog that comes back
   * to it: the resend countdown goes on from there. Left out, it was sent as the dialog opened.
   */
  smsSentAt?: number | undefined;
  /** Offers the other method under the code; without it the dialog has the one tier. */
  alternative?: StepUpAlternative;
  /** Dynamic-code tier: SMS offered as well, switched inside this dialog. Not with `alternative`. */
  smsOption?: StepUpSmsOption;
  /** Kept for the account beyond this dialog and the form around it (useAccountStepUp). */
  memory?: StepUpMemory;
  onClose(): void;
  /** An empty token: the server waives step-up for this account, no code was asked. */
  onVerified(token: string): void;
  /**
   * The operator has just confirmed this very operation in the caller's own dialog or form: with
   * step-up waived, go on without asking again. Left out, a waived account gets a plain
   * confirmation here. Never set it for a second opening after the server refused (10003).
   */
  confirmed?: boolean;
  /** Made `inert` and `aria-hidden` while open; defaults to `#root`. */
  applicationRoot?: HTMLElement;
  /**
   * Monotonic clock in milliseconds for the countdowns and the submit lock; defaults to
   * `performance.now()` so a wall-clock adjustment cannot unlock early. Injectable for tests.
   */
  clock?: () => number;
}

export interface StepUpGateProps {
  /** Step-up tier of the permission key; `null` when the action needs no step-up. */
  tier: StepUpTier | null;
  verifyPhoneRegistered: boolean;
  children: ReactNode;
  onAction(): void | Promise<void>;
  onRequestVerification(tier: StepUpTier): void;
  /** Server refusal of the last attempt (10003 + reason=verify_phone_missing blocks SMS actions). */
  failure?: { code: number; reason?: string };
  className?: string;
}

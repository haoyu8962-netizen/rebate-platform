// The step-up shared by this page's writes (switch, save, test send, enable; discarding needs none)
// and by closing an appeal. Every write asks again: a token goes to one write and is never kept.
// The method (BR-ID-34): the dynamic code first; an account with a verified phone may use an SMS
// code instead, sent when it is chosen; one without an authenticator has the SMS code only.
import type { Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import { useCallback, useRef, useState, type ReactElement } from 'react';
import {
  useStepUpSmsOnly,
  type StepUpResult,
  type StepUpTier,
} from '../../components/step-up/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { messagesTexts as t } from '../../texts/messages.ts';
import { VerifiedStepUp } from '../users/relations/VerifiedStepUp.tsx';
import { STEP_UP_URL } from './model.ts';

const SMS_CODES_URL = `${STEP_UP_URL}/sms-codes`;
const TOO_FREQUENT = 42901;

export interface StepUpRequest {
  /** What follows 「本次操作：」. */
  readonly operation: string;
  /** What the write changes, one line each. */
  readonly details?: readonly string[];
  /** The last write was refused because its token had expired. */
  readonly again?: boolean;
  /** A dialog or form of this page has just confirmed it (StepUpModalProps.confirmed). */
  readonly confirmed?: boolean;
  /** Runs the one write with the new token. */
  readonly run: (stepUpToken: string) => void;
  /** The dialog was closed without verifying. */
  readonly onCancel?: () => void;
}

export interface StepUp {
  ask(request: StepUpRequest): void;
  readonly open: boolean;
  readonly modal: ReactElement | null;
}

function refusalOf(cause: unknown): Extract<StepUpResult, { ok: false }> {
  if (!(cause instanceof AdminApiError)) return { ok: false, code: 0 };
  return cause.retryAfterSeconds === undefined
    ? { ok: false, code: cause.code }
    : { ok: false, code: cause.code, retryAfterSeconds: cause.retryAfterSeconds };
}

export function useStepUp(): StepUp {
  const getProvider = useDataProvider();
  const smsOnly = useStepUpSmsOnly();
  const requestRef = useRef<StepUpRequest | undefined>(undefined);
  const [current, setCurrent] = useState<StepUpRequest>();
  const [tier, setTier] = useState<StepUpTier>('totp');
  /** An SMS code was sent for this request: it can still be typed when a resend is refused. */
  const smsSent = useRef(false);

  const ask = useCallback(
    (request: StepUpRequest) => {
      requestRef.current = request;
      smsSent.current = false;
      setTier(smsOnly ? 'sms' : 'totp');
      setCurrent(request);
    },
    [smsOnly],
  );

  const verify = async (code: string): Promise<StepUpResult> => {
    const custom = getProvider().custom;
    if (custom === undefined) return { ok: false, code: 0 };
    const payload: Schema<'AdminStepUpRequest'> = { tier, code };
    try {
      const response = await custom<Schema<'AdminStepUpResponse'>['data']>({
        url: STEP_UP_URL,
        method: 'post',
        payload,
      });
      return { ok: true, stepUpToken: response.data.step_up_token };
    } catch (cause) {
      return refusalOf(cause);
    }
  };

  const sendSms = async (): Promise<StepUpResult> => {
    const custom = getProvider().custom;
    if (custom === undefined) return { ok: false, code: 0 };
    const asked = requestRef.current;
    try {
      await custom({ url: SMS_CODES_URL, method: 'post' });
      if (requestRef.current === asked) smsSent.current = true;
      return { ok: true };
    } catch (cause) {
      return refusalOf(cause);
    }
  };

  const chooseSms = async (): Promise<StepUpResult> => {
    const asked = requestRef.current;
    const sent = await sendSms();
    // Closed meanwhile, or another write is asking: this code is not for what is on screen.
    if (requestRef.current !== asked) return sent;
    if (sent.ok || (sent.code === TOO_FREQUENT && smsSent.current)) {
      setTier('sms');
      return { ok: true };
    }
    return sent;
  };

  const chooseTotp = (): Promise<StepUpResult> => {
    setTier('totp');
    return Promise.resolve({ ok: true });
  };

  const onVerified = (stepUpToken: string) => {
    const request = requestRef.current;
    requestRef.current = undefined;
    setCurrent(undefined);
    request?.run(stepUpToken);
  };

  const onClose = () => {
    const request = requestRef.current;
    requestRef.current = undefined;
    setCurrent(undefined);
    request?.onCancel?.();
  };

  // Mounted only while asking, so it always opens above the drawer and the dialogs.
  const modal =
    current === undefined ? null : (
      <VerifiedStepUp
        write={{
          phase: 'verify',
          again: current.again === true,
          tier,
          cancel: onClose,
          verify,
          sendSms,
          chooseSms,
          chooseTotp,
          onVerified,
        }}
        confirmed={current.confirmed === true}
        operation={current.operation}
        details={[...(current.again === true ? [t.stepUpAgain] : []), ...(current.details ?? [])]}
      />
    );
  return { ask, open: current !== undefined, modal };
}

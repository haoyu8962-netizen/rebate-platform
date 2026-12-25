// The totp step-up shared by this page's writes (switch, save, test send, enable; discarding needs
// none). Every write asks again: a token goes to one write and is never kept.
import type { Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import { useCallback, useRef, useState, type ReactElement } from 'react';
import { StepUpModal, type StepUpResult } from '../../components/step-up/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { messagesTexts as t } from '../../texts/messages.ts';
import { STEP_UP_URL } from './model.ts';

export interface StepUpRequest {
  /** What follows 「本次操作：」. */
  readonly operation: string;
  /** What the write changes, one line each. */
  readonly details?: readonly string[];
  /** The last write was refused because its token had expired. */
  readonly again?: boolean;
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

export function useStepUp(): StepUp {
  const getProvider = useDataProvider();
  const requestRef = useRef<StepUpRequest | undefined>(undefined);
  const [current, setCurrent] = useState<StepUpRequest>();

  const ask = useCallback((request: StepUpRequest) => {
    requestRef.current = request;
    setCurrent(request);
  }, []);

  const verify = async (code: string): Promise<StepUpResult> => {
    const custom = getProvider().custom;
    if (custom === undefined) return { ok: false, code: 0 };
    const payload: Schema<'AdminStepUpRequest'> = { tier: 'totp', code };
    try {
      const response = await custom<Schema<'AdminStepUpResponse'>['data']>({
        url: STEP_UP_URL,
        method: 'post',
        payload,
      });
      return { ok: true, stepUpToken: response.data.step_up_token };
    } catch (cause) {
      if (cause instanceof AdminApiError)
        return cause.retryAfterSeconds === undefined
          ? { ok: false, code: cause.code }
          : { ok: false, code: cause.code, retryAfterSeconds: cause.retryAfterSeconds };
      return { ok: false, code: 0 };
    }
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
      <StepUpModal
        open
        tier="totp"
        operation={current.operation}
        details={[...(current.again === true ? [t.stepUpAgain] : []), ...(current.details ?? [])]}
        onSubmit={verify}
        onClose={onClose}
        onVerified={onVerified}
      />
    );
  return { ask, open: current !== undefined, modal };
}

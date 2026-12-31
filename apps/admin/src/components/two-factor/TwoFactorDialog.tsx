// Confirms and sends one change of an account's login two-step verification (adminDisable… /
// adminEnable…TwoFactor): the own account (no body) or another one (body {reason}). The request
// goes out first; only when the server answers 10003 is a code asked (StepUpModal: the 动态码, or
// an SMS code when the account has a verify phone) and the same request sent once more with the new
// token. Nothing is resent on its own: after an unknown result the dialog is locked and
// 【刷新核对】 reads the state again.
import type { Schema } from '@couli/contracts-ts';
import { useDataProvider, type BaseRecord } from '@refinedev/core';
import { Alert, Button, Flex, Modal } from 'antd';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { AdminApiError } from '../../providers/data/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { codePointLength } from '../../text-length.ts';
import { stepUpTexts } from '../../texts/step-up.ts';
import { twoFactorTexts as t } from '../../texts/two-factor.ts';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS, NoteField, useDiscard } from '../dialog/index.ts';
import { StatusTag, type StatusMapping } from '../status-tag/index.ts';
import {
  StepUpModal,
  useStepUpPhone,
  useStepUpSmsOnly,
  type StepUpResult,
  type StepUpTier,
} from '../step-up/index.ts';

export type TwoFactorAction = 'disable' | 'enable';

const STEP_UP_URL = '/admin/v1/auth/step-up';
const SMS_CODES_URL = '/admin/v1/auth/step-up/sms-codes';
/** A code sent this recently is still on its way: another send would only be refused. */
const SMS_INTERVAL_MS = 60_000;
/** contracts/openapi.yaml AdminUserReason. */
const REASON_MAX = 200;

const STATE = {
  on: { label: t.state.on, color: 'success' },
  off: { label: t.state.off, color: 'default' },
} satisfies StatusMapping;

export function TwoFactorState({ off }: { readonly off: boolean }): ReactElement {
  return <StatusTag value={off ? 'off' : 'on'} mapping={STATE} />;
}

export interface TwoFactorDialogProps<R extends BaseRecord> {
  readonly action: TwoFactorAction;
  /** `…/two-factor`; the action is appended. */
  readonly url: string;
  /** The dialog title and 「本次操作：」. */
  readonly title: string;
  readonly consequence: string;
  /** Another account: the reason is required and sent. */
  readonly withReason: boolean;
  /** Before every send (also the one after the 动态码). */
  readonly onSend?: () => void;
  readonly onDone: (result: R) => void;
  /**
   * The change ends the operator's own session, which can take the page away before the answer
   * arrives: `onDone` is still called then.
   */
  readonly doneWhenGone?: boolean;
  /** Reads the state again after an unknown result; false when it could not be read. */
  readonly onCheck: () => Promise<boolean>;
  readonly onClose: () => void;
}

type Phase = 'idle' | 'sending' | 'verify' | 'checking';

interface Failure {
  readonly unknown: boolean;
  readonly text: string;
}

function listed(cause: AdminApiError, name: string): boolean {
  const data = cause.data;
  return (
    typeof data === 'object' &&
    data !== null &&
    'fields' in data &&
    Array.isArray(data.fields) &&
    data.fields.includes(name)
  );
}

/** 10003 with `data.reason` is a precondition: no code would help. */
function hasReason(cause: AdminApiError): boolean {
  return typeof cause.data === 'object' && cause.data !== null && 'reason' in cause.data;
}

function failureOf(cause: unknown, action: TwoFactorAction): Failure {
  if (cause instanceof AdminApiError && cause.kind === 'api') {
    // 503 with this code is a definite refusal: production keeps two-step verification on.
    if (action === 'disable' && cause.code === 50301)
      return { unknown: false, text: t.error.production };
    if (cause.code === 10003) return { unknown: false, text: t.error.verifyPhoneMissing };
    if (cause.code === 10403) return { unknown: false, text: t.error.forbidden };
    if (cause.code === 42901) return { unknown: false, text: t.error.rateLimited };
    if (cause.code === 20001 && listed(cause, 'admin_id'))
      return { unknown: false, text: t.error.missing };
  }
  return writeOutcomeUnknown(cause)
    ? { unknown: true, text: t.error.unknown }
    : { unknown: false, text: t.error.failed };
}

function refusedOf(cause: unknown): StepUpResult {
  if (!(cause instanceof AdminApiError)) return { ok: false, code: 0 };
  return cause.retryAfterSeconds === undefined
    ? { ok: false, code: cause.code }
    : { ok: false, code: cause.code, retryAfterSeconds: cause.retryAfterSeconds };
}

function reasonProblem(reason: string): string | undefined {
  if (reason.trim() === '') return t.reason.empty;
  return codePointLength(reason) > REASON_MAX ? t.reason.tooLong(REASON_MAX) : undefined;
}

/** Mounted while open; the caller drops it on `onClose` / `onDone`. */
export function TwoFactorDialog<R extends BaseRecord = BaseRecord>({
  action,
  url,
  title,
  consequence,
  withReason,
  onSend,
  onDone,
  doneWhenGone = false,
  onCheck,
  onClose,
}: TwoFactorDialogProps<R>): ReactElement {
  const getProvider = useDataProvider();
  const [phase, setPhaseValue] = useState<Phase>('idle');
  // The handlers read this, so a second click in the same frame sends nothing.
  const phaseRef = useRef<Phase>('idle');
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string>();
  const [failure, setFailure] = useState<Failure>();
  const alive = useRef(true);
  const phone = useStepUpPhone();
  const smsOnly = useStepUpSmsOnly();
  const [tier, setTier] = useState<StepUpTier>('totp');
  /** When the SMS code not yet used was sent. */
  const [smsSentAt, setSmsSentAt] = useState<number>();
  /** Counts the openings and closings of the code dialog: a late answer changes no other one. */
  const opening = useRef(0);
  // Unmounted at once on close, so antd does not give the focus back: without it Escape would no
  // longer close the drawer underneath.
  const [opener] = useState(() => document.activeElement);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      queueMicrotask(() => {
        const lost = document.activeElement === null || document.activeElement === document.body;
        if (lost && opener instanceof HTMLElement && opener.isConnected) opener.focus();
      });
    };
  }, [opener]);

  const setPhase = (next: Phase): void => {
    phaseRef.current = next;
    setPhaseValue(next);
  };
  const unknown = failure?.unknown === true;
  const customOf = () => {
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    return custom;
  };

  const send = async (stepUpToken?: string): Promise<void> => {
    setPhase('sending');
    onSend?.();
    const body: Schema<'AdminReasonRequest'> = { reason: reason.trim() };
    try {
      const response = await customOf()<R>({
        url: `${url}/${action}`,
        method: 'post',
        ...(withReason ? { payload: body } : {}),
        ...(stepUpToken === undefined ? {} : { meta: { stepUpToken } }),
      });
      if (!alive.current && !doneWhenGone) return;
      setPhase('idle');
      onDone(response.data);
    } catch (cause) {
      if (!alive.current) return;
      if (cause instanceof AdminApiError && cause.code === 10003 && !hasReason(cause)) {
        opening.current += 1;
        setTier(smsOnly ? 'sms' : 'totp');
        setPhase('verify');
        return;
      }
      setPhase('idle');
      if (withReason && cause instanceof AdminApiError && cause.code === 20001) {
        if (listed(cause, 'reason')) {
          setReasonError(t.reason.refused);
          return;
        }
      }
      setFailure(failureOf(cause, action));
    }
  };

  const submit = (): void => {
    if (phaseRef.current !== 'idle' || unknown) return;
    const problem = withReason ? reasonProblem(reason) : undefined;
    setReasonError(problem);
    setFailure(undefined);
    if (problem === undefined) void send();
  };

  const check = async (): Promise<void> => {
    if (phaseRef.current !== 'idle') return;
    setPhase('checking');
    const read = await onCheck();
    if (!alive.current) return;
    setPhase('idle');
    if (read) onClose();
    else setFailure({ unknown: true, text: `${t.error.unknown}${t.error.checkFailed}` });
  };

  const verify = async (code: string): Promise<StepUpResult> => {
    const payload: Schema<'AdminStepUpRequest'> = { tier, code };
    try {
      const response = await customOf()<Schema<'AdminStepUpResponse'>['data']>({
        url: STEP_UP_URL,
        method: 'post',
        payload,
      });
      if (tier === 'sms') setSmsSentAt(undefined);
      return { ok: true, stepUpToken: response.data.step_up_token };
    } catch (cause) {
      return refusedOf(cause);
    }
  };

  const sendSms = async (): Promise<StepUpResult> => {
    try {
      await customOf()({ url: SMS_CODES_URL, method: 'post' });
      setSmsSentAt(performance.now());
      return { ok: true };
    } catch (cause) {
      return refusedOf(cause);
    }
  };

  const switchTier = async (): Promise<StepUpResult> => {
    const round = opening.current;
    const next: StepUpTier = tier === 'sms' ? 'totp' : 'sms';
    const waiting = smsSentAt !== undefined && performance.now() - smsSentAt < SMS_INTERVAL_MS;
    if (next === 'sms' && !waiting) {
      const result = await sendSms();
      if (!result.ok) return result;
    }
    if (alive.current && round === opening.current) setTier(next);
    return { ok: true };
  };

  const busy = phase !== 'idle';
  const dirty = reason !== '';
  const discard = useDiscard({
    dirty,
    disabled: busy,
    unanswered: unknown,
    content: reason,
    text: unknown ? t.close : t.cancel,
    onClose,
  });

  return (
    <>
      {/* One dialog at a time: the confirmation steps back while the 动态码 is asked. */}
      {phase === 'verify' ? null : (
        <Modal
          open
          {...DIALOG_PROPS}
          width={withReason ? DIALOG.form : DIALOG.confirm}
          styles={{ body: DIALOG_BODY }}
          title={title}
          destroyOnHidden
          keyboard={!busy && !dirty}
          onCancel={discard.close}
          footer={
            <Flex justify="flex-end" gap={8}>
              {discard.button}
              {unknown ? (
                <Button
                  type="primary"
                  autoInsertSpace={false}
                  loading={phase === 'checking'}
                  aria-label={t.check}
                  onClick={() => void check()}
                >
                  {t.check}
                </Button>
              ) : (
                <Button
                  type="primary"
                  danger={action === 'disable'}
                  autoInsertSpace={false}
                  loading={phase === 'sending'}
                  aria-label={t.action[action]}
                  onClick={submit}
                >
                  {t.action[action]}
                </Button>
              )}
            </Flex>
          }
        >
          <Flex vertical gap={16}>
            <Alert
              type={action === 'disable' ? 'warning' : 'info'}
              showIcon
              message={consequence}
            />
            {withReason ? (
              <NoteField
                label={t.reason.label}
                required
                placeholder={t.reason.placeholder}
                value={reason}
                max={REASON_MAX}
                count={codePointLength}
                error={reasonError}
                disabled={busy}
                locked={unknown}
                onChange={(value) => {
                  setReason(value);
                  if (reasonError !== undefined) setReasonError(reasonProblem(value));
                }}
              />
            ) : null}
            {failure === undefined ? null : (
              <Alert type={unknown ? 'warning' : 'error'} showIcon message={failure.text} />
            )}
          </Flex>
        </Modal>
      )}
      <StepUpModal
        open={phase === 'verify'}
        tier={tier}
        operation={title}
        {...(phone === null
          ? {}
          : {
              maskedPhone: phone,
              onResend: sendSms,
              smsSentAt,
              ...(smsOnly
                ? { sendOnOpen: true }
                : {
                    alternative: {
                      label: tier === 'sms' ? stepUpTexts.useTotp : stepUpTexts.useSms,
                      onSelect: switchTier,
                    },
                  }),
            })}
        onSubmit={verify}
        onClose={() => {
          opening.current += 1;
          if (phaseRef.current === 'verify') setPhase('idle');
        }}
        onVerified={(token) => {
          if (phaseRef.current === 'verify') void send(token);
        }}
      />
    </>
  );
}

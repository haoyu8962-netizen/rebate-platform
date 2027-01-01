// 调等级 / 改上级 / 后台账号等写入流程：二次验证（/admin/v1/auth/step-up）通过后，带 X-Step-Up-Token
// 只发一次写请求；10003（凭证失效）回到验证，通过后用新凭证、原请求体再发；其余结果交回
// 对话框。在途时不接受第二次提交；对话框卸载后迟到的回答被丢弃。
// 验证方式（BR-ID-34）：默认动态码；登记了验证手机号的可当次改用短信（chooseSms 先发码再切换）；
// 没有绑定验证器的只用短信。
// 服务端告知本账号免验证（step_up_waived，只在本地与测试环境）时直接提交、不带凭证；若仍回 10003，
// 照常验证。
// 要不要验证按操作的档位（BR-ID-34，stepUp）：strict 先验证；sudo 先不带凭证提交，服务端回 10003 才验证；
// none 从不验证，10003 也只是一次失败，交回对话框。
import type { Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  useStepUpSmsOnly,
  useStepUpWaived,
  type StepUpResult,
  type StepUpTier,
} from '../../../components/step-up/index.ts';
import { AdminApiError } from '../../../providers/data/index.ts';
import { writeOutcomeUnknown } from '../../../providers/data/write-outcome.ts';
import type { UserDetail } from '../model.ts';

const STEP_UP_URL = '/admin/v1/auth/step-up';
const SMS_CODES_URL = `${STEP_UP_URL}/sms-codes`;
const STEP_UP_REFUSED = 10003;
const TOO_FREQUENT = 42901;

export type WritePhase = 'idle' | 'verify' | 'sending';

export interface VerifiedWriteState {
  readonly phase: WritePhase;
  /** 带着凭证的写入被 10003 拒绝，正在重新验证；第一次验证不算。 */
  readonly again: boolean;
  /** 这一次验证用的方式；每次重新验证都从动态码（只有短信的从短信）开始。 */
  readonly tier: StepUpTier;
}

export interface VerifiedWrite<TPayload> extends VerifiedWriteState {
  /** 开始一次提交：strict 先验证（免验证时直接发送），其余直接发送。已在验证或在途时忽略。 */
  start(payload: TPayload): void;
  /** 取消验证（发送中不可取消）。 */
  cancel(): void;
  /** tier：弹窗自己管验证方式时（AccountStepUpModal）由它给出；不给用本流程当前的。 */
  verify(code: string, tier?: StepUpTier): Promise<StepUpResult>;
  /** 发短信验证码（重新发送）。 */
  sendSms(): Promise<StepUpResult>;
  /** 改用短信：发码成功后切换。 */
  chooseSms(): Promise<StepUpResult>;
  /** 改用动态码。 */
  chooseTotp(): Promise<StepUpResult>;
  onVerified(stepUpToken: string): void;
}

export interface VerifiedWriteOptions<TResult = UserDetail> {
  readonly url: string;
  /** 写请求的方法；默认 post（风控状态是 PUT）。 */
  readonly method?: 'post' | 'put';
  /**
   * 服务端明确拒绝（业务码）后凭证没有消耗：再次提交时先用它，不再弹动态码；凭证只留在内存，
   * 10003 或结果未知后作废。默认每次提交都验证。
   */
  readonly keepToken?: boolean;
  /** 这个操作的档位（BR-ID-34）；默认 strict。 */
  readonly stepUp?: 'none' | 'sudo' | 'strict';
  readonly onSaved: (result: TResult) => void;
  readonly onFailed: (cause: unknown) => void;
}

const IDLE: VerifiedWriteState = { phase: 'idle', again: false, tier: 'totp' };

function refusalOf(cause: unknown): Extract<StepUpResult, { ok: false }> {
  if (!(cause instanceof AdminApiError)) return { ok: false, code: 0 };
  return cause.retryAfterSeconds === undefined
    ? { ok: false, code: cause.code }
    : { ok: false, code: cause.code, retryAfterSeconds: cause.retryAfterSeconds };
}

export function useVerifiedWrite<TPayload, TResult = UserDetail>({
  url,
  method = 'post',
  keepToken = false,
  stepUp = 'strict',
  onSaved,
  onFailed,
}: VerifiedWriteOptions<TResult>): VerifiedWrite<TPayload> {
  const getProvider = useDataProvider();
  const waived = useStepUpWaived();
  const smsOnly = useStepUpSmsOnly();
  const [state, setStateValue] = useState<VerifiedWriteState>(IDLE);
  const stateRef = useRef<VerifiedWriteState>(IDLE);
  const payloadRef = useRef<TPayload | undefined>(undefined);
  const tokenRef = useRef<string | undefined>(undefined);
  /** 本次验证里已经发过短信：切回短信遇到限频时，收到的那条仍可填写。 */
  const smsSent = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const setState = useCallback((next: VerifiedWriteState) => {
    stateRef.current = next;
    setStateValue(next);
  }, []);

  const customOf = () => {
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    return custom;
  };

  const ask = (again: boolean) => {
    smsSent.current = false;
    setState({ phase: 'verify', again, tier: smsOnly ? 'sms' : 'totp' });
  };

  const start = (payload: TPayload) => {
    if (stateRef.current.phase !== 'idle') return;
    payloadRef.current = payload;
    const kept = tokenRef.current;
    if (kept !== undefined || waived || stepUp !== 'strict') {
      setState({ ...IDLE, phase: 'sending' });
      void send(payload, kept);
      return;
    }
    ask(false);
  };

  const cancel = () => {
    if (stateRef.current.phase !== 'verify') return;
    setState(IDLE);
  };

  const verify = async (
    code: string,
    tier: StepUpTier = stateRef.current.tier,
  ): Promise<StepUpResult> => {
    const request: Schema<'AdminStepUpRequest'> = { tier, code };
    try {
      const response = await customOf()<Schema<'AdminStepUpResponse'>['data']>({
        url: STEP_UP_URL,
        method: 'post',
        payload: request,
      });
      return { ok: true, stepUpToken: response.data.step_up_token };
    } catch (cause) {
      return refusalOf(cause);
    }
  };

  const sendSms = async (): Promise<StepUpResult> => {
    try {
      await customOf()({ url: SMS_CODES_URL, method: 'post' });
      smsSent.current = true;
      return { ok: true };
    } catch (cause) {
      return refusalOf(cause);
    }
  };

  const changeTier = (tier: StepUpTier) => {
    const now = stateRef.current;
    if (alive.current && now.phase === 'verify') setState({ ...now, tier });
  };

  const chooseSms = async (): Promise<StepUpResult> => {
    const asked = stateRef.current;
    const sent = await sendSms();
    // 取消后重新开始的另一次验证不受这次发码影响。
    if (stateRef.current !== asked) return sent;
    if (sent.ok || (sent.code === TOO_FREQUENT && smsSent.current)) {
      changeTier('sms');
      return { ok: true };
    }
    return sent;
  };

  const chooseTotp = (): Promise<StepUpResult> => {
    changeTier('totp');
    return Promise.resolve({ ok: true });
  };

  const send = async (payload: TPayload, stepUpToken: string | undefined): Promise<void> => {
    tokenRef.current = undefined;
    try {
      const response = await customOf()({
        url,
        method,
        payload,
        ...(stepUpToken === undefined ? {} : { meta: { stepUpToken } }),
      });
      if (!alive.current) return;
      setState(IDLE);
      onSaved(response.data as TResult);
    } catch (cause) {
      if (!alive.current) return;
      if (stepUp !== 'none' && cause instanceof AdminApiError && cause.code === STEP_UP_REFUSED) {
        // 要验证，或凭证未被接受（不重用旧凭证）：验证通过后再发原请求体。
        ask(stepUpToken !== undefined);
        return;
      }
      if (keepToken && !writeOutcomeUnknown(cause)) tokenRef.current = stepUpToken;
      setState(IDLE);
      onFailed(cause);
    }
  };

  const onVerified = (stepUpToken: string) => {
    if (stateRef.current.phase !== 'verify') return;
    setState({ ...stateRef.current, phase: 'sending' });
    // Set by the start() that opened the verification; undefined for a request without a body.
    void send(payloadRef.current as TPayload, stepUpToken);
  };

  return { ...state, start, cancel, verify, sendSms, chooseSms, chooseTotp, onVerified };
}

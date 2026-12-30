// 调账写入流程（fund.adjust）：adminCreateAdjustment（POST /admin/v1/adjustments，默认）、
// adminApproveAdjustment（POST …/{adjust_id}/approve，请求体 {}，F1-08cc）、adminApproveBadDebtWriteoff
// （F1-08cd）是 strict 档（BR-ID-34）：每次提交都重新验证，验证结果只用于这一次写。先发验证码（POST
// /admin/v1/auth/step-up/sms-codes），弹 StepUpModal（短信档）验证（POST /admin/v1/auth/step-up，tier sms），
// 通过后带 X-Step-Up-Token 与 Idempotency-Key 只发一次写请求。adminRejectAdjustment（…/reject，F1-08cc）
// 不需二次验证（`verify: false`）：直接带 Idempotency-Key 只发一次；下面的结果未知与换键规则对它同样适用。
// - 发码回 10003 data.reason=verify_phone_missing、且本表单不在结果未知（F1-08ch，BR-ID-34「只开一种的用
//   那一种」）：本次表单（这一个实例，即这一次打开）改用动态码：直接弹 StepUpModal（tier totp，说明写明
//   没登记手机号、改用动态码），验证发 {tier:'totp', code}。此后本实例的每次验证——取消后再提交、写入回 10003、结果未知后的
//   【重试】——都直接弹动态码、不再发码；仍是每次提交都验。关掉表单重新打开是新实例：重新先发码、换新键。
//   幂等键、请求体与结果未知的处理与短信档完全相同（只换了取凭证的方式）。
// - 服务端对本账号免二次验证时（/me/permissions step_up_waived）：只免动态码，不免确认。不发码；调用方的对话框
//   已写明操作的（`confirmed`）直接只发一次写请求，否则先在 StepUpModal 的确认框里确认。确认框打开期间不再免的，
//   改为发码验证；服务端仍回 10003 时照下一条之后的规则重新验证（发码、弹框），不再直接发送。
// - 写入时收到 10003 data.reason=verify_phone_missing（不在结果未知）：不再验证、不发写请求，表单显示先登记
//   验证手机号的提示，此后本次表单不再提交。
// - 写入返回 10003（验证已失效）：重新验证（短信档重新发码；动态码档直接弹动态码），用新的验证重放同一请求体
//   与同一个键。
// - 没拿到带统一外壳的回答（网络错误、无法解析）：进入「结果未知」（编排 D10-1731）——保留原键与原请求体，
//   表单由调用方锁定，只能【重试】（原键、同一个请求体对象逐字节相同地重发，需要时重新验证）或去列表核对；
//   重试拿到确定的回答（成功、确定的拒绝）才退出；重试又遇 5xx / 40901 仍留在结果未知。
//   重试遇到契约里先于幂等回放判、又随状态变化的拒绝（10403 admin_permission_denied；发码或写入时的
//   10003 data.reason=verify_phone_missing）不算确定的回答：第一次提交仍可能已生效，所以仍留在结果未知
//   （原键原体保留、表单锁定、只能【重试】或去列表核对），拒绝原文经 onFailed 交调用方显示（F1-08as，
//   D10-2060 / 2061）。这条对每个决定一致生效，包括不验证的写法（驳回）。结果未知时发码回
//   verify_phone_missing 也照此处理，不改用动态码（F1-08ch）。
// - 带外壳的结果未定（5xx、40901）：提示失败，下次提交沿用原键；其余确定的回答（成功、20001、20901、
//   20902、10403 等）后下次提交换新键。任何失败都不自动重发。
// 一次打开（抽屉或对话框）一个写操作一个实例；卸载后迟到的回答不再更新表单，但照常作用于结果未知标记（F1-08atb）。
// F1-08at（D10-2075）：进入「结果未知」时为本页（adjustments）与登录账号存一个不含业务数据的标记，
// 带外壳的 5xx / 40901（保留原键、未落定）同样存标记；拿到确定的回答（成功或确定的拒绝）时清掉；
// 10001（会话失效）不算确定的回答，标记留给重新登录后的提示。
// F1-08atb（D10-2508）：标记按提交持有；页顶提示【关闭】时仍在途的写，之后结果未知或收到 10001 时重新登记。
// F1-08atb 资金评审 r1：每次发写（首次与【重试】）先登记为在途（begin，不写标记）；另记「当前幂等键是否收到过
// 未定的回答」（无外壳、带外壳的 5xx / 40901），先于幂等回放判的拒绝（10403、10003 verify_phone_missing）
// 按它判定：收到过就仍未知、标记留着、原键保留，不论表单是否锁定、是否已卸载。
// F1-08atb 资金评审 r2 S1：未定的回答之后（带外壳的 5xx / 40901，表单未锁）改了请求体再提交，仍沿用原键，但那已是
// 另一笔提交：改过的请求体是独立的持有者，它的回答（20901 同键不同请求体、成功、确定的拒绝）只作用于它自己，不释放
// 原提交的标记。同一请求体在未定的回答之后收到 20901 也不算确定：标记留着。
// F1-08atb 资金评审 r3 S1（D10-3166 ③、D10-3172）：一笔提交是（幂等键, 请求体），各有自己的标记句柄（内存里的表，
// 不落存储）。改体、点提交、短信框取消都不碰标记；只有写请求发出（begin）与收到回答时，动这笔提交自己的句柄。所以
// 改体后又改回原体、原键重放得到确定结果时，释放的正是原提交的标记（状态表第 10 节 C4、C5）；改体的回答只作用于改体。
import type { Schema } from '@couli/contracts-ts';
import { useDataProvider, type BaseRecord } from '@refinedev/core';
import { useEffect, useEffectEvent, useRef, useState, type ReactElement } from 'react';
import { StepUpModal, type StepUpResult } from '../../components/step-up/index.ts';
import { useStepUpWaived } from '../../components/step-up/waiver.ts';
import {
  endsSession,
  keyConflict,
  useUnknownMarker,
  type MarkerClock,
} from '../../components/unknown-marker/index.ts';
import type { MarkerHandle } from '../../components/unknown-marker/useUnknownMarker.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { adjustmentsTexts } from '../../texts/adjustments.ts';
import { ADJUSTMENTS_URL } from './model.ts';
import {
  newRequestKey,
  noEnvelope,
  outcomeUnknown,
  phoneMissing as isPhoneMissing,
  refusedBeforeReplay,
  type CreateRequest,
  type Executed,
} from './write.ts';

const SMS_CODES_URL = '/admin/v1/auth/step-up/sms-codes';
const STEP_UP_URL = '/admin/v1/auth/step-up';
const STEP_UP_REFUSED = 10003;
const TOO_FREQUENT = 42901;

type Phase = 'idle' | 'code' | 'verify' | 'writing';

export interface AdjustmentWriteOptions<R extends BaseRecord = Executed> {
  /** 「本次操作」 of the verification dialog. */
  readonly operation: string;
  /** The write (POST); adminCreateAdjustment when left out. */
  readonly url?: string;
  /** false: the write needs no step-up (adminRejectAdjustment); the sms tier when left out. */
  readonly verify?: boolean;
  /**
   * The form is a dialog that names the operation, so its submit is the confirmation. Otherwise an
   * account whose step-up is waived is asked to confirm before the write.
   */
  readonly confirmed?: boolean;
  /** What that confirmation says under the operation. */
  readonly confirmDetails?: readonly string[];
  readonly confirmWarning?: string;
  readonly onDone: (result: R) => void;
  /**
   * A failed submission; `stillUnknown`: the earlier result under this key is still unknown (a
   * refusal judged before the idempotent replay after an undetermined answer): the key and the
   * body stay, and the lock while `unknown` is true.
   */
  readonly onFailed: (cause: unknown, stillUnknown: boolean) => void;
  /** The write got no reply in the unified envelope (`unknown` is now true). */
  readonly onUnknown?: () => void;
  /**
   * The page's injected clock: the moment kept with the result-unknown marker (F1-08at), passed
   * down from 调账与核销 (CONSOLE_CLOCK there when none was injected).
   */
  readonly clock: MarkerClock;
}

/** The marker's page: the menu id of 调账与核销. */
const MARKER_PAGE = 'adjustments';

export interface AdjustmentWrite<B extends object = CreateRequest> {
  /** A code is being sent, the verification is open or the write is in flight. */
  readonly busy: boolean;
  /**
   * A write was refused 10003 verify_phone_missing outside the result-unknown state: this form
   * submits nothing more. (The same refusal of the code send switches to the totp tier instead.)
   */
  readonly phoneMissing: boolean;
  /**
   * The last submission got no reply in the unified envelope: the form stays locked and only
   * retry() (or checking the list) is offered.
   */
  readonly unknown: boolean;
  /**
   * For the notice only: a submission of this form got an undetermined answer (`unknown`, or an
   * enveloped 5xx / 40901 that leaves the form unlocked) and none of its own has settled it.
   */
  readonly undetermined: boolean;
  /**
   * The write of the last submission went out and got an undetermined answer. False when it was
   * never sent (the code request failed, the verification was cancelled).
   */
  readonly lastUndetermined: boolean;
  /** Starts one submission of `body` (ignored while busy, unknown or after `phoneMissing`). */
  submit(body: B): void;
  /** Sends the unknown submission again: the same key and the same body (verified again). */
  retry(): void;
  /** The verification dialog, sms tier or (after verify_phone_missing) totp (render it once). */
  readonly stepUp: ReactElement;
}

/**
 * One submission — (Idempotency-Key, body) — as the result-unknown marker sees it: its own handle,
 * and whether a send of it got an undetermined answer (no envelope, an enveloped 5xx / 40901).
 */
interface Submission {
  readonly handle: MarkerHandle;
  uncertain: boolean;
}

function resultOf(cause: unknown): StepUpResult {
  if (!(cause instanceof AdminApiError)) return { ok: false, code: 0 };
  return cause.retryAfterSeconds === undefined
    ? { ok: false, code: cause.code }
    : { ok: false, code: cause.code, retryAfterSeconds: cause.retryAfterSeconds };
}

export function useAdjustmentWrite<
  B extends object = CreateRequest,
  R extends BaseRecord = Executed,
>({
  operation,
  url = ADJUSTMENTS_URL,
  verify: needsStepUp = true,
  confirmed = false,
  confirmDetails = [],
  confirmWarning,
  onDone,
  onFailed,
  onUnknown,
  clock,
}: AdjustmentWriteOptions<R>): AdjustmentWrite<B> {
  const getProvider = useDataProvider();
  const marker = useUnknownMarker(MARKER_PAGE, clock);
  const waived = useStepUpWaived();
  const [phase, setPhaseValue] = useState<Phase>('idle');
  const phaseRef = useRef<Phase>('idle');
  const [missing, setMissingValue] = useState(false);
  const missingRef = useRef(false);
  /**
   * F1-08ch: the code send was refused verify_phone_missing (not while unknown): every
   * verification of this instance (this opening of the form) uses the totp tier, no code is sent.
   */
  const [totp, setTotpValue] = useState(false);
  const totpRef = useRef(false);
  /** The waived account's confirmation is open: no code was sent for it. */
  const confirmingRef = useRef(false);
  const [unknown, setUnknownValue] = useState(false);
  const unknownRef = useRef(false);
  /**
   * The submissions — (key, body) — without a definite answer, for the notice: each stays until
   * its own answer, also after the key was replaced.
   */
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [lastUndetermined, setLastUndetermined] = useState(false);
  const bodyRef = useRef<B | undefined>(undefined);
  /** The Idempotency-Key of the submission whose outcome is still open; undefined: take a new one. */
  const keyRef = useRef<string | undefined>(undefined);
  /**
   * A send under the current key got an undetermined answer (no envelope, or an enveloped 5xx /
   * 40901): it may have taken effect, so a refusal judged before the replay settles nothing. Reset
   * only with the key (a settled answer). Not tied to `unknown`: an enveloped 5xx leaves the form
   * unlocked, and the answer may come after the dialog was left.
   */
  const uncertainRef = useRef(false);
  /**
   * Money r3 S1: the submissions sent under the current key, by `${key}\0${body as JSON}`, each
   * with its own marker handle. Only in memory (never stored); emptied with the key. Only the
   * answers of a submission decide its marker; `uncertainRef` keeps deciding the key and the form.
   */
  const submissionsRef = useRef<Map<string, Submission> | undefined>(undefined);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const setPhase = (next: Phase) => {
    phaseRef.current = next;
    setPhaseValue(next);
  };
  const setUnknown = (next: boolean) => {
    unknownRef.current = next;
    setUnknownValue(next);
  };
  const markMissing = () => {
    missingRef.current = true;
    setMissingValue(true);
    setPhase('idle');
  };
  /** No verify phone: this form verifies with the totp tier from now on; the dialog opens. */
  const switchToTotp = () => {
    totpRef.current = true;
    setTotpValue(true);
    setPhase('verify');
  };
  const customOf = () => {
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    return custom;
  };

  /** Sends a code and opens the verification. */
  const requestCode = async (): Promise<void> => {
    setPhase('code');
    try {
      await customOf()({ url: SMS_CODES_URL, method: 'post' });
      if (!alive.current) return;
      setPhase('verify');
    } catch (cause) {
      if (!alive.current) return;
      if (unknownRef.current && refusedBeforeReplay(cause)) {
        // The first submission may still have taken effect: stay unknown, show the refusal.
        setPhase('idle');
        onFailed(cause, true);
        return;
      }
      if (isPhoneMissing(cause)) {
        // Not unknown (handled above): the form verifies with the totp tier instead (BR-ID-34).
        switchToTotp();
        return;
      }
      // Sent too often: a code sent moments ago is still valid, so the verification opens.
      if (cause instanceof AdminApiError && cause.code === TOO_FREQUENT) {
        setPhase('verify');
        return;
      }
      setPhase('idle');
      onFailed(cause, unknownRef.current);
    }
  };

  /** Opens a verification: the totp tier at once; the sms tier sends a code first. */
  const verifyAgain = () => {
    if (totpRef.current) {
      setPhase('verify');
      return;
    }
    void requestCode();
  };

  // The waiver ended while its confirmation was open: the write needs a code after all.
  const askForCode = useEffectEvent(() => {
    if (!confirmingRef.current || phaseRef.current !== 'verify') return;
    confirmingRef.current = false;
    verifyAgain();
  });
  useEffect(() => {
    if (!waived) askForCode();
  }, [waived]);

  /** Verify first (every submission, strict); waived: confirm only; without step-up: write. */
  const start = (body: B, key: string) => {
    setLastUndetermined(false);
    if (needsStepUp && !waived) {
      verifyAgain();
      return;
    }
    if (needsStepUp && !confirmed) {
      confirmingRef.current = true;
      setPhase('verify');
      return;
    }
    setPhase('writing');
    void write(body, key, undefined);
  };

  const submit = (body: B) => {
    if (phaseRef.current !== 'idle' || missingRef.current || unknownRef.current) return;
    // Money r3 S1: an edited body is another submission, but nothing is given up here — the
    // marker is only touched by a send and its answer (a cancelled verification sends nothing).
    bodyRef.current = body;
    keyRef.current ??= newRequestKey();
    start(body, keyRef.current);
  };

  const retry = () => {
    if (phaseRef.current !== 'idle' || missingRef.current || !unknownRef.current) return;
    if (bodyRef.current === undefined || keyRef.current === undefined) return;
    start(bodyRef.current, keyRef.current);
  };

  const verify = async (code: string): Promise<StepUpResult> => {
    const request: Schema<'AdminStepUpRequest'> = { tier: totpRef.current ? 'totp' : 'sms', code };
    try {
      const response = await customOf()<{ step_up_token: string }>({
        url: STEP_UP_URL,
        method: 'post',
        payload: request,
      });
      return { ok: true, stepUpToken: response.data.step_up_token };
    } catch (cause) {
      return resultOf(cause);
    }
  };

  const resend = async (): Promise<StepUpResult> => {
    try {
      await customOf()({ url: SMS_CODES_URL, method: 'post' });
      return { ok: true };
    } catch (cause) {
      return resultOf(cause);
    }
  };

  /** Empties the submissions with the key (a settled answer or an ended session). */
  const forget = () => {
    keyRef.current = undefined;
    uncertainRef.current = false;
    submissionsRef.current?.clear();
  };

  const write = async (body: B, key: string, stepUpToken: string | undefined) => {
    // F1-08atb: the marker follows every answer whether or not the dialog is still shown (left
    // while the write was under way); only the form and the callbacks wait for `alive`.
    // Money r3 S1: the handle of this (key, body) — the same one for every send of it.
    const submissions = (submissionsRef.current ??= new Map<string, Submission>());
    const id = `${key}\0${JSON.stringify(body)}`;
    const submission: Submission = submissions.get(id) ?? {
      handle: marker.open(),
      uncertain: false,
    };
    submissions.set(id, submission);
    const { handle } = submission;
    /** A refusal that settles nothing after an undetermined answer of this submission. */
    const unsettled = () => {
      if (submission.uncertain) handle.mark();
      else handle.clear();
    };
    // Money r1 S1-1: the request goes out — noted as this submission's (no marker yet).
    handle.begin();
    try {
      const response = await customOf()<R>({
        url,
        method: 'post',
        payload: body,
        meta:
          stepUpToken === undefined
            ? { idempotencyKey: key }
            : { stepUpToken, idempotencyKey: key },
      });
      // A settled answer (the idempotent replay or the first time): this submission's marker goes.
      // Another body under the key still unknown keeps its marker until 【关闭】.
      handle.clear();
      forget();
      if (!alive.current) return;
      setOpen(new Set());
      setUnknown(false);
      setPhase('idle');
      onDone(response.data);
    } catch (cause) {
      if (unknownRef.current && refusedBeforeReplay(cause)) {
        // Judged before the idempotent replay and changing with the account's state (D10-2060):
        // the first submission may still have taken effect. Key, body and lock stay; no resend.
        unsettled();
        if (!alive.current) return;
        setPhase('idle');
        onFailed(cause, true);
        return;
      }
      if (isPhoneMissing(cause)) {
        // After an undetermined answer of this submission (an enveloped 5xx / 40901, form
        // unlocked) it settles nothing: the marker stays (held afresh if 【关闭】 dropped it), the
        // key too.
        unsettled();
        if (!alive.current) return;
        markMissing();
        return;
      }
      if (needsStepUp && cause instanceof AdminApiError && cause.code === STEP_UP_REFUSED) {
        // The verification was not accepted: verify again (the same tier) and replay the same
        // body and key. An earlier undetermined send of this submission stays unknown.
        unsettled();
        if (!alive.current) return;
        verifyAgain();
        return;
      }
      if (noEnvelope(cause)) {
        // It may have taken effect: keep the key and the body, lock, no failure prompt.
        submission.uncertain = true;
        uncertainRef.current = true;
        handle.mark();
        if (!alive.current) return;
        setOpen((now) => new Set(now).add(id));
        setLastUndetermined(true);
        setUnknown(true);
        setPhase('idle');
        onUnknown?.();
        return;
      }
      let stillUnknown = unknownRef.current;
      if (outcomeUnknown(cause)) {
        // An enveloped 5xx / 40901: the key is kept, the write may have taken effect, so it is
        // result-unknown for the marker too (D10-2075 / D10-1731).
        submission.uncertain = true;
        uncertainRef.current = true;
        handle.mark();
        if (!alive.current) return;
        setOpen((now) => new Set(now).add(id));
        setLastUndetermined(true);
      } else if (uncertainRef.current && refusedBeforeReplay(cause)) {
        // Money r1 S1-2: a 10403 judged before the replay, after an enveloped 5xx / 40901 under
        // this key (the form unlocked): the earlier send may have taken effect. The marker and
        // the key stay — also after the dialog was left; the form shows the refusal as before.
        // Money r2 S1: an edited body under the key is its own submission, which never marked:
        // the refusal settles it; the earlier one keeps its marker and its handle (r3 S1).
        unsettled();
        stillUnknown = true;
        if (!alive.current) return;
      } else {
        // A settled refusal settles the submission; an ended session (10001) settles nothing.
        // Money r4 S1 (D10-3290): a 20901 says the key is bound to another body, so this body was
        // never executed under it — settled for this submission even after a 5xx of it: only its
        // own holding goes; another body's submission under the key keeps its marker (given up
        // with the key, only 【关闭】 drops it). With no other body sent under the key the 20901
        // contradicts itself: after an undetermined answer of this submission its marker stays.
        // Another body sent under this key: its own entry in the table.
        const otherBodySent = Array.from(submissions.keys()).some(
          (other) => other !== id && other.startsWith(`${key}\0`),
        );
        const contradicts = keyConflict(cause) && submission.uncertain && !otherBodySent;
        if (endsSession(cause)) handle.sessionEnded();
        else if (contradicts) handle.mark();
        else handle.clear();
        forget();
        if (!alive.current) return;
        // This answer settles no other submission, and an ended session not even this one.
        if (!contradicts && !endsSession(cause))
          setOpen((now) => new Set([...now].filter((other) => other !== id)));
        setUnknown(false);
      }
      setPhase('idle');
      onFailed(cause, stillUnknown);
    }
  };

  const onVerified = (stepUpToken: string) => {
    const body = bodyRef.current;
    const key = keyRef.current;
    if (phaseRef.current !== 'verify' || body === undefined || key === undefined) return;
    confirmingRef.current = false;
    setPhase('writing');
    // Empty: confirmed without a code.
    void write(body, key, stepUpToken === '' ? undefined : stepUpToken);
  };

  const cancel = () => {
    if (phaseRef.current !== 'verify') return;
    confirmingRef.current = false;
    setPhase('idle');
  };

  const stepUp = totp ? (
    <StepUpModal
      open={phase === 'verify'}
      tier="totp"
      operation={operation}
      details={waived ? confirmDetails : [adjustmentsTexts.write.totpFallback]}
      {...(confirmWarning === undefined ? {} : { warning: confirmWarning })}
      onSubmit={verify}
      onClose={cancel}
      onVerified={onVerified}
    />
  ) : (
    <StepUpModal
      open={phase === 'verify'}
      tier="sms"
      operation={operation}
      {...(waived ? { details: confirmDetails } : {})}
      {...(confirmWarning === undefined ? {} : { warning: confirmWarning })}
      maskedPhone={adjustmentsTexts.write.verifyPhone}
      onSubmit={verify}
      onResend={resend}
      onClose={cancel}
      onVerified={onVerified}
    />
  );

  return {
    busy: phase !== 'idle',
    phoneMissing: missing,
    unknown,
    undetermined: open.size > 0,
    lastUndetermined,
    submit,
    retry,
    stepUp,
  };
}

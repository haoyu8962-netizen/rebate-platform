import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import { Alert, Button, Flex, Modal, Typography } from 'antd';
import { stepUpTexts } from '../../texts/step-up.ts';
import { DIALOG, DIALOG_PROPS } from '../dialog/index.ts';
import { OTP_LENGTH, OtpInput } from '../otp-input/index.ts';
import type { StepUpModalProps, StepUpResult } from './types.ts';
import { useStepUpWaived } from './waiver.ts';
import './step-up.css';

/** Seconds before an SMS code may be requested again (design-hifi sample-data「验证码重发 60 秒」). */
export const RESEND_INTERVAL_SECONDS = 60;

/** Submit lock after 42901 when the response carries no usable Retry-After (08 §13.11). */
export const RETRY_AFTER_DEFAULT_SECONDS = 5;

const ERROR_INCORRECT = 20002;
/** SMS tier: the code expired or was replaced; dynamic-code tier: a same-step replay (BR-ID-34). */
const ERROR_EXPIRED = 20003;
const ERROR_TOO_FREQUENT = 42901;

const FOCUSABLE = 'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex]';

/**
 * Tabbable controls inside the dialog content in DOM order (disabled and negative tabindex
 * skipped). `panel` is the content wrapper, so rc-dialog's two focus sentinels around it are not
 * part of the cycle.
 */
function tabbables(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) => element.tabIndex >= 0 && !element.matches(':disabled'),
  );
}

function nextTabbable(panel: HTMLElement, backwards: boolean): HTMLElement | undefined {
  const items = tabbables(panel);
  const active = document.activeElement;
  // Outside the dialog, or on the title (tabindex=-1, the opening focus target): rc-dialog puts
  // the close button before the title in the DOM, so start the cycle from its ends explicitly.
  if (active === null || !panel.contains(active) || !items.includes(active as HTMLElement))
    return backwards ? items.at(-1) : items[0];
  if (backwards) {
    const before = items.filter(
      (item) => item.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
    return before.at(-1) ?? items.at(-1);
  }
  const after = items.find(
    (item) => active.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  return after ?? items[0];
}

/**
 * Give focus back to the opener. When the caller lifts its own `inert` in the same render that
 * unmounts the dialog, the browser can still refuse the focus during the cleanup, so retry after
 * the commit (microtask) and once more on the next frame (F1-01f review S1).
 */
function restoreFocus(panel: HTMLElement, previous: HTMLElement | null): void {
  if (previous === null) return;
  const attempt = (): boolean => {
    const active = document.activeElement;
    const lost = active === null || active === document.body || panel.contains(active);
    if (!previous.isConnected || !lost) return true;
    previous.focus();
    return document.activeElement === previous;
  };
  if (attempt()) return;
  queueMicrotask(() => {
    if (attempt()) return;
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(attempt);
    else setTimeout(attempt, 0);
  });
}

/** Default monotonic clock: a wall-clock adjustment must not shorten a lock. */
function monotonicNow(): number {
  return performance.now();
}

/** Whole seconds left until `deadline` (clock ms) at `now`; 0 once it has passed. */
function secondsLeft(deadline: number, now: number): number {
  return deadline > now ? Math.ceil((deadline - now) / 1000) : 0;
}

/** Milliseconds until the displayed whole-second value of an active deadline next changes. */
function untilNextSecond(deadline: number, now: number): number | undefined {
  if (deadline <= now) return undefined;
  return (deadline - now) % 1000 || 1000;
}

/** Whole seconds from a Retry-After value; missing or unusable values fall back to `fallback`. */
function retryAfter(seconds: number | undefined, fallback: number): number {
  return seconds !== undefined && Number.isFinite(seconds) && seconds > 0
    ? Math.ceil(seconds)
    : fallback;
}

/** The antd Modal is portalled straight into `body`, so its root is the layer `isolate` keeps. */
function bodyContainer(): HTMLElement {
  return document.body;
}

/** Direct child of `body` that holds `element` (the Modal's root), or `element` itself. */
function bodyLayer(element: HTMLElement): HTMLElement {
  let layer = element;
  while (layer.parentElement !== null && layer.parentElement !== document.body)
    layer = layer.parentElement;
  return layer;
}

/** antd renders the title element (`aria-labelledby` of the dialog); make it the focus target. */
function focusTitle(panel: HTMLElement, descriptionId: string): void {
  const dialog = panel.closest<HTMLElement>('[role="dialog"]');
  const labelledBy = dialog?.getAttribute('aria-labelledby');
  const title = labelledBy ? document.getElementById(labelledBy) : null;
  if (dialog === null || title === null) return;
  dialog.setAttribute('aria-describedby', descriptionId);
  title.tabIndex = -1;
  title.focus({ preventScroll: true });
}

/**
 * Hide everything behind the dialog (`inert` + `aria-hidden`): every direct child of `body`
 * except the dialog's own layer — so antd Modal / Drawer portals underneath are isolated too —
 * plus the application root when it is nested deeper. Original values are restored on undo.
 */
function isolate(layer: HTMLElement, root: HTMLElement | null): () => void {
  const targets = new Set<HTMLElement>();
  for (const child of Array.from(document.body.children)) {
    if (child instanceof HTMLElement && child !== layer) targets.add(child);
  }
  if (root !== null && !root.contains(layer)) targets.add(root);
  const saved = Array.from(targets, (element) => ({
    element,
    inert: element.getAttribute('inert'),
    ariaHidden: element.getAttribute('aria-hidden'),
  }));
  for (const { element } of saved) {
    element.setAttribute('inert', '');
    element.setAttribute('aria-hidden', 'true');
  }
  return () => {
    for (const { element, inert, ariaHidden } of saved) {
      if (inert === null) element.removeAttribute('inert');
      else element.setAttribute('inert', inert);
      if (ariaHidden === null) element.removeAttribute('aria-hidden');
      else element.setAttribute('aria-hidden', ariaHidden);
    }
  };
}

interface StepUpFrameProps extends Pick<
  StepUpModalProps,
  'operation' | 'details' | 'applicationRoot'
> {
  readonly title: string;
  /** A last description line, after the details. */
  readonly note?: string | undefined;
  readonly footer: ReactNode;
  readonly children?: ReactNode;
  readonly onDismiss: () => void;
}

/**
 * The dialog around the operation and its details: focus on the title, Escape and Tab kept inside,
 * everything behind it isolated and the focus given back on close. Mounted while open.
 */
function StepUpFrame(props: StepUpFrameProps): ReactElement {
  const { applicationRoot, onDismiss } = props;
  const descriptionId = useId();
  // Wrapper around the antd Modal content (modalRender): close button, header, body, footer.
  const panelRef = useRef<HTMLDivElement>(null);

  const handleKeyDown = useEffectEvent((event: KeyboardEvent, panel: HTMLElement) => {
    if (event.key === 'Escape') {
      if (event.isComposing) return;
      event.preventDefault();
      // Keep the Escape from reaching layers underneath (antd Modal / Drawer would close too).
      event.stopPropagation();
      onDismiss();
      return;
    }
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    nextTabbable(panel, event.shiftKey)?.focus();
  });

  function handleAfterOpenChange(opened: boolean): void {
    const panel = panelRef.current;
    // rc-dialog focuses its own sentinel only when focus is outside; keep the title as the start.
    if (opened && panel !== null && !panel.contains(document.activeElement))
      focusTitle(panel, descriptionId);
  }

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (panel === null) return;
    const active = document.activeElement;
    const previous = active instanceof HTMLElement && active !== document.body ? active : null;
    const undo = isolate(bodyLayer(panel), applicationRoot ?? document.getElementById('root'));
    focusTitle(panel, descriptionId);
    const listener = (event: KeyboardEvent) => handleKeyDown(event, panel);
    // Capture on window so the dialog sees keys before any layer underneath.
    window.addEventListener('keydown', listener, true);
    return () => {
      window.removeEventListener('keydown', listener, true);
      // Lift the isolation first: an inert opener cannot take focus back.
      undo();
      restoreFocus(panel, previous);
    };
  }, [applicationRoot, descriptionId]);

  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.confirm}
      title={props.title}
      closable={{ 'aria-label': stepUpTexts.close }}
      // Escape and Tab are handled by the capture listener above (cancel in-flight work first).
      keyboard={false}
      destroyOnHidden
      // No zoom / fade, the one deliberate exception to 规划/03 §10.6 第 5 条 (DSX-107, D10-1037):
      // the dialog is measured and screenshotted right after opening, focuses its title at once,
      // and unmounts at once on close (every opening starts afresh).
      transitionName=""
      maskTransitionName=""
      getContainer={bodyContainer}
      classNames={{ header: 'step-up-header' }}
      footer={props.footer}
      onCancel={onDismiss}
      afterOpenChange={handleAfterOpenChange}
      modalRender={(content) => <div ref={panelRef}>{content}</div>}
    >
      <Flex vertical gap={20}>
        <Flex vertical gap={4} id={descriptionId}>
          <Typography.Text>
            {stepUpTexts.operationPrefix}
            <Typography.Text strong>{props.operation}</Typography.Text>
          </Typography.Text>
          {(props.details ?? []).map((line, index) => (
            <Typography.Text key={index} type="secondary">
              {line}
            </Typography.Text>
          ))}
          {props.note === undefined ? null : (
            <Typography.Text type="secondary">{props.note}</Typography.Text>
          )}
        </Flex>
        {props.children}
      </Flex>
    </Modal>
  );
}

/**
 * Step-up verification dialog (规划/03 §9.2, BR-ID-34). It neither stores the token nor sends
 * requests: the caller verifies in `onSubmit` / `onResend` and closes it after `onVerified`.
 * Every opening starts afresh (empty code, no error, SMS countdown at 60). While the server waives
 * step-up for the account (StepUpWaiverContext) only the code falls away: the operation is still
 * confirmed here, unless the caller has just had it confirmed itself (`confirmed`). Either way the
 * caller goes on with an empty token, which sends no X-Step-Up-Token.
 */
export function StepUpModal(props: StepUpModalProps): ReactElement | null {
  // Kept over closing and opening again: the server's limit on sending does not start afresh.
  const [smsWait, setSmsWait] = useState<SmsWait>({ resendAt: 0, throttleAt: 0, sent: false });
  const sendingRef = useRef<Promise<StepUpResult>>(undefined);
  // Likewise the Retry-After of a refused check: both methods are checked by the same request.
  const [unlockAt, setUnlockAt] = useState(0);
  if (!props.open) return null;
  return (
    <StepUpOpening
      {...props}
      smsWait={smsWait}
      onSmsWait={setSmsWait}
      sendingRef={sendingRef}
      unlockAt={unlockAt}
      onLock={(until) => setUnlockAt((current) => Math.max(current, until))}
    />
  );
}

function StepUpOpening(props: OpeningProps): ReactElement {
  const waived = useStepUpWaived();
  // Once this opening has shown the code dialog it stays: a waiver learned meanwhile must not
  // submit an operation the operator may still cancel. A waiver lost while open brings it up.
  const [asks, setAsks] = useState(!waived);
  if (!waived && !asks) setAsks(true);
  const method = useSmsOption(props);
  // Another tier is another dialog: empty code, no error, its own countdown.
  if (asks) return <StepUpDialog key={method.tier} {...method} />;
  return props.confirmed === true ? (
    <StepUpPass onVerified={props.onVerified} />
  ) : (
    <StepUpConfirm {...props} />
  );
}

/**
 * When SMS may be asked for again (ms on the dialog's clock), kept for `smsOption`: 60 seconds after
 * a code went out, or the Retry-After of a 42901.
 */
interface SmsWait {
  readonly resendAt: number;
  readonly throttleAt: number;
  /** A code has gone out from this page. */
  readonly sent: boolean;
}

/** No code can be submitted before `unlockAt` (ms on the dialog's clock); only ever extended. */
interface SubmitLock {
  readonly unlockAt: number;
  onLock(until: number): void;
}

interface OpeningProps extends StepUpModalProps, SubmitLock {
  readonly smsWait: SmsWait;
  onSmsWait(next: (wait: SmsWait) => SmsWait): void;
  /** A code asked for and not answered yet: an opening meanwhile waits for it, asks for no other. */
  readonly sendingRef: RefObject<Promise<StepUpResult> | undefined>;
}

type DialogProps = StepUpModalProps &
  SubmitLock & {
    /** What the SMS dialog starts with, instead of a code sent just now. */
    readonly smsStart?: SmsWait;
  };

/**
 * The dialog of the method used in this opening (`smsOption`). As the second method, SMS is shown
 * once a code is on its way; when none can be sent the dynamic code stays, with the reason. As the
 * only one it is shown at once and the dialog asks for the code. Within the wait after a code (or
 * after a 42901) nothing is sent again, in this opening or the next: SMS is shown with the rest of
 * the countdown, and a code already received can be typed.
 */
function useSmsOption(props: OpeningProps): DialogProps {
  const { smsOption, smsWait, onSmsWait, sendingRef } = props;
  const clock = props.clock ?? monotonicNow;
  const [chosen, setChosen] = useState(false);
  if (smsOption === undefined) return props;

  const limited = (result: StepUpResult): void => {
    if (result.ok || result.code !== ERROR_TOO_FREQUENT) return;
    const seconds = retryAfter(result.retryAfterSeconds, RETRY_AFTER_DEFAULT_SECONDS);
    const until = clock() + seconds * 1000;
    onSmsWait((wait) => ({ ...wait, throttleAt: Math.max(wait.throttleAt, until) }));
  };
  const sendNow = async (): Promise<StepUpResult> => {
    try {
      const result = await smsOption.onSend();
      const resendAt = clock() + RESEND_INTERVAL_SECONDS * 1000;
      if (result.ok) onSmsWait((wait) => ({ ...wait, sent: true, resendAt }));
      limited(result);
      return result;
    } finally {
      sendingRef.current = undefined;
    }
  };
  const send = (): Promise<StepUpResult> => (sendingRef.current ??= sendNow());
  // The same rules as in the dialog: a 42901 holds sending back too, an expired code lifts the 60
  // seconds, unless a newer code went out meanwhile.
  const submit = async (code: string): Promise<StepUpResult> => {
    const { resendAt } = smsWait;
    const result = await smsOption.onSubmit(code);
    limited(result);
    if (!result.ok && result.code === ERROR_EXPIRED)
      onSmsWait((wait) => (wait.resendAt === resendAt ? { ...wait, resendAt: 0 } : wait));
    return result;
  };
  const sms = {
    smsStart: smsWait,
    tier: 'sms',
    maskedPhone: smsOption.maskedPhone,
    onSubmit: submit,
    onResend: send,
  } as const;
  if (smsOption.only === true) return { ...props, ...sms, sendOnOpen: true };
  if (chosen)
    return {
      ...props,
      ...sms,
      alternative: {
        label: stepUpTexts.useTotp,
        onSelect: () => {
          setChosen(false);
          return Promise.resolve({ ok: true });
        },
      },
    };
  return {
    ...props,
    alternative: {
      label: stepUpTexts.useSms,
      onSelect: async () => {
        if (Math.max(smsWait.resendAt, smsWait.throttleAt) <= clock()) {
          const result = await send();
          if (!result.ok && result.code !== ERROR_TOO_FREQUENT) return result;
        }
        setChosen(true);
        return { ok: true };
      },
    },
  };
}

/** Tells the caller to go on, once per opening (StrictMode runs the effect twice). */
function StepUpPass({ onVerified }: Pick<StepUpModalProps, 'onVerified'>): null {
  const passed = useRef(false);
  const pass = useEffectEvent(() => onVerified(''));
  useEffect(() => {
    if (passed.current) return;
    passed.current = true;
    pass();
  }, []);
  return null;
}

/** The waived account's confirmation: the same operation and details, no code. */
function StepUpConfirm(props: StepUpModalProps): ReactElement {
  const { operation, details, warning, applicationRoot, onClose, onVerified } = props;
  const answered = useRef(false);

  function answer(run: () => void): void {
    if (answered.current) return;
    answered.current = true;
    run();
  }
  const dismiss = (): void => answer(onClose);

  return (
    <StepUpFrame
      title={stepUpTexts.waived.title}
      operation={operation}
      {...(details === undefined ? {} : { details })}
      {...(applicationRoot === undefined ? {} : { applicationRoot })}
      onDismiss={dismiss}
      footer={[
        <Button key="cancel" autoInsertSpace={false} onClick={dismiss}>
          {stepUpTexts.cancel}
        </Button>,
        <Button
          key="submit"
          type="primary"
          autoInsertSpace={false}
          onClick={() => answer(() => onVerified(''))}
        >
          {stepUpTexts.waived.submit}
        </Button>,
      ]}
    >
      {warning === undefined ? null : <Alert type="warning" showIcon message={warning} />}
    </StepUpFrame>
  );
}

function StepUpDialog(props: DialogProps): ReactElement {
  const { tier, operation, details, applicationRoot, smsStart, unlockAt, onLock } = props;
  const { maskedPhone, onSubmit, onResend, onClose, onVerified } = props;
  const { alternative, sendOnOpen = false } = props;
  const clock = props.clock ?? monotonicNow;
  const copy = stepUpTexts[tier];
  const inputRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  // Bumped on every opening and closing; results of requests started under an older
  // generation are dropped (no onVerified, no state change).
  const generationRef = useRef(0);
  // Bumped on every successful resend. An SMS 20003 from a submission made under an older send round
  // refers to a code that has already been replaced, so it must not expire the new one.
  const sendRoundRef = useRef(0);
  /** A code has been checked since the input was last enabled. */
  const checkedRef = useRef(false);
  /** That check failed in a way that asks for a new code. */
  const retypeRef = useRef(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | undefined>(() =>
    Math.max(smsStart?.throttleAt ?? 0, unlockAt) > clock()
      ? stepUpTexts.errors.frequent
      : undefined,
  );
  const [invalid, setInvalid] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  /** A code has gone out to the phone. */
  const [sent, setSent] = useState(smsStart?.sent ?? !sendOnOpen);
  const [switching, setSwitching] = useState(false);
  // Countdowns are kept as deadlines on a monotonic clock (ms) and recomputed on every tick, so
  // a throttled or sleeping machine does not stretch them and a wall-clock jump cannot cut them.
  const [now, setNow] = useState(clock);
  // Resend interval after a successful send (60 s): an SMS 20003 lifts it, 42901 replaces it.
  const [resendAt, setResendAt] = useState(() => {
    if (smsStart !== undefined) return smsStart.resendAt;
    return tier === 'sms' && !sendOnOpen
      ? (props.smsSentAt ?? now) + RESEND_INTERVAL_SECONDS * 1000
      : 0;
  });
  // Server throttle from 42901 (Retry-After). Only ever extended: no later response shortens it.
  const [throttleAt, setThrottleAt] = useState(smsStart?.throttleAt ?? 0);
  const countdown = secondsLeft(Math.max(resendAt, throttleAt), now);
  const submitLock = secondsLeft(unlockAt, now);

  function startInterval(seconds: number): void {
    const start = clock();
    setNow(start);
    setResendAt(seconds > 0 ? start + seconds * 1000 : 0);
  }

  function throttleResend(seconds: number): void {
    const start = clock();
    setNow(start);
    setResendAt(0);
    setThrottleAt((current) => Math.max(current, start + seconds * 1000));
  }

  function lockSubmit(seconds: number): void {
    const start = clock();
    setNow(start);
    onLock(start + seconds * 1000);
  }

  function dismiss(): void {
    generationRef.current += 1;
    busyRef.current = false;
    setSubmitting(false);
    setResending(false);
    setSwitching(false);
    onClose();
  }

  useLayoutEffect(() => {
    generationRef.current += 1;
    return () => {
      generationRef.current += 1;
    };
  }, []);

  useEffect(() => {
    const delays = [
      untilNextSecond(Math.max(resendAt, throttleAt), now),
      untilNextSecond(unlockAt, now),
    ].filter((delay): delay is number => delay !== undefined);
    if (delays.length === 0) return;
    const timer = setTimeout(() => setNow(clock()), Math.min(...delays));
    return () => clearTimeout(timer);
  }, [resendAt, throttleAt, unlockAt, now, clock]);

  // The input is disabled while a code is checked, which drops its focus: it comes back when the
  // code has to be typed again, or when nothing else has taken the focus meanwhile.
  useEffect(() => {
    if (submitting) {
      retypeRef.current = false;
      checkedRef.current = true;
      return;
    }
    if (checkedRef.current) {
      const lost = document.activeElement === null || document.activeElement === document.body;
      if (retypeRef.current || lost) inputRef.current?.focus();
    }
    checkedRef.current = false;
  }, [submitting]);

  const complete = code.length === OTP_LENGTH;
  const canSubmit = complete && submitLock <= 0 && !switching;

  function handleChange(value: string): void {
    setCode(value);
    setInvalid(false);
  }

  function applyFailure(result: Extract<StepUpResult, { ok: false }>, sendRound: number): void {
    // 13 §13.11: on the dynamic-code tier 20003 is only ever a same-step replay (totp_used), so the
    // reason is not needed; like a wrong code the cells are emptied, focused and marked, and the
    // next code is typed by hand (no resend, no automatic retry, BR-ID-34 「同码重放」).
    const replayed = result.code === ERROR_EXPIRED && tier === 'totp';
    if (result.code === ERROR_INCORRECT || replayed) {
      setError(replayed ? stepUpTexts.errors.totpUsed : stepUpTexts.errors.incorrect);
      setInvalid(true);
      setCode('');
      retypeRef.current = true;
      inputRef.current?.focus();
      return;
    }
    if (result.code === ERROR_EXPIRED && tier === 'sms') {
      // A newer code was sent while this one was being checked: the expiry concerns the old
      // code only, so keep the new countdown and show the generic failure instead.
      if (sendRound !== sendRoundRef.current) {
        setError(stepUpTexts.errors.generic);
        return;
      }
      setError(stepUpTexts.errors.expired);
      // Lift the 60-second interval only; an active 42901 throttle stays in force.
      startInterval(0);
      return;
    }
    if (result.code === ERROR_TOO_FREQUENT) {
      // 08 §13.11: wait Retry-After seconds, 5 when it is missing (SMS resends included; the
      // 60-second interval applies only after a successful send).
      const seconds = retryAfter(result.retryAfterSeconds, RETRY_AFTER_DEFAULT_SECONDS);
      setError(stepUpTexts.errors.frequent);
      if (tier === 'sms') throttleResend(seconds);
      return;
    }
    setError(stepUpTexts.errors.generic);
  }

  async function submit(): Promise<void> {
    if (!canSubmit || busyRef.current) return;
    const generation = generationRef.current;
    const sendRound = sendRoundRef.current;
    busyRef.current = true;
    setSubmitting(true);
    setError(undefined);
    let result: StepUpResult;
    try {
      result = await onSubmit(code);
    } catch {
      result = { ok: false, code: 0 };
    }
    // The server's wait holds for the next opening too, so also when this one is gone by now.
    if (!result.ok && result.code === ERROR_TOO_FREQUENT)
      lockSubmit(retryAfter(result.retryAfterSeconds, RETRY_AFTER_DEFAULT_SECONDS));
    // Cancelled, closed or unmounted meanwhile: drop the stale result.
    if (generation !== generationRef.current) return;
    busyRef.current = false;
    setSubmitting(false);
    if (!result.ok) {
      applyFailure(result, sendRound);
      return;
    }
    const token = result.stepUpToken;
    if (typeof token === 'string' && token !== '') onVerified(token);
    else setError(stepUpTexts.errors.generic);
  }

  async function resend(): Promise<void> {
    if (onResend === undefined || countdown > 0 || resending) return;
    const generation = generationRef.current;
    setResending(true);
    setError(undefined);
    let result: StepUpResult;
    try {
      result = await onResend();
    } catch {
      result = { ok: false, code: 0 };
    }
    if (generation !== generationRef.current) return;
    setResending(false);
    if (result.ok) {
      sendRoundRef.current += 1;
      setSent(true);
      startInterval(RESEND_INTERVAL_SECONDS);
    } else applyFailure(result, sendRoundRef.current);
  }

  const sendFirst = useEffectEvent(() => void resend());
  useEffect(() => {
    if (tier !== 'sms' || !sendOnOpen) return;
    // Deferred, so an effect that is undone at once (StrictMode) sends nothing.
    const timer = setTimeout(sendFirst, 0);
    return () => clearTimeout(timer);
  }, [tier, sendOnOpen]);

  async function changeMethod(): Promise<void> {
    if (alternative === undefined || busyRef.current || resending) return;
    const generation = generationRef.current;
    busyRef.current = true;
    setSwitching(true);
    setError(undefined);
    let result: StepUpResult;
    try {
      result = await alternative.onSelect();
    } catch {
      result = { ok: false, code: 0 };
    }
    // Closed meanwhile, or already the other method's dialog.
    if (generation !== generationRef.current) return;
    busyRef.current = false;
    setSwitching(false);
    if (result.ok) return;
    // Nothing was verified: neither a wrong code nor a lock on the code being typed.
    setError(
      result.code === ERROR_TOO_FREQUENT ? stepUpTexts.errors.frequent : stepUpTexts.errors.generic,
    );
  }

  const footer: ReactNode = [
    <Button key="cancel" autoInsertSpace={false} onClick={dismiss}>
      {stepUpTexts.cancel}
    </Button>,
    <Button
      key="submit"
      type="primary"
      autoInsertSpace={false}
      // antd's loading icon is an image with a name of its own, so the button's is given outright.
      loading={submitting}
      aria-label={stepUpTexts.submit}
      disabled={!canSubmit}
      aria-busy={submitting ? true : undefined}
      onClick={() => void submit()}
    >
      {stepUpTexts.submit}
    </Button>,
  ];

  return (
    <StepUpFrame
      title={copy.title}
      operation={operation}
      {...(details === undefined ? {} : { details })}
      note={
        tier === 'sms' && alternative === undefined && !sendOnOpen
          ? stepUpTexts.smsExplanation
          : undefined
      }
      {...(applicationRoot === undefined ? {} : { applicationRoot })}
      footer={footer}
      onDismiss={dismiss}
    >
      <Flex vertical align="center" gap="small">
        {tier === 'sms' ? (
          <Flex align="center" justify="space-between" gap="small" className="step-up-sent">
            <Typography.Text>
              {sent ? stepUpTexts.smsSentTo : stepUpTexts.smsSendTo}
              <Typography.Text strong className="step-up-phone">
                {maskedPhone}
              </Typography.Text>
            </Typography.Text>
            <Button
              type="link"
              size="small"
              style={{ paddingInline: 0 }}
              autoInsertSpace={false}
              disabled={countdown > 0 || resending || onResend === undefined}
              onClick={() => void resend()}
            >
              {countdown > 0 ? stepUpTexts.resendCountdown(countdown) : stepUpTexts.resend}
            </Button>
          </Flex>
        ) : null}
        <OtpInput
          value={code}
          onChange={handleChange}
          label={copy.label}
          hint={copy.hint}
          invalid={invalid}
          disabled={submitting}
          error={error}
          inputRef={inputRef}
          onEnter={() => void submit()}
        />
        {alternative === undefined ? null : (
          <Button
            type="link"
            size="small"
            autoInsertSpace={false}
            disabled={submitting || resending || switching}
            onClick={() => void changeMethod()}
          >
            {alternative.label}
          </Button>
        )}
      </Flex>
    </StepUpFrame>
  );
}

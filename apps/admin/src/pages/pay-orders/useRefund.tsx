// 原路退款的提交流程（支付单详情与异常收款页签共用，BR-PAY-06）：打开对话框时生成 Idempotency-Key
// （经数据层 meta.idempotencyKey），同一对话框内重试沿用、重新打开换新；不带 X-Step-Up-Token。
// 结果未知（判法见 model.ts outcomeUnknown，服务端可能已建退款）时留在对话框里提示未确认，可用原键
// 重试；其中 20901 之后本对话框不再提交，也不换新键重提。10403 之后同样不再提交。20902 与未找到关闭
// 对话框，由页面提示；成功（PROCESSING）关闭对话框，交给页面提示。同一对话框里有过结果未知的，之后不论
// 收到什么答复（受理除外），提示里都保留「此前的提交仍未确认、先核对」，不单独说成失败。
// 对话框不论怎样关掉，页面都重新读取；读完之前页面不给退款入口，下一个对话框（新键）按最新的退款
// 记录与可退金额预检。没有退款记录可读的页面（异常收款）给 repeatWarning：同一对象有提交结果未知、
// 之后在那个对话框里没有得到受理的，重开时先提示核对；页面已离开、没有人看到的受理不算。
import { useDataProvider } from '@refinedev/core';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { payOrdersTexts } from '../../texts/pay-orders.ts';
import {
  codeOf,
  isRefundAnswer,
  newRequestKey,
  outcomeUnknown,
  rejectedFields,
  type PayRefund,
  type PayRefundCreateRequest,
} from './model.ts';
import { RefundModal } from './RefundModal.tsx';

const t = payOrdersTexts.refund;

export interface RefundTarget {
  /** POST address of the refund. */
  readonly url: string;
  /** What is refunded (shown in the dialog). */
  readonly label: string;
  readonly refundable: bigint;
  readonly refundableNote: string;
  /** What the dialog says while a submit is not known to be accepted, and where to check it. */
  readonly unconfirmed: {
    readonly unknown: string;
    /** 20901. */
    readonly changed: string;
    /** Added to any later answer of the same dialog. */
    readonly earlier: string;
  };
  /** Shown when an earlier submit for `url` may have been accepted without the page knowing. */
  readonly repeatWarning?: string;
}

export interface RefundHandlers {
  /** The refund was created (normally PROCESSING). */
  readonly onAccepted: (refund: PayRefund) => void;
  /** 20902: the target is no longer refundable as it was. */
  readonly onConflict: (earlierUnknown: boolean) => void;
  /** 20001 on the target id: unknown or no longer visible. */
  readonly onMissing: (earlierUnknown: boolean) => void;
  /** The dialog was cancelled, whatever its submits were answered: read again before the next. */
  readonly onCancelled: () => void;
}

/**
 * Keys of the refund submits not known to be accepted or refused, by refund address. Kept per data
 * provider (one per running console), so leaving the page and coming back does not lose them; a
 * browser reload does. A key stays until its own dialog gets an acceptance and shows it: what a
 * later dialog (another key) is answered says nothing about it, and an acceptance that arrives
 * after the page was left was seen by nobody.
 */
const openKeys = new WeakMap<object, Map<string, Set<string>>>();

function openKeysOf(provider: object, url: string): Set<string> {
  const byUrl = openKeys.get(provider) ?? new Map<string, Set<string>>();
  openKeys.set(provider, byUrl);
  const keys = byUrl.get(url) ?? new Set<string>();
  byUrl.set(url, keys);
  return keys;
}

interface Flow {
  /** One per opened dialog. */
  readonly dialog: number;
  readonly target: RefundTarget;
  readonly requestKey: string;
  readonly sending: boolean;
  readonly canSubmit: boolean;
  readonly amountRejected: number;
  /** Set together with `amountRejected`. */
  readonly amountRejectedText: string | undefined;
  /** A submit of this dialog may have created a refund the page does not show yet. */
  readonly uncertain: boolean;
  readonly repeatWarning: string | undefined;
  readonly error?: string;
}

export interface Refund {
  /** Opens a new refund dialog (a new Idempotency-Key). */
  start(target: RefundTarget): void;
  readonly open: boolean;
  readonly modal: ReactElement | null;
}

export function useRefund(handlers: RefundHandlers): Refund {
  const getProvider = useDataProvider();
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });
  const flowRef = useRef<Flow | undefined>(undefined);
  const [flow, setFlowState] = useState<Flow>();
  const dialogs = useRef(0);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const setFlow = (next: Flow | undefined) => {
    flowRef.current = next;
    setFlowState(next);
  };

  const start = (target: RefundTarget) => {
    if (flowRef.current !== undefined) return;
    const unsettled = openKeysOf(getProvider(), target.url).size > 0;
    dialogs.current += 1;
    setFlow({
      dialog: dialogs.current,
      target,
      requestKey: newRequestKey(),
      sending: false,
      canSubmit: true,
      amountRejected: 0,
      amountRejectedText: undefined,
      uncertain: false,
      repeatWarning: unsettled ? target.repeatWarning : undefined,
    });
  };

  const cancel = () => {
    const current = flowRef.current;
    if (current === undefined || current.sending) return;
    setFlow(undefined);
    handlersRef.current.onCancelled();
  };

  const submit = async (body: PayRefundCreateRequest) => {
    const current = flowRef.current;
    if (current === undefined || current.sending || !current.canSubmit) return;
    // The dialog as it is, without the outcome of an earlier submit.
    const rest: Flow = {
      dialog: current.dialog,
      target: current.target,
      requestKey: current.requestKey,
      sending: false,
      canSubmit: current.canSubmit,
      amountRejected: current.amountRejected,
      amountRejectedText: current.amountRejectedText,
      uncertain: current.uncertain,
      repeatWarning: current.repeatWarning,
    };
    setFlow({ ...rest, sending: true });
    const provider = getProvider();
    const custom = provider.custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    const unsettled = openKeysOf(provider, current.target.url);
    unsettled.add(current.requestKey);
    try {
      const response = await custom<PayRefund>({
        url: current.target.url,
        method: 'post',
        payload: body,
        meta: { idempotencyKey: current.requestKey },
      });
      if (!isRefundAnswer(response.data)) throw new TypeError('Unreadable refund answer');
      if (!alive.current) return;
      unsettled.delete(current.requestKey);
      setFlow(undefined);
      handlersRef.current.onAccepted(response.data);
    } catch (cause) {
      // A definite refusal settles only itself, not an earlier submit of this dialog.
      const uncertain = current.uncertain || outcomeUnknown(cause);
      if (!uncertain) unsettled.delete(current.requestKey);
      if (!alive.current) return;
      const keep = (patch: Partial<Flow>) => setFlow({ ...rest, uncertain, ...patch });
      const { unknown, changed, earlier } = current.target.unconfirmed;
      /** The text for this answer; an earlier submit still not known is never left out. */
      const saying = (text: string) => (current.uncertain ? `${text}${earlier}` : text);
      const code = codeOf(cause);
      const fields = rejectedFields(cause);
      if (code === 20001 && fields.includes('amount_fen')) {
        keep({
          amountRejected: current.amountRejected + 1,
          ...(current.uncertain
            ? { amountRejectedText: t.amountRejectedUnknown, error: saying(t.retryRefused) }
            : {}),
        });
      } else if (
        code === 20001 &&
        (fields.includes('pay_order_id') || fields.includes('pay_anomaly_id'))
      ) {
        setFlow(undefined);
        handlersRef.current.onMissing(uncertain);
      } else if (code === 20902) {
        setFlow(undefined);
        handlersRef.current.onConflict(uncertain);
      } else if (code === 20901) {
        // The same key with another body: never resent from this dialog.
        keep({ error: changed, canSubmit: false });
      } else if (code === 40901) {
        keep({ error: saying(t.running) });
      } else if (code === 10403) {
        keep({ error: saying(t.forbidden), canSubmit: false });
      } else if (outcomeUnknown(cause)) {
        // Not known whether it was created: a retry here resends the same key.
        keep({ error: unknown });
      } else {
        keep({ error: saying(current.uncertain ? t.retryRefused : t.failed) });
      }
    }
  };

  const modal =
    flow === undefined ? null : (
      <RefundModal
        key={flow.dialog}
        target={flow.target.label}
        refundable={flow.target.refundable}
        refundableNote={flow.target.refundableNote}
        repeatWarning={flow.repeatWarning}
        sending={flow.sending}
        amountRejected={flow.amountRejected}
        amountRejectedText={flow.amountRejectedText}
        error={flow.error}
        canSubmit={flow.canSubmit}
        onCancel={cancel}
        onSubmit={(body) => void submit(body)}
      />
    );
  return { start, open: flow !== undefined, modal };
}

// 不做二次验证、必须带 Idempotency-Key 的资金写操作（联盟回款录入 / 红冲；月结账单页的补差批准、驳回、
// 生成候选也用它）。每次提交一个幂等键，点【确认…】时生成；服务端按「键 + 请求体」重放第一次的结果。
// - 没拿到明确答复（网络中断、应答读不出、5xx、40901 仍在处理）：结果未知。请求体冻结，只能用
//   【重试】以同一个键、同一个请求体再发，或【去列表核对】；绝不换新键，也不自动重发。
// - 明确拒绝：交回对话框显示原因，可以改了再提交；那是另一次提交，换新键。
// - 结果未知之后的重试若被 10001 / 10403 / 20901 / 42901 挡下，说明不了先前那次的结果，仍算未知，
//   内容继续锁定；只有「没权限」「太频繁」说明这次重试为什么没成，其余不显示，免得读成先前那次失败。
// 结果未知时在本标签页留一个标记（components/unknown-marker，只有页面、标志与时刻），重新登录或刷新后
// 页面据此提示先核对；对话框已经离开、答复才到的也照样标记或清除。
import { useDataProvider, type BaseRecord } from '@refinedev/core';
import { useEffect, useRef, useState } from 'react';
import {
  endsSession,
  useUnknownMarker,
  type MarkerClock,
} from '../../components/unknown-marker/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { settlesEarlier } from '../withdrawals/model.ts';

const RUNNING = 40901;
/** Refusals of a retry worth telling while the first send stays unknown: no permission, too often. */
const TOLD_WHILE_UNKNOWN: ReadonlySet<number> = new Set([10403, 42901]);

/** One write: where it goes and its body. */
export interface KeyedRequest {
  readonly url: string;
  readonly payload: object;
}

export interface KeyedWrite {
  /** A request is on its way. */
  readonly busy: boolean;
  /** The submission may have taken effect: its content is frozen, only `retry` sends it again. */
  readonly unknown: boolean;
  /** Why the last send was refused; while `unknown`, only what kept a retry from going through. */
  readonly refusal: unknown;
  /** A new submission under its own key (ignored while busy or unknown). */
  submit(request: KeyedRequest): void;
  /** Sends the unknown submission again: same key, same body. */
  retry(): void;
  /** Gives the unknown submission up to a check by hand: its marker stays until closed. */
  leave(): void;
}

export interface KeyedWriteOptions<T extends BaseRecord> {
  /** Page of the result-unknown marker. */
  readonly page: string;
  readonly clock: MarkerClock;
  readonly onDone: (data: T) => void;
  /** A definite refusal; return true when the caller closes the dialog itself. */
  readonly onRefused?: ((cause: unknown) => boolean) | undefined;
}

/** One submission: the same key and body for as long as its result is unknown. */
interface Submission {
  readonly key: string;
  readonly request: KeyedRequest;
}

/** The answer says nothing definite about this very send. */
function undetermined(cause: unknown): boolean {
  return writeOutcomeUnknown(cause) || (cause instanceof AdminApiError && cause.code === RUNNING);
}

interface State {
  readonly busy: boolean;
  readonly unknown: boolean;
  readonly refusal: unknown;
}
const IDLE: State = { busy: false, unknown: false, refusal: undefined };

export function useKeyedWrite<T extends BaseRecord>({
  page,
  clock,
  onDone,
  onRefused,
}: KeyedWriteOptions<T>): KeyedWrite {
  const getProvider = useDataProvider();
  const marker = useUnknownMarker(page, clock);
  const [state, setStateValue] = useState<State>(IDLE);
  const stateRef = useRef<State>(IDLE);
  const sentRef = useRef<Submission | undefined>(undefined);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const setState = (next: State) => {
    stateRef.current = next;
    if (alive.current) setStateValue(next);
  };

  const send = async (submission: Submission): Promise<void> => {
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    const earlierUnknown = stateRef.current.unknown;
    sentRef.current = submission;
    const { key, request } = submission;
    setState({ busy: true, unknown: earlierUnknown, refusal: undefined });
    marker.begin();
    let data: T;
    try {
      const response = await custom<T>({
        url: request.url,
        method: 'post',
        payload: request.payload,
        meta: { idempotencyKey: key },
      });
      data = response.data;
    } catch (cause) {
      if (undetermined(cause)) {
        marker.mark();
        setState({ busy: false, unknown: true, refusal: undefined });
        return;
      }
      if (earlierUnknown && !settlesEarlier(cause)) {
        // Judged before the replay: the first send stays as unknown as it was.
        if (endsSession(cause)) marker.sessionEnded();
        else marker.mark();
        const told = cause instanceof AdminApiError && TOLD_WHILE_UNKNOWN.has(cause.code);
        setState({ busy: false, unknown: true, refusal: told ? cause : undefined });
        return;
      }
      if (endsSession(cause)) marker.sessionEnded();
      else marker.clear();
      const handled = alive.current && onRefused?.(cause) === true;
      setState({ busy: false, unknown: false, refusal: handled ? undefined : cause });
      return;
    }
    marker.clear();
    setState(IDLE);
    if (alive.current) onDone(data);
  };

  return {
    ...state,
    submit(request) {
      if (stateRef.current.busy || stateRef.current.unknown) return;
      void send({ key: globalThis.crypto.randomUUID(), request });
    },
    retry() {
      const submission = sentRef.current;
      if (stateRef.current.busy || !stateRef.current.unknown || submission === undefined) return;
      void send(submission);
    },
    leave() {
      marker.leave();
    },
  };
}

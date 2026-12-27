// One write of a dialog. A definite refusal unlocks the form; an unknown result locks it on what
// was sent, and 【重试】 sends that same body again (safe for every write of the pools). A refusal of
// such a retry says nothing about the first submission, so the form stays locked unless the caller
// knows better.
import { useEffect, useRef, useState } from 'react';
import { poolsTexts as t } from '../../texts/pools.ts';
import { outcomeUnknown } from './model.ts';

export interface Notice {
  readonly type: 'error' | 'warning';
  readonly text: string;
}

export interface Refusal extends Notice {
  /** `settled`: the first submission is accounted for too. `unknown`: still no definite answer. */
  readonly result?: 'settled' | 'unknown';
}

export interface WriteOptions<Body, Result> {
  readonly send: (body: Body) => Promise<Result>;
  /** The server asks the union before it writes (default: no); see outcomeUnknown. */
  readonly asksUnion?: (body: Body) => boolean;
  /** Applied. A notice keeps the dialog open. */
  readonly onDone: (result: Result, body: Body) => Notice | undefined;
  /** Refused; undefined when the caller dealt with it (closed the dialog, marked a field). */
  readonly onRefused: (
    cause: unknown,
    body: Body,
    again: boolean,
  ) => Refusal | undefined | Promise<Refusal | undefined>;
}

export interface Write<Body> {
  readonly phase: 'editing' | 'sending' | 'unknown';
  /** Sending, or locked on what was sent. */
  readonly locked: boolean;
  readonly notice: Notice | undefined;
  readonly submit: (body: Body) => void;
  readonly retry: () => void;
  readonly clearNotice: () => void;
}

interface State {
  readonly phase: Write<never>['phase'];
  readonly notice?: Notice;
}

const EDITING: State = { phase: 'editing' };
const UNKNOWN: State = { phase: 'unknown', notice: { type: 'warning', text: t.write.unknown } };

export function useWrite<Body, Result>({
  send,
  asksUnion = () => false,
  onDone,
  onRefused,
}: WriteOptions<Body, Result>): Write<Body> {
  const [state, setState] = useState<State>(EDITING);
  const [sent, setSent] = useState<Body>();
  const sending = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const failed = async (cause: unknown, body: Body, again: boolean): Promise<State> => {
    if (outcomeUnknown(cause, asksUnion(body))) return UNKNOWN;
    const refusal = await onRefused(cause, body, again);
    if (refusal === undefined) return EDITING;
    const { type, text, result } = refusal;
    if (result === 'unknown') return UNKNOWN;
    if (again && result !== 'settled')
      return { phase: 'unknown', notice: { type: 'warning', text: t.write.stillUnknown(text) } };
    return { phase: 'editing', notice: { type, text } };
  };

  const run = async (body: Body, again: boolean): Promise<void> => {
    if (sending.current) return;
    sending.current = true;
    setState({ phase: 'sending' });
    let answer: { readonly result: Result } | { readonly cause: unknown };
    try {
      answer = { result: await send(body) };
    } catch (cause) {
      answer = { cause };
    }
    let next = EDITING;
    if (alive.current) {
      if ('cause' in answer) next = await failed(answer.cause, body, again);
      else {
        const notice = onDone(answer.result, body);
        if (notice !== undefined) next = { phase: 'editing', notice };
      }
    }
    sending.current = false;
    if (alive.current) setState(next);
  };

  return {
    phase: state.phase,
    locked: state.phase !== 'editing',
    notice: state.notice,
    submit: (body) => {
      setSent(() => body);
      void run(body, false);
    },
    retry: () => {
      if (sent !== undefined) void run(sent, true);
    },
    clearNotice: () => {
      if (state.phase === 'editing' && state.notice !== undefined) setState(EDITING);
    },
  };
}

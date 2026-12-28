// 一次读取，由 `key` 决定：key 变了就再读，旧 key 的回答（包括晚到的）一律不采用。`keep` 相同的
// 两次读取之间先留着上一次的结果（翻页时表格不跳动），`keep` 变了或读取失败就不留。
import { useEffect, useRef, useState } from 'react';

export type ReadState<T> =
  | { readonly status: 'loading'; readonly kept: T | undefined }
  | { readonly status: 'ready'; readonly data: T }
  | { readonly status: 'failed'; readonly cause: unknown };

export interface ReadOptions<T> {
  /** Undefined: nothing is read. */
  readonly key: string | undefined;
  /** Results stay on screen only while this stays the same. */
  readonly keep: string;
  readonly read: () => Promise<T>;
}

interface Settled<T> {
  readonly key: string;
  readonly keep: string;
  readonly state: Exclude<ReadState<T>, { readonly status: 'loading' }>;
}

export function useRead<T>({ key, keep, read }: ReadOptions<T>): ReadState<T> {
  const [settled, setSettled] = useState<Settled<T>>();
  const latest = useRef({ read, keep });
  useEffect(() => {
    latest.current = { read, keep };
  });

  useEffect(() => {
    if (key === undefined) return undefined;
    let current = true;
    const started = latest.current;
    const settle = (state: Settled<T>['state']): void => {
      if (current) setSettled({ key, keep: started.keep, state });
    };
    started.read().then(
      (data) => settle({ status: 'ready', data }),
      (cause: unknown) => settle({ status: 'failed', cause }),
    );
    return () => {
      current = false;
    };
  }, [key]);

  if (settled !== undefined && settled.key === key) return settled.state;
  return {
    status: 'loading',
    kept:
      settled !== undefined && settled.keep === keep && settled.state.status === 'ready'
        ? settled.state.data
        : undefined,
  };
}

/** What may be on screen now: the result, or the one kept while reading again. */
export function shownOf<T>(state: ReadState<T>): T | undefined {
  if (state.status === 'ready') return state.data;
  return state.status === 'loading' ? state.kept : undefined;
}

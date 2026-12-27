// 不需要二次验证的写请求：一次只发一个，不自动重发；对话框卸载后迟到的回答被丢弃。
import { useDataProvider } from '@refinedev/core';
import { useEffect, useRef, useState } from 'react';

export interface WriteOptions<TResult> {
  readonly url: string;
  readonly method: 'post' | 'put' | 'patch';
  readonly onSaved: (result: TResult) => void;
  readonly onFailed: (cause: unknown) => void;
}

export interface Write<TPayload> {
  readonly busy: boolean;
  /** 在途时忽略。 */
  send(payload: TPayload): void;
}

export function useWrite<TPayload, TResult>({
  url,
  method,
  onSaved,
  onFailed,
}: WriteOptions<TResult>): Write<TPayload> {
  const getProvider = useDataProvider();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const settle = (): boolean => {
    inFlight.current = false;
    if (!alive.current) return false;
    setBusy(false);
    return true;
  };

  const send = (payload: TPayload) => {
    if (inFlight.current) return;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    inFlight.current = true;
    setBusy(true);
    custom({ url, method, payload }).then(
      (response) => {
        if (settle()) onSaved(response.data as TResult);
      },
      (cause: unknown) => {
        if (settle()) onFailed(cause);
      },
    );
  };

  return { busy, send };
}

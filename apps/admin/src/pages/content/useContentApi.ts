// 两个页签的请求都走这里（Refine data provider 的 custom）；一次读取由 useRead 按 key 决定。
import { useDataProvider } from '@refinedev/core';
import { useEffect, useMemo, useRef, useState } from 'react';

export interface ContentApi {
  readonly get: <T>(url: string, query?: Readonly<Record<string, unknown>>) => Promise<T>;
  readonly send: <T>(method: 'post' | 'put', url: string, payload: unknown) => Promise<T>;
}

export function useContentApi(): ContentApi {
  const getProvider = useDataProvider();
  return useMemo(() => {
    const call = async <T>(args: {
      readonly url: string;
      readonly method: 'get' | 'post' | 'put';
      readonly query?: Record<string, unknown>;
      readonly payload?: unknown;
    }): Promise<T> => {
      const custom = getProvider().custom;
      if (custom === undefined) throw new Error('Missing custom data provider');
      return (await custom<T & object>(args)).data;
    };
    return {
      get: (url, query) =>
        call({ url, method: 'get', ...(query === undefined ? {} : { query: { ...query } }) }),
      send: (method, url, payload) => call({ url, method, payload }),
    };
  }, [getProvider]);
}

export interface Read<T> {
  /** The last answer; while another read is under way it stays, after a failure it does not. */
  readonly data: T | undefined;
  readonly loading: boolean;
  /** Set when the last read failed. */
  readonly failure: { readonly cause: unknown } | undefined;
}

interface Settled<T> {
  readonly key: string;
  readonly data?: T;
  readonly failure?: { readonly cause: unknown };
}

/** Reads again whenever `key` changes; an answer to an earlier key is dropped. */
export function useRead<T>(key: string, read: () => Promise<T>): Read<T> {
  const [settled, setSettled] = useState<Settled<T>>();
  const latest = useRef(read);
  useEffect(() => {
    latest.current = read;
  });
  useEffect(() => {
    let current = true;
    latest.current().then(
      (data) => {
        if (current) setSettled({ key, data });
      },
      (cause: unknown) => {
        if (current) setSettled({ key, failure: { cause } });
      },
    );
    return () => {
      current = false;
    };
  }, [key]);
  const loading = settled?.key !== key;
  return { data: settled?.data, loading, failure: loading ? undefined : settled.failure };
}

// The reads and writes of the product pools over the admin data provider. Writes carry no
// Idempotency-Key and no step-up (04 §6.6, §11.2); sending the same body again is safe by contract.
import { useDataProvider, type BaseRecord } from '@refinedev/core';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Schema } from '@couli/contracts-ts';
import {
  CANDIDATES_URL,
  POOLS_URL,
  codeOf,
  itemUrl,
  itemsUrl,
  poolUrl,
  type ItemAdd,
  type ItemUpdate,
  type PlatformCode,
  type Pool,
  type PoolCreate,
  type PoolItem,
  type PoolUpdate,
} from './model.ts';

export interface PoolsApi {
  readonly pool: (poolId: string) => Promise<Pool>;
  readonly createPool: (body: PoolCreate) => Promise<Pool>;
  readonly updatePool: (poolId: string, body: PoolUpdate) => Promise<Pool>;
  readonly candidates: (query: {
    readonly platform: PlatformCode;
    readonly q: string;
    readonly cursor?: string;
  }) => Promise<Schema<'AdminPoolCandidateList'>>;
  readonly addItem: (poolId: string, body: ItemAdd) => Promise<PoolItem>;
  readonly updateItem: (poolId: string, productKey: string, body: ItemUpdate) => Promise<PoolItem>;
  readonly removeItem: (poolId: string, productKey: string) => Promise<PoolItem>;
}

type Method = 'get' | 'post' | 'patch' | 'delete';

export function usePoolsApi(): PoolsApi {
  const getProvider = useDataProvider();
  return useMemo(() => {
    const call = async <T extends BaseRecord>(
      method: Method,
      url: string,
      rest: { readonly payload?: object; readonly query?: object } = {},
    ): Promise<T> => {
      const custom = getProvider().custom;
      if (custom === undefined) throw new Error('Missing custom data provider');
      return (await custom<T>({ url, method, ...rest })).data;
    };
    return {
      pool: (poolId) => call('get', poolUrl(poolId)),
      createPool: (payload) => call('post', POOLS_URL, { payload }),
      updatePool: (poolId, payload) => call('patch', poolUrl(poolId), { payload }),
      candidates: (query) => call('get', CANDIDATES_URL, { query }),
      addItem: (poolId, payload) => call('post', itemsUrl(poolId), { payload }),
      updateItem: (poolId, productKey, payload) =>
        call('patch', itemUrl(poolId, productKey), { payload }),
      removeItem: (poolId, productKey) => call('delete', itemUrl(poolId, productKey)),
    };
  }, [getProvider]);
}

export type ReadStatus = 'loading' | 'ready' | 'failed' | 'forbidden' | 'missing';

export interface Read<T> {
  readonly status: ReadStatus;
  /** The last answer; it stays while the next one is awaited and goes when a read fails. */
  readonly data: T | undefined;
  /** When `data` arrived (epoch ms). */
  readonly at: number;
  readonly reload: () => void;
}

interface Answer<T> {
  readonly key: string;
  readonly status: Exclude<ReadStatus, 'loading'>;
  readonly data: T | undefined;
  readonly at: number;
}

function failureOf(cause: unknown): Answer<never>['status'] {
  const code = codeOf(cause);
  if (code === 10403) return 'forbidden';
  return code === 30701 ? 'missing' : 'failed';
}

/** One GET, sent again when `url` or `query` (compared by value) changes and on `reload`. */
export function useRead<T extends BaseRecord>(
  url: string,
  query: Readonly<Record<string, string | number | undefined>> = {},
): Read<T> {
  const getProvider = useDataProvider();
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<Answer<T>>();
  const queryKey = JSON.stringify(query);
  const key = JSON.stringify([url, queryKey, attempt]);

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    const settle = (status: Answer<T>['status'], data: T | undefined) => {
      if (!current) return;
      const at = Date.now();
      setAnswer({ key: JSON.stringify([url, queryKey, attempt]), status, data, at });
    };
    custom<T>({ url, method: 'get', query: JSON.parse(queryKey) as object }).then(
      (response) => settle('ready', response.data),
      (cause: unknown) => settle(failureOf(cause), undefined),
    );
    return () => {
      current = false;
    };
  }, [getProvider, url, queryKey, attempt]);

  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  return {
    status: answer?.key === key ? answer.status : 'loading',
    data: answer?.data,
    at: answer?.at ?? 0,
    reload,
  };
}

// The product pool of a product list: chosen from the active pools by name; when they cannot be read,
// whatever the reason, its number is typed instead.
import { useDataProvider } from '@refinedev/core';
import type { Schema } from '@couli/contracts-ts';
import { Input, Select } from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { POOLS_URL, type Pool } from '../../pools/model.ts';
import { LIST_PAGE_SIZE } from '../model.ts';
import { Field, RawValue, inputProps } from './Field.tsx';

const t = homeConfigTexts.slots.products;

/** All active pools; undefined while they are read, null when that failed. */
function useActivePools(): readonly Pool[] | null | undefined {
  const getProvider = useDataProvider();
  const [pools, setPools] = useState<readonly Pool[] | null>();
  useEffect(() => {
    let live = true;
    const read = async (): Promise<readonly Pool[]> => {
      const custom = getProvider().custom;
      if (custom === undefined) throw new Error('Missing custom data provider');
      const collected: Pool[] = [];
      for (let page = 1; ; page += 1) {
        const { data } = await custom<Schema<'AdminProductPoolList'>>({
          url: POOLS_URL,
          method: 'get',
          query: { status: 'active', page, page_size: LIST_PAGE_SIZE },
        });
        collected.push(...data.items);
        if (data.items.length === 0 || collected.length >= data.total) return collected;
      }
    };
    void read().then(
      (all) => {
        if (live) setPools(all);
      },
      () => {
        if (live) setPools(null);
      },
    );
    return () => {
      live = false;
    };
  }, [getProvider]);
  return pools;
}

export function PoolPicker({
  value,
  error,
  onChange,
}: {
  readonly value: unknown;
  readonly error: string | undefined;
  readonly onChange: (value: string | undefined) => void;
}): ReactElement {
  const pools = useActivePools();
  return (
    <Field
      label={t.fields.pool_id}
      required
      error={error}
      hint={pools === null ? t.poolFailed : undefined}
    >
      {(id, describedBy) =>
        value !== undefined && typeof value !== 'string' ? (
          <RawValue value={value} />
        ) : pools === null ? (
          <Input
            {...inputProps(id, describedBy)}
            value={value ?? ''}
            onChange={(event) => onChange(event.target.value.trim())}
          />
        ) : (
          // A pool that is not in the list (disabled since) shows as its number.
          <Select<string>
            {...inputProps(id, describedBy)}
            aria-label={t.fields.pool_id}
            value={value ?? null}
            placeholder={t.poolNone}
            showSearch
            optionFilterProp="label"
            loading={pools === undefined}
            virtual={false}
            options={(pools ?? []).map((pool) => ({
              value: pool.pool_id,
              label: t.pool(pool.name, pool.pool_id),
            }))}
            onChange={onChange}
          />
        )
      }
    </Field>
  );
}

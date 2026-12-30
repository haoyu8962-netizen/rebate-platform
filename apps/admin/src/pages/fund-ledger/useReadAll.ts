// 把一个分页列表读完（每页取契约允许的最大条数，逐页读）：核对重复、整批汇总这类要「全部」才算数的地方用。
// 任何一页失败，翻页期间总数变了（前面的行少了一条，后面的行就会顶到已读过的页里，漏掉），或读到的条数与
// 总数对不上，都算没读成，不给出部分结果。
// `url` 为 undefined 时不读；条件或 `attempt` 变了就重读，旧条件的答复不会当成新条件的结果。
import { useDataProvider, type BaseRecord } from '@refinedev/core';
import { useEffect, useState } from 'react';

/** The most one read gives (contract page_size). */
const PAGE_MAX = 200;

interface Page<Row> extends BaseRecord {
  readonly items: readonly Row[];
  readonly total: number;
}

export type ReadAll<Row> =
  | { readonly status: 'idle' | 'loading' | 'failed' }
  | { readonly status: 'ready'; readonly rows: readonly Row[] };

export function useReadAll<Row extends object>(
  url: string | undefined,
  query: Readonly<Record<string, string>>,
  /** The field that identifies a row. */
  idKey: keyof Row,
  attempt: number,
): ReadAll<Row> {
  const getProvider = useDataProvider();
  const [answer, setAnswer] = useState<{ readonly key: string; readonly read: ReadAll<Row> }>();
  // The query is compared by value: a new object with the same parameters is not a new read.
  const queryKey = JSON.stringify(query);
  const key = JSON.stringify([url, queryKey, attempt]);

  useEffect(() => {
    if (url === undefined) return undefined;
    let current = true;
    const readKey = JSON.stringify([url, queryKey, attempt]);
    const readPages = async (): Promise<readonly Row[]> => {
      const custom = getProvider().custom;
      if (custom === undefined) throw new Error('Missing custom data provider');
      const rows = new Map<Row[keyof Row], Row>();
      let total: number | undefined;
      for (let page = 1; ; page += 1) {
        const { data } = await custom<Page<Row>>({
          url,
          method: 'get',
          query: {
            page,
            page_size: PAGE_MAX,
            ...(JSON.parse(queryKey) as Record<string, string>),
          },
        });
        total ??= data.total;
        if (data.total !== total) throw new Error('The list changed while it was read');
        for (const row of data.items) rows.set(row[idKey], row);
        const last = page * PAGE_MAX >= data.total;
        if (last ? rows.size !== data.total : data.items.length === 0 || !current)
          throw new Error('Incomplete list');
        if (last) return [...rows.values()];
      }
    };
    readPages().then(
      (rows) => {
        if (current) setAnswer({ key: readKey, read: { status: 'ready', rows } });
      },
      () => {
        if (current) setAnswer({ key: readKey, read: { status: 'failed' } });
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, url, queryKey, idKey, attempt]);

  if (url === undefined) return { status: 'idle' };
  return answer?.key === key ? answer.read : { status: 'loading' };
}

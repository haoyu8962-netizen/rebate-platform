// 抽屉里的分页列表：打开时才读，翻页与【重试】各请求一次；旧回答不再显示。
import { useDataProvider } from '@refinedev/core';
import type { TablePaginationConfig } from 'antd';
import { useEffect, useState } from 'react';

const PAGE_SIZE = 10;

export interface PagedList<Row> {
  readonly status: 'loading' | 'ready' | 'failed';
  readonly items: readonly Row[];
  /** undefined 直到第一次读到。 */
  readonly total: number | undefined;
  readonly page: number;
  readonly pageSize: number;
  /** 按当前页重读（写成功或结果未知之后）。 */
  reload(): void;
  /** 回到第 1 页重读（新登记的排在最前）。 */
  restart(): void;
  onChange(pagination: TablePaginationConfig): void;
}

export function usePagedList<Row>(url: string): PagedList<Row> {
  const getProvider = useDataProvider();
  const [status, setStatus] = useState<PagedList<Row>['status']>('loading');
  const [items, setItems] = useState<readonly Row[]>([]);
  const [total, setTotal] = useState<number>();
  const [read, setRead] = useState({ page: 1 });

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<{ items: Row[]; total: number }>({
      url,
      method: 'get',
      query: { page: read.page, page_size: PAGE_SIZE },
    }).then(
      (response) => {
        if (!current) return;
        setItems(response.data.items);
        setTotal(response.data.total);
        setStatus('ready');
      },
      () => {
        if (current) setStatus('failed');
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, url, read]);

  const start = (page: number) => {
    setStatus('loading');
    setRead({ page });
  };

  return {
    status,
    items,
    total,
    page: read.page,
    pageSize: PAGE_SIZE,
    reload: () => start(read.page),
    restart: () => start(1),
    onChange: (pagination) => {
      const page = pagination.current ?? read.page;
      if (page !== read.page) start(page);
    },
  };
}

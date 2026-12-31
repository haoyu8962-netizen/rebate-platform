// 三个只读列表共用的读取与三态（加载中 / 出错可重试 / 空列表 / 无权限）。每次读取只发一个 GET；
// 读取失败时不保留上一次的行（再查失败不显示旧数据）。
import { useDataProvider } from '@refinedev/core';
import {
  Card,
  Flex,
  Table,
  Typography,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import {
  TABLE_CARD_STYLES,
  TABLE_TOOLBAR_STYLE,
  edgePadded,
  tablePreset,
} from '../../components/table-preset/index.ts';
import { VisuallyHidden } from '../../components/visually-hidden/index.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import { componentsTexts } from '../../texts/components.ts';
import { PAGE_SIZE, codeOf } from './model.ts';

type ListStatus = 'loading' | 'ready' | 'failed' | 'forbidden';

interface Page<Row> {
  readonly items: readonly Row[];
  readonly total: number;
}

export interface PagedRead<Row> {
  readonly status: ListStatus;
  readonly data: Page<Row> | undefined;
  readonly page: number;
  /** Reads the same page again (【重试】, or after new filters were applied). */
  readonly reload: () => void;
  /** Goes to page 1 (and reads it). */
  readonly restart: () => void;
  readonly goTo: (page: number) => void;
}

/**
 * Reads `url` page by page under the filter parameters `filters` (page and page_size added),
 * starting at `initialPage` (a page restored from the address, X-1). `unusable` (a stable function)
 * names an answer whose rows cannot be relied on: it is shown as a failed read.
 */
export function usePagedRead<Row>(
  url: string,
  filters: Readonly<Record<string, string>>,
  initialPage = 1,
  unusable?: (rows: readonly Row[]) => boolean,
): PagedRead<Row> {
  const filterKey = JSON.stringify(filters);
  const getProvider = useDataProvider();
  const [page, setPage] = useState(initialPage);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ListStatus>('loading');
  const [data, setData] = useState<Page<Row>>();

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    const query = {
      page,
      page_size: PAGE_SIZE,
      ...(JSON.parse(filterKey) as Record<string, string>),
    };
    custom<Page<Row>>({ url, method: 'get', query }).then(
      (response) => {
        if (!current) return;
        if (unusable?.(response.data.items) === true) {
          setData(undefined);
          setStatus('failed');
          return;
        }
        setData({ items: response.data.items, total: response.data.total });
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        // A failed read never keeps the rows of an earlier answer on screen.
        setData(undefined);
        setStatus(codeOf(cause) === 10403 ? 'forbidden' : 'failed');
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, url, filterKey, page, attempt, unusable]);

  const reload = useCallback(() => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  }, []);
  const restart = useCallback(() => {
    setStatus('loading');
    setPage(1);
    setAttempt((value) => value + 1);
  }, []);
  const goTo = useCallback((next: number) => {
    setStatus('loading');
    setPage(next);
  }, []);
  return { status, data, page, reload, restart, goTo };
}

/** A two-line time as the last column: the room for the date plus the card's edge. */
export const LAST_TIME_WIDTH = 112;

export interface PagedCardProps<Row> {
  readonly read: PagedRead<Row>;
  /** The FilterCard above the table's card. */
  readonly filter: ReactElement;
  /** What the list holds, for the empty, failed and forbidden texts. */
  readonly name: string;
  readonly rowKey: keyof Row & string;
  readonly columns: TableColumnsType<Row>;
  readonly filtered: boolean;
  readonly onReset: () => void;
  /** One line between the filter and the table. */
  readonly note?: string | undefined;
}

/** A tab: the filter card, then the card of the table or its forbidden / failed / first-load state. */
export function PagedCard<Row extends object>({
  read,
  filter,
  name,
  rowKey,
  columns,
  filtered,
  onReset,
  note,
}: PagedCardProps<Row>): ReactElement {
  const loadingClock = useLoadingClock();
  const { status, data, page } = read;

  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === page) return;
    read.goTo(pagination.current);
  };

  let body: ReactElement;
  if (status === 'forbidden') {
    body = <Forbidden name={name} />;
  } else if (status === 'failed') {
    body = <ListFailed name={name} onRetry={read.reload} />;
  } else if (data === undefined) {
    body = (
      <div style={TABLE_TOOLBAR_STYLE}>
        <FirstLoad />
      </div>
    );
  } else {
    body = (
      <>
        {status === 'loading' ? (
          <VisuallyHidden role="status">{componentsTexts.listState.loading}</VisuallyHidden>
        ) : null}
        <Table<Row>
          {...tablePreset({
            total: data.total,
            pagination: { current: page, pageSize: PAGE_SIZE },
          })}
          rowKey={rowKey}
          columns={edgePadded(columns)}
          dataSource={data.items as Row[]}
          loading={delayedLoading(status === 'loading', loadingClock)}
          locale={{ emptyText: <ListEmpty name={name} filtered={filtered} onReset={onReset} /> }}
          onChange={changePage}
        />
      </>
    );
  }
  return (
    <Flex vertical gap={16}>
      {filter}
      {note === undefined ? null : <Typography.Text type="secondary">{note}</Typography.Text>}
      <Card styles={TABLE_CARD_STYLES}>{body}</Card>
    </Flex>
  );
}

// One read-only list of the user detail tabs: GET <url>?user_id=…&page=…&page_size=… through the
// data provider, page-number pagination and the three states of AdmUserDetailTabStates (loading,
// failed with 【重试】 that resends only this list, empty) plus no permission on 10403. Mounted
// only once its tab is opened, and keyed by the user (a new user never sees old rows).
import { useDataProvider } from '@refinedev/core';
import { Card, Table, type TableColumnsType, type TablePaginationConfig } from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import {
  FirstLoad,
  Forbidden,
  ListEmpty,
  ListFailed,
} from '../../../components/list-state/index.ts';
import {
  TABLE_CARD_STYLES,
  edgePadded,
  tablePreset,
} from '../../../components/table-preset/index.ts';
import { delayedLoading, useLoadingClock } from '../../../motion.ts';
import { usersTexts } from '../../../texts/users.ts';
import { TAB_PAGE_SIZE, tabFailureOf } from './model.ts';

export interface TabListCopy {
  readonly name: string;
  readonly label: string;
  readonly failedTitle: string;
  readonly forbiddenTitle: string;
  readonly empty: string;
}

interface ListPage<Row> {
  readonly items: readonly Row[];
  readonly total: number;
}

export interface TabListProps<Row> {
  readonly url: string;
  readonly userId: string;
  readonly copy: TabListCopy;
  readonly columns: TableColumnsType<Row>;
  readonly rowKey: (row: Row) => string;
  readonly page: number;
  readonly onPageChange: (page: number) => void;
}

type Status = 'loading' | 'ready' | 'failed' | 'forbidden';

export function TabList<Row extends object>({
  url,
  userId,
  copy,
  columns,
  rowKey,
  page,
  onPageChange,
}: TabListProps<Row>): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Status>('loading');
  const [data, setData] = useState<ListPage<Row>>();

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<ListPage<Row>>({
      url,
      method: 'get',
      query: { user_id: userId, page, page_size: TAB_PAGE_SIZE },
    }).then(
      (response) => {
        if (!current) return;
        setData(response.data);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        setData(undefined);
        setStatus(tabFailureOf(cause));
      },
    );
    return () => {
      // A newer page (or leaving the tab) drops this answer.
      current = false;
    };
  }, [getProvider, url, userId, page, attempt]);

  const retry = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === page) return;
    // The rows stay under a loading layer until the new page answers (规划/03 §9.2).
    setStatus('loading');
    onPageChange(pagination.current);
  };

  let body: ReactElement;
  if (status === 'loading' && data === undefined) body = <FirstLoad rows={6} />;
  else if (status === 'forbidden')
    body = (
      <Forbidden
        name={copy.name}
        title={copy.forbiddenTitle}
        description={usersTexts.forbiddenDescription}
      />
    );
  else if (status === 'failed' || data === undefined)
    body = <ListFailed name={copy.name} title={copy.failedTitle} onRetry={retry} />;
  else if (data.total === 0) body = <ListEmpty name={copy.name} description={copy.empty} />;
  else
    return (
      <Card styles={TABLE_CARD_STYLES}>
        <Table<Row>
          aria-label={copy.label}
          rowKey={rowKey}
          columns={edgePadded(columns)}
          dataSource={data.items}
          loading={delayedLoading(status === 'loading', loadingClock)}
          {...tablePreset({
            total: data.total,
            pagination: { current: page, pageSize: TAB_PAGE_SIZE },
          })}
          onChange={changePage}
        />
      </Card>
    );
  return <Card>{body}</Card>;
}

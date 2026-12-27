// The stored versions of one key, newest first; 【回滚】 on an earlier one asks the page to confirm.
import { useDataProvider } from '@refinedev/core';
import { Button, Drawer, Flex, Table, Tag, Tooltip, Typography, type TableColumnsType } from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { DRAWER, drawerWidth } from '../../components/dialog/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { ROW_ACTION, COL, tablePreset, timeColumn } from '../../components/table-preset/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { dictItemsTexts } from '../../texts/dict-items.ts';
import {
  DICT_VERSIONS_URL,
  PAGE_SIZE,
  beijingTime,
  type DictItem,
  type DictVersionPage,
  type DictVersionRow,
} from './model.ts';

const t = dictItemsTexts.versions;

export interface VersionsDrawerProps {
  readonly item: DictItem;
  /** Why nothing can be rolled back now; undefined when it can. */
  readonly blocked: string | undefined;
  /** The rollback is offered (the account may write this class). */
  readonly writable: boolean;
  /** Changes when the versions have to be read again. */
  readonly attempt: number;
  readonly onClose: () => void;
  readonly onRollback: (row: DictVersionRow) => void;
}

export function VersionsDrawer({
  item,
  blocked,
  writable,
  attempt,
  onClose,
  onRollback,
}: VersionsDrawerProps): ReactElement {
  const getProvider = useDataProvider();
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed' | 'forbidden'>('loading');
  const [data, setData] = useState<DictVersionPage>();

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<DictVersionPage>({
      url: DICT_VERSIONS_URL,
      method: 'get',
      query: { key: item.key, page, page_size: PAGE_SIZE },
    }).then(
      (response) => {
        if (!current) return;
        setData(response.data);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        setData(undefined);
        setStatus(cause instanceof AdminApiError && cause.code === 10403 ? 'forbidden' : 'failed');
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, item.key, page, retry, attempt]);

  const action = (row: DictVersionRow) => {
    if (!writable || row.version === item.version) return null;
    const reason = blocked ?? (row.text === item.text ? t.same : undefined);
    return (
      <Tooltip title={reason}>
        <Button
          {...ROW_ACTION}
          danger
          disabled={reason !== undefined}
          aria-label={t.rollbackName(row.version)}
          onClick={() => onRollback(row)}
        >
          {t.rollback}
        </Button>
      </Tooltip>
    );
  };
  const columns: TableColumnsType<DictVersionRow> = [
    {
      key: 'version',
      title: t.version,
      width: 104,
      render: (_, row) => (
        <Flex gap={4} align="center">
          {row.version}
          {row.version === item.version ? (
            <Tag bordered={false} color="success" style={{ marginInlineEnd: 0 }}>
              {t.current}
            </Tag>
          ) : null}
        </Flex>
      ),
    },
    {
      key: 'text',
      title: t.text,
      render: (_, row) =>
        row.text === null ? (
          <Typography.Text type="secondary">{dictItemsTexts.usesDefault}</Typography.Text>
        ) : (
          <Typography.Text style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {row.text}
          </Typography.Text>
        ),
    },
    {
      key: 'author',
      title: t.author,
      width: COL.id,
      render: (_, row) => <IdText value={row.created_by} />,
    },
    {
      key: 'time',
      title: t.time,
      ...timeColumn<DictVersionRow>(),
      render: (_, row) => beijingTime(row.created_at),
    },
    { key: 'actions', title: t.actions, width: COL.action1, render: (_, row) => action(row) },
  ];

  let body: ReactElement;
  if (status === 'forbidden') body = <Forbidden name={t.name} />;
  else if (status === 'failed')
    body = (
      <ListFailed
        name={t.name}
        onRetry={() => {
          setStatus('loading');
          setRetry((value) => value + 1);
        }}
      />
    );
  else if (data === undefined) body = <FirstLoad />;
  else
    body = (
      <Table<DictVersionRow>
        {...tablePreset({
          minWidth: 640,
          total: data.total,
          pagination: { current: page, pageSize: PAGE_SIZE, onChange: setPage },
        })}
        rowKey="version"
        columns={columns}
        dataSource={data.items}
        locale={{ emptyText: <ListEmpty name={t.name} description={t.empty} /> }}
      />
    );

  return (
    <Drawer
      open
      title={t.title}
      placement="right"
      width={drawerWidth(DRAWER.table)}
      rootStyle={{ outline: 'none' }}
      onClose={onClose}
    >
      <Flex vertical gap={16}>
        <Typography.Text strong style={{ overflowWrap: 'anywhere' }}>
          {item.key}
        </Typography.Text>
        {body}
      </Flex>
    </Drawer>
  );
}

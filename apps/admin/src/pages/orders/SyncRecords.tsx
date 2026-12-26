// Sync records of the order list (design-hifi AdmOrderSyncRecords; design/specs/admin-orders.md
// §1, §2; CT-24n adminListOrderSyncs): read only when 【同步记录】 is pressed, server pages
// (page / page_size only), newest first as the server gives them. Each row shows the status (the
// console dictionary name, else the code), the platform, the time window in Beijing time or the
// order numbers (the first one, all of them behind 「等 N 个」), the counts, who asked and when
// (Beijing time).
import { useDataProvider } from '@refinedev/core';
import {
  Button,
  Flex,
  Modal,
  Popover,
  Table,
  Typography,
  theme,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS } from '../../components/dialog/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import { COL, tablePreset, timeColumn } from '../../components/table-preset/index.ts';
import { ordersTexts } from '../../texts/orders.ts';
import {
  SYNCS_URL,
  SYNC_PAGE_SIZE,
  SYNC_TAGS,
  beijingMinute,
  beijingTime,
  failureOf,
  platformLabel,
  syncFilterName,
  syncModeName,
  type SyncItem,
  type SyncPage,
} from './model.ts';

const t = ordersTexts.sync;
const dash = ordersTexts.dash;

type Status = 'loading' | 'ready' | 'failed' | 'forbidden';

export function SyncRecords({ onClose }: { readonly onClose: () => void }): ReactElement {
  const getProvider = useDataProvider();
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Status>('loading');
  const [data, setData] = useState<SyncPage>();

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<SyncPage>({
      url: SYNCS_URL,
      method: 'get',
      query: { page, page_size: SYNC_PAGE_SIZE },
    }).then(
      (response) => {
        if (!current) return;
        setData(response.data);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        setData(undefined);
        setStatus(failureOf(cause) === 'forbidden' ? 'forbidden' : 'failed');
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, page, attempt]);

  const retry = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === page) return;
    setStatus('loading');
    setPage(pagination.current);
  };

  const columns: TableColumnsType<SyncItem> = [
    {
      key: 'status',
      title: t.columns.status,
      width: 88,
      render: (_, row) => <StatusTag value={row.status} mapping={SYNC_TAGS} />,
    },
    {
      key: 'platform',
      title: t.columns.platform,
      width: 80,
      render: (_, row) => platformLabel(row.platform),
    },
    {
      key: 'mode',
      title: t.columns.mode,
      width: 88,
      render: (_, row) => syncModeName(row.mode),
    },
    {
      key: 'target',
      title: t.columns.target,
      render: (_, row) => <Target row={row} />,
    },
    {
      key: 'counts',
      title: t.columns.counts,
      align: 'right',
      width: COL.money,
      render: (_, row) => t.counts(row.fetched_count, row.stored_count),
    },
    {
      key: 'requestedBy',
      title: t.columns.requestedBy,
      width: COL.idNoCopy,
      ellipsis: true,
      render: (_, row) => row.requested_by_name ?? dash,
    },
    {
      key: 'createdAt',
      title: t.columns.createdAt,
      ...timeColumn<SyncItem>('two-line'),
      render: (_, row) => beijingTime(row.created_at),
    },
    {
      key: 'finishedAt',
      title: t.columns.finishedAt,
      ...timeColumn<SyncItem>('two-line'),
      render: (_, row) => beijingTime(row.finished_at),
    },
  ];

  let body: ReactElement;
  if (status === 'forbidden') {
    body = (
      <Forbidden
        name={t.recordsName}
        title={t.recordsForbidden}
        description={ordersTexts.forbiddenDescription}
      />
    );
  } else if (status === 'failed') {
    body = <ListFailed name={t.recordsName} onRetry={retry} />;
  } else if (status === 'loading' || data === undefined) {
    body = <FirstLoad rows={6} />;
  } else if (data.items.length === 0) {
    body = <ListEmpty name={t.recordsName} />;
  } else {
    body = (
      <Table<SyncItem>
        rowKey="sync_id"
        columns={columns}
        dataSource={data.items}
        {...tablePreset({
          minWidth: 960,
          pagination: { current: page, pageSize: SYNC_PAGE_SIZE, total: data.total },
        })}
        onChange={changePage}
      />
    );
  }

  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.wide}
      styles={{ body: DIALOG_BODY }}
      title={t.recordsTitle}
      destroyOnHidden
      onCancel={onClose}
      footer={[
        <Button key="close" onClick={onClose}>
          {t.close}
        </Button>,
      ]}
    >
      {body}
    </Modal>
  );
}

/** What the request covers: the window with its status filter, or the order numbers. */
function Target({ row }: { readonly row: SyncItem }): ReactElement {
  const { token } = theme.useToken();
  const code = {
    fontFamily: token.fontFamilyCode,
    fontSize: token.fontSizeSM,
    wordBreak: 'break-all',
  } as const;
  if (row.mode !== 'order_nos' || row.order_nos === null)
    return (
      <Flex vertical>
        <span>
          {row.from === null && row.to === null
            ? dash
            : t.window(beijingMinute(row.from), beijingMinute(row.to))}
        </span>
        {row.status_filter === null ? null : (
          <Typography.Text type="secondary" title={row.status_filter}>
            {syncFilterName(row.status_filter)}
          </Typography.Text>
        )}
      </Flex>
    );
  const [first, ...others] = row.order_nos;
  return (
    <Flex align="center" gap={8} wrap>
      <span style={code}>{first ?? dash}</span>
      {others.length === 0 ? null : (
        <Popover
          trigger="click"
          title={t.allOrderNos}
          content={
            <Flex vertical gap={4} style={{ maxHeight: 240, overflowY: 'auto' }}>
              {row.order_nos.map((one) => (
                <span key={one} style={code}>
                  {one}
                </span>
              ))}
            </Flex>
          }
        >
          <Button type="link" size="small" style={{ paddingInline: 0 }}>
            {t.moreOrderNos(row.order_nos.length)}
          </Button>
        </Popover>
      )}
    </Flex>
  );
}

// The product pools (/pools, adminListProductPools), newest first, a tab per status. A pool opens on
// its own page; creating and editing one happens in a dialog here.
import { PlusOutlined } from '@ant-design/icons';
import { Button, Card, Flex, Table, message, theme, type TableColumnsType } from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { Link } from 'react-router';
import type { Schema } from '@couli/contracts-ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { StatusTabs } from '../../components/status-tabs/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  COL,
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { FROM_LIST, useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { poolsTexts as t } from '../../texts/pools.ts';
import { useRead } from './api.ts';
import {
  PAGE_SIZE,
  PERMISSION,
  POOLS_URL,
  POOL_STATUS,
  POOL_STATUSES,
  beijingTime,
  detailPath,
  lastPageBefore,
  pageOf,
  statusIn,
  type Pool,
  type PoolStatus,
} from './model.ts';
import { PoolDialog } from './PoolDialog.tsx';
import { useOpener } from './useOpener.ts';

export interface PoolsPageProps {
  readonly access: AccessControl;
}

export function PoolsPage({ access }: PoolsPageProps): ReactElement {
  if (access.can(PERMISSION)) return <PoolList />;
  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.title} />
      <Card>
        <Forbidden name={t.object} />
      </Card>
    </Flex>
  );
}

const ADDRESS = { keys: ['status', 'page'] } as const;
const ALL = 'all';

interface Query {
  readonly status: PoolStatus | undefined;
  readonly page: number;
}

function PoolList(): ReactElement {
  const { token } = theme.useToken();
  const clock = useLoadingClock();
  const address = useListAddress(ADDRESS);
  const [query, setQuery] = useState<Query>(() => ({
    status: statusIn(POOL_STATUSES, address.initial['status']),
    page: pageOf(address.initial['page']),
  }));
  const { status, data, reload } = useRead<Schema<'AdminProductPoolList'>>(POOLS_URL, {
    status: query.status,
    page: query.page,
    page_size: PAGE_SIZE,
  });
  /** The dialog: a pool to edit, or `new`. */
  const [open, setOpen] = useState<Pool | 'new'>();
  const [toast, toastHolder] = message.useMessage();
  const opener = useOpener();

  useEffect(() => {
    address.write({
      status: query.status,
      page: query.page > 1 ? String(query.page) : undefined,
    });
  }, [address, query]);
  useRestoreScroll(status === 'ready');

  if (status === 'ready' && data !== undefined) {
    const last = lastPageBefore(query.page, data.items.length, data.total);
    if (last !== undefined) setQuery({ ...query, page: last });
  }

  const openDialog = (target: Pool | 'new') => {
    opener.remember();
    setOpen(target);
  };
  const close = () => {
    setOpen(undefined);
    opener.restore();
  };

  const columns: TableColumnsType<Pool> = [
    {
      key: 'id',
      title: t.columns.id,
      width: COL.id,
      render: (_, pool) => <IdText value={pool.pool_id} />,
    },
    {
      key: 'name',
      title: t.columns.name,
      ellipsis: true,
      render: (_, pool) => <span title={pool.name}>{pool.name}</span>,
    },
    {
      key: 'status',
      title: t.columns.status,
      width: COL.status,
      render: (_, pool) => <StatusTag value={pool.status} mapping={POOL_STATUS} />,
    },
    {
      key: 'created',
      title: t.columns.created,
      ...timeColumn<Pool>('full'),
      render: (_, pool) => beijingTime(pool.created_at),
    },
    {
      key: 'updated',
      title: t.columns.updated,
      ...timeColumn<Pool>('full'),
      render: (_, pool) => beijingTime(pool.updated_at),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<Pool>(2, (pool) => (
        <>
          <Link to={detailPath(pool.pool_id)} state={FROM_LIST} aria-label={t.viewOf(pool.name)}>
            {t.view}
          </Link>
          <Button
            {...ROW_ACTION}
            autoInsertSpace={false}
            aria-label={t.editOf(pool.name)}
            onClick={() => openDialog(pool)}
          >
            {t.edit}
          </Button>
        </>
      )),
    },
  ];

  let body: ReactElement;
  if (status === 'forbidden') body = <Forbidden name={t.object} />;
  else if (status === 'failed' || status === 'missing')
    body = <ListFailed name={t.object} onRetry={reload} />;
  else if (data === undefined)
    body = (
      <div style={{ padding: token.padding }}>
        <FirstLoad rows={6} />
      </div>
    );
  else
    body = (
      <Table<Pool>
        {...tablePreset({
          total: data.total,
          pagination: {
            current: query.page,
            pageSize: PAGE_SIZE,
            onChange: (page) => setQuery({ ...query, page }),
          },
        })}
        rowKey="pool_id"
        columns={edgePadded(columns)}
        dataSource={data.items}
        loading={delayedLoading(status === 'loading', clock)}
        locale={{
          emptyText: (
            <ListEmpty
              name={t.object}
              filtered={query.status !== undefined}
              onReset={() => setQuery({ status: undefined, page: 1 })}
            />
          ),
        }}
      />
    );

  return (
    <Flex vertical gap={16}>
      {toastHolder}
      <PageHeader
        title={t.title}
        extra={
          status === 'forbidden' ? null : (
            <Button
              type="primary"
              icon={<PlusOutlined aria-hidden />}
              onClick={() => openDialog('new')}
            >
              {t.form.create}
            </Button>
          )
        }
      />
      <Card styles={TABLE_CARD_STYLES}>
        <StatusTabs
          activeKey={query.status ?? ALL}
          onChange={(key) => setQuery({ status: statusIn(POOL_STATUSES, key), page: 1 })}
          items={[
            { key: ALL, label: t.allTab },
            ...POOL_STATUSES.map((key) => ({ key, label: POOL_STATUS[key].label })),
          ]}
        />
        {body}
      </Card>
      {open === undefined ? null : (
        <PoolDialog
          pool={open === 'new' ? undefined : open}
          onClose={close}
          onStale={reload}
          onSaved={(saved) => {
            close();
            void toast.success(
              open === 'new' ? t.form.created(saved.name) : t.form.saved(saved.name),
            );
            // The newest pool comes first.
            if (open === 'new' && query.page !== 1) setQuery({ ...query, page: 1 });
            else reload();
          }}
        />
      )}
    </Flex>
  );
}

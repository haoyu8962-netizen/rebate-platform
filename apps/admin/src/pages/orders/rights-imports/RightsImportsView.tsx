// 维权/违规导入, a part of 订单查询 (/orders?view=rights-imports): the import tasks newest first as the
// server gives them, 【新建导入】 and one task's result. Opened with order.claim only.
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Flex,
  Table,
  message,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import {
  FirstLoad,
  Forbidden,
  ListEmpty,
  ListFailed,
} from '../../../components/list-state/index.ts';
import { PageHeader } from '../../../components/page-header/index.ts';
import { PlannedPage, plannedButtonProps, usePlanned } from '../../../components/planned/index.ts';
import { StatusTag } from '../../../components/status-tag/index.ts';
import {
  COL,
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../../components/table-preset/index.ts';
import { useBackToList } from '../../../layout/list-memory.tsx';
import { delayedLoading, useLoadingClock } from '../../../motion.ts';
import type { AccessControl } from '../../../providers/access-control/index.ts';
import { ordersTexts } from '../../../texts/orders.ts';
import { beijingTime, failureOf, platformLabel } from '../model.ts';
import { ImportDialog } from './ImportDialog.tsx';
import { ImportDrawer } from './ImportDrawer.tsx';
import {
  IMPORT_STATUS,
  PAGE_SIZE,
  RIGHTS_IMPORTS_URL,
  canImport,
  kindName,
  type ImportPage,
  type ImportSummary,
} from './model.ts';

const t = ordersTexts.rightsImports;
/** Wide enough for the title or a five-digit count; the submitter takes the room left. */
const COUNT = { short: 64, long: 88 };

type Status = 'loading' | 'ready' | 'failed' | 'forbidden';

export function RightsImportsView({ access }: { readonly access: AccessControl }): ReactElement {
  const back = useBackToList('/orders');
  const listPlanned = usePlanned('adminListRightsImports');
  if (listPlanned) return <PlannedPage title={t.title} />;
  // Without order.view the orders page is not theirs to go back to.
  const header = access.can('order.view') ? { label: t.back, onClick: back } : undefined;
  if (!canImport(access))
    return (
      <Flex vertical gap={16}>
        <PageHeader title={t.title} {...(header === undefined ? {} : { back: header })} />
        <Card>
          <Forbidden name={t.name} description={t.forbidden} />
        </Card>
      </Flex>
    );
  return <ImportList access={access} back={header} />;
}

function ImportList({
  access,
  back,
}: {
  readonly access: AccessControl;
  readonly back: { readonly label: string; readonly onClick: () => void } | undefined;
}): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const createPlanned = usePlanned('adminCreateRightsImport');
  const detailPlanned = usePlanned('adminGetRightsImport');
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Status>('loading');
  const [data, setData] = useState<ImportPage>();
  const [creating, setCreating] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [shown, setShown] = useState<string>();
  const [toast, toastHolder] = message.useMessage();

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<ImportPage>({
      url: RIGHTS_IMPORTS_URL,
      method: 'get',
      query: { page, page_size: PAGE_SIZE },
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

  const read = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };
  /** The newest task is on the first page. */
  const readFirst = () => {
    setPage(1);
    read();
  };
  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === page) return;
    setStatus('loading');
    setPage(pagination.current);
  };

  const count = (
    key: string,
    title: string,
    value: (row: ImportSummary) => number,
    width: number = COUNT.long,
  ): TableColumnsType<ImportSummary>[number] => ({
    key,
    title,
    width,
    align: 'right',
    onCell: () => ({ style: { fontVariantNumeric: 'tabular-nums' } }),
    render: (_, row) => value(row),
  });
  const columns: TableColumnsType<ImportSummary> = [
    {
      key: 'createdAt',
      title: t.columns.createdAt,
      ...timeColumn<ImportSummary>('full'),
      width: COL.timeFull + 16,
      render: (_, row) => beijingTime(row.created_at),
    },
    { key: 'kind', title: t.columns.kind, width: 80, render: (_, row) => kindName(row.kind) },
    {
      key: 'platform',
      title: t.columns.platform,
      width: 80,
      render: (_, row) => platformLabel(row.platform),
    },
    {
      key: 'status',
      title: t.columns.status,
      width: 96,
      render: (_, row) => <StatusTag value={row.status} mapping={IMPORT_STATUS} />,
    },
    count('total', t.columns.total, (row) => row.total_rows),
    count('succeeded', t.columns.succeeded, (row) => row.succeeded_rows),
    count('failed', t.columns.failed, (row) => row.failed_rows, COUNT.short),
    count('skipped', t.columns.skipped, (row) => row.skipped_rows),
    count('duplicate', t.columns.duplicate, (row) => row.duplicate_rows, COUNT.short),
    {
      key: 'createdBy',
      title: t.columns.createdBy,
      ellipsis: true,
      render: (_, row) => row.created_by_name ?? t.creatorMissing,
    },
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<ImportSummary>(1, (row) => (
        <Button
          {...ROW_ACTION}
          {...plannedButtonProps(detailPlanned)}
          aria-label={t.viewName(beijingTime(row.created_at))}
          onClick={() => setShown(row.import_id)}
        >
          {t.view}
        </Button>
      )),
    },
  ];

  let body: ReactElement;
  if (status === 'forbidden')
    body = (
      <Card>
        <Forbidden name={t.name} description={t.forbidden} />
      </Card>
    );
  else if (status === 'failed')
    body = (
      <Card>
        <ListFailed name={t.name} onRetry={read} />
      </Card>
    );
  else if (data === undefined)
    body = (
      <Card>
        <FirstLoad rows={8} />
      </Card>
    );
  else
    body = (
      <Card styles={TABLE_CARD_STYLES}>
        <Table<ImportSummary>
          {...tablePreset({
            total: data.total,
            pagination: { current: page, pageSize: PAGE_SIZE },
          })}
          rowKey="import_id"
          columns={edgePadded(columns)}
          dataSource={data.items}
          loading={delayedLoading(status === 'loading', loadingClock)}
          locale={{ emptyText: <ListEmpty name={t.name} description={t.empty} /> }}
          onChange={changePage}
        />
      </Card>
    );

  return (
    <Flex vertical gap={16}>
      {toastHolder}
      <PageHeader
        title={t.title}
        {...(back === undefined ? {} : { back })}
        extra={
          <>
            <Button disabled={status === 'loading'} onClick={read}>
              {t.refresh}
            </Button>
            <Button
              type="primary"
              {...plannedButtonProps(createPlanned)}
              onClick={() => {
                setUnknown(false);
                setCreating(true);
              }}
            >
              {t.create}
            </Button>
          </>
        }
      />
      {unknown ? (
        <Alert
          role="alert"
          type="warning"
          showIcon
          closable
          message={t.unknownListed}
          onClose={() => setUnknown(false)}
        />
      ) : null}
      {body}
      {creating ? (
        <ImportDialog
          access={access}
          onClose={() => setCreating(false)}
          onDone={() => {
            setCreating(false);
            void toast.success(t.submitted);
            readFirst();
          }}
          onUnknown={() => {
            setUnknown(true);
            readFirst();
          }}
        />
      ) : null}
      {shown === undefined ? null : (
        <ImportDrawer key={shown} importId={shown} onClose={() => setShown(undefined)} />
      )}
    </Flex>
  );
}

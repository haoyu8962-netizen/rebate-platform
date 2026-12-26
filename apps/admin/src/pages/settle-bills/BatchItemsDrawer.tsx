// 批次明细抽屉（listAdminSettleBatchItems）：子订单 / 补记项、类型、受益人（契约只给 user_id 与
// 角色）、联盟结算佣金 B_settle 与入账金额（分 → 元，保留负号）、结果（未执行显示 pending 的字典名）、
// 跳过原因；明细类型 / 结果筛选，页码分页。批次不存在（20001）显示未找到。只读。子订单行的入账金额
// 按契约恒为 null（入账落在受益人行），显示「不适用」而不是「未入账」。
import { useDataProvider } from '@refinedev/core';
import {
  Drawer,
  Flex,
  Result,
  Select,
  Table,
  Typography,
  theme,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import type { Schema } from '@couli/contracts-ts';
import { DRAWER, drawerWidth } from '../../components/dialog/index.ts';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import { COL, tablePreset } from '../../components/table-preset/index.ts';
import { VisuallyHidden } from '../../components/visually-hidden/index.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import { componentsTexts } from '../../texts/components.ts';
import { settleBillsTexts } from '../../texts/settle-bills.ts';
import {
  ITEM_RESULT,
  ITEM_RESULTS,
  ITEM_TYPES,
  PAGE_SIZE,
  batchKindLabel,
  codeOf,
  itemAmountText,
  itemResultLabel,
  itemTypeLabel,
  itemsQuery,
  itemsUrl,
  money,
  platformLabel,
  roleLabel,
  type ItemFilters,
  type SettleBatch,
  type SettleBatchItem,
  type SettleBatchItemResultFilter,
  type SettleBatchItemType,
} from './model.ts';

const t = settleBillsTexts.items;

/** The drawer's width without its padding. */
const TABLE_WIDTH = 752;

type ItemsStatus = 'loading' | 'ready' | 'failed' | 'missing' | 'forbidden';

/** Draft of the items filter (what the selects show before 【查询】). */
interface ItemDraft {
  readonly itemType: SettleBatchItemType | undefined;
  readonly result: SettleBatchItemResultFilter | undefined;
}
const EMPTY_ITEM_DRAFT: ItemDraft = { itemType: undefined, result: undefined };

interface ItemsData {
  readonly items: readonly SettleBatchItem[];
  readonly total: number;
}

export interface BatchItemsDrawerProps {
  readonly batch: SettleBatch;
  readonly onClose: () => void;
}

export function BatchItemsDrawer({ batch, onClose }: BatchItemsDrawerProps): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const { token } = theme.useToken();
  const ids = { type: useId(), result: useId() };
  const [draft, setDraft] = useState<ItemDraft>(EMPTY_ITEM_DRAFT);
  const [filters, setFilters] = useState<ItemFilters>({});
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ItemsStatus>('loading');
  const [data, setData] = useState<ItemsData>();
  const batchId = batch.batch_id;

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<Schema<'AdminSettleBatchItemPage'>>({
      url: itemsUrl(batchId),
      method: 'get',
      query: itemsQuery(filters, page),
    }).then(
      (response) => {
        if (!current) return;
        setData({ items: response.data.items, total: response.data.total });
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        setData(undefined);
        const code = codeOf(cause);
        setStatus(code === 20001 ? 'missing' : code === 10403 ? 'forbidden' : 'failed');
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, batchId, filters, page, attempt]);

  const reload = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };
  const runQuery = () => {
    setFilters({
      ...(draft.itemType === undefined ? {} : { itemType: draft.itemType }),
      ...(draft.result === undefined ? {} : { result: draft.result }),
    });
    setPage(1);
    reload();
  };
  const reset = () => {
    setDraft(EMPTY_ITEM_DRAFT);
    setFilters({});
    setPage(1);
    reload();
  };
  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === page) return;
    setStatus('loading');
    setPage(pagination.current);
  };

  const secondary = { fontSize: token.fontSizeSM, color: token.colorTextSecondary } as const;
  const amount = { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } as const;

  const columns: TableColumnsType<SettleBatchItem> = [
    {
      key: 'order',
      title: t.columns.order,
      width: COL.id,
      render: (_, row) => <IdText value={row.order_id} />,
    },
    {
      key: 'type',
      title: t.columns.type,
      width: 104,
      render: (_, row) => itemTypeLabel(row.item_type),
    },
    {
      key: 'beneficiary',
      title: t.columns.beneficiary,
      width: COL.id,
      render: (_, row) =>
        row.user_id === null ? (
          t.noBeneficiary
        ) : (
          <Flex vertical>
            <IdText value={row.user_id} />
            {row.role === null ? null : (
              <span style={secondary} title={row.role}>
                {roleLabel(row.role)}
              </span>
            )}
          </Flex>
        ),
    },
    {
      key: 'settle',
      title: t.columns.settle,
      width: COL.money,
      align: 'right',
      render: (_, row) => (
        <span style={amount}>
          {row.b_settle_fen === null ? t.noSettle : money(row.b_settle_fen)}
        </span>
      ),
    },
    {
      key: 'amount',
      title: t.columns.amount,
      width: COL.money,
      align: 'right',
      render: (_, row) => <span style={amount}>{itemAmountText(row)}</span>,
    },
    {
      key: 'result',
      title: t.columns.result,
      render: (_, row) => (
        <Flex vertical gap={4} align="flex-start">
          <StatusTag value={row.result ?? 'pending'} mapping={ITEM_RESULT} />
          {row.skip_reason === null ? null : (
            <span style={{ ...secondary, overflowWrap: 'anywhere' }}>{row.skip_reason}</span>
          )}
        </Flex>
      ),
    },
  ];

  const filtered = filters.itemType !== undefined || filters.result !== undefined;
  let body: ReactElement;
  if (status === 'forbidden') {
    body = <Forbidden name={t.name} />;
  } else if (status === 'missing') {
    body = <Result status="warning" title={t.missing} />;
  } else if (status === 'failed') {
    body = <ListFailed name={t.name} onRetry={reload} />;
  } else if (data === undefined) {
    body = <FirstLoad />;
  } else {
    body = (
      <>
        {status === 'loading' ? (
          <VisuallyHidden role="status">{componentsTexts.listState.loading}</VisuallyHidden>
        ) : null}
        <Table<SettleBatchItem>
          {...tablePreset({
            minWidth: TABLE_WIDTH,
            total: data.total,
            pagination: { current: page, pageSize: PAGE_SIZE },
          })}
          rowKey="id"
          columns={columns}
          dataSource={data.items as SettleBatchItem[]}
          loading={delayedLoading(status === 'loading', loadingClock)}
          locale={{ emptyText: <ListEmpty name={t.name} filtered={filtered} onReset={reset} /> }}
          onChange={changePage}
        />
      </>
    );
  }

  return (
    <Drawer
      open
      width={drawerWidth(DRAWER.compare)}
      title={t.title(platformLabel(batch.platform), batchKindLabel(batch.kind))}
      onClose={onClose}
    >
      <Flex vertical gap={16}>
        <Flex align="center" gap={8} wrap>
          <Typography.Text type="secondary">{t.batchId}</Typography.Text>
          <IdText value={batchId} full />
        </Flex>
        <FilterCard
          bare
          onSubmit={runQuery}
          onReset={reset}
          dirty={draft.itemType !== filters.itemType || draft.result !== filters.result}
        >
          <FilterField label={t.filter.type} htmlFor={ids.type}>
            <Select<SettleBatchItemType>
              id={ids.type}
              value={draft.itemType ?? null}
              allowClear
              virtual={false}
              placeholder={t.filter.all}
              options={ITEM_TYPES.map((item) => ({ value: item, label: itemTypeLabel(item) }))}
              onChange={(value: SettleBatchItemType | undefined) =>
                setDraft((previous) => ({ ...previous, itemType: value ?? undefined }))
              }
            />
          </FilterField>
          <FilterField label={t.filter.result} htmlFor={ids.result}>
            <Select<SettleBatchItemResultFilter>
              id={ids.result}
              value={draft.result ?? null}
              allowClear
              virtual={false}
              placeholder={t.filter.all}
              options={ITEM_RESULTS.map((item) => ({ value: item, label: itemResultLabel(item) }))}
              onChange={(value: SettleBatchItemResultFilter | undefined) =>
                setDraft((previous) => ({ ...previous, result: value ?? undefined }))
              }
            />
          </FilterField>
        </FilterCard>
        {body}
      </Flex>
    </Drawer>
  );
}

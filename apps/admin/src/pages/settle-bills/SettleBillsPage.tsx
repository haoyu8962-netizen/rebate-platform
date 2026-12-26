// 月结账单（资源 settle-bills，菜单 资金 / 月结账单；规格 admin-settle-bills.md，F1-08d 第一段只读）：
// 账单列表 GET /admin/v1/settle-bills（账单月区间 / 账单状态筛选，页码分页），【查看】进
// settle-bills/{bill_id} 详情。持 settle.bill 或 fund.view 可看；两者都没有时本页说明无权限、不发请求。
// 合计只作展示（契约 D10-280 ③）：列里是各平台之和，按平台的拆分在展开行里。
// 后台体验 X-1：已查询的条件与页码写进地址（不新增历史记录），从详情【返回】、浏览器后退或刷新时
// 原样还原，滚动位置也还原；新进入的地址只认 awaiting_confirm（工作台卡片）。
// TODO(规划/11 §7): 下一期卡（结算数据来源、【上传结算明细】）、导出 — blocked on 契约未出
import { useDataProvider } from '@refinedev/core';
import {
  Button,
  Card,
  Checkbox,
  Flex,
  Select,
  Table,
  Tag,
  Typography,
  theme,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import type { Schema } from '@couli/contracts-ts';
import { MonthField } from '../../components/date-range/index.ts';
import { FilterCard, FilterField, errorIdOf } from '../../components/filter-card/index.ts';
import { HelpTip } from '../../components/help-tip/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { MoneyText } from '../../components/money-text/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPage, usePlanned } from '../../components/planned/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  moneyColumn,
  tablePreset,
} from '../../components/table-preset/index.ts';
import { VisuallyHidden } from '../../components/visually-hidden/index.ts';
import { FROM_LIST, useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { settleBillsTexts as t } from '../../texts/settle-bills.ts';
import {
  AWAITING_PARAM,
  BILL_STATUS,
  BILL_STATUSES,
  EMPTY_DRAFT,
  LIST_URL,
  PAGE_SIZE,
  beijingTime,
  billStatusLabel,
  checkDraft,
  codeOf,
  count,
  draftDiffers,
  fenOf,
  fenTotal,
  listQuery,
  listStart,
  orderTotal,
  platformRows,
  type Draft,
  type DraftErrors,
  type Filters,
  type SettleBill,
  type SettleBillStatus,
} from './model.ts';
import { PlatformTable } from './PlatformTable.tsx';
import { delayedLoading, useLoadingClock } from '../../motion.ts';

type ListStatus = 'loading' | 'ready' | 'failed' | 'forbidden';

interface ListData {
  readonly items: readonly SettleBill[];
  readonly total: number;
}

/** Either point reads bills (contract listAdminSettleBills). */
export function canReadSettleBills(access: AccessControl): boolean {
  return access.can('settle.bill') || access.can('fund.view');
}

export function SettleForbidden(): ReactElement {
  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.title} />
      <Card>
        <Forbidden name={t.title} />
      </Card>
    </Flex>
  );
}

export interface SettleBillsPageProps {
  readonly access: AccessControl;
}

export function SettleBillsPage({ access }: SettleBillsPageProps): ReactElement {
  const planned = usePlanned('listAdminSettleBills');
  if (planned) return <PlannedPage title={t.title} />;
  if (!canReadSettleBills(access)) return <SettleForbidden />;
  return <SettleBillsContent />;
}

/** The address parameters of the list (X-1); a new entry reads only awaiting_confirm. */
const ADDRESS = {
  keys: [AWAITING_PARAM, 'status', 'bill_from', 'bill_to', 'page'],
  entryKeys: [AWAITING_PARAM],
} as const;

/** Width of the expand column. */
const EXPAND_WIDTH = 40;

function SettleBillsContent(): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const navigate = useNavigate();
  const { token } = theme.useToken();
  const ids = { month: useId(), status: useId() };
  // /settle-bills?awaiting_confirm=true (workbench card settle_bill_pending) starts with 「待确认」
  // on, so the very first read carries it. Which bills wait is the server's call (CT-24zzj).
  // Coming back to an entry this list wrote restores every condition and the page as well.
  const address = useListAddress(ADDRESS);
  const [start] = useState(() => listStart(address.initial));
  const [draft, setDraft] = useState<Draft>(start.draft);
  const [draftErrors, setDraftErrors] = useState<DraftErrors>({});
  const [filters, setFilters] = useState<Filters>(start.filters);
  const [page, setPage] = useState(start.page);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ListStatus>('loading');
  const [data, setData] = useState<ListData>();

  // The list: page `page` under the applied `filters`; `attempt` reads the same again.
  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<Schema<'AdminSettleBillPage'>>({
      url: LIST_URL,
      method: 'get',
      query: listQuery(filters, page),
    }).then(
      (response) => {
        if (!current) return;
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
  }, [getProvider, filters, page, attempt]);

  // The address follows the applied conditions and the page (defaults left out, other
  // parameters kept, no new history entry). Until the operator changes something the address
  // stays exactly as it was opened (a workbench card's own parameters included).
  useEffect(() => {
    if (filters === start.filters && page === start.page) return;
    address.write({
      [AWAITING_PARAM]: filters.awaitingConfirm === true ? 'true' : undefined,
      status: filters.status,
      bill_from: filters.billFrom,
      bill_to: filters.billTo,
      page: page === 1 ? undefined : String(page),
    });
  }, [address, start, filters, page]);

  useRestoreScroll(status === 'ready');

  const reload = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  const runQuery = () => {
    const checked = checkDraft(draft);
    if ('errors' in checked) {
      setDraftErrors(checked.errors);
      return;
    }
    setDraftErrors({});
    setFilters(checked.filters);
    setPage(1);
    reload();
  };

  const reset = () => {
    setDraft(EMPTY_DRAFT);
    setDraftErrors({});
    setFilters({});
    setPage(1);
    reload();
  };

  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === page) return;
    setStatus('loading');
    setPage(pagination.current);
  };

  const columns: TableColumnsType<SettleBill> = [
    {
      key: 'month',
      title: t.columns.month,
      width: 80,
      render: (_, row) => <span style={{ whiteSpace: 'nowrap' }}>{row.bill_id}</span>,
    },
    {
      key: 'status',
      title: t.columns.status,
      width: 80,
      render: (_, row) => <StatusTag value={row.status} mapping={BILL_STATUS} />,
    },
    {
      key: 'awaiting',
      title: (
        <Flex align="center" gap={4}>
          {t.columns.awaiting}
          <HelpTip label={t.columns.awaiting} text={t.awaitingHelp} />
        </Flex>
      ),
      width: 116,
      render: (_, row) => {
        if (row.batch_count === 0) return componentsTexts.placeholder;
        const text = t.awaiting(row.draft_batch_count, row.batch_count);
        return row.draft_batch_count === 0 ? (
          text
        ) : (
          <Tag bordered={false} color="warning">
            {text}
          </Tag>
        );
      },
    },
    {
      key: 'orders',
      title: t.columns.orders,
      width: 76,
      align: 'right',
      render: (_, row) => count(orderTotal(row.platform_order_counts)),
    },
    {
      key: 'commission',
      title: t.columns.commission,
      ...moneyColumn<SettleBill>(),
      render: (_, row) => <MoneyText fen={fenTotal(row.platform_settle_commission_totals)} />,
    },
    {
      key: 'beneficiary',
      title: t.columns.beneficiary,
      ...moneyColumn<SettleBill>(),
      render: (_, row) => <MoneyText fen={fenOf(row.beneficiary_total_fen)} />,
    },
    {
      key: 'retained',
      title: t.columns.retained,
      ...moneyColumn<SettleBill>(),
      render: (_, row) => <MoneyText fen={fenOf(row.platform_retained_fen)} />,
    },
    {
      key: 'errors',
      title: t.columns.errors,
      width: 60,
      align: 'right',
      render: (_, row) => count(row.error_count),
    },
    {
      key: 'held',
      title: t.columns.held,
      width: 56,
      align: 'right',
      render: (_, row) => count(row.held_count),
    },
    {
      // The column that takes the room left: the time then fits on one line.
      key: 'generated',
      title: t.columns.generated,
      onCell: () => ({ style: { fontVariantNumeric: 'tabular-nums' } }),
      render: (_, row) => beijingTime(row.generated_at),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<SettleBill>(1, (row) => (
        <Button
          {...ROW_ACTION}
          aria-label={t.viewOf(row.bill_id)}
          onClick={() =>
            void navigate(`/settle-bills/${encodeURIComponent(row.bill_id)}`, {
              state: FROM_LIST,
            })
          }
        >
          {t.viewEntry}
        </Button>
      )),
    },
  ];

  const filtered = Object.keys(filters).length > 0;
  let body: ReactElement;
  if (status === 'forbidden') {
    body = (
      <Card>
        <Forbidden name={t.title} />
      </Card>
    );
  } else if (status === 'failed') {
    body = (
      <Card>
        <ListFailed name={t.title} onRetry={reload} />
      </Card>
    );
  } else if (data === undefined) {
    body = (
      <Card>
        <FirstLoad />
      </Card>
    );
  } else {
    body = (
      <Card styles={TABLE_CARD_STYLES}>
        {status === 'loading' ? (
          <VisuallyHidden role="status">{componentsTexts.listState.loading}</VisuallyHidden>
        ) : null}
        <Table<SettleBill>
          {...tablePreset({
            total: data.total,
            pagination: { current: page, pageSize: PAGE_SIZE },
          })}
          rowKey="bill_id"
          columns={edgePadded(columns, { start: false })}
          dataSource={data.items as SettleBill[]}
          loading={delayedLoading(status === 'loading', loadingClock)}
          expandable={{
            columnWidth: EXPAND_WIDTH,
            rowExpandable: (row) => platformRows(row).length > 0,
            expandedRowRender: (row) => <PlatformTable bill={row} />,
          }}
          locale={{ emptyText: <ListEmpty name={t.title} filtered={filtered} onReset={reset} /> }}
          onChange={changePage}
        />
      </Card>
    );
  }

  const monthError = draftErrors.billFrom ?? draftErrors.billTo;
  const monthBox = (which: 'billFrom' | 'billTo') => (
    <MonthField
      {...(which === 'billFrom' ? { id: ids.month } : {})}
      label={t.filter[which]}
      placeholder={
        which === 'billFrom' ? componentsTexts.dateRange.start : componentsTexts.dateRange.end
      }
      value={draft[which]}
      describedBy={monthError === undefined ? undefined : errorIdOf(ids.month)}
      compact
      onChange={(month) => setDraft((previous) => ({ ...previous, [which]: month }))}
    />
  );

  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.title} note={t.notYet} />
      <FilterCard onSubmit={runQuery} onReset={reset} dirty={draftDiffers(draft, filters)}>
        <FilterField
          label={t.filter.month}
          htmlFor={ids.month}
          error={monthError}
          filled={draft.billFrom !== '' || draft.billTo !== ''}
        >
          <Flex align="center" gap={4}>
            {monthBox('billFrom')}
            <Typography.Text type="secondary">
              {componentsTexts.filterBar.rangeSeparator}
            </Typography.Text>
            {monthBox('billTo')}
          </Flex>
        </FilterField>
        <FilterField label={t.filter.status} htmlFor={ids.status}>
          <Select<SettleBillStatus>
            id={ids.status}
            value={draft.status ?? null}
            allowClear
            virtual={false}
            placeholder={t.filter.all}
            options={BILL_STATUSES.map((item) => ({ value: item, label: billStatusLabel(item) }))}
            onChange={(value: SettleBillStatus | undefined) =>
              setDraft((previous) => ({ ...previous, status: value ?? undefined }))
            }
          />
        </FilterField>
        <FilterField label={t.filter.awaiting} filled={draft.awaitingConfirm}>
          <Flex align="center" style={{ minHeight: token.controlHeight }}>
            <Checkbox
              checked={draft.awaitingConfirm}
              onChange={(event) => {
                const on = event.target.checked;
                setDraft((previous) => ({ ...previous, awaitingConfirm: on }));
              }}
            >
              {t.filter.awaitingConfirm}
            </Checkbox>
          </Flex>
        </FilterField>
      </FilterCard>
      {body}
    </Flex>
  );
}

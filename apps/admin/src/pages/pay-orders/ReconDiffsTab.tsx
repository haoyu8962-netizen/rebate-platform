// 「收款对账」页签：只读 R4 收款差错单 GET /admin/v1/pay-recon-diffs（类型、状态筛选，页码分页）；
// 我方 / 渠道金额与差额照契约原样显示（差额保留负号，不在页面上运算）。已查询的条件与页码写进地址
// （X-1）；关联单号只显示短编号（X-2）。
// TODO(规划/11 §7): 对账任务表、【手动下载并核对】、差错单的处置 — blocked on 读接口 / 写接口契约未出
import { Flex, Select, theme, type TableColumnsType } from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import { HelpTip } from '../../components/help-tip/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { MoneyText } from '../../components/money-text/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import { moneyColumn, timeColumn } from '../../components/table-preset/index.ts';
import { FROM_LIST, useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { payOrdersTexts } from '../../texts/pay-orders.ts';
import { DIFF_STATUS, refTypeLabel } from '../recon/model.ts';
import {
  DIFFS_URL,
  DIFF_KEYS,
  DIFF_STATUSES,
  DIFF_TYPES,
  beijingTime,
  diffParams,
  diffStatusLabel,
  diffTypeLabel,
  fenOf,
  pageFrom,
  pageParam,
  type DiffFilters,
  type PayReconDiff,
  type PayReconDiffType,
  type ReconDiffStatus,
} from './model.ts';
import { LAST_TIME_WIDTH, PagedCard, usePagedRead } from './PagedList.tsx';

const t = payOrdersTexts.recon;

interface DiffDraft {
  readonly type: PayReconDiffType | undefined;
  readonly status: ReconDiffStatus | undefined;
}
const EMPTY_DRAFT: DiffDraft = { type: undefined, status: undefined };

const ADDRESS = { keys: DIFF_KEYS } as const;

export interface ReconDiffsTabProps {
  /** This tab was shown first: its rows put the scroll position back after a return. */
  readonly restoreScroll?: boolean;
}

export function ReconDiffsTab({ restoreScroll = false }: ReconDiffsTabProps): ReactElement {
  const { token } = theme.useToken();
  const ids = { type: useId(), status: useId() };
  const address = useListAddress(ADDRESS);
  const [start] = useState(() => {
    const type = DIFF_TYPES.find((item) => item === address.initial['diff_type']);
    const status = DIFF_STATUSES.find((item) => item === address.initial['diff_status']);
    const filters: DiffFilters = {
      ...(type === undefined ? {} : { type }),
      ...(status === undefined ? {} : { status }),
    };
    return { filters, page: pageFrom(address.initial['diff_page']) };
  });
  const [draft, setDraft] = useState<DiffDraft>({
    type: start.filters.type,
    status: start.filters.status,
  });
  const [filters, setFilters] = useState<DiffFilters>(start.filters);
  const read = usePagedRead<PayReconDiff>(DIFFS_URL, diffParams(filters), start.page);
  useEffect(() => {
    if (filters === start.filters && read.page === start.page) return;
    address.write({
      diff_type: filters.type,
      diff_status: filters.status,
      diff_page: pageParam(read.page),
    });
  }, [address, start, filters, read.page]);
  useRestoreScroll(restoreScroll && read.status === 'ready');

  const runQuery = () => {
    setFilters({
      ...(draft.type === undefined ? {} : { type: draft.type }),
      ...(draft.status === undefined ? {} : { status: draft.status }),
    });
    read.restart();
  };
  const reset = () => {
    setDraft(EMPTY_DRAFT);
    setFilters({});
    read.restart();
  };

  const columns: TableColumnsType<PayReconDiff> = [
    {
      key: 'period',
      title: t.columns.period,
      width: 112,
      onCell: () => ({ style: { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } }),
      render: (_, row) => row.period,
    },
    {
      key: 'type',
      title: t.columns.type,
      width: 120,
      render: (_, row) => diffTypeLabel(row.type),
    },
    {
      key: 'ref',
      title: t.columns.ref,
      render: (_, row) => (
        <Flex vertical>
          <span
            title={row.ref_type}
            style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}
          >
            {refTypeLabel(row.ref_type)}
          </span>
          {row.ref_type === 'pay_order' ? (
            <IdText
              value={row.ref_id}
              to={`/pay-orders/${encodeURIComponent(row.ref_id)}`}
              state={FROM_LIST}
            />
          ) : (
            <IdText value={row.ref_id} />
          )}
        </Flex>
      ),
    },
    {
      key: 'expected',
      title: t.columns.expected,
      ...moneyColumn<PayReconDiff>('wide'),
      render: (_, row) => <MoneyText fen={fenOf(row.expected_fen)} />,
    },
    {
      key: 'actual',
      title: t.columns.actual,
      ...moneyColumn<PayReconDiff>('wide'),
      render: (_, row) => <MoneyText fen={fenOf(row.actual_fen)} />,
    },
    {
      key: 'diff',
      title: (
        <span style={{ whiteSpace: 'nowrap' }}>
          {t.columns.diff}
          <HelpTip label={t.columns.diff} text={t.diffHelp} />
        </span>
      ),
      ...moneyColumn<PayReconDiff>('wide'),
      render: (_, row) => <MoneyText fen={fenOf(row.diff_fen)} />,
    },
    {
      key: 'status',
      title: t.columns.status,
      width: 128,
      render: (_, row) => <StatusTag value={row.status} mapping={DIFF_STATUS} />,
    },
    {
      key: 'created',
      title: t.columns.created,
      ...timeColumn<PayReconDiff>(),
      width: LAST_TIME_WIDTH,
      render: (_, row) => beijingTime(row.created_at),
    },
  ];

  const filter = (
    <FilterCard
      onSubmit={runQuery}
      onReset={reset}
      dirty={draft.type !== filters.type || draft.status !== filters.status}
    >
      <FilterField label={t.filter.status} htmlFor={ids.status}>
        <Select<ReconDiffStatus>
          id={ids.status}
          value={draft.status ?? null}
          allowClear
          virtual={false}
          placeholder={payOrdersTexts.all}
          options={DIFF_STATUSES.map((item) => ({ value: item, label: diffStatusLabel(item) }))}
          onChange={(value: ReconDiffStatus | undefined) =>
            setDraft((previous) => ({ ...previous, status: value ?? undefined }))
          }
        />
      </FilterField>
      <FilterField label={t.filter.type} htmlFor={ids.type}>
        <Select<PayReconDiffType>
          id={ids.type}
          value={draft.type ?? null}
          allowClear
          virtual={false}
          placeholder={payOrdersTexts.all}
          options={DIFF_TYPES.map((item) => ({ value: item, label: diffTypeLabel(item) }))}
          onChange={(value: PayReconDiffType | undefined) =>
            setDraft((previous) => ({ ...previous, type: value ?? undefined }))
          }
        />
      </FilterField>
    </FilterCard>
  );

  return (
    <PagedCard<PayReconDiff>
      read={read}
      filter={filter}
      name={t.name}
      rowKey="recon_diff_id"
      columns={columns}
      filtered={Object.keys(filters).length > 0}
      onReset={reset}
    />
  );
}

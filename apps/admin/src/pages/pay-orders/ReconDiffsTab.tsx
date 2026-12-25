// 「收款对账」页签：只读 R4 收款差错单 GET /admin/v1/pay-recon-diffs（类型、状态筛选，页码分页）；
// 我方 / 渠道金额与差额照契约原样显示（差额保留负号，不在页面上运算）。已查询的条件与页码写进地址
// （X-1）；关联单号只显示短编号（X-2）。
// TODO(规划/11 §7): 对账任务表、【手动下载并核对】、差错单的处置 — blocked on 读接口 / 写接口契约未出
import { Button, Card, ConfigProvider, Flex, Form, Select, Tag, Typography, theme } from 'antd';
import type { TableColumnsType } from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { FILTER_THEME } from '../../components/filter-bar/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { payOrdersTexts } from '../../texts/pay-orders.ts';
import { statusColor } from '../recon/model.ts';
import { DictName } from './DictName.tsx';
import {
  DIFFS_URL,
  DIFF_KEYS,
  DIFF_STATUSES,
  DIFF_TYPES,
  beijingTime,
  diffParams,
  diffStatusLabel,
  diffTypeLabel,
  money,
  pageFrom,
  pageParam,
  type DiffFilters,
  type PayReconDiff,
  type PayReconDiffType,
  type ReconDiffStatus,
} from './model.ts';
import { PagedTable, usePagedRead } from './PagedList.tsx';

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

  const amount = { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } as const;
  const columns: TableColumnsType<PayReconDiff> = [
    {
      key: 'period',
      title: t.columns.period,
      render: (_, row) => <span style={{ whiteSpace: 'nowrap' }}>{row.period}</span>,
    },
    {
      key: 'type',
      title: t.columns.type,
      render: (_, row) => (
        <span style={{ whiteSpace: 'nowrap' }}>
          <DictName>{diffTypeLabel(row.type)}</DictName>
        </span>
      ),
    },
    {
      key: 'ref',
      title: t.columns.ref,
      render: (_, row) => (
        <Flex vertical gap={2}>
          <span style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
            {row.ref_type}
          </span>
          <IdText value={row.ref_id} />
        </Flex>
      ),
    },
    {
      key: 'expected',
      title: t.columns.expected,
      align: 'right',
      render: (_, row) => <span style={amount}>{money(row.expected_fen)}</span>,
    },
    {
      key: 'actual',
      title: t.columns.actual,
      align: 'right',
      render: (_, row) => <span style={amount}>{money(row.actual_fen)}</span>,
    },
    {
      key: 'diff',
      title: t.columns.diff,
      align: 'right',
      render: (_, row) => <span style={amount}>{money(row.diff_fen)}</span>,
    },
    {
      key: 'status',
      title: t.columns.status,
      render: (_, row) => (
        <Tag color={statusColor(row.status)} style={{ marginInlineEnd: 0 }}>
          <DictName>{diffStatusLabel(row.status)}</DictName>
        </Tag>
      ),
    },
    {
      key: 'created',
      title: t.columns.created,
      render: (_, row) => (
        <span style={{ whiteSpace: 'nowrap' }}>{beijingTime(row.created_at)}</span>
      ),
    },
  ];

  return (
    <Flex vertical gap={16}>
      <Typography.Text type="secondary">{t.note}</Typography.Text>
      <Card>
        <ConfigProvider theme={FILTER_THEME}>
          <Form layout="vertical" component="div">
            <Flex wrap gap={16} align="flex-end">
              <Form.Item label={t.filter.type} htmlFor={ids.type} style={{ marginBottom: 0 }}>
                <Select<PayReconDiffType>
                  id={ids.type}
                  value={draft.type ?? null}
                  allowClear
                  virtual={false}
                  placeholder={payOrdersTexts.all}
                  style={{ width: 180 }}
                  options={DIFF_TYPES.map((item) => ({ value: item, label: diffTypeLabel(item) }))}
                  onChange={(value: PayReconDiffType | undefined) =>
                    setDraft((previous) => ({ ...previous, type: value ?? undefined }))
                  }
                />
              </Form.Item>
              <Form.Item label={t.filter.status} htmlFor={ids.status} style={{ marginBottom: 0 }}>
                <Select<ReconDiffStatus>
                  id={ids.status}
                  value={draft.status ?? null}
                  allowClear
                  virtual={false}
                  placeholder={payOrdersTexts.all}
                  style={{ width: 180 }}
                  options={DIFF_STATUSES.map((item) => ({
                    value: item,
                    label: diffStatusLabel(item),
                  }))}
                  onChange={(value: ReconDiffStatus | undefined) =>
                    setDraft((previous) => ({ ...previous, status: value ?? undefined }))
                  }
                />
              </Form.Item>
              <Flex gap={8}>
                <Button onClick={reset}>{payOrdersTexts.reset}</Button>
                <Button type="primary" onClick={runQuery}>
                  {payOrdersTexts.query}
                </Button>
              </Flex>
            </Flex>
          </Form>
        </ConfigProvider>
      </Card>
      <PagedTable<PayReconDiff>
        read={read}
        title={t.listTitle}
        rowKey="recon_diff_id"
        columns={columns}
        loadingText={t.loading}
        failedText={t.failed}
        emptyText={t.empty}
      />
    </Flex>
  );
}

// 「退款单」页签：只读 GET /admin/v1/pay-refunds（退款状态、退款对象、退款原因筛选，页码分页，新的在前）；
// 支付单与异常收款的原路退款都在这里，处理中的也在。【详情】打开抽屉，按单重新读取
// GET /admin/v1/pay-refunds/{pay_refund_id}，状态以这次读到的为准。金额照契约原样显示。已查询的条件与
// 页码写进地址（X-1）；退款的发起入口仍在支付单详情与「异常收款」页签。
import { useDataProvider } from '@refinedev/core';
import { Button, Flex, Result, Select, theme, type TableColumnsType } from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { DetailDrawer } from '../../components/detail-drawer/index.ts';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { MoneyText, fenOrMissing } from '../../components/money-text/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  ROW_ACTION,
  actionsColumn,
  moneyColumn,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { FROM_LIST, useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { payOrdersTexts } from '../../texts/pay-orders.ts';
import {
  REFUNDS_URL,
  REFUND_KEYS,
  REFUND_REASONS,
  REFUND_STATUS,
  REFUND_STATUSES,
  REFUND_TARGETS,
  UUID,
  beijingTime,
  codeOf,
  orDash,
  pageFrom,
  pageParam,
  refundParams,
  refundReasonLabel,
  refundStatusLabel,
  refundTargetLabel,
  refundUrl,
  type PayRefund,
  type PayRefundReason,
  type PayRefundStatus,
  type PayRefundTargetType,
  type RefundFilters,
} from './model.ts';
import { PagedCard, usePagedRead } from './PagedList.tsx';

const t = payOrdersTexts.refunds;
const c = t.columns;

const ADDRESS = { keys: REFUND_KEYS } as const;

interface RefundDraft {
  readonly status: PayRefundStatus | undefined;
  readonly targetType: PayRefundTargetType | undefined;
  readonly reason: PayRefundReason | undefined;
}
const EMPTY_DRAFT: RefundDraft = { status: undefined, targetType: undefined, reason: undefined };

function filtersOf({ status, targetType, reason }: RefundDraft): RefundFilters {
  return {
    ...(status === undefined ? {} : { status }),
    ...(targetType === undefined ? {} : { targetType }),
    ...(reason === undefined ? {} : { reason }),
  };
}

/** Rows without a single amount: the whole block failed (BR-TEXT-10); some missing stay 「—」. */
const noAmounts = (rows: readonly PayRefund[]): boolean =>
  rows.length > 0 && rows.every((row) => fenOrMissing(row.amount_fen) === null);

/** What was refunded: a pay order opens its page; an anomaly has no page of its own. */
function TargetId({ row }: { readonly row: PayRefund }): ReactElement {
  return row.target_type === 'pay_order' ? (
    <IdText
      value={row.target_id}
      to={`/pay-orders/${encodeURIComponent(row.target_id)}`}
      state={FROM_LIST}
    />
  ) : (
    <IdText value={row.target_id} />
  );
}

export interface RefundsTabProps {
  /** This tab was shown first: its rows put the scroll position back after a return. */
  readonly restoreScroll?: boolean;
}

export function RefundsTab({ restoreScroll = false }: RefundsTabProps): ReactElement {
  const { token } = theme.useToken();
  const ids = { status: useId(), target: useId(), reason: useId() };
  const address = useListAddress(ADDRESS);
  const [start] = useState(() => {
    const draft: RefundDraft = {
      status: REFUND_STATUSES.find((item) => item === address.initial['refund_status']),
      targetType: REFUND_TARGETS.find((item) => item === address.initial['refund_target']),
      reason: REFUND_REASONS.find((item) => item === address.initial['refund_reason']),
    };
    return { draft, filters: filtersOf(draft), page: pageFrom(address.initial['refund_page']) };
  });
  const [draft, setDraft] = useState<RefundDraft>(start.draft);
  const [filters, setFilters] = useState<RefundFilters>(start.filters);
  const [opened, setOpened] = useState<PayRefund>();
  const read = usePagedRead<PayRefund>(REFUNDS_URL, refundParams(filters), start.page, noAmounts);
  useEffect(() => {
    if (filters === start.filters && read.page === start.page) return;
    address.write({
      refund_status: filters.status,
      refund_target: filters.targetType,
      refund_reason: filters.reason,
      refund_page: pageParam(read.page),
    });
  }, [address, start, filters, read.page]);
  useRestoreScroll(restoreScroll && read.status === 'ready');

  const runQuery = () => {
    setFilters(filtersOf(draft));
    read.restart();
  };
  const reset = () => {
    setDraft(EMPTY_DRAFT);
    setFilters({});
    read.restart();
  };

  const columns: TableColumnsType<PayRefund> = [
    {
      key: 'outRefundNo',
      title: c.outRefundNo,
      render: (_, row) => <IdText value={row.out_refund_no} full />,
    },
    {
      key: 'target',
      title: c.target,
      width: 136,
      render: (_, row) => (
        <Flex vertical>
          <span style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
            {refundTargetLabel(row.target_type)}
          </span>
          <TargetId row={row} />
        </Flex>
      ),
    },
    {
      key: 'amount',
      title: c.amount,
      ...moneyColumn<PayRefund>(),
      render: (_, row) => <MoneyText fen={fenOrMissing(row.amount_fen)} />,
    },
    {
      key: 'status',
      title: c.status,
      width: 96,
      render: (_, row) => <StatusTag value={row.status} mapping={REFUND_STATUS} />,
    },
    {
      key: 'reason',
      title: c.reason,
      width: 128,
      render: (_, row) => refundReasonLabel(row.reason_code),
    },
    {
      key: 'created',
      title: c.created,
      ...timeColumn<PayRefund>(),
      render: (_, row) => beijingTime(row.created_at),
    },
    {
      key: 'succeeded',
      title: c.succeeded,
      ...timeColumn<PayRefund>(),
      render: (_, row) => beijingTime(row.succeeded_at),
    },
    {
      key: 'actions',
      title: c.actions,
      ...actionsColumn<PayRefund>(1, (row) => (
        <Button
          {...ROW_ACTION}
          autoInsertSpace={false}
          aria-label={t.detailOf(row.out_refund_no)}
          onClick={() => setOpened(row)}
        >
          {t.detailEntry}
        </Button>
      )),
    },
  ];

  const filter = (
    <FilterCard
      onSubmit={runQuery}
      onReset={reset}
      dirty={
        draft.status !== filters.status ||
        draft.targetType !== filters.targetType ||
        draft.reason !== filters.reason
      }
    >
      <FilterField label={t.filter.status} htmlFor={ids.status}>
        <Select<PayRefundStatus>
          id={ids.status}
          value={draft.status ?? null}
          allowClear
          virtual={false}
          placeholder={payOrdersTexts.all}
          options={REFUND_STATUSES.map((item) => ({ value: item, label: refundStatusLabel(item) }))}
          onChange={(value: PayRefundStatus | undefined) =>
            setDraft((previous) => ({ ...previous, status: value ?? undefined }))
          }
        />
      </FilterField>
      <FilterField label={t.filter.target} htmlFor={ids.target}>
        <Select<PayRefundTargetType>
          id={ids.target}
          value={draft.targetType ?? null}
          allowClear
          virtual={false}
          placeholder={payOrdersTexts.all}
          options={REFUND_TARGETS.map((item) => ({ value: item, label: refundTargetLabel(item) }))}
          onChange={(value: PayRefundTargetType | undefined) =>
            setDraft((previous) => ({ ...previous, targetType: value ?? undefined }))
          }
        />
      </FilterField>
      <FilterField label={t.filter.reason} htmlFor={ids.reason}>
        <Select<PayRefundReason>
          id={ids.reason}
          value={draft.reason ?? null}
          allowClear
          virtual={false}
          placeholder={payOrdersTexts.all}
          options={REFUND_REASONS.map((item) => ({ value: item, label: refundReasonLabel(item) }))}
          onChange={(value: PayRefundReason | undefined) =>
            setDraft((previous) => ({ ...previous, reason: value ?? undefined }))
          }
        />
      </FilterField>
    </FilterCard>
  );

  return (
    <>
      <PagedCard<PayRefund>
        read={read}
        filter={filter}
        name={t.name}
        rowKey="pay_refund_id"
        columns={columns}
        filtered={Object.keys(filters).length > 0}
        onReset={reset}
      />
      {opened === undefined ? null : (
        <RefundDrawer
          key={opened.pay_refund_id}
          refund={opened}
          onClose={() => setOpened(undefined)}
        />
      )}
    </>
  );
}

type DrawerState =
  | { readonly status: 'loading' | 'missing' | 'forbidden' | 'failed' }
  | { readonly status: 'ready'; readonly refund: PayRefund };

/** One refund as the server has it now (the row only names it). */
function RefundDrawer({
  refund,
  onClose,
}: {
  readonly refund: PayRefund;
  readonly onClose: () => void;
}): ReactElement {
  const getProvider = useDataProvider();
  const [state, setState] = useState<DrawerState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const refundId = refund.pay_refund_id;

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<PayRefund>({ url: refundUrl(refundId), method: 'get' }).then(
      (response) => {
        if (!current) return;
        // The amount is the only one of this drawer: without it nothing here can be relied on.
        const missing = fenOrMissing(response.data.amount_fen) === null;
        setState(missing ? { status: 'failed' } : { status: 'ready', refund: response.data });
      },
      (cause: unknown) => {
        if (!current) return;
        const code = codeOf(cause);
        setState({
          status: code === 20001 ? 'missing' : code === 10403 ? 'forbidden' : 'failed',
        });
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, refundId, attempt]);

  const d = t.detail;
  const title = d.title(refund.out_refund_no);
  if (state.status !== 'ready')
    return (
      <DetailDrawer open title={title} groups={[]} onClose={onClose}>
        {state.status === 'loading' ? (
          <FirstLoad />
        ) : state.status === 'missing' ? (
          <Result status="warning" title={d.missing} />
        ) : state.status === 'forbidden' ? (
          <Forbidden name={t.name} />
        ) : (
          <ListFailed
            name={t.name}
            onRetry={() => {
              setState({ status: 'loading' });
              setAttempt((value) => value + 1);
            }}
          />
        )}
      </DetailDrawer>
    );
  const row = state.refund;
  return (
    <DetailDrawer
      open
      title={title}
      onClose={onClose}
      groups={[
        {
          key: 'refund',
          title: d.refund,
          fields: [
            {
              key: 'amount',
              label: c.amount,
              value: <MoneyText fen={fenOrMissing(row.amount_fen)} />,
            },
            {
              key: 'target',
              label: c.target,
              value: (
                <Flex gap={8} wrap align="center">
                  {refundTargetLabel(row.target_type)}
                  <TargetId row={row} />
                </Flex>
              ),
            },
            { key: 'reason', label: c.reason, value: refundReasonLabel(row.reason_code) },
            { key: 'note', label: d.note, value: orDash(row.note) },
            {
              key: 'operator',
              label: d.operator,
              // An operator that is not an id is short and shown as it is.
              value: UUID.test(row.operator) ? (
                <IdText value={row.operator} />
              ) : (
                orDash(row.operator)
              ),
            },
          ],
        },
        {
          key: 'progress',
          title: d.progress,
          fields: [
            {
              key: 'status',
              label: c.status,
              value: <StatusTag value={row.status} mapping={REFUND_STATUS} />,
            },
            { key: 'created', label: c.created, value: beijingTime(row.created_at) },
            { key: 'succeeded', label: c.succeeded, value: beijingTime(row.succeeded_at) },
            {
              key: 'channelRefundNo',
              label: d.channelRefundNo,
              value:
                row.channel_refund_no === null || row.channel_refund_no === '' ? null : (
                  <IdText value={row.channel_refund_no} full />
                ),
            },
          ],
        },
      ]}
    />
  );
}

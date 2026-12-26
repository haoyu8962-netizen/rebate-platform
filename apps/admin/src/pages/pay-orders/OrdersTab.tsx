// 「支付单」页签：GET /admin/v1/pay-orders（状态、渠道、需人工处理、商户单号、用户筛选，页码分页），
// 行的【详情】进 pay-orders/{pay_order_id}。只读：不显示渠道侧用户标识（契约不返回）。已查询的条件与
// 页码写进地址（X-1）；1280 宽下状态、金额与【详情】不用横向拖动就能看到（X-2：用户只显示短编号，
// 渠道排在状态后面，操作列固定在右侧）。
// TODO(规划/11 §7): 【导出】、需人工处理单的【处置】、创建时间区间筛选 — blocked on 写接口 / 导出契约未出
import { Button, Input, Select, type TableColumnsType } from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { FilterCard, FilterField, errorIdOf } from '../../components/filter-card/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { MoneyText } from '../../components/money-text/index.ts';
import {
  COL,
  ROW_ACTION,
  actionsColumn,
  moneyColumn,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { FROM_LIST, useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { payOrdersTexts } from '../../texts/pay-orders.ts';
import {
  CHANNELS,
  EMPTY_ORDER_DRAFT,
  ORDERS_URL,
  ORDER_KEYS,
  ORDER_STATUSES,
  beijingTime,
  bizTypeLabel,
  channelLabel,
  checkOrderDraft,
  fenOf,
  orderDraftDiffers,
  orderParams,
  orderStart,
  orderStatusLabel,
  pageParam,
  type OrderDraft,
  type OrderFilters,
  type PayChannel,
  type PayOrder,
  type PayOrderStatus,
} from './model.ts';
import { OrderTags } from './OrderTags.tsx';
import { PagedCard, usePagedRead } from './PagedList.tsx';

const t = payOrdersTexts.orders;

const ADDRESS = { keys: ORDER_KEYS } as const;

export interface OrdersTabProps {
  /** This tab was shown first: its rows put the scroll position back after a return. */
  readonly restoreScroll?: boolean;
}

export function OrdersTab({ restoreScroll = false }: OrdersTabProps): ReactElement {
  const navigate = useNavigate();
  const ids = {
    status: useId(),
    channel: useId(),
    manual: useId(),
    outTradeNo: useId(),
    user: useId(),
  };
  const address = useListAddress(ADDRESS);
  const [start] = useState(() => orderStart(address.initial));
  const [draft, setDraft] = useState<OrderDraft>(start.draft);
  const [userError, setUserError] = useState<string>();
  const [filters, setFilters] = useState<OrderFilters>(start.filters);
  const read = usePagedRead<PayOrder>(ORDERS_URL, orderParams(filters), start.page);

  // The address follows the applied conditions and the page once the operator changes them.
  useEffect(() => {
    if (filters === start.filters && read.page === start.page) return;
    const params = orderParams(filters);
    address.write({
      status: params['status'],
      pay_channel: params['pay_channel'],
      needs_manual: params['needs_manual'],
      out_trade_no: params['out_trade_no'],
      user_id: params['user_id'],
      page: pageParam(read.page),
    });
  }, [address, start, filters, read.page]);
  useRestoreScroll(restoreScroll && read.status === 'ready');

  const runQuery = () => {
    const checked = checkOrderDraft(draft);
    if ('userError' in checked) {
      setUserError(checked.userError);
      return;
    }
    setUserError(undefined);
    setFilters(checked.filters);
    read.restart();
  };
  const reset = () => {
    setDraft(EMPTY_ORDER_DRAFT);
    setUserError(undefined);
    setFilters({});
    read.restart();
  };

  const columns: TableColumnsType<PayOrder> = [
    {
      // The column that takes the room left.
      key: 'outTradeNo',
      title: t.columns.outTradeNo,
      render: (_, row) => <IdText value={row.out_trade_no} />,
    },
    {
      key: 'user',
      title: t.columns.user,
      width: COL.id,
      render: (_, row) => <IdText value={row.user_id} />,
    },
    {
      key: 'biz',
      title: t.columns.biz,
      width: 104,
      render: (_, row) => bizTypeLabel(row.biz_type),
    },
    {
      key: 'amount',
      title: t.columns.amount,
      ...moneyColumn<PayOrder>(),
      render: (_, row) => <MoneyText fen={fenOf(row.amount_fen)} />,
    },
    {
      key: 'refunded',
      title: t.columns.refunded,
      ...moneyColumn<PayOrder>(),
      width: 96,
      render: (_, row) => <MoneyText fen={fenOf(row.refunded_fen)} />,
    },
    {
      key: 'status',
      title: t.columns.status,
      width: 168,
      render: (_, row) => <OrderTags order={row} />,
    },
    {
      key: 'channel',
      title: t.columns.channel,
      width: 112,
      render: (_, row) => channelLabel(row.pay_channel),
    },
    {
      key: 'created',
      title: t.columns.created,
      ...timeColumn<PayOrder>(),
      render: (_, row) => beijingTime(row.created_at),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<PayOrder>(1, (row) => (
        <Button
          {...ROW_ACTION}
          onClick={() =>
            void navigate(`/pay-orders/${encodeURIComponent(row.pay_order_id)}`, {
              state: FROM_LIST,
            })
          }
        >
          {t.detailEntry}
        </Button>
      )),
    },
  ];

  const filter = (
    <FilterCard onSubmit={runQuery} onReset={reset} dirty={orderDraftDiffers(draft, filters)}>
      <FilterField label={t.filter.outTradeNo} htmlFor={ids.outTradeNo}>
        <Input
          id={ids.outTradeNo}
          value={draft.outTradeNo}
          placeholder={t.filter.outTradeNoPlaceholder}
          maxLength={64}
          onChange={(event) => {
            const value = event.target.value;
            setDraft((previous) => ({ ...previous, outTradeNo: value }));
          }}
          onPressEnter={runQuery}
        />
      </FilterField>
      <FilterField label={t.filter.user} htmlFor={ids.user} error={userError}>
        <Input
          id={ids.user}
          value={draft.userId}
          placeholder={t.filter.userPlaceholder}
          {...(userError === undefined
            ? {}
            : { 'aria-invalid': true, 'aria-describedby': errorIdOf(ids.user) })}
          onChange={(event) => {
            const value = event.target.value;
            setDraft((previous) => ({ ...previous, userId: value }));
          }}
          onPressEnter={runQuery}
        />
      </FilterField>
      <FilterField label={t.filter.status} htmlFor={ids.status}>
        <Select<PayOrderStatus>
          id={ids.status}
          value={draft.status ?? null}
          allowClear
          virtual={false}
          placeholder={payOrdersTexts.all}
          options={ORDER_STATUSES.map((item) => ({ value: item, label: orderStatusLabel(item) }))}
          onChange={(value: PayOrderStatus | undefined) =>
            setDraft((previous) => ({ ...previous, status: value ?? undefined }))
          }
        />
      </FilterField>
      <FilterField label={t.filter.manual} htmlFor={ids.manual}>
        <Select<'true' | 'false'>
          id={ids.manual}
          value={draft.needsManual === undefined ? null : draft.needsManual ? 'true' : 'false'}
          allowClear
          virtual={false}
          placeholder={payOrdersTexts.all}
          options={[
            { value: 'true', label: t.filter.manualYes },
            { value: 'false', label: t.filter.manualNo },
          ]}
          onChange={(value: 'true' | 'false' | undefined) =>
            setDraft((previous) => ({
              ...previous,
              needsManual: value === undefined || value === null ? undefined : value === 'true',
            }))
          }
        />
      </FilterField>
      <FilterField label={t.filter.channel} htmlFor={ids.channel}>
        <Select<PayChannel>
          id={ids.channel}
          value={draft.payChannel ?? null}
          allowClear
          virtual={false}
          placeholder={payOrdersTexts.all}
          options={CHANNELS.map((item) => ({ value: item, label: channelLabel(item) }))}
          onChange={(value: PayChannel | undefined) =>
            setDraft((previous) => ({ ...previous, payChannel: value ?? undefined }))
          }
        />
      </FilterField>
    </FilterCard>
  );

  return (
    <PagedCard<PayOrder>
      read={read}
      filter={filter}
      name={payOrdersTexts.title}
      rowKey="pay_order_id"
      columns={columns}
      filtered={Object.keys(filters).length > 0}
      onReset={reset}
    />
  );
}

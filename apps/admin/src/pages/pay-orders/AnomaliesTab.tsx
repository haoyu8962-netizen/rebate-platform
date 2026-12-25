// 「异常收款」页签：GET /admin/v1/pay-anomalies（渠道筛选，页码分页）；证据不返回、不显示。
// F1-13b：持 pay.refund 时每行有【退款】（原路退回，CT-21e createAdminPayAnomalyRefund，不设二次验证，
// 可退金额按收款金额减已退成功先查，成功后提示退款中）。对话框关掉后重新读取列表，读完才能再点【退款】；
// 列表没有处理中的退款，之前的提交结果未知时重开先提示核对（F1-13d）。已查询的渠道与页码写进地址
// （X-1）；渠道排在状态后面、操作列固定在右侧，1280 宽下不用横向拖动（X-2）。
// TODO(规划/11 §7): 异常收款的退款记录与单笔退款详情 — blocked on pay-refunds 读接口未实现
import { Alert, Button, Flex, Select, type TableColumnsType } from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { MoneyText } from '../../components/money-text/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  ROW_ACTION,
  actionsColumn,
  moneyColumn,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { payOrdersTexts } from '../../texts/pay-orders.ts';
import {
  ANOMALIES_URL,
  ANOMALY_KEYS,
  ANOMALY_STATUS,
  CHANNELS,
  anomalyMarkerPage,
  anomalyParams,
  anomalyRefundUrl,
  anomalyRefundable,
  beijingTime,
  channelLabel,
  fenOf,
  money,
  pageFrom,
  pageParam,
  type AnomalyFilters,
  type PayAnomaly,
  type PayChannel,
} from './model.ts';
import { LAST_TIME_WIDTH, PagedCard, usePagedRead } from './PagedList.tsx';
import { useRefund } from './useRefund.tsx';

const t = payOrdersTexts.anomalies;

interface Notice {
  readonly id: number;
  readonly type: 'success' | 'warning' | 'error';
  readonly text: string;
}

export interface AnomaliesTabProps {
  readonly access: AccessControl;
  /** This tab was shown first: its rows put the scroll position back after a return. */
  readonly restoreScroll?: boolean;
}

const ADDRESS = { keys: ANOMALY_KEYS } as const;

export function AnomaliesTab({ access, restoreScroll = false }: AnomaliesTabProps): ReactElement {
  const channelId = useId();
  const address = useListAddress(ADDRESS);
  const [start] = useState(() => {
    const channel = CHANNELS.find((item) => item === address.initial['anomaly_channel']);
    return {
      filters: (channel === undefined ? {} : { payChannel: channel }) as AnomalyFilters,
      page: pageFrom(address.initial['anomaly_page']),
    };
  });
  const [draft, setDraft] = useState<PayChannel | undefined>(start.filters.payChannel);
  const [filters, setFilters] = useState<AnomalyFilters>(start.filters);
  const read = usePagedRead<PayAnomaly>(ANOMALIES_URL, anomalyParams(filters), start.page);
  useEffect(() => {
    if (filters === start.filters && read.page === start.page) return;
    address.write({ anomaly_channel: filters.payChannel, anomaly_page: pageParam(read.page) });
  }, [address, start, filters, read.page]);
  useRestoreScroll(restoreScroll && read.status === 'ready');
  const canRefund = access.can('pay.refund');

  const notices = useRef(0);
  const [notice, setNotice] = useState<Notice>();
  const tell = (type: Notice['type'], text: string) => {
    notices.current += 1;
    setNotice({ id: notices.current, type, text });
  };
  const refund = useRefund({
    onAccepted: (created) => {
      tell('success', t.accepted(money(created.amount_fen)));
      read.reload();
    },
    onConflict: (earlierUnknown) => {
      tell('warning', earlierUnknown ? `${t.conflict}${t.unconfirmed.earlier}` : t.conflict);
      read.reload();
    },
    onMissing: (earlierUnknown) => {
      const texts = payOrdersTexts.refund;
      tell('error', earlierUnknown ? texts.missingAnomalyUnknown : texts.missingAnomaly);
      read.reload();
    },
    onCancelled: () => {
      read.reload();
    },
  });
  // While the list is read again its rows are the earlier ones: no new refund from them.
  const rereading = read.status !== 'ready';
  const startRefund = (row: PayAnomaly) => {
    const refundable = anomalyRefundable(row);
    if (!canRefund || rereading || refundable <= 0n) return;
    setNotice(undefined);
    refund.start({
      url: anomalyRefundUrl(row.pay_anomaly_id),
      targetType: 'pay_anomaly',
      targetId: row.pay_anomaly_id,
      label: t.refundTarget(row.channel_trade_no),
      refundable,
      refundableNote: t.refundableNote,
      unconfirmed: t.unconfirmed,
      repeat: { warning: t.repeatWarning, markerPage: anomalyMarkerPage(row.pay_anomaly_id) },
    });
  };

  const runQuery = () => {
    setFilters(draft === undefined ? {} : { payChannel: draft });
    read.restart();
  };
  const reset = () => {
    setDraft(undefined);
    setFilters({});
    read.restart();
  };

  const columns: TableColumnsType<PayAnomaly> = [
    {
      key: 'tradeNo',
      title: t.columns.tradeNo,
      render: (_, row) => <IdText value={row.channel_trade_no} full />,
    },
    {
      key: 'outTradeNo',
      title: t.columns.outTradeNo,
      width: 208,
      render: (_, row) =>
        row.out_trade_no === null || row.out_trade_no === '' ? (
          componentsTexts.placeholder
        ) : (
          <IdText value={row.out_trade_no} full />
        ),
    },
    {
      key: 'amount',
      title: t.columns.amount,
      ...moneyColumn<PayAnomaly>(),
      render: (_, row) => <MoneyText fen={fenOf(row.amount_fen)} />,
    },
    {
      key: 'refunded',
      title: t.columns.refunded,
      ...moneyColumn<PayAnomaly>(),
      render: (_, row) => <MoneyText fen={fenOf(row.refunded_fen)} />,
    },
    {
      key: 'status',
      title: t.columns.status,
      width: 96,
      render: (_, row) => <StatusTag value={row.status} mapping={ANOMALY_STATUS} />,
    },
    {
      key: 'channel',
      title: t.columns.channel,
      width: 112,
      render: (_, row) => channelLabel(row.pay_channel),
    },
    {
      key: 'received',
      title: t.columns.received,
      ...timeColumn<PayAnomaly>(),
      ...(canRefund ? {} : { width: LAST_TIME_WIDTH }),
      render: (_, row) => beijingTime(row.created_at),
    },
    ...(canRefund
      ? [
          {
            key: 'actions',
            title: t.columns.actions,
            ...actionsColumn<PayAnomaly>(1, (row) => (
              <Button
                {...ROW_ACTION}
                danger
                autoInsertSpace={false}
                disabled={rereading || anomalyRefundable(row) <= 0n}
                onClick={() => startRefund(row)}
              >
                {t.refundEntry}
              </Button>
            )),
          },
        ]
      : []),
  ];

  const filter = (
    <FilterCard onSubmit={runQuery} onReset={reset} dirty={draft !== filters.payChannel}>
      <FilterField label={t.filter.channel} htmlFor={channelId}>
        <Select<PayChannel>
          id={channelId}
          value={draft ?? null}
          allowClear
          virtual={false}
          placeholder={payOrdersTexts.all}
          options={CHANNELS.map((item) => ({ value: item, label: channelLabel(item) }))}
          onChange={(value: PayChannel | undefined) => setDraft(value ?? undefined)}
        />
      </FilterField>
    </FilterCard>
  );

  return (
    <Flex vertical gap={16}>
      {notice === undefined ? null : (
        <Alert
          key={notice.id}
          type={notice.type}
          showIcon
          closable
          role={notice.type === 'success' ? 'status' : 'alert'}
          message={notice.text}
          onClose={() => setNotice(undefined)}
        />
      )}
      <PagedCard<PayAnomaly>
        read={read}
        filter={filter}
        name={t.name}
        rowKey="pay_anomaly_id"
        columns={columns}
        filtered={filters.payChannel !== undefined}
        onReset={reset}
        note={t.note}
      />
      {refund.modal}
    </Flex>
  );
}

// 「异常收款」页签：GET /admin/v1/pay-anomalies（渠道筛选，页码分页）；证据不返回、不显示。
// F1-13b：持 pay.refund 时每行有【退款】（原路退回，CT-21e createAdminPayAnomalyRefund，不设二次验证，
// 可退金额按收款金额减已退成功先查，成功后提示退款中）。对话框关掉后重新读取列表，读完才能再点【退款】；
// 列表没有处理中的退款，之前的提交结果未知时重开先提示核对（F1-13d）。已查询的渠道与页码写进地址
// （X-1）；渠道排在状态后面、操作列固定在右侧，1280 宽下不用横向拖动（X-2）。
// TODO(规划/11 §7): 异常收款的退款记录与单笔退款详情 — blocked on pay-refunds 读接口未实现
import {
  Alert,
  Button,
  Card,
  ConfigProvider,
  Flex,
  Form,
  Select,
  Tag,
  Typography,
  theme,
} from 'antd';
import type { TableColumnsType } from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { FILTER_THEME } from '../../components/filter-bar/index.ts';
import { useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { payOrdersTexts } from '../../texts/pay-orders.ts';
import { DictName } from './DictName.tsx';
import {
  ANOMALIES_URL,
  ANOMALY_KEYS,
  CHANNELS,
  anomalyParams,
  anomalyMarkerPage,
  anomalyRefundUrl,
  anomalyRefundable,
  anomalyStatusLabel,
  anomalyStatusTone,
  beijingTime,
  channelLabel,
  money,
  orDash,
  pageFrom,
  pageParam,
  type AnomalyFilters,
  type PayAnomaly,
  type PayChannel,
} from './model.ts';
import { PagedTable, usePagedRead } from './PagedList.tsx';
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
  const { token } = theme.useToken();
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

  const code = { fontFamily: token.fontFamilyCode, wordBreak: 'break-all' } as const;
  const amount = { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } as const;
  const columns: TableColumnsType<PayAnomaly> = [
    {
      key: 'tradeNo',
      title: t.columns.tradeNo,
      render: (_, row) => <span style={code}>{row.channel_trade_no}</span>,
    },
    {
      key: 'outTradeNo',
      title: t.columns.outTradeNo,
      render: (_, row) => <span style={code}>{orDash(row.out_trade_no)}</span>,
    },
    {
      key: 'amount',
      title: t.columns.amount,
      align: 'right',
      render: (_, row) => <span style={amount}>{money(row.amount_fen)}</span>,
    },
    {
      key: 'refunded',
      title: t.columns.refunded,
      align: 'right',
      render: (_, row) => <span style={amount}>{money(row.refunded_fen)}</span>,
    },
    {
      key: 'status',
      title: t.columns.status,
      render: (_, row) => (
        <Tag color={anomalyStatusTone(row.status)} style={{ marginInlineEnd: 0 }}>
          <DictName>{anomalyStatusLabel(row.status)}</DictName>
        </Tag>
      ),
    },
    {
      key: 'channel',
      title: t.columns.channel,
      render: (_, row) => (
        <span style={{ whiteSpace: 'nowrap' }}>
          <DictName>{channelLabel(row.pay_channel)}</DictName>
        </span>
      ),
    },
    {
      key: 'received',
      title: t.columns.received,
      render: (_, row) => (
        <span style={{ whiteSpace: 'nowrap' }}>{beijingTime(row.created_at)}</span>
      ),
    },
    ...(canRefund
      ? [
          {
            key: 'actions',
            title: t.columns.actions,
            fixed: 'right' as const,
            render: (_: unknown, row: PayAnomaly) => (
              <Button
                size="small"
                danger
                autoInsertSpace={false}
                disabled={rereading || anomalyRefundable(row) <= 0n}
                onClick={() => startRefund(row)}
              >
                {t.refundEntry}
              </Button>
            ),
          },
        ]
      : []),
  ];

  return (
    <Flex vertical gap={16}>
      <Typography.Text type="secondary">{t.note}</Typography.Text>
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
      <Card>
        <ConfigProvider theme={FILTER_THEME}>
          <Form layout="vertical" component="div">
            <Flex wrap gap={16} align="flex-end">
              <Form.Item label={t.filter.channel} htmlFor={channelId} style={{ marginBottom: 0 }}>
                <Select<PayChannel>
                  id={channelId}
                  value={draft ?? null}
                  allowClear
                  virtual={false}
                  placeholder={payOrdersTexts.all}
                  style={{ width: 200 }}
                  options={CHANNELS.map((item) => ({ value: item, label: channelLabel(item) }))}
                  onChange={(value: PayChannel | undefined) => setDraft(value ?? undefined)}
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
      <PagedTable<PayAnomaly>
        read={read}
        title={t.listTitle}
        rowKey="pay_anomaly_id"
        columns={columns}
        loadingText={t.loading}
        failedText={t.failed}
        emptyText={t.empty}
      />
      {refund.modal}
    </Flex>
  );
}

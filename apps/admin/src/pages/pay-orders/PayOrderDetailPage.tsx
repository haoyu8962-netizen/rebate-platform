// 支付单详情（pay-orders/{pay_order_id}；画板 AdmPayOrderDetail，F1-13a 第一段只读）：
// GET /admin/v1/pay-orders/{pay_order_id} 的基本信息与金额、退款记录、近期渠道请求摘要（只有类型、
// 结果与时间）。不存在或他 app 的支付单（20001）显示未找到。持 pay.view 可看；不显示渠道侧用户标识。
// F1-13b 第二段写操作：持 pay.refund 时已支付的单有【发起退款】（原路退款，CT-21e createAdminPayRefund，
// 不设二次验证，成功后提示退款中并重新读取详情）；持 pay.resolve 时待支付且需人工处理的单有【立即查询】
// （resolveAdminPayOrder：totp 动态码、固定请求体、无 Idempotency-Key，按结果提示并重新读取详情）。
// F1-13d：没有拿到明确答复时提示未确认、重新读取；重新读取期间两个写入口都不可用，读取失败时整页只剩
// 【重试】，读到最新详情后才能再操作。
// TODO(规划/11 §7): 单笔退款详情与退款单列表 — blocked on pay-refunds 读接口未实现
// TODO(规划/11 §7): 【处置】、渠道通知记录、状态历史与收款凭证 — blocked on 写接口 / 读接口契约未出
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Empty,
  Flex,
  Result,
  Table,
  Typography,
  type DescriptionsProps,
  type TableColumnsType,
} from 'antd';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { MoneyText } from '../../components/money-text/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPage, usePlanned } from '../../components/planned/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  COL,
  TABLE_CARD_STYLES,
  edgePadded,
  moneyColumn,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { VisuallyHidden } from '../../components/visually-hidden/index.ts';
import { useBackToList } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { payOrdersTexts } from '../../texts/pay-orders.ts';
import { userDetailTarget } from '../ledger/links.ts';
import {
  REFUND_STATUS,
  RESOLVE_BODY,
  UUID,
  attemptKindLabel,
  attemptResultLabel,
  beijingTime,
  bizTypeLabel,
  channelLabel,
  codeOf,
  fenOf,
  money,
  orDash,
  orderRefundUrl,
  orderRefundable,
  orderResolveUrl,
  orderUrl,
  outcomeUnknown,
  refundReasonLabel,
  type PayOrder,
  type PayOrderDetail,
  type PayOrderResolveResult,
  type PayRefund,
  type QueryAttempt,
} from './model.ts';
import { OrderTags } from './OrderTags.tsx';
import { LAST_TIME_WIDTH } from './PagedList.tsx';
import { PayForbidden, canReadPayOrders } from './PayOrdersPage.tsx';
import { useRefund } from './useRefund.tsx';
import { useStepUp } from './useStepUp.tsx';

const t = payOrdersTexts.detail;
const r = payOrdersTexts.resolve;

interface Notice {
  readonly id: number;
  readonly type: 'success' | 'info' | 'warning' | 'error';
  readonly text: string;
}

type DetailState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly data: PayOrderDetail; readonly attempt: number }
  | { readonly status: 'missing' }
  | { readonly status: 'failed' }
  | { readonly status: 'forbidden' };

export interface PayOrderDetailPageProps {
  readonly access: AccessControl;
  readonly payOrderId: string;
}

export function PayOrderDetailPage({ access, payOrderId }: PayOrderDetailPageProps): ReactElement {
  const planned = usePlanned('getAdminPayOrder');
  if (planned) return <PlannedPage title={payOrdersTexts.title} />;
  if (!canReadPayOrders(access)) return <PayForbidden />;
  return <DetailContent access={access} payOrderId={payOrderId} />;
}

/** 【发起退款】: pay.refund and a PAID pay order (BR-PAY-06 ①). */
function mayRefund(access: AccessControl, order: PayOrder): boolean {
  return access.can('pay.refund') && order.status === 'PAID';
}
/** 【立即查询】: pay.resolve and a PENDING pay order with needs_manual (BR-PAY-05 ③). */
function mayResolve(access: AccessControl, order: PayOrder): boolean {
  return access.can('pay.resolve') && order.status === 'PENDING' && order.needs_manual;
}

const COLUMNS = { xs: 1, sm: 1, md: 2, lg: 2, xl: 4, xxl: 4 } as const;

/** The money first, then who and what for, the times that happened, and the internal reference. */
function summaryItems(
  order: PayOrder,
  refunds: readonly PayRefund[],
): NonNullable<DescriptionsProps['items']> {
  const f = t.fields;
  const user = userDetailTarget(order.user_id);
  // An empty optional number or time is left out.
  const optional = (key: string, label: string, children: ReactElement | string | null) =>
    children === null || children === '' ? [] : [{ key, label, children }];
  const time = (iso: string | null) => (iso === null ? null : beijingTime(iso));
  // Only contract fields are read one by one: anything else the server sends is never shown.
  return [
    { key: 'amount', label: f.amount, children: <MoneyText fen={fenOf(order.amount_fen)} /> },
    { key: 'refunded', label: f.refunded, children: <MoneyText fen={fenOf(order.refunded_fen)} /> },
    {
      key: 'refundable',
      label: f.refundable,
      children: (
        <MoneyText fen={order.status === 'PAID' ? orderRefundable(order, refunds) : null} />
      ),
    },
    {
      key: 'user',
      label: f.user,
      children: <IdText value={order.user_id} to={user.to} state={user.state} />,
    },
    { key: 'biz', label: f.biz, children: bizTypeLabel(order.biz_type) },
    { key: 'channel', label: f.channel, children: channelLabel(order.pay_channel) },
    { key: 'created', label: f.created, children: beijingTime(order.created_at) },
    ...optional('paid', f.paid, time(order.paid_at)),
    ...optional('expire', f.expire, time(order.expire_at)),
    ...optional('closed', f.closed, time(order.closed_at)),
    ...optional(
      'channelTradeNo',
      f.channelTradeNo,
      order.channel_trade_no === null || order.channel_trade_no === '' ? null : (
        <IdText value={order.channel_trade_no} full />
      ),
    ),
    { key: 'bizRef', label: f.bizRef, children: <IdText value={order.biz_ref} /> },
  ];
}

const refundColumns: TableColumnsType<PayRefund> = [
  {
    key: 'outRefundNo',
    title: t.refundColumns.outRefundNo,
    render: (_, row) => <IdText value={row.out_refund_no} full />,
  },
  {
    key: 'amount',
    title: t.refundColumns.amount,
    ...moneyColumn<PayRefund>(),
    render: (_, row) => <MoneyText fen={fenOf(row.amount_fen)} />,
  },
  {
    key: 'reason',
    title: t.refundColumns.reason,
    width: 112,
    render: (_, row) => refundReasonLabel(row.reason_code),
  },
  {
    key: 'status',
    title: t.refundColumns.status,
    width: 96,
    render: (_, row) => <StatusTag value={row.status} mapping={REFUND_STATUS} />,
  },
  {
    key: 'succeeded',
    title: t.refundColumns.succeeded,
    ...timeColumn<PayRefund>(),
    render: (_, row) => beijingTime(row.succeeded_at),
  },
  {
    key: 'channelRefundNo',
    title: t.refundColumns.channelRefundNo,
    width: COL.id,
    render: (_, row) =>
      row.channel_refund_no === null || row.channel_refund_no === '' ? (
        componentsTexts.placeholder
      ) : (
        <IdText value={row.channel_refund_no} />
      ),
  },
  {
    key: 'operator',
    title: t.refundColumns.operator,
    width: COL.id,
    // An operator that is not an id is short and shown as it is.
    render: (_, row) =>
      UUID.test(row.operator) ? <IdText value={row.operator} /> : orDash(row.operator),
  },
  {
    key: 'created',
    title: t.refundColumns.created,
    ...timeColumn<PayRefund>(),
    width: LAST_TIME_WIDTH,
    render: (_, row) => beijingTime(row.created_at),
  },
];

const attemptColumns: TableColumnsType<QueryAttempt> = [
  {
    key: 'at',
    title: t.attemptColumns.at,
    ...timeColumn<QueryAttempt>('full'),
    render: (_, row) => beijingTime(row.at),
  },
  {
    key: 'kind',
    title: t.attemptColumns.kind,
    width: 200,
    render: (_, row) => attemptKindLabel(row.kind),
  },
  {
    key: 'result',
    title: t.attemptColumns.result,
    render: (_, row) => attemptResultLabel(row.result),
  },
];

function DetailContent({ access, payOrderId }: PayOrderDetailPageProps): ReactElement {
  const getProvider = useDataProvider();
  // 【返回列表】回到打开它的那条列表记录（页签、条件、页码、滚动照旧，X-1）。
  const back = useBackToList('/pay-orders');
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<DetailState>({ status: 'loading' });

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<PayOrderDetail>({ url: orderUrl(payOrderId), method: 'get' }).then(
      (response) => {
        if (current) setState({ status: 'ready', data: response.data, attempt });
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
  }, [getProvider, payOrderId, attempt]);

  const retry = () => {
    setState({ status: 'loading' });
    setAttempt((value) => value + 1);
  };
  /** Reads the detail again, keeping the current one on screen until the answer. */
  const reload = () => setAttempt((value) => value + 1);
  /** The detail on screen is an earlier read: no write is started from it. */
  const rereading = state.status === 'ready' && state.attempt !== attempt;

  const notices = useRef(0);
  const [notice, setNotice] = useState<Notice>();
  const tell = (type: Notice['type'], text: string) => {
    notices.current += 1;
    setNotice({ id: notices.current, type, text });
  };

  const refund = useRefund({
    onAccepted: (created) => {
      tell('success', t.accepted(money(created.amount_fen)));
      reload();
    },
    onConflict: (earlierUnknown) => {
      tell('warning', earlierUnknown ? `${t.conflict}${t.unconfirmed.earlier}` : t.conflict);
      reload();
    },
    onMissing: (earlierUnknown) => {
      const texts = payOrdersTexts.refund;
      tell('error', earlierUnknown ? texts.missingOrderUnknown : texts.missingOrder);
      reload();
    },
    onCancelled: () => {
      reload();
    },
  });

  const stepUp = useStepUp();
  const resolving = useRef(false);
  const [resolveBusy, setResolveBusy] = useState(false);

  const sendResolve = async (outTradeNo: string, stepUpToken: string) => {
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    resolving.current = true;
    setResolveBusy(true);
    try {
      const response = await custom<PayOrderResolveResult>({
        url: orderResolveUrl(payOrderId),
        method: 'post',
        payload: RESOLVE_BODY,
        meta: { stepUpToken },
      });
      const status = response.data.pay_order.status;
      if (status === 'PAID') tell('success', r.paid);
      else if (status === 'CLOSED') tell('success', r.closed);
      else tell('warning', r.unchanged);
      reload();
    } catch (cause) {
      const code = codeOf(cause);
      if (code === 10003) {
        // The verification was not accepted: ask for a new code, never resend on its own.
        askResolve(outTradeNo, true);
      } else if (code === 20902) {
        tell('warning', r.conflict);
        reload();
      } else if (code === 20001) {
        tell('error', r.missing);
        reload();
      } else if (code === 10403) {
        tell('error', r.forbidden);
      } else if (outcomeUnknown(cause)) {
        tell('warning', r.unknown);
        reload();
      } else {
        tell('error', r.failed);
      }
    } finally {
      resolving.current = false;
      setResolveBusy(false);
    }
  };

  function askResolve(outTradeNo: string, again = false): void {
    stepUp.ask({
      operation: r.operation,
      details: [t.refundTarget(outTradeNo)],
      again,
      run: (stepUpToken) => void sendResolve(outTradeNo, stepUpToken),
    });
  }

  const startResolve = (order: PayOrder) => {
    if (rereading || resolving.current || stepUp.open || !mayResolve(access, order)) return;
    setNotice(undefined);
    askResolve(order.out_trade_no);
  };

  const startRefund = (order: PayOrder, refundable: bigint) => {
    if (rereading || !mayRefund(access, order) || refundable <= 0n) return;
    setNotice(undefined);
    refund.start({
      url: orderRefundUrl(payOrderId),
      targetType: 'pay_order',
      // As the server gives it: the address may spell the same id in capitals.
      targetId: order.pay_order_id,
      label: t.refundTarget(order.out_trade_no),
      refundable,
      refundableNote: t.refundableNote,
      unconfirmed: t.unconfirmed,
    });
  };

  const actionsOf = ({ pay_order: order, refunds }: PayOrderDetail): ReactElement | undefined => {
    const canRefund = mayRefund(access, order);
    const canResolve = mayResolve(access, order);
    if (!canRefund && !canResolve) return undefined;
    const refundable = orderRefundable(order, refunds);
    return (
      <>
        {rereading ? <VisuallyHidden role="status">{t.rereading}</VisuallyHidden> : null}
        {canResolve ? (
          <Button
            type={canRefund ? 'default' : 'primary'}
            autoInsertSpace={false}
            loading={resolveBusy}
            disabled={rereading}
            onClick={() => startResolve(order)}
          >
            {t.resolveEntry}
          </Button>
        ) : null}
        {canRefund ? (
          <>
            {refundable <= 0n ? (
              <Typography.Text type="secondary">{t.nothingRefundable}</Typography.Text>
            ) : null}
            <Button
              type="primary"
              danger
              autoInsertSpace={false}
              disabled={rereading || refundable <= 0n}
              onClick={() => startRefund(order, refundable)}
            >
              {t.refundEntry}
            </Button>
          </>
        ) : null}
      </>
    );
  };

  let body: ReactElement;
  if (state.status === 'loading') {
    body = (
      <Card>
        <FirstLoad />
      </Card>
    );
  } else if (state.status === 'forbidden') {
    body = (
      <Card>
        <Forbidden name={payOrdersTexts.title} />
      </Card>
    );
  } else if (state.status === 'missing') {
    body = (
      <Card>
        <Result status="warning" title={t.missing} />
      </Card>
    );
  } else if (state.status === 'failed') {
    body = (
      <Card>
        <ListFailed name={payOrdersTexts.title} onRetry={retry} />
      </Card>
    );
  } else {
    const { pay_order: order, refunds, query_attempts: attempts } = state.data;
    // Two attempts may share time, kind and result: their position keeps the keys unique.
    const attemptKeys = new Map(
      attempts.map((row, index): [QueryAttempt, string] => [row, `${index}`]),
    );
    body = (
      <>
        <Card>
          <Descriptions size="small" column={COLUMNS} items={summaryItems(order, refunds)} />
        </Card>
        <Card title={t.refundsTitle} styles={TABLE_CARD_STYLES}>
          <Table<PayRefund>
            {...tablePreset({ pagination: false })}
            rowKey="pay_refund_id"
            columns={edgePadded(refundColumns)}
            dataSource={refunds as PayRefund[]}
            locale={{
              emptyText: (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.refundsEmpty} />
              ),
            }}
          />
        </Card>
        <Card title={t.attemptsTitle} styles={TABLE_CARD_STYLES}>
          <Table<QueryAttempt>
            {...tablePreset({ pagination: false, minWidth: 560 })}
            rowKey={(row) => attemptKeys.get(row) ?? `${row.at}:${row.kind}:${row.result}`}
            columns={edgePadded(attemptColumns)}
            dataSource={attempts as QueryAttempt[]}
            locale={{
              emptyText: (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.attemptsEmpty} />
              ),
            }}
          />
        </Card>
      </>
    );
  }

  const detail = state.status === 'ready' ? state.data : undefined;
  return (
    <Flex vertical gap={16}>
      <PageHeader
        back={{ label: t.back, onClick: back }}
        title={detail === undefined ? payOrdersTexts.title : t.title(detail.pay_order.out_trade_no)}
        tags={
          detail === undefined ? undefined : (
            <>
              <Typography.Text
                aria-label={t.copy}
                copyable={{ text: detail.pay_order.out_trade_no }}
              />
              <OrderTags order={detail.pay_order} />
            </>
          )
        }
        extra={detail === undefined ? undefined : actionsOf(detail)}
      />
      {notice === undefined ? null : (
        <Alert
          key={notice.id}
          type={notice.type}
          showIcon
          closable
          role={notice.type === 'error' || notice.type === 'warning' ? 'alert' : 'status'}
          message={notice.text}
          onClose={() => setNotice(undefined)}
        />
      )}
      {body}
      {refund.modal}
      {stepUp.modal}
    </Flex>
  );
}

// Order detail subpage (/orders/<order_id>; design-hifi AdmOrderDetail, AdmAdaptOrderDetail1280;
// design/specs/admin-order-detail.md; 01 F-ADM-05, F1-07e): GET /admin/v1/orders/{order_id} only
// (a direct address never reads the list) with the status card (both lock marks side by side),
// basic and attribution information, the commission snapshot, the status history and the link
// records. 【同步此单】 (F1-07eb, CT-24n) asks a manual sync of this sub-order; 【暂停结算】 /
// 【恢复结算】, 【原因细分】 and 【指定归属】 (F1-07ee, ./detail-writes/) each show with their own
// permission point and replace the detail with the one the server answers; the raw union payload
// has no permission point yet, so it is not rendered. An unknown or
// not visible order (20001) shows nothing of it. 【返回】 goes to the list with its conditions (the
// list address, F1-07ed). 「分佣明细」 (F1-07ed) groups the snapshot's beneficiaries by role with each
// one's ratio, settlement state and forfeit mark; it shows no amount (amounts stay in 「分佣快照」).
// A display_status this console does not know shows order_status.UNKNOWN (BR-TEXT-05), and every
// unknown code is reported once (enum name and code only). An order write whose result is unknown
// (the marker of this account, ./detail-writes/) shows its read-only prompt above the detail and
// no write entry; it offers 【放弃这次提交】 (confirmed) once the page's own read is shown and no
// write of the order is waiting for its answer in this tab, never a 【关闭】 or a reread button.
// The detail is read when the page opens, once after 20902, and once each time a marker left
// before opening goes (its request got a definite answer in this tab, or it was given up): from
// that very render until that read is shown the write entries stay locked and the earlier detail
// is not shown as the current one (a read sent before it went is dropped), and 【同步此单】 is not
// shown either until that read is shown (it stays as it was while the marker is there). No read
// ever shows over a newer write (./detail-writes/detailGate.ts, BR-FUND-06).
import { beneficiary_role } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Col,
  ConfigProvider,
  Descriptions,
  Empty,
  Flex,
  Result,
  Row,
  Table,
  Tag,
  Timeline,
  Typography,
  theme,
  type DescriptionsProps,
  type TableColumnsType,
} from 'antd';
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { ProductCell } from '../../components/product-cell/index.ts';
import {
  TABLE_CARD_STYLES,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { FROM_LIST } from '../../layout/list-memory.tsx';
import { useAdminTier } from '../../layout/viewport.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { PlannedPage, usePlanned } from '../../components/planned/index.ts';
import { CONSOLE_CLOCK, type MarkerClock } from '../../components/unknown-marker/index.ts';
import { ordersTexts } from '../../texts/orders.ts';
import {
  knownStatuses,
  reportUnknownCodes,
  subReasonName,
  unknownCodesOf,
} from './detail-writes/model.ts';
import { createDetailGate } from './detail-writes/detailGate.ts';
import { OrderWrites, UnknownWritePrompt } from './detail-writes/OrderWrites.tsx';
import { useOrderMarker } from './detail-writes/useOrderMarker.ts';
import { CodeName, FlagTag, HoldTag, NamedCode, StatusTag } from './parts.tsx';
import { nextNoticeId, noticeOf, useSyncRequest, type SyncNotice } from './sync.ts';
import {
  backQueryOf,
  beijingTime,
  canOpenUser,
  failureOf,
  money,
  orderUrl,
  percent,
  platformLabel,
  roleLabel,
  searchOf,
  thisOrderRejectedText,
  userAddress,
  userText,
  type DictKind,
  type OrderDetail,
  type OrdersBackState,
} from './model.ts';

const t = ordersTexts.detail;
const dash = ordersTexts.dash;

type Beneficiary = NonNullable<OrderDetail['commission_split']>['beneficiaries'][number];
type LinkLog = OrderDetail['link_logs'][number];
type LoadStatus = 'loading' | 'ready' | 'failed' | 'missing' | 'forbidden';

export interface OrderDetailPageProps {
  readonly access: AccessControl;
  readonly orderId: string;
  /** Injected clock (AGENTS.md §4 rule 5) of the write marker; the console's default if left out. */
  readonly clock?: MarkerClock | undefined;
}

/** GET /admin/v1/orders/{order_id} not live yet (planned): the placeholder, no read (D10-284). */
export function OrderDetailPage(props: OrderDetailPageProps): ReactElement {
  const planned = usePlanned('adminGetOrder');
  return planned ? <PlannedPage title={t.title} /> : <OrderDetailContent {...props} />;
}

function OrderDetailContent({
  access,
  orderId,
  clock = CONSOLE_CLOCK,
}: OrderDetailPageProps): ReactElement {
  const getProvider = useDataProvider();
  const navigate = useNavigate();
  const location = useLocation();
  const permitted = access.can('order.view');
  const [order, setOrder] = useState<OrderDetail>();
  const [status, setStatus] = useState<LoadStatus>(permitted ? 'loading' : 'forbidden');
  const [attempt, setAttempt] = useState(0);
  const sync = useSyncRequest();
  const [notice, setNotice] = useState<SyncNotice>();
  const marker = useOrderMarker(orderId);
  // How many times the left marker went (useOrderMarker); a read is sent for each count.
  const drops = marker.drops;
  // The count at which the read now shown was sent (its detail, or a newer write's, is shown),
  // and the count of the last read that got an answer at all.
  const [readDrops, setReadDrops] = useState(drops);
  const [answeredDrops, setAnsweredDrops] = useState(drops);
  // One gate per mount: which read or write answer the page may still show.
  const [gate] = useState(createDetailGate);

  useEffect(() => {
    if (!permitted) return undefined;
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    const ticket = gate.read();
    custom<OrderDetail>({ url: orderUrl(orderId), method: 'get' }).then(
      (response) => {
        if (!current) return;
        // A newer write answer is shown already: the page keeps it (BR-FUND-06).
        if (gate.takeRead(ticket, response.data)) setOrder(response.data);
        setStatus('ready');
        setReadDrops(drops);
        setAnsweredDrops(drops);
      },
      (cause: unknown) => {
        if (!current) return;
        setAnsweredDrops(drops);
        if (!gate.takeRead(ticket, undefined)) {
          setStatus('ready');
          setReadDrops(drops);
          return;
        }
        setOrder(undefined);
        const kind = failureOf(cause);
        setStatus(kind === 'invalid' ? 'missing' : kind);
      },
    );
    // A new count drops the read under way (sent before the marker went) and reads once again.
    return () => {
      current = false;
    };
  }, [getProvider, orderId, attempt, permitted, gate, drops]);

  // Write entries are offered only once the read sent after the last drop is shown (with the
  // three other conditions: shown, known statuses, no left marker — ./detail-writes/).
  const locked = drops !== readDrops;
  // Until the read sent after the last drop answers, the earlier detail is not the current one.
  const view: LoadStatus =
    status !== 'forbidden' && (answeredDrops !== drops || (status === 'ready' && locked))
      ? 'loading'
      : status;

  const retry = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };
  // BR-TEXT-05: each unknown status code is reported once (enum name and code only).
  useEffect(() => {
    if (order !== undefined) reportUnknownCodes(unknownCodesOf(order));
  }, [order]);

  // 后台体验 X-1 / B-1: opened from a list (FROM_LIST, e.g. a user's 订单 tab or the order list) it
  // goes back to that very history entry, with its conditions, page and scroll. Under a memory
  // router the order list's later conditions are only in ordersQuery, so that list goes by it.
  const back = () => {
    const query = backQueryOf(location.state);
    const browser = window.location.pathname === location.pathname;
    const fromList =
      typeof location.state === 'object' &&
      location.state !== null &&
      'fromList' in location.state &&
      location.state.fromList === FROM_LIST.fromList;
    if (fromList && (browser || query === undefined)) {
      void navigate(-1);
      return;
    }
    const state: OrdersBackState | undefined =
      query === undefined ? undefined : { ordersQuery: query };
    void navigate(`/orders${query === undefined ? '' : searchOf(query)}`, { state });
  };

  // 【同步此单】 (F1-07eb, CT-24n): sends at once { platform, order_nos: [this sub-order] }; only
  // while the detail is shown and no reread after a drop is waiting (the write entries' gate).
  const syncThisOrder = async (shown: OrderDetail) => {
    if (view !== 'ready' || sync.busy) return;
    const outcome = await sync.send({ platform: shown.platform, order_nos: [shown.sub_order_id] });
    if (outcome === undefined) return;
    const text =
      outcome.kind === 'fields'
        ? { type: 'error' as const, text: thisOrderRejectedText(outcome.fields) }
        : noticeOf(outcome);
    setNotice(text === undefined ? undefined : { id: nextNoticeId(), ...text });
  };

  // F1-07ee writes: a success shows the detail of the response as it is (nothing derived here);
  // 20902 shows the message and reads the detail once again, without resending the write. Any
  // read sent before a success answer can no longer show over it (detailGate).
  const saved = (updated: OrderDetail, text: string) => {
    if (gate.takeWrite(updated)) {
      setOrder(updated);
      setStatus('ready');
    }
    setNotice({ id: nextNoticeId(), type: 'success', text });
  };
  const conflicted = (text: string) => {
    setNotice({ id: nextNoticeId(), type: 'warning', text });
    retry();
  };

  const header = (
    <PageHeader
      title={t.title}
      back={{ label: t.back, onClick: back }}
      tags={
        order === undefined ? undefined : (
          <>
            <IdText value={order.sub_order_id} full />
            <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
              {platformLabel(order.platform)}
            </Tag>
          </>
        )
      }
      extra={
        <>
          {order === undefined || status !== 'ready' ? null : (
            <OrderWrites
              order={order}
              access={access}
              marker={marker}
              clock={clock}
              onSaved={saved}
              onConflict={conflicted}
              locked={locked}
            />
          )}
          {/* BR-TEXT-05: no write action, 【同步此单】 included, for a status this console does not
              know; none either until the read sent after the last drop is shown (`view`,
              approvals 209). */}
          {order === undefined || view !== 'ready' || !knownStatuses(order) ? null : (
            <Button
              disabled={sync.busy}
              aria-busy={sync.busy || undefined}
              onClick={() => void syncThisOrder(order)}
            >
              {ordersTexts.sync.thisOrderEntry}
            </Button>
          )}
        </>
      }
    />
  );

  let body: ReactElement;
  if (view === 'loading') {
    body = (
      <Card>
        <FirstLoad rows={8} />
      </Card>
    );
  } else if (view === 'missing') {
    body = (
      <Card>
        <Result status="404" title={t.missingTitle} subTitle={t.missingDescription} />
      </Card>
    );
  } else if (view === 'forbidden') {
    body = (
      <Card>
        <Forbidden
          name={ordersTexts.name}
          title={t.forbiddenTitle}
          description={t.forbiddenDescription}
        />
      </Card>
    );
  } else if (view === 'failed' || order === undefined) {
    body = (
      <Card>
        <ListFailed
          name={ordersTexts.name}
          title={t.loadFailedTitle}
          description={t.loadFailedDescription}
          onRetry={retry}
        />
      </Card>
    );
  } else {
    body = <DetailBody order={order} linkUser={canOpenUser(access)} />;
  }

  return (
    <Flex vertical gap={16} style={{ minWidth: 0 }}>
      {header}
      <UnknownWritePrompt marker={marker} order={view === 'ready' && !locked ? order : undefined} />
      {notice === undefined ? null : (
        <Alert
          key={notice.id}
          type={notice.type}
          showIcon
          closable
          message={notice.text}
          onClose={() => setNotice(undefined)}
        />
      )}
      {body}
    </Flex>
  );
}

type Items = NonNullable<DescriptionsProps['items']>;

const COLUMNS = { wide: 4, standard: 4, compact: 2, narrow: 1 } as const;

/** Four columns with one item two columns wide. */
const WIDE_ITEM_COLUMNS = { ...COLUMNS, wide: 5, standard: 5 } as const;

function Fields({
  items,
  columns = COLUMNS,
}: {
  readonly items: Items;
  readonly columns?: Readonly<Record<keyof typeof COLUMNS, number>>;
}): ReactElement {
  const { token } = theme.useToken();
  const tier = useAdminTier();
  // The label sits close to its value; the space is between the rows.
  const closeLabels = { components: { Descriptions: { paddingXS: token.paddingXXS } } };
  return (
    <ConfigProvider theme={closeLabels}>
      <Descriptions
        layout="vertical"
        size="small"
        colon={false}
        column={columns[tier]}
        items={items}
        styles={{
          label: { color: token.colorTextSecondary },
          content: { marginBottom: token.marginXS },
        }}
      />
    </ConfigProvider>
  );
}

function UserId(props: {
  readonly userId: string;
  readonly linked: boolean;
  readonly short?: boolean;
}): ReactElement {
  return (
    <IdText
      value={props.userId}
      full={props.short !== true}
      {...(props.linked ? { to: userAddress(props.userId), state: FROM_LIST } : {})}
    />
  );
}

function DetailBody({
  order,
  linkUser,
}: {
  readonly order: OrderDetail;
  readonly linkUser: boolean;
}): ReactElement {
  const tier = useAdminTier();
  const { token } = theme.useToken();
  const code = { fontFamily: token.fontFamilyCode, fontSize: token.fontSizeSM } as const;
  const mono = (value: string | null): ReactNode =>
    value === null ? dash : <span style={{ ...code, wordBreak: 'break-all' }}>{value}</span>;
  const named = (kind: DictKind, value: string | null): ReactNode =>
    value === null ? dash : <CodeName kind={kind} code={value} />;

  // BR-TEXT-05 / BR-TEXT-12: a code this console does not know shows only order_status.UNKNOWN
  // (「状态更新中」), never the raw code; the raw code is left to the diagnostic report (the console
  // has no channel for it yet, FU-ADMIN-DIAG-REPORT-CHANNEL). Same judgment as the write entries'.
  const unknownCodes = new Set(unknownCodesOf(order).map((unknown) => unknown.enum));
  const unknownStatus: ReactNode = <FlagTag>{t.status.unknownDisplay}</FlagTag>;
  const status = (kind: 'platform_status' | 'rebate_status', value: string): ReactNode =>
    unknownCodes.has(kind) ? unknownStatus : <StatusTag kind={kind} code={value} />;

  const statusItems: Items = [
    {
      key: 'platform',
      label: t.status.platformStatus,
      children: status('platform_status', order.platform_status),
    },
    {
      key: 'rebate',
      label: t.status.rebateStatus,
      children: status('rebate_status', order.rebate_status),
    },
    {
      key: 'display',
      label: t.status.displayStatus,
      // Any status unknown to this console: the user-side display is unknown too (null included).
      children: !knownStatuses(order) ? (
        unknownStatus
      ) : order.display_status === null ? (
        dash
      ) : (
        <NamedCode
          name={userText('order_status', order.display_status)}
          code={order.display_status}
        />
      ),
    },
    {
      key: 'hold',
      label: t.status.hold,
      children: order.flags.hold ? (
        <HoldTag reason={order.hold_reason} />
      ) : (
        <FlagTag>{ordersTexts.flags.noHold}</FlagTag>
      ),
    },
    {
      key: 'rights',
      label: t.status.rights,
      children: order.flags.rights_pending ? (
        <FlagTag warning>{ordersTexts.flags.rightsPending}</FlagTag>
      ) : (
        <FlagTag>{ordersTexts.flags.noRights}</FlagTag>
      ),
    },
    {
      key: 'statusLock',
      label: t.status.statusLock,
      children: order.flags.status_locked ? (
        <Flex vertical align="flex-start" gap={4}>
          <FlagTag>{ordersTexts.flags.statusLocked}</FlagTag>
          <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
            {t.status.statusLockNote}
          </Typography.Text>
        </Flex>
      ) : (
        <FlagTag>{ordersTexts.flags.unlocked}</FlagTag>
      ),
    },
    {
      key: 'attributionLock',
      label: t.status.attributionLock,
      children: (
        <FlagTag>
          {order.flags.locked ? ordersTexts.flags.locked : ordersTexts.flags.unlocked}
        </FlagTag>
      ),
    },
    { key: 'pay', label: t.basic.payAmount, children: money(order.pay_amount_fen) },
    { key: 'est', label: t.basic.estCommission, children: money(order.est_commission_fen) },
    {
      key: 'settle',
      label: t.basic.settleCommission,
      children: money(order.settle_commission_fen),
    },
    {
      key: 'user',
      label: t.attribution.user,
      children:
        order.user === null ? (
          <Typography.Text type="secondary">{ordersTexts.noUser}</Typography.Text>
        ) : (
          <UserId userId={order.user.user_id} linked={linkUser} short />
        ),
    },
  ];

  const b = t.basic;
  const basicItems: Items = [
    { key: 'sub', label: b.subOrderId, children: mono(order.sub_order_id) },
    { key: 'parent', label: b.parentOrderId, children: mono(order.parent_order_id) },
    {
      key: 'title',
      label: b.productTitle,
      span: tier === 'narrow' ? 1 : 2,
      children:
        order.title === null && order.image_url === null ? (
          dash
        ) : (
          <ProductCell title={order.title ?? dash} wrapTitle imageUrl={order.image_url} />
        ),
    },
    { key: 'item', label: b.itemId, children: mono(order.raw_item_id) },
    { key: 'shop', label: b.shop, children: order.shop_name ?? mono(order.shop_id ?? null) },
    ...(order.product_key === null
      ? []
      : [{ key: 'productKey', label: b.productKey, children: mono(order.product_key) }]),
    {
      key: 'quantity',
      label: b.quantity,
      children: `${order.quantity ?? dash} / ${order.refunded_quantity ?? dash}`,
    },
    { key: 'pay', label: b.payAmount, children: money(order.pay_amount_fen) },
    { key: 'paidAt', label: b.paidAt, children: beijingTime(order.paid_at) },
    { key: 'receivedAt', label: b.receivedAt, children: beijingTime(order.received_at) },
    { key: 'settledAt', label: b.settledAt, children: beijingTime(order.settled_at) },
    { key: 'settlePeriod', label: b.settlePeriod, children: order.settle_period ?? dash },
    { key: 'creditedAt', label: b.creditedAt, children: beijingTime(order.credited_at) },
    { key: 'est', label: b.estCommission, children: money(order.est_commission_fen) },
    { key: 'settle', label: b.settleCommission, children: money(order.settle_commission_fen) },
    { key: 'rate', label: b.commissionRate, children: percent(order.commission_rate_bp) },
    { key: 'serviceFee', label: b.serviceFee, children: money(order.service_fee_fen ?? null) },
    { key: 'presale', label: b.presale, children: order.is_presale ? b.presaleYes : b.presaleNo },
    { key: 'deposit', label: b.depositPaidAt, children: beijingTime(order.deposit_paid_at) },
    {
      key: 'reason',
      label: b.reason,
      children:
        order.reason === null ? (
          dash
        ) : (
          <NamedCode name={userText('order_reason', order.reason)} code={order.reason} />
        ),
    },
    {
      key: 'reasonSub',
      label: b.reasonSub,
      children:
        order.reason_sub === undefined || order.reason_sub === null ? (
          dash
        ) : (
          <NamedCode name={subReasonName(order.reason_sub)} code={order.reason_sub} />
        ),
    },
  ];

  const a = t.attribution;
  const attributionItems: Items = [
    {
      key: 'user',
      label: a.user,
      span: tier === 'narrow' ? 1 : 2,
      children:
        order.user === null ? (
          <Typography.Text type="secondary">{ordersTexts.noUser}</Typography.Text>
        ) : (
          <Flex vertical>
            <UserId userId={order.user.user_id} linked={linkUser} />
            <Typography.Text type="secondary">{order.user.phone_masked ?? dash}</Typography.Text>
          </Flex>
        ),
    },
    { key: 'buyType', label: a.buyType, children: named('buy_type', order.buy_type) },
    { key: 'sceneBasis', label: a.sceneBasis, children: named('scene_basis', order.scene_basis) },
    { key: 'userBasis', label: a.userBasis, children: named('user_basis', order.user_basis) },
    { key: 'pid', label: a.pid, children: mono(order.pid ?? null) },
    {
      key: 'unionUserParam',
      label: a.unionUserParam,
      span: tier === 'narrow' ? 1 : 2,
      children: mono(order.union_user_param ?? null),
    },
  ];

  const split = order.commission_split;
  const s = t.split;
  const splitItems: Items =
    split === null
      ? []
      : [
          {
            key: 'rule',
            label: s.ruleVersion,
            span: tier === 'narrow' ? 1 : 2,
            children: mono(split.rule_version_id),
          },
          { key: 'type', label: s.orderType, children: named('buy_type', split.order_type) },
          { key: 'raw', label: s.rawN, children: money(split.raw_n_fen) },
          { key: 'subsidy', label: s.subsidy, children: money(split.subsidy_commission_fen) },
          { key: 'reserveBp', label: s.reserveBp, children: percent(split.reserve_bp) },
          { key: 'reserve', label: s.reserve, children: money(split.reserve_fen) },
          { key: 'tlj', label: s.tlj, children: money(split.tlj_deduct_fen) },
          { key: 'base', label: s.base, children: money(split.base_fen) },
          { key: 'retain', label: s.retain, children: money(split.platform_retain_fen) },
          { key: 'created', label: s.createdAt, children: beijingTime(split.created_at) },
        ];
  const beneficiaryColumns: TableColumnsType<Beneficiary> = [
    {
      key: 'user',
      title: s.beneficiary,
      render: (_, row) => <UserId userId={row.user_id} linked={linkUser} />,
    },
    {
      key: 'role',
      title: s.role,
      width: 200,
      render: (_, row) => <CodeName kind="beneficiary_role" code={row.role} />,
    },
    {
      key: 'ratio',
      title: s.ratio,
      align: 'right',
      width: 120,
      render: (_, row) => percent(row.ratio_bp),
    },
    {
      key: 'forfeit',
      title: s.forfeit,
      width: 200,
      render: (_, row) =>
        row.forfeit_reason === null ? dash : <span style={code}>{row.forfeit_reason}</span>,
    },
  ];

  const h = t.history;
  const linkColumns: TableColumnsType<LinkLog> = [
    {
      key: 'at',
      title: t.links.at,
      ...timeColumn<LinkLog>('full'),
      render: (_, row) => beijingTime(row.at),
    },
    {
      key: 'event',
      title: t.links.event,
      width: 200,
      render: (_, row) => <span style={code}>{row.event}</span>,
    },
    // F1-08czb: the dictionary name with the code; the code alone while it has none.
    {
      key: 'scene',
      title: t.links.scene,
      render: (_, row) => <CodeName kind="scene" code={row.scene} />,
    },
  ];

  const total = (count: number): ReactNode =>
    count === 0 ? null : (
      <Typography.Text type="secondary">{ordersTexts.total(count)}</Typography.Text>
    );
  const historyCard = (
    <Card title={h.title} extra={total(order.status_history.length)}>
      {order.status_history.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={h.empty} />
      ) : (
        <Timeline
          items={order.status_history.map((entry, index) => {
            const kind = entry.field === 'platform' ? 'platform_status' : 'rebate_status';
            return {
              key: `${index}`,
              children: (
                <Flex vertical gap={4}>
                  <Flex align="center" gap={8} wrap>
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {beijingTime(entry.at)}
                    </span>
                    <Typography.Text type="secondary">
                      {h.fields[entry.field] ?? entry.field}
                    </Typography.Text>
                    {entry.from === null ? (
                      <Typography.Text type="secondary">{h.initial}</Typography.Text>
                    ) : (
                      <StatusTag kind={kind} code={entry.from} />
                    )}
                    <span aria-hidden>{h.arrow}</span>
                    <StatusTag kind={kind} code={entry.to} />
                  </Flex>
                  <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                    {h.meta(entry.event, entry.source)}
                  </Typography.Text>
                </Flex>
              ),
            };
          })}
        />
      )}
    </Card>
  );

  const linksCard = (
    <Card
      size="small"
      title={t.links.title}
      extra={<Typography.Text type="secondary">{t.links.note}</Typography.Text>}
      styles={order.link_logs.length === 0 ? {} : TABLE_CARD_STYLES}
    >
      {order.link_logs.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.links.empty} />
      ) : (
        <Table<LinkLog>
          rowKey={(row) => `${row.at}-${row.event}-${row.scene}`}
          columns={edgePadded(linkColumns)}
          dataSource={order.link_logs}
          {...tablePreset({ minWidth: 640, pagination: false })}
        />
      )}
    </Card>
  );

  return (
    <Flex vertical gap={16} style={{ minWidth: 0 }}>
      <Card>
        <Fields items={statusItems} />
      </Card>
      <Card title={a.title}>
        <Fields items={attributionItems} columns={WIDE_ITEM_COLUMNS} />
      </Card>
      <Card title={b.title}>
        <Fields items={basicItems} />
      </Card>
      <SplitDetail order={order} linkUser={linkUser} />
      {historyCard}
      <Card size="small" title={s.title}>
        {split === null ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={s.empty} />
        ) : (
          <Flex vertical gap={16}>
            <Fields items={splitItems} />
            <Typography.Text strong>{s.beneficiaries}</Typography.Text>
            <Table<Beneficiary>
              rowKey={(row) => `${row.user_id}-${row.role}`}
              columns={beneficiaryColumns}
              dataSource={split.beneficiaries}
              {...tablePreset({ minWidth: 840, pagination: false })}
            />
          </Flex>
        )}
      </Card>
      {linksCard}
    </Flex>
  );
}

/** Beneficiary roles in contract order (beneficiary_role); an unknown role is listed after them. */
const ROLE_ORDER: readonly string[] = beneficiary_role;

/**
 * 「分佣明细」: one group per role that occurs (self → share → direct → indirect), one line per
 * beneficiary with the user, the ratio (as in the snapshot), settled or not (credited orders show
 * the Beijing credit time) and 「已没收」 for a forfeited share. No amount is shown or derived.
 */
function SplitDetail({
  order,
  linkUser,
}: {
  readonly order: OrderDetail;
  readonly linkUser: boolean;
}): ReactElement {
  const { token } = theme.useToken();
  const d = t.splitDetail;
  const split = order.commission_split;
  const small = { fontSize: token.fontSizeSM } as const;
  const settled = order.rebate_status === 'CREDITED';
  const unsettled = order.rebate_status === 'ESTIMATED' || order.rebate_status === 'WAITING';
  const state = settled ? (
    <Flex gap={8} wrap align="center">
      <Tag bordered={false} color="success" style={{ marginInlineEnd: 0 }}>
        {d.settled}
      </Tag>
      {order.credited_at === null ? null : (
        <Typography.Text type="secondary" style={small}>
          {d.creditedAt(beijingTime(order.credited_at))}
        </Typography.Text>
      )}
    </Flex>
  ) : unsettled ? (
    <FlagTag>{d.unsettled}</FlagTag>
  ) : (
    <StatusTag kind="rebate_status" code={order.rebate_status} />
  );
  const roles =
    split === null
      ? []
      : [
          ...ROLE_ORDER,
          ...split.beneficiaries
            .map((one) => one.role as string)
            .filter(
              (role, index, all) => !ROLE_ORDER.includes(role) && all.indexOf(role) === index,
            ),
        ].filter((role) => split.beneficiaries.some((one) => one.role === role));
  return (
    <Card title={d.title}>
      {split === null || split.beneficiaries.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={d.empty} />
      ) : (
        <Flex vertical gap={16}>
          {roles.map((role) => (
            <Flex key={role} vertical gap={8}>
              <Typography.Text strong>{roleLabel(role)}</Typography.Text>
              {split.beneficiaries
                .filter((one) => one.role === role)
                .map((one, index) => (
                  <Row key={`${one.user_id}-${index}`} gutter={[16, 4]} align="middle">
                    <Col xs={24} lg={9}>
                      <UserId userId={one.user_id} linked={linkUser} />
                    </Col>
                    <Col xs={6} lg={3}>
                      {percent(one.ratio_bp)}
                    </Col>
                    <Col xs={18} lg={7}>
                      {state}
                    </Col>
                    <Col xs={24} lg={5}>
                      {one.forfeit_reason === null ? null : (
                        <Flex gap={4} align="center">
                          <Tag bordered={false} color="error" style={{ marginInlineEnd: 0 }}>
                            {d.forfeited}
                          </Tag>
                          <Typography.Text type="secondary" style={small}>
                            {one.forfeit_reason}
                          </Typography.Text>
                        </Flex>
                      )}
                    </Col>
                  </Row>
                ))}
            </Flex>
          ))}
        </Flex>
      )}
    </Card>
  );
}

// The order detail drawer of the list (F1-07edb, BR-ID-46): a row's 【查看】 (or a list address
// carrying detail=<order_id>) opens it on the right without leaving the list. It reads only
// GET /admin/v1/orders/{order_id}, once per opening (【重试】 after a failure reads again), and
// shows the main fields of that order. Every opening shows only its own answer (loading until it
// arrives, nothing from an earlier opening; ./drawer-state.ts). Display only: no amount is computed
// here. 【打开整页】 (the same full page as the row's 【详情】) sits in the title row, so an order that
// needs handling is one press away (B-6).
import { useDataProvider } from '@refinedev/core';
import { Button, Flex, Result, Typography } from 'antd';
import { useEffect, useReducer, type ReactElement } from 'react';
import { DetailDrawer, type DetailDrawerProps } from '../../components/detail-drawer/index.ts';
import { DRAWER } from '../../components/dialog/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { ProductCell } from '../../components/product-cell/index.ts';
import { FROM_LIST } from '../../layout/list-memory.tsx';
import { ordersTexts } from '../../texts/orders.ts';
import { knownStatuses, subReasonName } from './detail-writes/model.ts';
import { drawerClosed, drawerStep } from './drawer-state.ts';
import { FlagTags, NamedCode, StatusTag } from './parts.tsx';
import {
  beijingTime,
  failureOf,
  money,
  orderUrl,
  platformLabel,
  userAddress,
  userText,
  type OrderDetail,
} from './model.ts';

const t = ordersTexts.drawer;
const detail = ordersTexts.detail;
const basic = detail.basic;

export interface OrderDrawerProps {
  /** The order shown; undefined: the drawer is closed. */
  readonly orderId: string | undefined;
  readonly onClose: () => void;
  /** Opens the order's full detail page (as the row's 【详情】). */
  readonly onOpenFull?: ((orderId: string) => void) | undefined;
  /** The account may open a user's detail. */
  readonly linkUser?: boolean | undefined;
}

export function OrderDrawer({
  orderId,
  onClose,
  onOpenFull,
  linkUser = false,
}: OrderDrawerProps): ReactElement | null {
  const getProvider = useDataProvider();
  const [state, dispatch] = useReducer(drawerStep, drawerClosed);
  // A new order, a close or a reopen starts a new opening before anything is shown.
  if (state.orderId !== orderId) dispatch({ type: 'show', orderId });
  const opening = state.opening;
  const shownId = state.orderId;

  useEffect(() => {
    if (shownId === undefined) return undefined;
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<OrderDetail>({ url: orderUrl(shownId), method: 'get' }).then(
      (response) => {
        if (current)
          dispatch({ type: 'answer', opening, loaded: { status: 'ready', order: response.data } });
      },
      (cause: unknown) => {
        if (!current) return;
        const kind = failureOf(cause);
        dispatch({
          type: 'answer',
          opening,
          loaded: { status: kind === 'invalid' ? 'missing' : kind },
        });
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, shownId, opening]);

  if (orderId === undefined || state.orderId !== orderId) return null;
  const shown = state.loaded;

  const retry = () => {
    dispatch({ type: 'retry' });
  };

  let notReady: ReactElement | undefined;
  if (shown === undefined) notReady = <FirstLoad rows={8} />;
  else if (shown.status === 'missing')
    notReady = (
      <Result status="404" title={detail.missingTitle} subTitle={detail.missingDescription} />
    );
  else if (shown.status === 'forbidden')
    notReady = (
      <Forbidden
        name={ordersTexts.name}
        title={detail.forbiddenTitle}
        description={detail.forbiddenDescription}
      />
    );
  else if (shown.status !== 'ready')
    notReady = (
      <ListFailed
        name={ordersTexts.name}
        title={detail.loadFailedTitle}
        description={detail.loadFailedDescription}
        onRetry={retry}
      />
    );

  return (
    <DetailDrawer
      open
      title={t.title}
      width={DRAWER.detail}
      extra={
        onOpenFull === undefined ? undefined : (
          <Button onClick={() => onOpenFull(orderId)}>{t.fullPage}</Button>
        )
      }
      groups={
        shown?.status === 'ready'
          ? [{ key: 'order', title: '', fields: fieldsOf(shown.order, linkUser) }]
          : []
      }
      onClose={onClose}
    >
      {notReady}
    </DetailDrawer>
  );
}

function fieldsOf(
  order: OrderDetail,
  linkUser: boolean,
): DetailDrawerProps['groups'][number]['fields'] {
  return [
    {
      key: 'subOrderId',
      label: ordersTexts.columns.orderNo,
      value: <IdText value={order.sub_order_id} full />,
    },
    { key: 'platform', label: ordersTexts.columns.platform, value: platformLabel(order.platform) },
    {
      key: 'product',
      label: ordersTexts.columns.product,
      value: (
        <Flex vertical gap={4} style={{ minWidth: 0 }}>
          {order.title === null &&
          order.image_url === null &&
          (order.shop_name ?? order.shop_id ?? null) === null ? null : (
            <ProductCell
              title={order.title ?? ordersTexts.dash}
              imageUrl={order.image_url}
              shopName={order.shop_name ?? order.shop_id}
            />
          )}
          <Flex align="center" gap={8}>
            <Typography.Text type="secondary">{basic.itemId}</Typography.Text>
            <IdText value={order.raw_item_id} full />
          </Flex>
        </Flex>
      ),
    },
    {
      key: 'platformStatus',
      label: ordersTexts.columns.platformStatus,
      value: <StatusTag kind="platform_status" code={order.platform_status} />,
    },
    {
      key: 'rebateStatus',
      label: ordersTexts.columns.rebateStatus,
      value: <StatusTag kind="rebate_status" code={order.rebate_status} />,
    },
    {
      key: 'flags',
      label: ordersTexts.columns.flags,
      value: <FlagTags flags={order.flags} holdReason={order.hold_reason} />,
    },
    ...(order.display_status === null || !knownStatuses(order)
      ? []
      : [
          {
            key: 'display',
            label: detail.status.displayStatus,
            value: (
              <NamedCode
                name={userText('order_status', order.display_status)}
                code={order.display_status}
              />
            ),
          },
        ]),
    ...(order.reason === null
      ? []
      : [
          {
            key: 'reason',
            label: basic.reason,
            value: (
              <Flex vertical gap={4}>
                <NamedCode name={userText('order_reason', order.reason)} code={order.reason} />
                {order.reason_sub === undefined || order.reason_sub === null ? null : (
                  <NamedCode name={subReasonName(order.reason_sub)} code={order.reason_sub} />
                )}
              </Flex>
            ),
          },
        ]),
    { key: 'payAmount', label: basic.payAmount, value: money(order.pay_amount_fen) },
    { key: 'estCommission', label: basic.estCommission, value: money(order.est_commission_fen) },
    {
      key: 'settleCommission',
      label: basic.settleCommission,
      value: money(order.settle_commission_fen),
    },
    {
      key: 'user',
      label: ordersTexts.columns.user,
      value:
        order.user === null ? (
          <Typography.Text type="secondary">{ordersTexts.noUser}</Typography.Text>
        ) : (
          <Flex vertical gap={4}>
            <IdText
              value={order.user.user_id}
              full
              {...(linkUser ? { to: userAddress(order.user.user_id), state: FROM_LIST } : {})}
            />
            <Typography.Text type="secondary">
              {order.user.phone_masked ?? ordersTexts.dash}
            </Typography.Text>
          </Flex>
        ),
    },
    { key: 'paidAt', label: ordersTexts.columns.paidAt, value: beijingTime(order.paid_at) },
  ];
}

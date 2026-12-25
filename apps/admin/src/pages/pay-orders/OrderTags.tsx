// What a pay order's status cell and title show: what needs a person first, then the status, the
// refund state derived from the amounts, and 关单中.
import { Flex, Tag } from 'antd';
import type { ReactElement } from 'react';
import { StatusTag } from '../../components/status-tag/index.ts';
import { payOrdersTexts } from '../../texts/pay-orders.ts';
import { ORDER_STATUS, refundState, type PayOrder } from './model.ts';

const t = payOrdersTexts.orders;
const flush = { marginInlineEnd: 0 } as const;

export function OrderTags({ order }: { readonly order: PayOrder }): ReactElement {
  const refunds = refundState(order);
  return (
    <Flex wrap gap={4}>
      {order.needs_manual ? (
        <Tag bordered={false} color="warning" style={flush}>
          {t.manual}
        </Tag>
      ) : null}
      <StatusTag value={order.status} mapping={ORDER_STATUS} />
      {refunds === 'none' ? null : (
        <Tag bordered={false} color="default" style={flush}>
          {refunds === 'fully' ? t.fullyRefunded : t.partlyRefunded}
        </Tag>
      )}
      {order.closing ? (
        <Tag bordered={false} color="processing" style={flush}>
          {t.closing}
        </Tag>
      ) : null}
    </Flex>
  );
}

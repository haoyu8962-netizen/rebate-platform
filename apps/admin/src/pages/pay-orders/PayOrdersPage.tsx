// 支付单（资源 pay-orders，菜单 资金 / 支付单；画板 AdmPayOrders / AdmPayRecon，F1-13a 第一段只读）：
// 「支付单」「异常收款」「收款对账」三个页签，分别只读 CT-21e 的 listAdminPayOrders、
// listAdminPayAnomalies、listAdminPayReconDiffs。持 pay.view 可看；只持 pay.refund / pay.resolve
// 时本页说明无权限、不发请求。收款不进用户余额（BR-PAY-07）的说明常驻页头。F1-13b：异常收款页签按
// pay.refund 给出【退款】；支付单的写入口在详情页。后台体验 X-1：当前页签、各页签已查询的条件与页码
// 写进地址（不新增历史记录），从详情【返回】、浏览器后退或刷新时原样还原，滚动位置也还原。
// TODO(规划/11 §7): 「退款单」页签、【导出】 — blocked on 退款单列表读接口 / 导出契约未接入
import { Alert, Card, Flex, Result, Tabs, Typography } from 'antd';
import { useState, type ReactElement } from 'react';
import { useListAddress } from '../../layout/list-memory.tsx';
import { PlannedPage, usePlanned } from '../../components/planned/index.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { payOrdersTexts as t } from '../../texts/pay-orders.ts';
import { AnomaliesTab } from './AnomaliesTab.tsx';
import { tabFrom, type PayTab } from './model.ts';
import { OrdersTab } from './OrdersTab.tsx';
import { ReconDiffsTab } from './ReconDiffsTab.tsx';

/** The four reads of CT-21e all need pay.view. */
export function canReadPayOrders(access: AccessControl): boolean {
  return access.can('pay.view');
}

export function PayTitle({ children }: { readonly children?: string }): ReactElement {
  return (
    <Typography.Title level={4} className="admin-page-title" style={{ margin: 0 }}>
      {children ?? t.title}
    </Typography.Title>
  );
}

export function PayForbidden(): ReactElement {
  return (
    <Flex vertical gap={16}>
      <PayTitle />
      <Card>
        <Result status="403" title={t.forbiddenTitle} subTitle={t.forbiddenDescription} />
      </Card>
    </Flex>
  );
}

export interface PayOrdersPageProps {
  readonly access: AccessControl;
}

export function PayOrdersPage({ access }: PayOrdersPageProps): ReactElement {
  const planned = usePlanned('listAdminPayOrders');
  if (planned) return <PlannedPage title={t.title} />;
  if (!canReadPayOrders(access)) return <PayForbidden />;
  return <PayOrdersContent access={access} />;
}

const TAB_ADDRESS = { keys: ['tab'] } as const;

function PayOrdersContent({ access }: PayOrdersPageProps): ReactElement {
  const address = useListAddress(TAB_ADDRESS);
  // The tab shown first is the one whose rows put the scroll position back (once).
  const [first] = useState<PayTab>(() => tabFrom(address.initial['tab']));
  const [tab, setTab] = useState<PayTab>(first);
  const changeTab = (key: string) => {
    const next = tabFrom(key);
    setTab(next);
    address.write({ tab: next === 'orders' ? undefined : next });
  };
  return (
    <Flex vertical gap={16}>
      <PayTitle />
      <Alert type="info" showIcon role="note" message={t.balanceNotice} />
      <Alert type="info" showIcon role="note" message={t.writeNotice} />
      <Tabs
        activeKey={tab}
        onChange={changeTab}
        items={[
          {
            key: 'orders',
            label: t.tabs.orders,
            children: <OrdersTab restoreScroll={first === 'orders'} />,
          },
          {
            key: 'anomalies',
            label: t.tabs.anomalies,
            children: <AnomaliesTab access={access} restoreScroll={first === 'anomalies'} />,
          },
          {
            key: 'recon',
            label: t.tabs.recon,
            children: <ReconDiffsTab restoreScroll={first === 'recon'} />,
          },
        ]}
      />
    </Flex>
  );
}

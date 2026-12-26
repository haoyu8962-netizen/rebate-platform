// The per-platform split of a bill's sub-orders and commission, below the totals.
import { Table, type TableColumnsType } from 'antd';
import type { ReactElement } from 'react';
import { MoneyText } from '../../components/money-text/index.ts';
import { settleBillsTexts as t } from '../../texts/settle-bills.ts';
import { count, fenOf, platformLabel, platformRows, type PlatformRow } from './model.ts';

const COLUMNS: TableColumnsType<PlatformRow> = [
  {
    key: 'platform',
    title: t.columns.platform,
    render: (_, row) => <span title={row.platform}>{platformLabel(row.platform)}</span>,
  },
  {
    key: 'orders',
    title: t.columns.orders,
    align: 'right',
    render: (_, row) => count(row.orders),
  },
  {
    key: 'commission',
    title: t.columns.commission,
    align: 'right',
    render: (_, row) => <MoneyText fen={fenOf(row.commissionFen)} />,
  },
];

const WIDTH = 480;

export function PlatformTable({
  bill,
}: {
  readonly bill: Parameters<typeof platformRows>[0];
}): ReactElement {
  return (
    <Table<PlatformRow>
      size="small"
      rowKey="platform"
      columns={COLUMNS}
      dataSource={platformRows(bill)}
      pagination={false}
      style={{ maxWidth: WIDTH }}
    />
  );
}

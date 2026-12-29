// 一个版本的平台预留表与比例矩阵（只读，生效版本卡与版本详情共用）。矩阵每行都写平台名和类型，不合并
// 单元格；间推关闭时格内不出现间推。读屏按「平台、类型、等级、本人、直推、间推」读。宽屏两张表左右排，再窄
// 就上下排；矩阵放不下时只在自己的框里横向滚动。
import { Flex, Table, Typography, type TableColumnsType } from 'antd';
import type { ReactElement } from 'react';
import { HelpTip } from '../../components/help-tip/index.ts';
import { useAdminTier } from '../../layout/viewport.ts';
import { commissionRulesTexts } from '../../texts/commission-rules.ts';
import {
  LEVELS,
  matrixRows,
  orderTypeLabel,
  percentOf,
  platformLabel,
  reserveRows,
  type MatrixRow,
  type ReserveRow,
  type VersionDetail,
} from './model.ts';

const t = commissionRulesTexts.ratios;
const { roles, unfilled } = commissionRulesTexts;
const DIGITS = { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } as const;

const RESERVE_COLUMNS: TableColumnsType<ReserveRow> = [
  {
    key: 'platform',
    title: t.reserveColumns.platform,
    rowScope: 'row',
    render: (_, row) => platformLabel(row.platform),
  },
  {
    key: 'percent',
    title: t.reserveColumns.percent,
    onCell: () => ({ style: DIGITS }),
    render: (_, row) => (row.bp === undefined ? unfilled : percentOf(row.bp)),
  },
  {
    key: 'bp',
    title: t.reserveColumns.bp,
    onCell: () => ({ style: DIGITS }),
    render: (_, row) => (row.bp === undefined ? null : t.bp(row.bp)),
  },
];

/** The heading of a table inside a card, with what it needs explained. */
export function TableHeading({
  title,
  help,
}: {
  readonly title: string;
  readonly help: string;
}): ReactElement {
  return (
    <Flex align="center" gap={4}>
      <Typography.Text strong>{title}</Typography.Text>
      <HelpTip label={title} text={help} />
    </Flex>
  );
}

export function VersionRatios({ detail }: { readonly detail: VersionDetail }): ReactElement {
  const sideBySide = useAdminTier() === 'wide';
  const matrixColumns: TableColumnsType<MatrixRow> = [
    {
      key: 'platform',
      title: t.matrixColumns.platform,
      rowScope: 'row',
      onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      render: (_, row) => platformLabel(row.platform),
    },
    {
      key: 'orderType',
      title: t.matrixColumns.orderType,
      rowScope: 'row',
      onCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      render: (_, row) => orderTypeLabel(row.orderType),
    },
    ...LEVELS.map((level, index) => ({
      key: level,
      title: level,
      onCell: () => ({ style: DIGITS }),
      render: (_: unknown, row: MatrixRow) => {
        const rule = row.cells[index];
        if (rule === undefined) return unfilled;
        return (
          <Flex wrap gap={12}>
            <span>{`${roles.own} ${percentOf(rule.r_own_bp)}`}</span>
            <span>{`${roles.direct} ${percentOf(rule.r_direct_bp)}`}</span>
            {detail.indirect_enabled ? (
              <span>{`${roles.indirect} ${percentOf(rule.r_indirect_bp)}`}</span>
            ) : null}
          </Flex>
        );
      },
    })),
  ];

  return (
    <Flex vertical={!sideBySide} gap={24} align={sideBySide ? 'flex-start' : 'stretch'}>
      <Flex vertical gap={8} style={sideBySide ? { flex: '0 0 300px' } : { minWidth: 0 }}>
        <TableHeading title={t.reserveTitle} help={t.reserveHelp} />
        <Table<ReserveRow>
          size="middle"
          rowKey="platform"
          aria-label={t.reserveTitle}
          columns={RESERVE_COLUMNS}
          dataSource={[...reserveRows(detail)]}
          pagination={false}
        />
      </Flex>
      <Flex vertical gap={8} style={sideBySide ? { flex: '1 1 0', minWidth: 0 } : { minWidth: 0 }}>
        <TableHeading title={t.matrixTitle} help={t.matrixHelp} />
        <div style={{ overflowX: 'auto' }}>
          <Table<MatrixRow>
            size="middle"
            rowKey={(row) => `${row.platform}:${row.orderType}`}
            aria-label={t.matrixTitle}
            columns={matrixColumns}
            dataSource={[...matrixRows(detail)]}
            pagination={false}
          />
        </div>
      </Flex>
    </Flex>
  );
}

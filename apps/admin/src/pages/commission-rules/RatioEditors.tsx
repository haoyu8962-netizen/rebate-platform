// 可改的两张表：平台预留与比例矩阵。改过的格子浅底色并写原值；间推关闭时间推格置灰、按 0 算，
// 原来填的留着，再打开就回来。
import { Flex, Table, theme, type TableColumnType, type TableColumnsType } from 'antd';
import type { ReactElement } from 'react';
import { commissionRulesTexts as t } from '../../texts/commission-rules.ts';
import {
  RULE_ROLES,
  cellKey,
  ratioText,
  readPercent,
  reserveOf,
  reserveText,
  type DraftForm,
  type OrderType,
  type RatioCell,
} from './draft.ts';
import {
  LEVELS,
  ORDER_TYPES,
  orderTypeLabel,
  percentOf,
  platformLabel,
  type VersionContents,
} from './model.ts';
import { PercentInput } from './PercentInput.tsx';
import { paidRatio } from './problems.ts';

/** The two ratios as shown; undefined: they are the same, or there is nothing to compare. */
export function changeOf(
  value: string,
  before: number | undefined,
): { readonly from: string; readonly to: string } | undefined {
  const reading = readPercent(value);
  if (reading.kind === 'error') return undefined;
  if (reading.kind === 'empty')
    return before === undefined ? undefined : { from: percentOf(before), to: t.unfilled };
  const to = Number(reading.bp);
  if (to === before) return undefined;
  return { from: before === undefined ? t.unfilled : percentOf(before), to: percentOf(to) };
}

export interface EditorTableProps {
  readonly form: DraftForm;
  readonly platforms: readonly string[];
  /** The ratios in use, to show what was changed; undefined: there are none yet. */
  readonly base: VersionContents | undefined;
  readonly disabled: boolean;
  /** `id` of the input of a platform's reserve or of a cell. */
  readonly idOf: (key: string) => string;
}

export interface ReserveEditorProps extends EditorTableProps {
  /** The platforms whose reserve the server found wrong. */
  readonly marked: ReadonlySet<string>;
  readonly onChange: (platform: string, value: string) => void;
}

const DIGITS = { fontVariantNumeric: 'tabular-nums' } as const;

export function ReserveEditor({
  form,
  platforms,
  base,
  disabled,
  idOf,
  marked,
  onChange,
}: ReserveEditorProps): ReactElement {
  const { token } = theme.useToken();
  const changeAt = (platform: string) =>
    base && changeOf(reserveText(form, platform), reserveOf(base, platform));
  const columns: TableColumnsType<{ readonly platform: string }> = [
    {
      key: 'platform',
      title: t.editReserves.columns.platform,
      width: 96,
      rowScope: 'row',
      render: (_, { platform }) => platformLabel(platform),
    },
    {
      key: 'percent',
      title: t.editReserves.columns.percent,
      onCell: ({ platform }) =>
        changeAt(platform) === undefined ? {} : { style: { background: token.colorInfoBg } },
      render: (_, { platform }) => {
        const change = changeAt(platform);
        return (
          <PercentInput
            id={idOf(platform)}
            name={t.editReserves.name(platformLabel(platform))}
            value={reserveText(form, platform)}
            disabled={disabled}
            marked={marked.has(platform)}
            suffix="%"
            note={change === undefined ? undefined : t.matrix.original(change.from)}
            onChange={(value) => onChange(platform, value)}
          />
        );
      },
    },
  ];
  return (
    <Table<{ readonly platform: string }>
      size="middle"
      rowKey="platform"
      aria-label={t.ratios.reserveTitle}
      columns={columns}
      dataSource={platforms.map((platform) => ({ platform }))}
      pagination={false}
    />
  );
}

export interface MatrixEditorProps extends EditorTableProps {
  /** The ratios (cellKey) the server found wrong. */
  readonly marked: ReadonlySet<string>;
  readonly onChange: (cell: RatioCell, value: string) => void;
}

interface EditRow {
  readonly platform: string;
  readonly orderType: OrderType;
}

/** Platform 72, type 56 and nine ratios of 92: the card has 962 at 1280. */
const MATRIX_WIDTH = 956;

export function MatrixEditor({
  form,
  platforms,
  base,
  disabled,
  idOf,
  marked,
  onChange,
}: MatrixEditorProps): ReactElement {
  const { token } = theme.useToken();
  const column = (cell: Pick<RatioCell, 'level' | 'role'>): TableColumnType<EditRow> => {
    const off = cell.role === 'indirect' && !form.indirectEnabled;
    const changeAt = (row: EditRow) =>
      base && changeOf(ratioText(form, { ...row, ...cell }), paidRatio(base, { ...row, ...cell }));
    return {
      key: `${cell.level}:${cell.role}`,
      title: t.matrix.column(t.roles[cell.role]),
      width: 92,
      onCell: (row) => ({
        style: {
          ...DIGITS,
          verticalAlign: 'top',
          ...(changeAt(row) === undefined ? {} : { background: token.colorInfoBg }),
        },
      }),
      render: (_, row) => {
        const at: RatioCell = { ...row, ...cell };
        const key = cellKey(at);
        const change = changeAt(row);
        return (
          <PercentInput
            id={idOf(key)}
            name={t.matrix.name(
              platformLabel(row.platform),
              orderTypeLabel(row.orderType),
              cell.level,
              t.roles[cell.role],
            )}
            // Never filled in (the first ratios of all): empty, not a 0 nobody typed.
            value={form.ratios[key] === undefined ? '' : ratioText(form, at)}
            disabled={disabled || off}
            marked={marked.has(key)}
            note={change === undefined ? undefined : t.matrix.original(change.from)}
            onChange={(value) => onChange(at, value)}
          />
        );
      },
    };
  };
  const columns: TableColumnsType<EditRow> = [
    {
      key: 'platform',
      title: t.ratios.matrixColumns.platform,
      width: 72,
      rowScope: 'row',
      render: (_, row) => platformLabel(row.platform),
    },
    {
      key: 'orderType',
      title: t.ratios.matrixColumns.orderType,
      width: 56,
      rowScope: 'row',
      render: (_, row) => orderTypeLabel(row.orderType),
    },
    ...LEVELS.map((level) => ({
      key: level,
      title: level,
      children: RULE_ROLES.map((role) => column({ level, role })),
    })),
  ];
  return (
    <Flex vertical>
      <Table<EditRow>
        size="middle"
        tableLayout="fixed"
        scroll={{ x: MATRIX_WIDTH }}
        rowKey={(row) => `${row.platform}:${row.orderType}`}
        aria-label={t.ratios.matrixTitle}
        columns={columns}
        dataSource={platforms.flatMap((platform) =>
          ORDER_TYPES.map((orderType) => ({ platform, orderType })),
        )}
        pagination={false}
      />
    </Flex>
  );
}

// The one look of the list tables. Functions and constants, not a wrapper: pages render antd
// <Table> themselves and spread `tablePreset(...)`.
import {
  Flex,
  type ButtonProps,
  type TableColumnType as ColumnType,
  type TablePaginationConfig,
} from 'antd';
import { createElement, type CSSProperties, type ReactNode } from 'react';
import { componentsTexts } from '../../texts/components.ts';

/** The widest a table may be: the content area at 1280 with the sidebar open. */
const FIT_WIDTH = 1010;

/** Column widths in px, cell padding included. */
export const COL = {
  id: 124,
  idNoCopy: 112,
  user: 136,
  money: 112,
  moneyWide: 128,
  status: 112,
  time: 104,
  timeFull: 164,
  action1: 64,
  action2: 104,
  action3: 150,
  /** `columnWidth` of a rowSelection: the checkbox then sits 16 px from the card's edge. */
  select: 48,
} as const;

export interface TablePresetOptions {
  /** Sum of the column widths; the table scrolls sideways below it. Default 1010. */
  readonly minWidth?: number | undefined;
  /** Shown as 「共 N 条」 beside the pager. */
  readonly total?: number | undefined;
  /** The page's own pager settings (current, pageSize, onChange…); `false` for no pager. */
  readonly pagination?: TablePaginationConfig | false | undefined;
}

export interface TablePreset {
  readonly size: 'middle';
  readonly tableLayout: 'fixed';
  readonly scroll: { x: number };
  readonly pagination: TablePaginationConfig | false;
}

export function tablePreset({
  minWidth = FIT_WIDTH,
  total,
  pagination = {},
}: TablePresetOptions = {}): TablePreset {
  return {
    size: 'middle',
    tableLayout: 'fixed',
    scroll: { x: minWidth },
    pagination:
      pagination === false
        ? false
        : {
            position: ['bottomRight'],
            showSizeChanger: false,
            showTotal: componentsTexts.dataTable.total,
            ...(total === undefined ? {} : { total }),
            ...pagination,
            // The table card has no padding of its own.
            style: { paddingInline: 'var(--space-4)', ...pagination.style },
          },
  };
}

/** `styles` of the Card around a table: the table meets the card's edges. */
export const TABLE_CARD_STYLES = { body: { padding: 0 } } as const;

/** Tabs row or toolbar above the table inside that card. */
export const TABLE_TOOLBAR_STYLE = { padding: 'var(--space-4)' } as const;

type Cells<Row> = Pick<ColumnType<Row>, 'onCell' | 'onHeaderCell'>;

function padded<Row>(column: ColumnType<Row>, style: CSSProperties): Cells<Row> {
  return {
    onCell: (row, index) => {
      const cell = column.onCell?.(row, index);
      return { ...cell, style: { ...cell?.style, ...style } };
    },
    onHeaderCell: (data, index) => {
      const cell = column.onHeaderCell?.(data, index);
      return { ...cell, style: { ...cell?.style, ...style } };
    },
  };
}

/**
 * The columns with 16 px between the card's edge and the first and last cell. Call it last, on the
 * columns that are shown. `start: false` when a checkbox or expand column comes before them.
 */
export function edgePadded<Row>(
  columns: readonly ColumnType<Row>[],
  { start = true }: { readonly start?: boolean | undefined } = {},
): ColumnType<Row>[] {
  const last = columns.length - 1;
  return columns.map((column, index) =>
    (index === 0 && start) || index === last
      ? {
          ...column,
          ...padded(column, {
            ...(index === 0 && start ? { paddingInlineStart: 'var(--space-4)' } : {}),
            ...(index === last ? { paddingInlineEnd: 'var(--space-4)' } : {}),
          }),
        }
      : column,
  );
}

const DIGITS = { fontVariantNumeric: 'tabular-nums' } as const;

/** Amounts: right-aligned, equal-width digits, one line. `wide` for amounts of ten million up. */
export function moneyColumn<Row>(
  size: 'normal' | 'wide' = 'normal',
): Pick<ColumnType<Row>, 'width' | 'align' | 'onCell'> {
  return {
    width: size === 'wide' ? COL.moneyWide : COL.money,
    align: 'right',
    onCell: () => ({ style: { ...DIGITS, whiteSpace: 'nowrap' } }),
  };
}

/** Times `YYYY-MM-DD HH:mm:ss`: broken after the date by default, on one line with `full`. */
export function timeColumn<Row>(
  size: 'two-line' | 'full' = 'two-line',
): Pick<ColumnType<Row>, 'width' | 'onCell'> {
  const full = size === 'full';
  return {
    width: full ? COL.timeFull : COL.time,
    onCell: () => ({ style: { ...DIGITS, whiteSpace: full ? 'nowrap' : 'normal' } }),
  };
}

/** Spread on every row action, with `aria-label` 「动作 行主标识」. */
export const ROW_ACTION = {
  type: 'link',
  size: 'small',
  style: { padding: 0 },
} as const satisfies ButtonProps;

/** The last column: up to three ROW_ACTION buttons 8 apart, fixed to the right. */
export function actionsColumn<Row>(
  count: 1 | 2 | 3,
  render: (row: Row) => ReactNode,
): Pick<ColumnType<Row>, 'width' | 'fixed' | 'render'> {
  return {
    width: { 1: COL.action1, 2: COL.action2, 3: COL.action3 }[count],
    fixed: 'right',
    render: (_value: unknown, row) => createElement(Flex, { gap: 8 }, render(row)),
  };
}

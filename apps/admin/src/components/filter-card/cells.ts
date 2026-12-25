// The filter grid: how wide a cell is, what a field takes, and whether it holds a value.
import { isValidElement, type ReactNode } from 'react';
import type { AdminTier } from '../../layout/viewport.ts';

/** Cells per row. */
const CELLS: Readonly<Record<AdminTier, number>> = { wide: 4, standard: 4, compact: 2, narrow: 1 };

/** antd's 24-column width of `span` cells. */
export function cellWidth(tier: AdminTier, span: 1 | 2): number {
  return (24 / CELLS[tier]) * Math.min(span, CELLS[tier]);
}

function propsOf(node: ReactNode): Readonly<Record<string, unknown>> {
  return isValidElement<Readonly<Record<string, unknown>>>(node) ? node.props : {};
}

/** The cells of a FilterField, or of a DateRangeField (two when it has a time). */
export function spanOf(field: ReactNode): 1 | 2 {
  const { span, showTime } = propsOf(field);
  return span === 2 || (showTime !== undefined && showTime !== false) ? 2 : 1;
}

function hasValue(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  return typeof value === 'object' ? Object.values(value).some(hasValue) : true;
}

/** Its `filled`, else its own `value` (DateRangeField), else the `value` of its control. */
export function isFilled(field: ReactNode): boolean {
  const { filled, value, children } = propsOf(field);
  if (typeof filled === 'boolean') return filled;
  return hasValue(value ?? propsOf(children as ReactNode).value);
}

/** How many of the fields with these spans fit into `cells` cells. */
export function fitting(spans: readonly number[], cells: number): number {
  let used = 0;
  const over = spans.findIndex((span) => (used += span) > cells);
  return over === -1 ? spans.length : over;
}

/** Columns (of 24) free after fields with these spans; 24 when the next cell starts a new row. */
export function freeColumns(tier: AdminTier, spans: readonly (1 | 2)[]): number {
  let used = 0;
  for (const span of spans) {
    const width = cellWidth(tier, span);
    used = used + width > 24 ? width : used + width;
  }
  return used === 24 ? 24 : 24 - used;
}

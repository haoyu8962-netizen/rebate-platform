// Widths and body behaviour of the dialogs and drawers.
import type { CSSProperties } from 'react';

/** Modal widths: a plain confirmation, 1–6 fields, a detail table, a wide table. */
export const DIALOG = { confirm: 480, form: 560, table: 760, wide: 1040 } as const;

/** Drawer widths; pass them through `drawerWidth`. */
export const DRAWER = { detail: 640, table: 720, compare: 800 } as const;

/** A drawer width that never exceeds the viewport. */
export function drawerWidth(width: number): string {
  return `min(${String(width)}px, 100vw)`;
}

/**
 * `styles={{ body: DIALOG_BODY }}` of a Modal: the body scrolls while the title and the buttons
 * stay in view. The inline padding, taken back by the margin, keeps focus rings from being clipped.
 */
export const DIALOG_BODY = {
  maxHeight: 'calc(100vh - 220px)',
  overflowY: 'auto',
  overflowX: 'hidden',
  marginInline: 'calc(var(--space-1) * -1)',
  paddingInline: 'var(--space-1)',
} as const satisfies CSSProperties;

/** Spread on every Modal that acts or takes input. */
export const DIALOG_PROPS = { centered: true, maskClosable: false } as const;

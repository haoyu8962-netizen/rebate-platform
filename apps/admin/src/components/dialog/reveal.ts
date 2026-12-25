import { useLayoutEffect, useRef, type RefObject } from 'react';

/** What decides whether the dialog's body is scrolled to its end. */
export interface RevealState {
  /** The step-up dialog is open above this one. */
  readonly covered: boolean;
  /** The unknown-outcome notice is shown. */
  readonly unknown: boolean;
  /** The red line's text, if any. */
  readonly error: string | undefined;
}

function scrollBody(anchor: HTMLElement | null): HTMLElement | undefined {
  for (let node = anchor?.parentElement; node; node = node.parentElement)
    if (getComputedStyle(node).overflowY === 'auto') return node;
  return undefined;
}

/**
 * Scrolls the DIALOG_BODY that holds `anchor` to its end when, while not covered, the
 * unknown-outcome notice appears, the red line appears or changes its text, or the dialog stops
 * being covered with either of them shown. No other render scrolls it, and focus never moves.
 */
export function useRevealNotices(
  anchor: RefObject<HTMLElement | null>,
  { covered, unknown, error }: RevealState,
): void {
  const seen = useRef<RevealState>({ covered, unknown: false, error: undefined });
  useLayoutEffect(() => {
    const before = seen.current;
    seen.current = { covered, unknown, error };
    if (covered) return;
    const reveal =
      (unknown && !before.unknown) ||
      (error !== undefined && error !== before.error) ||
      (before.covered && (unknown || error !== undefined));
    if (!reveal) return;
    const body = scrollBody(anchor.current);
    if (body !== undefined) body.scrollTop = body.scrollHeight;
  }, [anchor, covered, unknown, error]);
}

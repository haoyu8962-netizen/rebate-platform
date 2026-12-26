import {
  createElement,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react';

/** Clipped, not `display: none`: the text stays readable, focusable and 1px in size. */
export const VISUALLY_HIDDEN: CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
};

export interface VisuallyHiddenProps {
  readonly as?: 'span' | 'div' | 'label' | 'p' | 'h1' | 'h2' | 'h3' | 'h4';
  readonly id?: string;
  /** With `as="label"`. */
  readonly htmlFor?: string;
  readonly role?: string;
  /** -1 for a heading that receives focus from code. */
  readonly tabIndex?: number;
  readonly children: ReactNode;
  readonly ref?: Ref<HTMLElement>;
}

/** Text for screen readers only. */
export function VisuallyHidden({ as = 'span', ...rest }: VisuallyHiddenProps): ReactElement {
  return createElement(as, { ...rest, style: VISUALLY_HIDDEN });
}

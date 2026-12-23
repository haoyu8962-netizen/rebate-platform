import type { MouseEvent, ReactElement, ReactNode } from 'react';
import {
  BUTTON_FULL_WIDTH,
  BUTTON_LABEL,
  BUTTON_LOADING,
  BUTTON_SPINNER,
  BUTTON_VARIANT,
} from './styles.ts';

/** `icon` is the icon-only button: the icon is the child and `aria-label` names it. */
export type ButtonVariant = keyof typeof BUTTON_VARIANT;

export interface ButtonProps {
  /** Defaults to `primary`. */
  variant?: ButtonVariant;
  /** Native button type; defaults to `button` so a button inside a form does not submit. */
  type?: 'button' | 'submit' | 'reset';
  /**
   * In-button loading (ui-rules §3.6): a spinner over the kept label, `aria-busy`, clicks and
   * form submits ignored, width unchanged.
   */
  loading?: boolean;
  /** Show a visible pending label in place of the spinner, keeping focus and the busy guard. */
  loadingLabel?: string;
  disabled?: boolean;
  /** Fills the width of its container (block actions, "load more"). */
  fullWidth?: boolean;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  'aria-label'?: string;
  /** The button opens a dialog (e.g. a sheet with an explanation). */
  'aria-haspopup'?: 'dialog';
  children?: ReactNode;
}

/** Native `<button>` with a pressed look and the shared focus ring. */
export function Button({
  variant = 'primary',
  type = 'button',
  loading = false,
  loadingLabel,
  disabled = false,
  fullWidth = false,
  onClick,
  'aria-label': ariaLabel,
  'aria-haspopup': hasPopup,
  children,
}: ButtonProps): ReactElement {
  const spinner = loading && loadingLabel === undefined;
  const handleClick = (event: MouseEvent<HTMLButtonElement>): void => {
    if (loading) {
      // Guards repeat taps: no callback and no form submit while busy.
      event.preventDefault();
      return;
    }
    onClick?.(event);
  };
  return (
    <button
      type={type}
      className={
        fullWidth ? `${BUTTON_VARIANT[variant]} ${BUTTON_FULL_WIDTH}` : BUTTON_VARIANT[variant]
      }
      disabled={disabled}
      aria-busy={loading ? true : undefined}
      aria-label={ariaLabel}
      aria-haspopup={hasPopup}
      onClick={handleClick}
    >
      {/* The spinner keeps the original label laid out and accessible. */}
      <span className={spinner ? `${BUTTON_LABEL} opacity-0` : BUTTON_LABEL}>
        {loading ? (loadingLabel ?? children) : children}
      </span>
      {spinner ? (
        <span data-slot="button-loading" aria-hidden="true" className={BUTTON_LOADING}>
          <span className={BUTTON_SPINNER} />
        </span>
      ) : null}
    </button>
  );
}

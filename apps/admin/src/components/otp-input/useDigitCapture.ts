import { useEffect, type RefObject } from 'react';

const DIGIT = /^[0-9]$/;
const WHOLE_CODE = /^[0-9]{6}$/;
const CONTROL = 'input, textarea, select, button, a[href], [contenteditable="true"]';

/**
 * The code input when it may take over: it is usable, and the focus rests on something that takes
 * no typing (the step title, the dialog, the page), in the same dialog as the input if there is one.
 */
function capturing(input: HTMLInputElement | null): input is HTMLInputElement {
  if (input === null || input.disabled || input.closest('[inert]') !== null) return false;
  const active = document.activeElement;
  if (active === null || active === document.body) return true;
  if (active.matches(CONTROL)) return false;
  return active.closest('[role="dialog"]') === input.closest('[role="dialog"]');
}

/** Sets the value the way typing does, so the controlled input's onChange runs. */
function enter(input: HTMLInputElement, value: string): void {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * Digits typed, or six digits pasted, while the focus is on the step title or the dialog go to the
 * code input. The initial focus stays where the step put it (the title, for screen readers).
 */
export function useDigitCapture(inputRef: RefObject<HTMLInputElement | null>): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || !DIGIT.test(event.key)) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const input = inputRef.current;
      if (!capturing(input)) return;
      // The browser then types this same key into the input.
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    };
    const onPaste = (event: ClipboardEvent): void => {
      const code = (event.clipboardData?.getData('text') ?? '').replace(/\s/g, '');
      if (event.defaultPrevented || !WHOLE_CODE.test(code)) return;
      const input = inputRef.current;
      if (!capturing(input)) return;
      event.preventDefault();
      input.focus();
      enter(input, code);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('paste', onPaste);
    };
  }, [inputRef]);
}

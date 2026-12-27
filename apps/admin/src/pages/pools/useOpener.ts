import { useCallback, useMemo, useRef } from 'react';

/**
 * The dialogs of these pages go away by unmounting, which leaves the focus nowhere: `remember` when
 * one opens, `restore` when it closes puts the focus back on what opened it (if it is still there).
 */
export function useOpener(): { readonly remember: () => void; readonly restore: () => void } {
  const opener = useRef<Element | null>(null);
  const remember = useCallback(() => {
    opener.current = document.activeElement;
  }, []);
  const restore = useCallback(() => {
    setTimeout(() => {
      if (opener.current instanceof HTMLElement && opener.current.isConnected)
        opener.current.focus({ preventScroll: true });
    });
  }, []);
  return useMemo(() => ({ remember, restore }), [remember, restore]);
}

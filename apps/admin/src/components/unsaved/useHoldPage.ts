// Unsaved input of a page: the shell asks before leaving, and the browser before a reload or closing
// the tab.
import { useEffect } from 'react';
import { useUnsavedFlag } from './context.ts';

export function useHoldPage(dirty: boolean): void {
  useUnsavedFlag(dirty);
  useEffect(() => {
    if (!dirty) return undefined;
    const hold = (event: BeforeUnloadEvent): void => event.preventDefault();
    window.addEventListener('beforeunload', hold);
    return () => window.removeEventListener('beforeunload', hold);
  }, [dirty]);
}

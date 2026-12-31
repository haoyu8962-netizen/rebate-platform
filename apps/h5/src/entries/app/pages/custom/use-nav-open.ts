import { call, has } from '@couli/bridge-sdk';
import type { bridge } from '@couli/contracts-ts';
import { useMemo, useState } from 'react';

export type OpenTarget = (target: bridge.RouteTarget) => void;

/**
 * Opens a target through native. `open` is null when native has no nav.open (nothing is
 * tappable); `failed` is true from a failed open until the next tap.
 */
export function useNavOpen(): { open: OpenTarget | null; failed: boolean } {
  const [failed, setFailed] = useState(false);
  const open = useMemo<OpenTarget | null>(() => {
    const navOpen = has('nav.open');
    if (navOpen === null) return null;
    return (target) => {
      setFailed(false);
      call(navOpen, target).then(
        ({ opened }) => setFailed(!opened),
        () => setFailed(true),
      );
    };
  }, []);
  return { open, failed };
}

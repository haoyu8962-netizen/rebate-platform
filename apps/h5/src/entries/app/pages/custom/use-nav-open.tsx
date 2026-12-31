import { call, has } from '@couli/bridge-sdk';
import type { bridge } from '@couli/contracts-ts';
import { useMemo, useState, type ReactElement } from 'react';
import { Toast } from '../../../../components/base/index.ts';
import { customTexts } from '../../../../texts/custom.ts';

export type OpenTarget = (target: bridge.RouteTarget) => void;

/** Opens a target through native; `open` is null when native has no nav.open (nothing is tappable). */
export function useNavOpen(): { open: OpenTarget | null; notice: ReactElement | null } {
  const navOpen = useMemo(() => has('nav.open'), []);
  const [failures, setFailures] = useState(0);
  const open = useMemo<OpenTarget | null>(() => {
    if (navOpen === null) return null;
    const fail = (): void => setFailures((count) => count + 1);
    return (target) => {
      call(navOpen, target).then(({ opened }) => {
        if (!opened) fail();
      }, fail);
    };
  }, [navOpen]);
  // A new key per failure, so the same sentence is shown and announced again.
  const notice = failures === 0 ? null : <Toast key={failures} message={customTexts.openFailed} />;
  return { open, notice };
}

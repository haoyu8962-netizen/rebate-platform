import type { BridgeMethods } from '@couli/bridge-sdk';
import { useRef, useState, type ReactElement } from 'react';
import { Button } from '../../../../components/base/index.ts';
import { helpActions } from '../../../../texts/help.ts';
import type { HelpBridge } from './parts.tsx';

export type Practice = 'orders' | 'ledger' | { q: string; platform?: 'taobao' | 'jd' | 'pdd' };

/** Explicit, app-owned targets only. Neither article markup nor URLs supply bridge parameters. */
function action(practice: Practice): {
  target: BridgeMethods['nav.open']['params'];
  label: string;
  path: string;
} {
  if (practice === 'orders') {
    return { target: { route: 'OrderList', params: { scope: 'self' } }, ...helpActions.orders };
  }
  if (practice === 'ledger') {
    return { target: { route: 'Ledger', params: {} }, ...helpActions.ledger };
  }
  return {
    target: { route: 'Search', params: practice },
    label: helpActions.search.label(practice.q),
    path: helpActions.search.path(practice.q),
  };
}

/** Keep the lesson in place on cancellation. Do not reopen after login or retry on failure. */
export function PracticeButton({
  bridge,
  practice,
}: {
  bridge: HelpBridge;
  practice: Practice;
}): ReactElement {
  const opening = useRef(false);
  const [pending, setPending] = useState(false);
  const [manual, setManual] = useState(false);
  const { target, label, path } = action(practice);
  const handle = bridge.isInApp() ? bridge.has('nav.open') : null;
  async function open(): Promise<void> {
    if (handle === null || opening.current) return;
    opening.current = true;
    setPending(true);
    try {
      const result = await bridge.call(handle, target);
      setManual(!result.opened);
    } catch {
      setManual(true);
    } finally {
      opening.current = false;
      setPending(false);
    }
  }
  return (
    <>
      {handle === null ? null : (
        <Button variant="secondary" fullWidth loading={pending} onClick={() => void open()}>
          {label}
        </Button>
      )}
      {manual || handle === null ? (
        <p
          role="status"
          className="text-couli-footnote leading-couli-footnote text-couli-text-secondary"
        >
          {path}
        </p>
      ) : null}
    </>
  );
}

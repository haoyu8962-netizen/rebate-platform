// Opening a menu's address from the shell's own links (sidebar, breadcrumb).
import type { MouseEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useHasUnsaved, useLeaveGuard } from '../components/unsaved/index.ts';
import { listResetState } from './list-memory.tsx';

/** Menus whose page is not built yet: App shows the placeholder, the sidebar greys them. */
export const UNCONNECTED_MENUS: ReadonlySet<string> = new Set([
  'pools',
  'content',
  'commission-rules',
  'reports',
]);

/** A click that opens the link here; any other button or a modifier key is the browser's. */
const opensHere = (event: MouseEvent): boolean =>
  event.button === 0 && !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey;

/** The click handler of a link to a menu's address. */
export function useMenuLink(): (event: MouseEvent<HTMLAnchorElement>, path: string) => void {
  const location = useLocation();
  const navigate = useNavigate();
  const hasUnsaved = useHasUnsaved();
  const guardLeave = useLeaveGuard();

  // The current menu again: back to the page's start (bare address, default conditions, top), as a
  // new history entry when there is something to go back to, so the screen, the address and the
  // back button agree (后台体验 S2-1). A plain link would replace the entry and leave a page that
  // writes its conditions in place showing them under the bare address.
  const toStart = (path: string): void => {
    const bare = location.search === '' && window.location.search === '';
    void navigate(path, { replace: bare, state: listResetState() });
  };

  return (event, path) => {
    if (!opensHere(event)) return;
    const again = location.pathname === path;
    // With unsaved input on the page the same navigation waits for the confirmation (F1-08cv);
    // without any, another menu's link works as it is.
    if (!hasUnsaved()) {
      if (!again) return;
      event.preventDefault();
      toStart(path);
      return;
    }
    event.preventDefault();
    guardLeave(() => {
      if (again) toStart(path);
      else void navigate(path);
    });
  };
}

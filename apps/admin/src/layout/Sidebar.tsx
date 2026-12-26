import { Layout, Menu, Typography, type MenuProps } from 'antd';
import { useEffect, useLayoutEffect, useRef, type MouseEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useHasUnsaved, useLeaveGuard } from '../components/unsaved/index.ts';
import { listResetState } from './list-memory.tsx';
import type { AdminMenuGroup } from '../resources/index.ts';
import { shellTexts } from '../texts/shell.ts';
import { SIDEBAR_ID, resetSidebar, sidebarOpen, useSidebarState } from './sidebar-state.ts';
import { usePublishedAdminTier } from './viewport.ts';

export interface SidebarProps {
  readonly groups: readonly AdminMenuGroup[];
  readonly activeId: string | undefined;
}

const SIDER_WIDTH = 220;

/** A click that opens the link here; any other button or a modifier key is the browser's. */
const opensHere = (event: MouseEvent): boolean =>
  event.button === 0 && !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey;

/**
 * Brand plus the permitted menu groups, in catalogue order (antd Layout.Sider + Menu), docked
 * beside the content. The top bar's toggle hides it (the content then takes the full width) and
 * shows it again.
 */
export function Sidebar({ groups, activeId }: SidebarProps) {
  const tier = usePublishedAdminTier();
  const current = useSidebarState();
  const open = sidebarOpen(current, tier);
  const location = useLocation();
  const navigate = useNavigate();
  const hasUnsaved = useHasUnsaved();
  const guardLeave = useLeaveGuard();
  const navRef = useRef<HTMLElement>(null);

  // The current menu again: back to the page's start (bare address, default conditions, top), as a
  // new history entry when there is something to go back to, so the screen, the address and the
  // back button agree (后台体验 S2-1). A plain link would replace the entry and leave a page that
  // writes its conditions in place showing them under the bare address.
  const toStart = (path: string): void => {
    const bare = location.search === '' && window.location.search === '';
    void navigate(path, { replace: bare, state: listResetState() });
  };
  const restart = (event: MouseEvent<HTMLAnchorElement>, path: string): void => {
    if (location.pathname !== path) return;
    if (!opensHere(event)) return;
    event.preventDefault();
    toStart(path);
  };

  // With unsaved input on the page the same navigation waits for the confirmation (F1-08cv);
  // without any, the link and `restart` work as they are.
  const follow = (event: MouseEvent<HTMLAnchorElement>, path: string): void => {
    if (!opensHere(event) || !hasUnsaved()) {
      restart(event, path);
      return;
    }
    event.preventDefault();
    guardLeave(() => {
      if (location.pathname === path) toStart(path);
      else void navigate(path);
    });
  };

  // A newly mounted shell starts with the sidebar open.
  useLayoutEffect(() => {
    resetSidebar();
  }, []);

  // Opened from an address, a card or the search: the current menu may be below the fold.
  useEffect(() => {
    const current = navRef.current?.querySelector('[aria-current="page"]') ?? null;
    if (current !== null && typeof current.scrollIntoView === 'function')
      current.scrollIntoView({ block: 'nearest' });
  }, [activeId, open]);

  const items: MenuProps['items'] = groups.map((group) => ({
    type: 'group',
    key: group.key,
    // Group titles stay headings (screen-reader navigation by heading).
    label: <h2 className="admin-nav-heading">{group.label}</h2>,
    children: group.items.map((item) => ({
      key: item.id,
      label: (
        <Link
          to={`/${item.id}`}
          // The menu item draws its own hover; the theme underlines text links only.
          style={{ textDecoration: 'none' }}
          aria-current={item.id === activeId ? 'page' : undefined}
          onClick={(event) => follow(event, `/${item.id}`)}
        >
          {item.label}
        </Link>
      ),
    })),
  }));

  return (
    <Layout.Sider
      id={SIDEBAR_ID}
      theme="light"
      width={SIDER_WIDTH}
      className="admin-sider"
      style={open ? undefined : { display: 'none' }}
    >
      <div className="admin-brand">
        <span className="admin-brand-logo" aria-hidden="true">
          {shellTexts.brandLogo}
        </span>
        <Typography.Text strong>{shellTexts.brand}</Typography.Text>
      </div>
      <nav ref={navRef} aria-label={shellTexts.mainNavigation}>
        <Menu
          mode="inline"
          items={items}
          selectedKeys={activeId === undefined ? [] : [activeId]}
          className="admin-nav-menu"
        />
      </nav>
    </Layout.Sider>
  );
}

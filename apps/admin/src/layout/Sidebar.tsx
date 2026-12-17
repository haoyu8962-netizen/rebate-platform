import { Layout, Menu, Typography, type MenuProps } from 'antd';
import { useLayoutEffect, type MouseEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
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

  // The current menu again: back to the page's start (bare address, default conditions, top), as a
  // new history entry when there is something to go back to, so the screen, the address and the
  // back button agree (后台体验 S2-1). A plain link would replace the entry and leave a page that
  // writes its conditions in place showing them under the bare address.
  const restart = (event: MouseEvent<HTMLAnchorElement>, path: string): void => {
    if (location.pathname !== path) return;
    if (event.button !== 0 || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey)
      return;
    event.preventDefault();
    const bare = location.search === '' && window.location.search === '';
    void navigate(path, { replace: bare, state: listResetState() });
  };

  // A newly mounted shell starts with the sidebar open.
  useLayoutEffect(() => {
    resetSidebar();
  }, []);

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
          aria-current={item.id === activeId ? 'page' : undefined}
          onClick={(event) => restart(event, `/${item.id}`)}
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
      <nav aria-label={shellTexts.mainNavigation}>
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

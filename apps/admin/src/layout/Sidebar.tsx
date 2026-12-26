import { Layout, Menu, Typography, theme, type MenuProps } from 'antd';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { Link } from 'react-router';
import type { AdminMenuGroup } from '../resources/index.ts';
import { shellTexts } from '../texts/shell.ts';
import { UNCONNECTED_MENUS, useMenuLink } from './menu-link.ts';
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
  const { token } = theme.useToken();
  const tier = usePublishedAdminTier();
  const current = useSidebarState();
  const open = sidebarOpen(current, tier);
  const follow = useMenuLink();
  const navRef = useRef<HTMLElement>(null);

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
          style={{
            textDecoration: 'none',
            ...(UNCONNECTED_MENUS.has(item.id) && item.id !== activeId
              ? { color: token.colorTextSecondary }
              : {}),
          }}
          title={UNCONNECTED_MENUS.has(item.id) ? shellTexts.unconnected : undefined}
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

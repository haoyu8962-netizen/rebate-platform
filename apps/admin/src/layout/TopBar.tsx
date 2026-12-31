import { DownOutlined, MenuFoldOutlined, MenuUnfoldOutlined } from '@ant-design/icons';
import { Breadcrumb, Button, Dropdown, Flex, Layout, Tag, Typography, theme } from 'antd';
import type { AdminSearchHitType } from '@couli/contracts-ts';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router';
import { AdminSearch } from '../components/search/index.ts';
import { useLeaveGuard } from '../components/unsaved/index.ts';
import type { AdminEnvironment } from '../shell-options.ts';
import { shellTexts } from '../texts/shell.ts';
import { useMenuLink } from './menu-link.ts';
import { SIDEBAR_ID, setSidebarOpen, sidebarOpen, useSidebarState } from './sidebar-state.ts';
import { useAdminTier } from './viewport.ts';

export interface Crumb {
  readonly label: string;
  /** The level's own address: it is a link. */
  readonly path?: string | undefined;
}

export interface AccountAction {
  readonly key: string;
  readonly label: string;
  readonly onClick: () => void;
}

export interface TopBarProps {
  readonly crumbs: readonly Crumb[];
  readonly environment: AdminEnvironment;
  readonly displayName: string;
  /** What the signed-in account can do for itself; without any, only its name shows. */
  readonly accountActions?: readonly AccountAction[] | undefined;
  /** A returned promise keeps 【退出】 disabled until the request ends (success, failure, timeout). */
  readonly onLogout: () => void | Promise<unknown>;
  /** Shows the top-bar search (pages with permission keys only); opens a hit's detail. */
  readonly onOpenHit?: ((type: AdminSearchHitType, id: string) => void) | undefined;
}

/**
 * Sidebar toggle and breadcrumb on the left; search, environment tag, account and logout on the
 * right (antd Layout.Header).
 */
export function TopBar({
  crumbs,
  environment,
  displayName,
  accountActions = [],
  onLogout,
  onOpenHit,
}: TopBarProps) {
  const guardLeave = useLeaveGuard();
  const follow = useMenuLink();
  const [loggingOut, setLoggingOut] = useState(false);
  // The click handler reads this, so a second click in the same frame is ignored too.
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const tier = useAdminTier();
  const sidebar = useSidebarState();
  const open = sidebarOpen(sidebar, tier);
  const narrow = tier === 'narrow';
  const { token } = theme.useToken();
  // Narrow tier: the bar grows instead of pushing its controls off screen (both groups may wrap).
  const narrowHeader: CSSProperties = {
    height: 'auto',
    lineHeight: 'normal',
    paddingBlock: token.paddingSM,
    paddingInline: token.padding,
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function logout(): void {
    if (inFlight.current) return;
    const request = onLogout();
    if (request === undefined) return;
    inFlight.current = true;
    setLoggingOut(true);
    const settle = (): void => {
      inFlight.current = false;
      if (mounted.current) setLoggingOut(false);
    };
    void request.then(settle, settle);
  }

  return (
    <Layout.Header role="banner" className="admin-header" style={narrow ? narrowHeader : undefined}>
      <Flex
        align="center"
        justify="space-between"
        gap="small"
        wrap={narrow}
        style={narrow ? undefined : { height: '100%' }}
      >
        <Flex align="center" gap="small" style={{ minWidth: 0 }}>
          <Button
            type="text"
            icon={open ? <MenuFoldOutlined aria-hidden /> : <MenuUnfoldOutlined aria-hidden />}
            aria-label={open ? shellTexts.collapseSidebar : shellTexts.expandSidebar}
            aria-expanded={open}
            aria-controls={SIDEBAR_ID}
            onClick={() => setSidebarOpen(tier, !open)}
          />
          <Breadcrumb
            aria-label={shellTexts.breadcrumb}
            items={crumbs.map(({ label, path }, index) => ({
              key: index,
              title:
                path === undefined ? (
                  label
                ) : (
                  <Link to={path} onClick={(event) => follow(event, path)}>
                    {label}
                  </Link>
                ),
            }))}
          />
        </Flex>
        <Flex align="center" gap="small" wrap={narrow}>
          {onOpenHit === undefined ? null : <AdminSearch onOpenHit={onOpenHit} />}
          {environment === 'production' ? null : (
            <Tag color="warning" bordered={false}>
              {shellTexts.nonProductionEnvironment}
            </Tag>
          )}
          {accountActions.length === 0 ? (
            <Typography.Text>{displayName}</Typography.Text>
          ) : (
            <Dropdown
              trigger={['click']}
              menu={{
                items: accountActions.map(({ key, label, onClick }) => ({ key, label, onClick })),
              }}
            >
              <Button type="text" autoInsertSpace={false} aria-haspopup>
                {displayName}
                <DownOutlined aria-hidden />
              </Button>
            </Dropdown>
          )}
          <Button
            type="link"
            autoInsertSpace={false}
            disabled={loggingOut}
            aria-busy={loggingOut || undefined}
            // The way out, not the page's action: it must not outshine the page's buttons.
            style={{
              fontWeight: 'normal',
              ...(loggingOut ? {} : { color: token.colorTextSecondary }),
            }}
            onClick={() => guardLeave(logout)}
          >
            {shellTexts.logout}
          </Button>
        </Flex>
      </Flex>
    </Layout.Header>
  );
}

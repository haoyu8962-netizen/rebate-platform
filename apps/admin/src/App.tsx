// Admin app root (规划/03 §9.1): Ant Design theme, router, Refine (telemetry off) and the shell
// layout, wired to the /admin/v1 data provider and the CASL access control. Permissions come from
// the injected provider; menus are hidden by permission key and the server checks every action
// again.
import './styles/admin.css';
import type { AdminSearchHitType } from '@couli/contracts-ts';
import {
  Refine,
  type AccessControlProvider,
  type AuthProvider,
  type DataProvider,
  type DataProviders,
  type ResourceProps,
} from '@refinedev/core';
import routerProvider from '@refinedev/react-router';
import { ConfigProvider, Layout, Typography, message, type ConfigProviderProps } from 'antd';
import zhCNModule from 'antd/locale/zh_CN.js';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn.js';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  BrowserRouter,
  MemoryRouter,
  Navigate,
  resolvePath,
  useLocation,
  useNavigate,
  type InitialEntry,
  type Path,
} from 'react-router';
import { ErrorBoundary, PageErrorBoundary } from './components/error-boundary/index.ts';
import {
  StepUpPhoneContext,
  StepUpTotpUnboundContext,
  StepUpWaiverContext,
} from './components/step-up/index.ts';
import { PlannedOperationsContext } from './components/planned/index.ts';
import {
  ExpiryLineRoom,
  SessionExpiry,
  useSignOutReason,
  type SignOutReason,
} from './components/session-expiry/index.ts';
import { CONSOLE_CLOCK } from './components/unknown-marker/index.ts';
import { UnsavedProvider, useLeaveGuard } from './components/unsaved/index.ts';
import { useFollowColorScheme } from './follow-color-scheme.ts';
import { AccountDrawer, type OwnAccount } from './layout/AccountDrawer.tsx';
import { ListInstance, ListMemoryProvider } from './layout/list-memory.tsx';
import {
  LoadFailedPage,
  NoPermissionPage,
  PageErrorPage,
  PagePending,
  ShellErrorPage,
  WelcomePage,
} from './layout/pages.tsx';
import { Sidebar } from './layout/Sidebar.tsx';
import { MAIN_ID, SkipLink } from './layout/SkipLink.tsx';
import { TopBar, type Crumb } from './layout/TopBar.tsx';
import { AdjustmentsPage } from './pages/adjustments/index.ts';
import { canReadAdjustments, canReadWriteoffs } from './pages/adjustments/model.ts';
import { AdminsPage, MyVerifyPhoneDialog } from './pages/admins/index.ts';
import { AgentTracesPage, overdueOf } from './pages/agent-traces/index.ts';
import { APP_VERSIONS_MENU_ID, AppVersionsPage, editTargetOf } from './pages/app-versions/index.ts';
import { CAMPAIGNS_PATH, CampaignsPage } from './pages/campaigns/index.ts';
import { ClaimReviewPage, ClaimsPage } from './pages/claims/index.ts';
import { AuditLogDetailPage, AuditLogsPage } from './pages/audit-logs/index.ts';
import {
  COMMISSION_RULES_MENU_ID,
  CommissionRuleVersionPage,
  CommissionRulesPage,
  commissionRuleVersionOf,
} from './pages/commission-rules/index.ts';
import { ConfigCenterPage } from './pages/config-center/index.ts';
import {
  AgreementPage,
  ArticleEditorPage,
  CONTENT_MENU_ID,
  ContentPage,
  agreementName,
  contentRouteOf,
  type ContentRoute,
} from './pages/content/index.ts';
import { DashboardPage, dashboardTargetOf } from './pages/dashboard/index.ts';
import { ExportsPage } from './pages/exports/index.ts';
import { FundLedgerPage } from './pages/fund-ledger/index.ts';
import { canReadFundLedger } from './pages/fund-ledger/FundLedgerPage.tsx';
import { ReportsPage } from './pages/fund-report/index.ts';
import { LedgerPage, canReadLedger } from './pages/ledger/index.ts';
import { InviteRewardsPage } from './pages/invite-rewards/index.ts';
import { HomeConfigPage } from './pages/home-config/index.ts';
import { KillSwitchesPage } from './pages/kill-switches/index.ts';
import { MessagesPage } from './pages/messages/index.ts';
import { OrderDetailPage, OrdersPage } from './pages/orders/index.ts';
import { canImport, showsRightsImports } from './pages/orders/rights-imports/model.ts';
import { PayOrderDetailPage, PayOrdersPage } from './pages/pay-orders/index.ts';
import { canReadPayOrders } from './pages/pay-orders/PayOrdersPage.tsx';
import { PlatformIconsPage } from './pages/platform-icons/index.ts';
import { POOLS_MENU_ID, PoolDetailPage, PoolsPage } from './pages/pools/index.ts';
import { ReconPage } from './pages/recon/index.ts';
import { AppealDetailPage, RiskPage, appealIdOf, isAppealsPath } from './pages/risk/index.ts';
import { SettleBillDetailPage, SettleBillsPage } from './pages/settle-bills/index.ts';
import { canReadAdjust } from './pages/settle-bills/adjust.ts';
import { canReadSettleBills } from './pages/settle-bills/SettleBillsPage.tsx';
import {
  UnionOAuthCallbackPage,
  UnionOAuthCallbackSignedOut,
  UnionsPage,
} from './pages/unions/index.ts';
import { UsersPage } from './pages/users/index.ts';
import {
  WITHDRAWALS_MENU_ID,
  WithdrawalDetailPage,
  WithdrawalsPage,
  withdrawalIdOf,
} from './pages/withdrawals/index.ts';
import { canRead as canReadWithdrawals, canSeePayouts } from './pages/withdrawals/model.ts';
import { detailUserIdOf } from './pages/users/model.ts';
import { UserDetailView } from './pages/users/UserDetailView.tsx';
import { LoginPage } from './pages/login/index.ts';
import {
  createAccessControl,
  type AccessControl,
  type PermissionSnapshot,
  type PermissionsProvider,
} from './providers/access-control/index.ts';
import { createRefineAccessControl } from './providers/access-control/refine.ts';
import { createAdminApi, createAdminDataProvider, type AdminApi } from './providers/admin-api.ts';
import type { AdminAuthProvider, AuthClock } from './providers/auth/index.ts';
import {
  DASHBOARD_MENU_ID,
  findMenuItem,
  getAdminMenuGroups,
  selectAdminMenuGroups,
  type AdminMenuGroup,
} from './resources/index.ts';
import type { AdminShellOptions } from './shell-options.ts';
import { adminsTexts } from './texts/admins.ts';
import { appVersionsTexts } from './texts/app-versions.ts';
import { appealsTexts } from './texts/appeals.ts';
import { auditLogsTexts } from './texts/audit-logs.ts';
import { campaignsTexts } from './texts/campaigns.ts';
import { claimsTexts } from './texts/claims.ts';
import { commissionRulesTexts } from './texts/commission-rules.ts';
import { contentTexts } from './texts/content.ts';
import { exportsTexts } from './texts/exports.ts';
import { inviteRewardsTexts } from './texts/invite-rewards.ts';
import { loginText, type LoginTextKey } from './texts/login.ts';
import { ordersTexts } from './texts/orders.ts';
import { payOrdersTexts } from './texts/pay-orders.ts';
import { poolsTexts } from './texts/pools.ts';
import { settleBillsTexts } from './texts/settle-bills.ts';
import { shellTexts } from './texts/shell.ts';
import { twoFactorTexts } from './texts/two-factor.ts';
import { unionsTexts } from './texts/unions.ts';
import { usersTexts } from './texts/users.ts';
import { withdrawalsTexts } from './texts/withdrawals.ts';
import { useReducedMotion } from './motion.ts';
import { createAntdTheme } from './theme.ts';

// antd's date pickers (placeholders, month/week names) read dayjs's global locale rather than the
// ConfigProvider locale, so the global locale is set once here, next to the antd zh_CN locale.
dayjs.locale('zh-cn');

// NodeNext types this CJS default import as the whole module object, while Vite unwraps the
// __esModule default; take `.default` when it is there so both give antd's Locale.
const zhCN: NonNullable<ConfigProviderProps['locale']> =
  'default' in zhCNModule ? zhCNModule.default : zhCNModule;

type PermissionState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly snapshot: PermissionSnapshot }
  | { readonly status: 'failed' };

const NO_GROUPS: readonly AdminMenuGroup[] = [];
/** Without `plannedOperations` (tests, embedding) nothing is blocked. */
const NO_PLANNED: ReadonlySet<string> = new Set();
const USERS_MENU_ID = 'users';
const CLAIMS_MENU_ID = 'claims';
const RECON_MENU_ID = 'recon';
const FUND_LEDGER_MENU_ID = 'fund-ledger';
const LEDGER_MENU_ID = 'ledger';
const AGENT_TRACES_MENU_ID = 'agent-traces';
/** The workbench card agent_report_overdue (/agent/reports?overdue=true): AI 助手记录, AI 举报 tab. */
const AGENT_REPORTS_ROUTE = 'agent/reports';
const REPORTS_MENU_ID = 'reports';
const SETTLE_BILLS_MENU_ID = 'settle-bills';
const ADJUSTMENTS_MENU_ID = 'adjustments';
const RISK_MENU_ID = 'risk';
const SETTLE_BILL_DETAIL = /^settle-bills\/([^/]+)$/;
const PAY_ORDERS_MENU_ID = 'pay-orders';
const PAY_ORDER_DETAIL = /^pay-orders\/([^/]+)$/;

/** The pay_order_id of a pay order detail address (/pay-orders/<pay_order_id>), else undefined. */
function payOrderIdOf(path: string): string | undefined {
  const found = PAY_ORDER_DETAIL.exec(path)?.[1];
  if (found === undefined) return undefined;
  try {
    return decodeURIComponent(found);
  } catch {
    return found;
  }
}

const POOL_DETAIL = /^pools\/([^/]+)$/;

/** The pool_id of a pool detail address (/pools/<pool_id>), else undefined. */
function poolIdOf(path: string): string | undefined {
  const found = POOL_DETAIL.exec(path)?.[1];
  if (found === undefined) return undefined;
  try {
    return decodeURIComponent(found);
  } catch {
    return found;
  }
}

/** The bill month of a bill detail address (/settle-bills/<bill_id>), else undefined. */
function settleBillIdOf(path: string): string | undefined {
  const found = SETTLE_BILL_DETAIL.exec(path)?.[1];
  if (found === undefined) return undefined;
  try {
    return decodeURIComponent(found);
  } catch {
    return found;
  }
}

/** The claim id of a review page address (/claims/<claim_id>), else undefined. */
function claimIdOf(path: string): string | undefined {
  const found = /^claims\/([^/]+)$/.exec(path);
  if (found === null) return undefined;
  try {
    return decodeURIComponent(found[1]!);
  } catch {
    return undefined;
  }
}

const ORDERS_MENU_ID = 'orders';
const ORDER_DETAIL = /^orders\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * The order_id of an order detail address (/orders/<order_id>), else undefined. Only a UUID-shaped
 * id is an order (contract AdminOrderIdPath); other /orders/… addresses (such as a workbench
 * card's /orders/claims) keep their own handling.
 */
function orderIdOf(path: string): string | undefined {
  return ORDER_DETAIL.exec(path)?.[1];
}

const AUDIT_LOGS_MENU_ID = 'audit-logs';
/** 导出记录: no sidebar item; a subpage of 操作日志 (reached from its header link). */
const EXPORTS_ROUTE = 'exports';
const AUDIT_LOG_DETAIL = /^audit-logs\/([^/]+)$/;
const UNIONS_MENU_ID = 'unions';
const CONFIG_MENU_ID = 'config';
/** 邀请奖励发放记录: no sidebar item; a subpage of 配置中心 (reached from its invite group). */
const INVITE_REWARDS_ROUTE = 'invite-rewards';
const PAGES_MENU_ID = 'pages';
/** 营销活动: no sidebar item; a subpage of 首页配置 (reached from its header button). */
const CAMPAIGNS_ROUTE = CAMPAIGNS_PATH.slice(1);
/** 联盟 OAuth 回调页: no sidebar item; a subpage of 联盟账号与推广位 (the union redirects here). */
const UNION_CALLBACK_ROUTE = 'unions/oauth-callback';

/** Record id of an /audit-logs/<id> address (the detail subpage), else undefined. */
function auditLogIdOf(path: string): string | undefined {
  const found = AUDIT_LOG_DETAIL.exec(path)?.[1];
  if (found === undefined) return undefined;
  try {
    return decodeURIComponent(found);
  } catch {
    return found;
  }
}

/**
 * The menu a path (without its leading slash) belongs to: its own, or the one a detail page or
 * subpage sits under. An unknown path comes back as it is and matches no menu.
 */
function menuIdOfPath(path: string): string {
  if (auditLogIdOf(path) !== undefined || path === EXPORTS_ROUTE) return AUDIT_LOGS_MENU_ID;
  if (path === UNION_CALLBACK_ROUTE) return UNIONS_MENU_ID;
  if (path === INVITE_REWARDS_ROUTE) return CONFIG_MENU_ID;
  if (path === CAMPAIGNS_ROUTE) return PAGES_MENU_ID;
  if (path === AGENT_REPORTS_ROUTE) return AGENT_TRACES_MENU_ID;
  if (claimIdOf(path) !== undefined) return CLAIMS_MENU_ID;
  if (orderIdOf(path) !== undefined) return ORDERS_MENU_ID;
  if (withdrawalIdOf(path) !== undefined) return WITHDRAWALS_MENU_ID;
  if (editTargetOf(path) !== undefined) return APP_VERSIONS_MENU_ID;
  if (settleBillIdOf(path) !== undefined) return SETTLE_BILLS_MENU_ID;
  if (payOrderIdOf(path) !== undefined) return PAY_ORDERS_MENU_ID;
  if (commissionRuleVersionOf(path) !== undefined) return COMMISSION_RULES_MENU_ID;
  if (isAppealsPath(path)) return RISK_MENU_ID;
  if (poolIdOf(path) !== undefined) return POOLS_MENU_ID;
  if (contentRouteOf(path) !== undefined) return CONTENT_MENU_ID;
  return path;
}

/** The breadcrumb of a subpage of 内容管理. */
function contentCrumbOf(route: ContentRoute): string {
  if (route.kind === 'agreement') return agreementName(route.type);
  return route.kind === 'article-new' ? contentTexts.article.newCrumb : contentTexts.article.crumb;
}

const LOGIN_ROUTE = 'login';

/**
 * The pages that export their own read check, by menu (list and details alike). Only checks the
 * pages export stand here: a page without one is judged by its menu (returnTargetOf).
 */
const OWN_READ = new Map<string, (access: AccessControl) => boolean>([
  [WITHDRAWALS_MENU_ID, canReadWithdrawals],
  // Either tab: 结算补差 is read with its own point too.
  [SETTLE_BILLS_MENU_ID, (access) => canReadSettleBills(access) || canReadAdjust(access)],
  [LEDGER_MENU_ID, canReadLedger],
  [FUND_LEDGER_MENU_ID, canReadFundLedger],
  // Either tab: one that reads neither 调账单 nor 坏账核销 only sees 「没有权限」.
  [ADJUSTMENTS_MENU_ID, (access) => canReadAdjustments(access) || canReadWriteoffs(access)],
  [PAY_ORDERS_MENU_ID, canReadPayOrders],
]);

/** A path segment `.` or `..`, each dot written plainly or as %2e (any case). */
const DOT_SEGMENT = /^(?:\.|%2e){1,2}$/i;

/** The address the login page took the place of (F1-08cs); kept in memory only. */
export interface ReturnAddress {
  readonly pathname: string;
  readonly search: string;
  /** The LIST_MARK_KEY value of that history entry, if it had one: passed on, never looked into. */
  readonly listMark?: unknown;
}

/**
 * Where a finished login goes back to: `address` itself when it is, as written, a page this account
 * can read, else undefined (the usual landing page). Nothing is repaired on the way: doubled or
 * encoded slashes, backslashes and colons are never a page here. Who reads a page:
 * 1. one in OWN_READ: whoever its own check lets read, whether or not the menu shows;
 * 2. the list address /withdrawals also for who sees its payout tabs (payout.execute alone gets
 *    打款队列 and 结果待确认 there, without the list); never a withdrawal's detail;
 * 3. 维权/违规导入, a part of /orders with its own address: also whoever may import, without the menu;
 * 4. any other: whoever sees its menu in `groups`.
 */
export function returnTargetOf(
  address: ReturnAddress | undefined,
  groups: readonly AdminMenuGroup[],
  access: AccessControl,
): string | undefined {
  if (address === undefined) return undefined;
  const { pathname, search } = address;
  if (!pathname.startsWith('/') || /[\\:]|\/\/|%2f|%5c|%3a/i.test(pathname)) return undefined;
  // F1-08czb: a segment that is `.` or `..`, written plainly or encoded (%2e, either case), is no
  // page either: the router would resolve it to another address than the one judged here.
  if (pathname.split('/').some((segment) => DOT_SEGMENT.test(segment))) return undefined;
  const path = pathname.slice(1);
  if (path === '' || path === LOGIN_ROUTE || path === UNION_CALLBACK_ROUTE) return undefined;
  const menuId = menuIdOfPath(path);
  const ownRead = OWN_READ.get(menuId);
  let reads = ownRead === undefined ? findMenuItem(groups, menuId) !== undefined : ownRead(access);
  // 结算补差 is a tab of the list; a bill's own page needs the bills' point.
  if (path.startsWith(`${SETTLE_BILLS_MENU_ID}/`)) reads = canReadSettleBills(access);
  if (path === WITHDRAWALS_MENU_ID && canSeePayouts(access)) reads = true;
  if (path === ORDERS_MENU_ID && showsRightsImports(search) && canImport(access)) reads = true;
  if (!reads) return undefined;
  const target = `${pathname}${search}`;
  // Whatever the rules above let through, the router only ever gets a path of this site.
  return /^\/[^/\\]/.test(target) ? target : undefined;
}

// Refine resources: one per menu, nested under its group (for later Refine menus and hooks).
const RESOURCES: ResourceProps[] = getAdminMenuGroups().flatMap((group) => [
  { name: group.key, meta: { label: group.label } },
  ...group.items.map((item) => ({
    name: item.id,
    list: `/${item.id}`,
    meta: { label: item.label, parent: group.key },
  })),
]);

function initialEntry(route: AdminShellOptions['initialRoute']): InitialEntry {
  if (route === undefined) return '/';
  return { pathname: `/${route.menuId}`, state: { subpage: route.subpage } };
}

/** Router state of /users opened from the top-bar search: that user's detail, not the list. */
interface SearchUserState {
  readonly searchUser: string;
}

function searchUserOf(state: unknown): string | undefined {
  if (typeof state !== 'object' || state === null || !('searchUser' in state)) return undefined;
  return typeof state.searchUser === 'string' ? state.searchUser : undefined;
}

function subpageOf(state: unknown): string | undefined {
  if (typeof state !== 'object' || state === null || !('subpage' in state)) return undefined;
  return typeof state.subpage === 'string' ? state.subpage : undefined;
}

/**
 * Shell options plus the REST data provider (providers/data) and the login guard
 * (providers/auth). Without a data provider, the app talks to /admin/v1 on its own origin with
 * the admin_token of the guard. Without an auth provider, the browser router (the real entry,
 * main.tsx) still gets one (sessionStorage session, permissions from /admin/v1/me/permissions);
 * the memory router (tests, embedding) then shows the shell for the injected account.
 */
export interface AdminAppOptions extends AdminShellOptions {
  readonly dataProvider?: DataProvider;
  readonly authProvider?: AdminAuthProvider;
  /** Console clock (epoch ms) for the own guard and time-dependent pages; defaults to Date.now. */
  readonly clock?: AuthClock;
}

/** The browser entry's own guard and data provider against /admin/v1 on this origin. */
function defaultAdminApi(clock: AuthClock | undefined): AdminApi {
  return createAdminApi({
    baseUrl: window.location.origin,
    fetch: (input, init) => globalThis.fetch(input, init),
    manualStart: true,
    ...(clock === undefined ? {} : { clock }),
  });
}

function defaultDataProvider(auth: AdminAuthProvider | undefined): DataProvider {
  return createAdminDataProvider({
    baseUrl: window.location.origin,
    fetch: (input, init) => globalThis.fetch(input, init),
    auth,
  });
}

/**
 * The history.state field in which the list pages mark an entry whose conditions they wrote
 * (layout/list-memory.tsx, markOf): with it a list takes all its conditions and the page back from
 * the address, without it only the entry parameters.
 */
const LIST_MARK_KEY = 'adminList';

function listMarkOf(state: unknown): unknown {
  if (typeof state !== 'object' || state === null) return undefined;
  return (state as Readonly<Record<string, unknown>>)[LIST_MARK_KEY];
}

/**
 * Puts the mark `address` had back on the browser's current history entry, when that entry is the
 * address. Only addresses taken under the browser router carry a mark.
 */
function putListMarkBack({ pathname, search, listMark }: ReturnAddress): void {
  if (listMark === undefined) return;
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  if (window.location.pathname !== `${base}${pathname}` || window.location.search !== search)
    return;
  const state: unknown = window.history.state;
  window.history.replaceState(
    { ...(typeof state === 'object' ? state : {}), [LIST_MARK_KEY]: listMark },
    '',
  );
}

/** The address `pathname` + `search` is `to` (path and query). */
function sameAddress(pathname: string, search: string, to: Path): boolean {
  return pathname === to.pathname && search === to.search;
}

const subscribeNothing = (): (() => void) => () => undefined;

/** Memory router without a guard (tests, embedding): the host owns the account. */
const HOST_AUTH: AuthProvider = {
  login: () => Promise.resolve({ success: false }),
  logout: () => Promise.resolve({ success: true }),
  check: () => Promise.resolve({ authenticated: true }),
  onError: () => Promise.resolve({}),
};

/**
 * The address shown when the login page takes over; undefined for those never gone back to (the
 * home page, the login page, the union's OAuth redirect). The list pages write their conditions
 * into the browser's address without telling the router (layout/list-memory), so under the browser
 * router the query is the window's, and the mark they left on the entry is taken along.
 */
function addressReplaced(
  { pathname, search }: ReturnAddress,
  router: NonNullable<AdminShellOptions['router']>,
): ReturnAddress | undefined {
  if (['/', `/${LOGIN_ROUTE}`, `/${UNION_CALLBACK_ROUTE}`].includes(pathname)) return undefined;
  const inWindow = router === 'browser' && window.location.pathname.endsWith(pathname);
  if (!inWindow) return { pathname, search };
  const listMark = listMarkOf(window.history.state);
  return {
    pathname,
    search: window.location.search,
    ...(listMark === undefined ? {} : { listMark }),
  };
}

const SIGNED_OUT_NOTE = {
  idle: 'signed_out.idle',
  absolute: 'signed_out.absolute',
  invalid: 'signed_out.invalid',
} as const satisfies Record<SignOutReason, LoginTextKey>;

/**
 * Login route: any other address while signed out shows the login page at /login. The address it
 * replaces is taken on the first render, before <Navigate> runs, and handed over with the finished
 * login; returnTargetOf judges it then. None after 【退出】: the operator left on purpose.
 */
function LoginRoute({
  auth,
  environment,
  router,
  signOutReason,
  changedNote,
  onSwitchAccount,
  onComplete,
}: {
  readonly auth: AdminAuthProvider;
  readonly environment: AdminShellOptions['environment'];
  readonly router: NonNullable<AdminShellOptions['router']>;
  readonly signOutReason: SignOutReason | undefined;
  /** The operator changed the own two-step verification, which signed out: said instead. */
  readonly changedNote: string | undefined;
  readonly onSwitchAccount: () => void;
  readonly onComplete: (replaced: ReturnAddress | undefined) => void;
}) {
  const location = useLocation();
  const [replaced] = useState<ReturnAddress | undefined>(() =>
    auth.signedOutByUser?.() === true ? undefined : addressReplaced(location, router),
  );
  // The union's OAuth redirect in a window without the console session: say so instead of
  // silently dropping state and code on the way to /login (F1-10ga r1 S1).
  if (location.pathname === `/${UNION_CALLBACK_ROUTE}`) return <UnionOAuthCallbackSignedOut />;
  return (
    <>
      {location.pathname === '/login' ? null : <Navigate to="/login" replace />}
      <LoginPage
        authProvider={auth}
        environment={environment}
        onComplete={() => onComplete(replaced)}
        onSwitchAccount={onSwitchAccount}
        passwordOnly={changedNote === twoFactorTexts.account.done.disable}
        signedOutNote={
          changedNote ??
          (signOutReason === undefined ? undefined : loginText(SIGNED_OUT_NOTE[signOutReason]))
        }
      />
    </>
  );
}

/**
 * F1-08czb: the outer whole-page fallback in the console's theme (the CSS in effect, as AdminApp
 * starts with). Reading the theme may throw as well (it reads <html>'s computed style): the
 * boundary around it then shows the same page without the theme instead of a blank one.
 * F1-08czd: it follows a later change of the colour scheme (and reduced motion) as AdminApp does.
 */
function ThemedShellErrorPage() {
  const reducedMotion = useReducedMotion();
  const [theme, setTheme] = useState(() =>
    createAntdTheme(document.documentElement, { reducedMotion }),
  );
  useFollowColorScheme(setTheme, reducedMotion);
  return (
    <ConfigProvider locale={zhCN} theme={theme} button={{ autoInsertSpace: false }}>
      <ShellErrorPage />
    </ConfigProvider>
  );
}

function OuterShellErrorPage() {
  return (
    <ErrorBoundary fallback={() => <ShellErrorPage />}>
      <ThemedShellErrorPage />
    </ErrorBoundary>
  );
}

/** Builds the admin app element; the caller mounts it (main.tsx, tests). */
export function createAdminShell(options: AdminAppOptions): ReactElement {
  // F1-08cz: AdminApp itself (session, permissions, theme) may throw too; that would leave a blank
  // page. ShellErrorPage needs neither the router nor Refine, so it stands outside AdminApp.
  return (
    <ErrorBoundary fallback={() => <OuterShellErrorPage />}>
      <AdminApp options={options} />
    </ErrorBoundary>
  );
}

interface ShellRouterProps {
  readonly kind: NonNullable<AdminShellOptions['router']>;
  readonly initialRoute: AdminShellOptions['initialRoute'];
  readonly children: ReactNode;
}

// BrowserRouter rather than HashRouter: plain paths (/withdrawals) for deep links and the
// audit log; the admin host serves index.html for unknown paths (Vite dev server does already).
function ShellRouter({ kind, initialRoute, children }: ShellRouterProps) {
  const [initialEntries] = useState(() => [initialEntry(initialRoute)]);
  if (kind === 'browser') {
    return <BrowserRouter basename={import.meta.env.BASE_URL}>{children}</BrowserRouter>;
  }
  return <MemoryRouter initialEntries={initialEntries}>{children}</MemoryRouter>;
}

function AdminApp({ options }: { readonly options: AdminAppOptions }) {
  const reducedMotion = useReducedMotion();
  const [theme, setTheme] = useState(() =>
    createAntdTheme(document.documentElement, { reducedMotion }),
  );
  useFollowColorScheme(setTheme, reducedMotion);
  // The own guard is built without timers; only the instance React keeps starts them (effect) and
  // stops them on unmount, so a render React throws away (StrictMode) never clears the session.
  const [ownApi] = useState(() =>
    options.authProvider === undefined && options.router === 'browser'
      ? defaultAdminApi(options.clock)
      : undefined,
  );
  const ownAuth = ownApi?.auth;
  useEffect(() => ownAuth?.start(), [ownAuth]);
  const auth = options.authProvider ?? ownAuth;
  // Built once, with the `default` key: Refine wraps a bare provider in a new object on every render,
  // which gives useDataProvider() a new function and makes the page shown read again (F1-08ct).
  const [dataProviders] = useState<DataProviders>(() => ({
    default: options.dataProvider ?? ownApi?.data ?? defaultDataProvider(auth),
  }));
  const [state, setState] = useState<PermissionState>({ status: 'loading' });
  const [signedInAs, setSignedInAs] = useState<AdminShellOptions['account'] | undefined>(undefined);
  // Own guard only: login two-step verification is off for the account.
  const [twoFactorOff, setTwoFactorOff] = useState(false);
  const [changedNote, setChangedNote] = useState<string | undefined>(undefined);
  // Own guard only: the account's id.
  const [adminId, setAdminId] = useState<string | undefined>(undefined);
  // Own guard only: the account's masked verification phone (null: none), read with the permissions.
  const [verifyPhone, setVerifyPhone] = useState<string | null | undefined>(undefined);
  /** 本人没有绑定验证器：二次验证只用短信。 */
  const [totpUnbound, setTotpUnbound] = useState(false);
  const latestRequest = useRef(0);

  // Guard: the shell shows only with a live session that finished the login steps here (the
  // binding page keeps its 「进入后台」 step) or was restored from this tab's session.
  const subscribe = useMemo(() => auth?.subscribe ?? subscribeNothing, [auth]);
  const authenticated = useSyncExternalStore(
    subscribe,
    () => auth === undefined || auth.getToken() !== null,
    () => auth === undefined,
  );
  // Only the app's own data provider hears the 10003 that ends a waiver: with another one every
  // step-up dialog asks.
  const waiver = options.dataProvider === undefined ? ownApi?.stepUpWaiver : undefined;
  const stepUpWaived = useSyncExternalStore(
    waiver?.subscribe ?? subscribeNothing,
    () => waiver?.get() ?? false,
    () => false,
  );
  const [entered, setEntered] = useState(authenticated);
  const [landing, setLanding] = useState(false);
  // Where the last login came from; judged once by the landing below and dropped with it.
  const [returnAddress, setReturnAddress] = useState<ReturnAddress | undefined>(undefined);
  if (!authenticated && entered) setEntered(false);
  const signedIn = auth === undefined || (authenticated && entered);
  const { reason: signOutReason, forget: forgetSignOutReason } = useSignOutReason(auth, subscribe);

  // With its own guard the app reads permissions (and the account name) from /me/permissions.
  const given: PermissionsProvider = options.permissionsProvider;
  const readPermissions = useMemo(() => {
    if (ownApi === undefined)
      return async () => ({ snapshot: await given(), keep: () => undefined });
    return async () => {
      // Every load (first render, 刷新权限) asks the server again, never the cached answer.
      const { snapshot, username, displayName, ...me } = await ownApi.loadPermissions();
      const keep = () => {
        setSignedInAs({ username, displayName });
        setVerifyPhone(me.verifyPhoneMasked);
        setTwoFactorOff(me.twoFactorOff === true);
        setTotpUnbound(me.totpUnbound === true);
        setAdminId(me.adminId);
      };
      return { snapshot, keep };
    };
  }, [ownApi, given]);
  const account = signedInAs ?? options.account;

  // Each load (first render, 刷新权限) asks the provider again; only the latest answer counts.
  // Resolves to whether the answer was read.
  const loadPermissions = useCallback((): Promise<boolean> => {
    latestRequest.current += 1;
    const request = latestRequest.current;
    return readPermissions().then(
      ({ snapshot, keep }) => {
        if (request === latestRequest.current) {
          keep();
          setState({ status: 'ready', snapshot });
        }
        return true;
      },
      () => {
        // A failed refresh keeps the menus already shown; a failed first load shows a retry.
        if (request === latestRequest.current)
          setState((previous) => (previous.status === 'ready' ? previous : { status: 'failed' }));
        return false;
      },
    );
  }, [readPermissions]);

  // Permissions load only for a signed-in account; signing out drops the old answer.
  const [wasSignedIn, setWasSignedIn] = useState(signedIn);
  if (wasSignedIn !== signedIn) {
    setWasSignedIn(signedIn);
    if (!signedIn) {
      setState({ status: 'loading' });
      setSignedInAs(undefined);
      setTwoFactorOff(false);
      setVerifyPhone(undefined);
      setTotpUnbound(false);
      setAdminId(undefined);
      // 【退出】 before the landing was done: nothing to go back to any more.
      if (auth?.signedOutByUser?.() === true) setReturnAddress(undefined);
    }
  }
  // Said once: signed in again, a later end of the session has its own reason to show (the binding
  // page still stands on the login page then).
  const [wasAuthenticated, setWasAuthenticated] = useState(authenticated);
  if (wasAuthenticated !== authenticated) {
    setWasAuthenticated(authenticated);
    if (authenticated) setChangedNote(undefined);
  }
  useEffect(() => {
    if (signedIn) void loadPermissions();
    else latestRequest.current += 1;
  }, [signedIn, loadPermissions]);

  // Returns the request so 【退出】 stays disabled while it is under way.
  const onLogout = useCallback(
    (): void | Promise<unknown> =>
      ownAuth !== undefined ? ownAuth.logout({}) : options.onLogout(),
    [ownAuth, options],
  );

  // The own account's drawer needs the app's own guard: it changes the account and signs out.
  const ownAccount = useMemo<OwnAccount | undefined>(
    () =>
      ownAuth === undefined
        ? undefined
        : {
            username: signedInAs?.username ?? '',
            verifyPhone: verifyPhone ?? null,
            twoFactorOff,
            getToken: () => ownAuth.getToken(),
            onChanged: (action, token) => {
              const now = ownAuth.getToken();
              // Somebody has signed in again since: that session is not touched.
              if (now !== null && now !== token) return;
              setChangedNote(twoFactorTexts.account.done[action]);
              // The server has ended the session already: leave before a request finds out, and do
              // not ask it to end the session again (that would only be answered 10001).
              if (now !== null) void ownAuth.logout({ revoked: true });
            },
            onCheck: loadPermissions,
          },
    [ownAuth, signedInAs, verifyPhone, twoFactorOff, loadPermissions],
  );

  const access = useMemo(
    () => (state.status === 'ready' ? createAccessControl(state.snapshot) : undefined),
    [state],
  );
  const groups = useMemo(
    () => (state.status === 'ready' ? selectAdminMenuGroups(state.snapshot) : NO_GROUPS),
    [state],
  );
  const accessControlProvider = useMemo<AccessControlProvider>(
    () => createRefineAccessControl(access, groups),
    [access, groups],
  );

  return (
    <ConfigProvider locale={zhCN} theme={theme} button={{ autoInsertSpace: false }}>
      <ErrorBoundary fallback={() => <ShellErrorPage />}>
        <ShellRouter kind={options.router ?? 'memory'} initialRoute={options.initialRoute}>
          <Refine
            routerProvider={routerProvider}
            resources={RESOURCES}
            dataProvider={dataProviders}
            accessControlProvider={accessControlProvider}
            authProvider={auth ?? HOST_AUTH}
            options={{ disableTelemetry: true }}
          >
            {signedIn || auth === undefined ? (
              <PlannedOperationsContext value={options.plannedOperations ?? NO_PLANNED}>
                <UnsavedProvider>
                  <StepUpWaiverContext value={stepUpWaived}>
                    <StepUpPhoneContext value={verifyPhone ?? null}>
                      <StepUpTotpUnboundContext value={totpUnbound}>
                        <ShellFrame
                          options={options}
                          account={account}
                          ownAccount={ownAccount}
                          adminId={adminId}
                          verifyPhone={verifyPhone}
                          onVerifyPhone={setVerifyPhone}
                          state={state}
                          access={access}
                          groups={groups}
                          landing={landing}
                          returnAddress={returnAddress}
                          onLanded={() => {
                            setLanding(false);
                            setReturnAddress(undefined);
                          }}
                          onRefresh={() => void loadPermissions()}
                          onLogout={onLogout}
                        />
                      </StepUpTotpUnboundContext>
                    </StepUpPhoneContext>
                  </StepUpWaiverContext>
                </UnsavedProvider>
                {auth === undefined ? null : <SessionExpiry auth={auth} />}
              </PlannedOperationsContext>
            ) : (
              <LoginRoute
                auth={auth}
                environment={options.environment}
                router={options.router ?? 'memory'}
                signOutReason={signOutReason}
                changedNote={changedNote}
                onSwitchAccount={() => {
                  setChangedNote(undefined);
                  forgetSignOutReason();
                }}
                onComplete={(replaced) => {
                  // Opened at /login: an address still waiting for its landing (the session ended
                  // before the permissions were read) is kept.
                  if (replaced !== undefined) setReturnAddress(replaced);
                  setLanding(true);
                  setEntered(true);
                }}
              />
            )}
          </Refine>
        </ShellRouter>
      </ErrorBoundary>
    </ConfigProvider>
  );
}

interface ShellFrameProps {
  readonly options: AdminAppOptions;
  readonly state: PermissionState;
  readonly access: AccessControl | undefined;
  readonly groups: readonly AdminMenuGroup[];
  readonly account: AdminShellOptions['account'];
  /** Undefined without the app's own guard (preview): the name in the top bar is plain text. */
  readonly ownAccount: OwnAccount | undefined;
  readonly adminId: string | undefined;
  /** Masked verification phone of the account; null: none registered, undefined: not known here. */
  readonly verifyPhone: string | null | undefined;
  readonly onVerifyPhone: (masked: string) => void;
  /**
   * Just signed in: open the address the login page replaced when this account reads it, else the
   * first permitted menu, or the home page without permission keys.
   */
  readonly landing: boolean;
  readonly returnAddress: ReturnAddress | undefined;
  readonly onLanded: () => void;
  readonly onRefresh: () => void;
  readonly onLogout: () => void | Promise<unknown>;
}

function ShellFrame({
  options,
  state,
  access,
  groups,
  account,
  ownAccount,
  adminId,
  verifyPhone,
  onVerifyPhone,
  landing,
  returnAddress,
  onLanded,
  onRefresh,
  onLogout,
}: ShellFrameProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const guardLeave = useLeaveGuard();
  // The scrolling content area: list pages keep their scroll position per history entry (X-1).
  const contentRef = useRef<HTMLElement>(null);
  const [accountOpen, setAccountOpen] = useState(false);

  // The router may apply the navigation in a transition: landing ends only once the address is the
  // landing page, so the old address (/login) never renders and redirects home in the meantime.
  // A failed first load leaves the address at home and keeps landing pending: once 重试 succeeds,
  // the same rule as a first success picks the landing page.
  useEffect(() => {
    if (!landing || state.status === 'loading') return;
    let target = '/';
    let back: string | undefined;
    if (state.status === 'ready') {
      const { snapshot } = state;
      const first = groups[0]?.items[0];
      const empty = !snapshot.isSuper && snapshot.permissions.length === 0;
      if (!empty && first !== undefined) target = `/${first.id}`;
      if (access !== undefined) back = returnTargetOf(returnAddress, groups, access);
    }
    // F1-08czb: the address to go back to is compared as the router keeps it (resolvePath, as
    // navigate does: `.` and `..` resolved, doubled slashes merged, a bare `?` dropped), so an
    // address the router rewrites can never keep the landing pending.
    const arrived =
      back === undefined
        ? location.pathname === target
        : sameAddress(location.pathname, location.search, resolvePath(back));
    if (!arrived) {
      void navigate(back ?? target, { replace: true });
      // The router has already replaced the browser's entry (only its own state follows later), and
      // no page renders before the landing is done: the list finds its mark on its first render.
      if (back !== undefined && returnAddress !== undefined) putListMarkBack(returnAddress);
      return;
    }
    if (state.status === 'ready') onLanded();
  }, [
    landing,
    returnAddress,
    state,
    access,
    groups,
    navigate,
    onLanded,
    location.pathname,
    location.search,
  ]);

  // A user hit of the top-bar search: each opening is a new history entry (its own detail view).
  // Unsaved input on the page is confirmed first (F1-08cv).
  const openUser = useCallback(
    (userId: string) =>
      guardLeave(() => {
        const target: SearchUserState = { searchUser: userId };
        void navigate(`/${USERS_MENU_ID}`, { state: target });
      }),
    [guardLeave, navigate],
  );
  const openHit = useCallback(
    (type: AdminSearchHitType, id: string) => {
      if (type === 'user') {
        openUser(id);
        return;
      }
      const menu = type === 'order' ? ORDERS_MENU_ID : WITHDRAWALS_MENU_ID;
      guardLeave(() => void navigate(`/${menu}/${encodeURIComponent(id)}`));
    },
    [guardLeave, navigate, openUser],
  );

  // The breadcrumb of the commission rule version on screen, named by its page once it is read.
  const [versionCrumb, setVersionCrumb] = useState<{
    readonly versionId: string;
    readonly text: string;
  }>();
  const nameVersion = useCallback((versionId: string, text: string | undefined) => {
    setVersionCrumb(text === undefined ? undefined : { versionId, text });
  }, []);

  const [phoneOpen, setPhoneOpen] = useState(false);
  const [messages, messageHolder] = message.useMessage();

  // The breadcrumb of the pool on screen, named by its page once it is read.
  const [poolCrumb, setPoolCrumb] = useState<{ readonly poolId: string; readonly text: string }>();
  const namePool = useCallback((poolId: string, text: string) => {
    setPoolCrumb((previous) =>
      previous?.poolId === poolId && previous.text === text ? previous : { poolId, text },
    );
  }, []);

  const path = location.pathname.replace(/^\/+/, '');
  // The audit record detail (/audit-logs/<id>) and 导出记录 (/exports) are subpages of 操作日志.
  const auditLogId = auditLogIdOf(path);
  const exportsRoute = path === EXPORTS_ROUTE;
  const auditSubpage =
    auditLogId !== undefined
      ? auditLogsTexts.detail.crumb
      : exportsRoute
        ? exportsTexts.title
        : undefined;
  const unionCallback = path === UNION_CALLBACK_ROUTE;
  // 邀请奖励发放记录 (/invite-rewards) is a subpage of 配置中心 (sidebar, crumbs).
  const inviteRewardsRoute = path === INVITE_REWARDS_ROUTE;
  // 营销活动 (/campaigns) is a subpage of 首页配置 (sidebar, crumbs).
  const campaignsRoute = path === CAMPAIGNS_ROUTE;
  // The workbench card's /agent/reports belongs to AI 助手记录 (sidebar, crumbs).
  const agentReportsRoute = path === AGENT_REPORTS_ROUTE;
  const menuId =
    auditSubpage !== undefined
      ? AUDIT_LOGS_MENU_ID
      : unionCallback
        ? UNIONS_MENU_ID
        : inviteRewardsRoute
          ? CONFIG_MENU_ID
          : agentReportsRoute
            ? AGENT_TRACES_MENU_ID
            : path;
  const searchUser = menuId === USERS_MENU_ID ? searchUserOf(location.state) : undefined;
  // A claim's review page (/claims/<claim_id>) belongs to the claims menu (sidebar, crumbs).
  const claimId = claimIdOf(menuId);
  // An order's detail page (/orders/<order_id>) belongs to the orders menu (sidebar, crumbs).
  const orderId = claimId === undefined ? orderIdOf(menuId) : undefined;
  // A withdrawal's detail page (/withdrawals/<withdrawal_id>) belongs to 提现审核.
  const withdrawalId =
    claimId === undefined && orderId === undefined ? withdrawalIdOf(menuId) : undefined;
  // A version row's edit subpage (/app-versions/<platform>/<channel>) belongs to 版本管理.
  const appVersionEdit = editTargetOf(menuId) !== undefined;
  // A bill's detail page (/settle-bills/<bill_id>) belongs to 月结账单 (sidebar, crumbs).
  const settleBillId = settleBillIdOf(menuId);
  // A pay order's detail page (/pay-orders/<pay_order_id>) belongs to 支付单 (sidebar, crumbs).
  const payOrderId = payOrderIdOf(menuId);
  // One earlier change of the ratios (/commission-rules/<id>) belongs to 分佣规则.
  const commissionVersionId = commissionRuleVersionOf(menuId);
  // 申诉处理 (/risk/appeals, /risk/appeals/<appeal_id>) belongs to 风控.
  const appealId = appealIdOf(menuId);
  // A pool (/pools/<pool_id>) belongs to 商品池; an article or agreement (/content/…) to 内容管理.
  const poolId = poolIdOf(menuId);
  const contentRoute = contentRouteOf(menuId);
  const match = findMenuItem(groups, menuIdOfPath(path));
  let subpage = match === undefined ? undefined : (auditSubpage ?? subpageOf(location.state));
  if (match !== undefined && claimId !== undefined) subpage = claimsTexts.review.crumb;
  if (match !== undefined && orderId !== undefined) subpage = ordersTexts.detail.crumb;
  if (match !== undefined && withdrawalId !== undefined) subpage = withdrawalsTexts.detail.crumb;
  if (match !== undefined && unionCallback) subpage = unionsTexts.callback.crumb;
  if (match !== undefined && inviteRewardsRoute) subpage = inviteRewardsTexts.crumb;
  if (match !== undefined && campaignsRoute) subpage = campaignsTexts.title;
  if (match !== undefined && appVersionEdit) subpage = appVersionsTexts.editor.crumb;
  if (match !== undefined && settleBillId !== undefined) subpage = settleBillsTexts.detail.crumb;
  if (match !== undefined && payOrderId !== undefined) subpage = payOrdersTexts.detail.crumb;
  if (match !== undefined && appealId !== undefined) subpage = appealsTexts.detail.crumb;
  if (match !== undefined && poolId !== undefined)
    subpage = poolCrumb?.poolId === poolId ? poolCrumb.text : poolsTexts.detail.crumb;
  if (match !== undefined && contentRoute !== undefined) subpage = contentCrumbOf(contentRoute);
  // A user's detail opens on the users list (?user_id=, or a hit of the top-bar search).
  if (
    match !== undefined &&
    menuId === USERS_MENU_ID &&
    (searchUser !== undefined || detailUserIdOf(location.search) !== undefined)
  )
    subpage ??= usersTexts.detail.title;
  if (match !== undefined && commissionVersionId !== undefined)
    subpage =
      versionCrumb?.versionId === commissionVersionId
        ? versionCrumb.text
        : commissionRulesTexts.crumbs.version;
  // A workbench card opened a route whose page is not in the catalogue yet (e.g. /risk/appeals):
  // the placeholder shows under the card's page name instead of falling back home.
  const cardTarget =
    match === undefined && findMenuItem(getAdminMenuGroups(), menuId) === undefined
      ? dashboardTargetOf(location.state)
      : undefined;
  // First permitted menu after the workbench (sidebar order): where the workbench sends accounts
  // without dashboard.view.
  const firstOther = groups
    .flatMap((group) => group.items)
    .find((item) => item.id !== DASHBOARD_MENU_ID);
  const noPermission =
    state.status === 'ready' && !state.snapshot.isSuper && state.snapshot.permissions.length === 0;
  const fallback = noPermission || firstOther === undefined ? '/' : `/${firstOther.id}`;
  // The top-bar search is on every page of an account with permission keys (not 暂无权限).
  const showSearch = state.status === 'ready' && !noPermission && !landing;
  // Without the 提现审核 menu (fund.view alone) a withdrawal's page still opens: its crumbs name
  // the menu as plain text.
  const withdrawalOpens =
    withdrawalId !== undefined &&
    (match !== undefined || (state.status === 'ready' && !noPermission));
  const unlisted =
    match === undefined && withdrawalOpens
      ? findMenuItem(getAdminMenuGroups(), WITHDRAWALS_MENU_ID)
      : undefined;
  let crumbs: Crumb[];
  if (unlisted !== undefined)
    crumbs = [
      { label: unlisted.group.label },
      { label: unlisted.item.label },
      { label: withdrawalsTexts.detail.crumb },
    ];
  else if (match === undefined) crumbs = [{ label: cardTarget ?? shellTexts.welcomeCrumb }];
  else if (match.group.key === DASHBOARD_MENU_ID) crumbs = [{ label: match.item.label }];
  else if (subpage === undefined)
    crumbs = [{ label: match.group.label }, { label: match.item.label }];
  else
    crumbs = [
      { label: match.group.label },
      { label: match.item.label, path: `/${match.item.id}` },
      { label: subpage },
    ];

  // The browser tab names the page, so several open tabs can be told apart.
  const pageTitle = `${crumbs.at(-1)?.label ?? shellTexts.welcomeCrumb} - ${shellTexts.brand}`;
  useEffect(() => {
    document.title = pageTitle;
    return () => {
      document.title = shellTexts.brand;
    };
  }, [pageTitle]);

  let content: ReactNode = (
    <Typography.Text type="secondary" role="status">
      {shellTexts.loading}
    </Typography.Text>
  );
  if (state.status === 'failed') {
    content = <LoadFailedPage onRetry={onRefresh} />;
  } else if (landing) {
    // Keep the loading line until the landing page is chosen (no flash of the old address).
  } else if (state.status === 'ready' && access !== undefined) {
    const { snapshot } = state;
    if (match !== undefined && claimId !== undefined) {
      content = <ClaimReviewPage key={claimId} access={access} claimId={claimId} />;
    } else if (match !== undefined && orderId !== undefined) {
      // Direct address or 【详情】 of a row: only this order is read, never the list.
      content = <OrderDetailPage key={orderId} access={access} orderId={orderId} />;
    } else if (match !== undefined && settleBillId !== undefined) {
      // Direct address or 【查看】 of a row: only this bill is read, never the list.
      content = <SettleBillDetailPage key={settleBillId} access={access} billId={settleBillId} />;
    } else if (withdrawalOpens) {
      // Direct address or 【详情】 of a row: only this withdrawal is read, never the list. Without
      // the menu (fund.view alone) the page still opens; without withdraw.review / fund.view it
      // says so and sends nothing.
      content = (
        <WithdrawalDetailPage key={withdrawalId} access={access} withdrawalId={withdrawalId} />
      );
    } else if (match !== undefined && payOrderId !== undefined) {
      // Direct address or 【详情】 of a row: only this pay order is read, never the list.
      content = <PayOrderDetailPage key={payOrderId} access={access} payOrderId={payOrderId} />;
    } else if (commissionVersionId !== undefined) {
      // 【查看】 of a row or a direct address. Also without the menu (neither config.business nor
      // fund.view): the page itself says so and sends nothing.
      content = (
        <CommissionRuleVersionPage
          key={commissionVersionId}
          access={access}
          versionId={commissionVersionId}
          onCrumb={nameVersion}
        />
      );
    } else if (match !== undefined && poolId !== undefined) {
      // Direct address or a row's entry: this pool and its items.
      content = (
        <PoolDetailPage
          key={poolId}
          access={access}
          poolId={poolId}
          onName={(name) => namePool(poolId, name)}
          clock={options.clock}
        />
      );
    } else if (match !== undefined && contentRoute !== undefined) {
      // 新建文章, one article or one kind of agreement.
      content =
        contentRoute.kind === 'agreement' ? (
          <AgreementPage
            key={contentRoute.type}
            access={access}
            type={contentRoute.type}
            clock={options.clock}
          />
        ) : (
          <ArticleEditorPage
            key={contentRoute.kind === 'article' ? contentRoute.articleId : contentRoute.kind}
            access={access}
            articleId={contentRoute.kind === 'article' ? contentRoute.articleId : undefined}
            clock={options.clock}
          />
        );
    } else if (match !== undefined && auditLogId !== undefined) {
      // Direct address or 【查看】 of a row: only this record is read, never the list.
      content = <AuditLogDetailPage key={auditLogId} id={auditLogId} access={access} />;
    } else if (match !== undefined && exportsRoute) {
      content = <ExportsPage access={access} clock={options.clock} />;
    } else if (match !== undefined && inviteRewardsRoute) {
      // Read only; fund.view reads, otherwise the page says so and sends nothing.
      content = <InviteRewardsPage access={access} />;
    } else if (match !== undefined && campaignsRoute) {
      content = <CampaignsPage access={access} />;
    } else if (match !== undefined && unionCallback) {
      // The union's OAuth redirect: posts state and code (or error) once, then shows the result.
      content = <UnionOAuthCallbackPage access={access} clock={options.clock} />;
    } else if (match !== undefined && options.renderPage !== undefined) {
      content = options.renderPage(match.item.id, access);
    } else if (searchUser !== undefined && (snapshot.isSuper || snapshot.permissions.length > 0)) {
      // Opened from the top-bar search; 【返回】 goes to the users list.
      content = (
        <UserDetailView
          key={location.key}
          userId={searchUser}
          canReveal={access.can('pii.reveal_phone')}
          onBack={() => void navigate(`/${USERS_MENU_ID}`)}
          onOpenUser={openUser}
          clock={options.clock}
        />
      );
    } else if (match !== undefined && match.item.id === DASHBOARD_MENU_ID) {
      content = <DashboardPage access={access} fallback={fallback} />;
    } else if (match !== undefined && match.item.id === 'admins') {
      // Default page for the super-admin-only menu (the menu itself is hidden otherwise).
      content = (
        <AdminsPage
          selfId={adminId}
          onOpenOwn={ownAccount === undefined ? undefined : () => setAccountOpen(true)}
          now={() => new Date((options.clock ?? CONSOLE_CLOCK).now())}
        />
      );
    } else if (match !== undefined && match.item.id === 'platform-icons') {
      content = <PlatformIconsPage />;
    } else if (match !== undefined && match.item.id === 'messages') {
      // 消息模板: notify.channels reads and writes; the page itself says so without it.
      content = <MessagesPage access={access} />;
    } else if (match !== undefined && match.item.id === RECON_MENU_ID) {
      // 对账与差错: fund.recon or fund.view reads; only fund.recon closes a difference.
      content = <ReconPage access={access} />;
    } else if (match !== undefined && match.item.id === LEDGER_MENU_ID) {
      // 余额流水: fund.view or user.lookup reads one user's summary and ledger (read only).
      content = <LedgerPage access={access} />;
    } else if (match !== undefined && match.item.id === FUND_LEDGER_MENU_ID) {
      // 平台资金台账: fund.view reads the daily ledger; fund.cash_entry alone gets the page's notice.
      content = <FundLedgerPage access={access} clock={options.clock} />;
    } else if (match !== undefined && match.item.id === SETTLE_BILLS_MENU_ID) {
      // 月结账单: settle.bill or fund.view reads; the other menu points get the page's notice.
      content = <SettleBillsPage access={access} clock={options.clock} />;
    } else if (match !== undefined && match.item.id === ADJUSTMENTS_MENU_ID) {
      // 调账与核销: fund.adjust / fund.view read 调账单, fund.writeoff / fund.view read 坏账核销.
      content = <AdjustmentsPage access={access} />;
    } else if (match !== undefined && match.item.id === WITHDRAWALS_MENU_ID) {
      // 提现审核: withdraw.review or fund.view reads; payout.* alone shows the menu but not the list.
      content = <WithdrawalsPage access={access} />;
    } else if (match !== undefined && match.item.id === PAY_ORDERS_MENU_ID) {
      // 支付单: pay.view reads; pay.refund / pay.resolve alone get the page's notice.
      content = <PayOrdersPage access={access} />;
    } else if (match !== undefined && match.item.id === COMMISSION_RULES_MENU_ID) {
      // 分佣规则: config.business or fund.view reads; only config.business writes.
      content = <CommissionRulesPage access={access} clock={options.clock} />;
    } else if (match !== undefined && match.item.id === UNIONS_MENU_ID) {
      content = <UnionsPage access={access} clock={options.clock} />;
    } else if (match !== undefined && match.item.id === APP_VERSIONS_MENU_ID) {
      // The list, or a row's edit subpage (the page reads the address itself).
      content = <AppVersionsPage access={access} />;
    } else if (match !== undefined && match.item.id === 'switches') {
      content = <KillSwitchesPage access={access} />;
    } else if (match !== undefined && match.item.id === CONFIG_MENU_ID) {
      content = <ConfigCenterPage access={access} />;
    } else if (match !== undefined && match.item.id === RISK_MENU_ID) {
      // 风控: 规则清单 needs config.risk, 申诉 needs risk.appeal; the page says so without them.
      content =
        appealId === undefined ? (
          <RiskPage
            key={location.key}
            access={access}
            part={isAppealsPath(menuId) ? 'appeals' : 'rules'}
          />
        ) : (
          <AppealDetailPage key={appealId} access={access} appealId={appealId} adminId={adminId} />
        );
    } else if (match !== undefined && match.item.id === POOLS_MENU_ID) {
      // 商品池: content.pool reads and writes. Keyed by the history entry, as the orders list is.
      content = <PoolsPage key={location.key} access={access} />;
    } else if (match !== undefined && match.item.id === CONTENT_MENU_ID) {
      // 内容管理: content.article for articles, content.agreement for agreements.
      content = <ContentPage key={location.key} access={access} />;
    } else if (match !== undefined && match.item.id === 'pages') {
      content = <HomeConfigPage access={access} clock={options.clock} />;
    } else if (match !== undefined && match.item.id === CLAIMS_MENU_ID) {
      // Keyed by the history entry: a new address (sidebar, 【返回】, ?status= link) reads its
      // conditions afresh.
      content = <ClaimsPage key={location.key} access={access} />;
    } else if (match !== undefined && match.item.id === ORDERS_MENU_ID) {
      // Keyed by the history entry: 【返回】 from a detail restores the conditions it carries.
      content = <OrdersPage key={location.key} access={access} />;
    } else if (match !== undefined && match.item.id === 'users') {
      content = <UsersPage access={access} clock={options.clock} />;
    } else if (match !== undefined && match.item.id === AUDIT_LOGS_MENU_ID) {
      content = <AuditLogsPage access={access} />;
    } else if (match !== undefined && match.item.id === AGENT_TRACES_MENU_ID) {
      // AI 助手记录: agent.trace reads both lists and the trace; agent.report alone shows the menu
      // (the page says there is no permission and sends nothing). The workbench card's address opens
      // the AI 举报 tab with its overdue filter. Keyed by the history entry: a new address starts
      // afresh.
      content = (
        <AgentTracesPage
          key={location.key}
          access={access}
          initialTab={agentReportsRoute ? 'reports' : 'sessions'}
          initialOverdue={agentReportsRoute && overdueOf(location.search)}
        />
      );
    } else if (match !== undefined && match.item.id === REPORTS_MENU_ID) {
      // 报表: open to every account; the fund figures need fund.view (without it nothing is sent).
      content = <ReportsPage access={access} />;
    } else if (match !== undefined) {
      content = <PagePending title={match.item.label} />;
    } else if (menuId === 'users' && (snapshot.isSuper || snapshot.permissions.length > 0)) {
      // A direct address to the users page without user.list / user.lookup: the page itself says
      // so (and sends nothing) instead of silently landing on the home page.
      content = <UsersPage access={access} />;
    } else if (menuId === RECON_MENU_ID && (snapshot.isSuper || snapshot.permissions.length > 0)) {
      // A direct address to /recon without fund.recon / fund.view: the page itself says so (and
      // sends nothing), as the users page does.
      content = <ReconPage access={access} />;
    } else if (
      (menuId === SETTLE_BILLS_MENU_ID || settleBillId !== undefined) &&
      (snapshot.isSuper || snapshot.permissions.length > 0)
    ) {
      // A direct address to 月结账单 without a menu point (fund.view reads but does not show the
      // menu): the page itself reads, or says there is no permission (and sends nothing).
      content =
        settleBillId === undefined ? (
          <SettleBillsPage access={access} clock={options.clock} />
        ) : (
          <SettleBillDetailPage key={settleBillId} access={access} billId={settleBillId} />
        );
    } else if (
      path === ORDERS_MENU_ID &&
      showsRightsImports(location.search) &&
      canImport(access)
    ) {
      // 维权/违规导入 by its address without the menu (order.claim alone imports; the orders list and
      // its entry need order.view).
      content = <OrdersPage key={location.key} access={access} />;
    } else if (menuId === LEDGER_MENU_ID && (snapshot.isSuper || snapshot.permissions.length > 0)) {
      // A direct address to /ledger without the menu (user.lookup alone reads; without a read key
      // the page itself says so and sends nothing).
      content = <LedgerPage access={access} />;
    } else if (
      menuId === FUND_LEDGER_MENU_ID &&
      (snapshot.isSuper || snapshot.permissions.length > 0)
    ) {
      // A direct address to /fund-ledger without the menu (fund.view alone reads; without it the
      // page itself says so and sends nothing).
      content = <FundLedgerPage access={access} clock={options.clock} />;
    } else if (
      menuId === WITHDRAWALS_MENU_ID &&
      (snapshot.isSuper || snapshot.permissions.length > 0)
    ) {
      // A direct address to /withdrawals without the menu (fund.view alone reads; no read key at
      // all: the page itself says so and sends nothing).
      content = <WithdrawalsPage access={access} />;
    } else if (
      menuId === ADJUSTMENTS_MENU_ID &&
      (snapshot.isSuper || snapshot.permissions.length > 0)
    ) {
      // A direct address to /adjustments without the menu (fund.view alone reads both tabs; no
      // read key at all: the page itself says so and sends nothing).
      content = <AdjustmentsPage access={access} />;
    } else if (menuId === COMMISSION_RULES_MENU_ID) {
      // A direct address to /commission-rules without the menu (neither config.business nor
      // fund.view): the page itself says so and sends nothing.
      content = <CommissionRulesPage access={access} clock={options.clock} />;
    } else if (inviteRewardsRoute && (snapshot.isSuper || snapshot.permissions.length > 0)) {
      // A direct address without the 配置中心 menu (fund.view alone reads; without it the page
      // itself says so and sends nothing).
      content = <InviteRewardsPage access={access} />;
    } else if (menuId === DASHBOARD_MENU_ID) {
      // The workbench without dashboard.view: the first permitted menu instead (never a request).
      content = <Navigate to={fallback} replace />;
    } else if (cardTarget !== undefined) {
      content = <PagePending title={cardTarget} />;
    } else if (menuId !== '') {
      // Unknown or no longer permitted menu (e.g. after 刷新权限): back to the home page.
      content = <Navigate to="/" replace />;
    } else if (!snapshot.isSuper && snapshot.permissions.length === 0) {
      content = <NoPermissionPage username={account.username} onRefresh={onRefresh} />;
    } else {
      content = <WelcomePage />;
    }
  }

  return (
    <>
      <SkipLink target={contentRef} />
      {messageHolder}
      {phoneOpen && verifyPhone !== undefined ? (
        <MyVerifyPhoneDialog
          currentMasked={verifyPhone}
          onClose={() => setPhoneOpen(false)}
          onChanged={(masked) => {
            onVerifyPhone(masked);
            void messages.success(adminsTexts.phone.saved(masked));
          }}
          onStale={onRefresh}
        />
      ) : null}
      <Layout hasSider className="admin-shell">
        <Sidebar groups={groups} activeId={match?.item.id} />
        <Layout className="admin-column">
          <TopBar
            crumbs={crumbs}
            environment={options.environment}
            displayName={account.displayName}
            accountActions={[
              // Without /me/permissions neither the account nor its state is known yet.
              ...(ownAccount === undefined || state.status !== 'ready'
                ? []
                : [
                    {
                      key: 'account',
                      label: twoFactorTexts.account.title,
                      onClick: () => setAccountOpen(true),
                    },
                  ]),
              ...(verifyPhone === undefined
                ? []
                : [
                    {
                      key: 'verify-phone',
                      label:
                        verifyPhone === null
                          ? adminsTexts.phone.addAction
                          : adminsTexts.phone.changeAction,
                      onClick: () => setPhoneOpen(true),
                    },
                  ]),
            ]}
            onLogout={onLogout}
            onOpenHit={showSearch ? openHit : undefined}
          />
          <ListMemoryProvider contentRef={contentRef} router={options.router ?? 'memory'}>
            <Layout.Content
              ref={contentRef}
              className="admin-content"
              // Takes the focus from 「跳到正文」; a ring around the whole content says nothing.
              id={MAIN_ID}
              tabIndex={-1}
              style={{ outline: 'none' }}
              aria-busy={state.status === 'loading'}
            >
              <ListInstance>
                <PageErrorBoundary fallback={(retry) => <PageErrorPage onRetry={retry} />}>
                  {content}
                </PageErrorBoundary>
              </ListInstance>
              {/* F1-08cz: room for the countdown line while it shows (SessionExpiry sets its height). */}
              <ExpiryLineRoom />
            </Layout.Content>
          </ListMemoryProvider>
        </Layout>
      </Layout>
      {ownAccount === undefined ? null : (
        <AccountDrawer
          open={accountOpen}
          account={ownAccount}
          onClose={() => setAccountOpen(false)}
        />
      )}
    </>
  );
}

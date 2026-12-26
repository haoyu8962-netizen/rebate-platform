// Workbench (design/specs/admin-dashboard.md, 01 F-ADM-26; 后台界面标准 §5): what stops payouts now,
// the to-do cards, the system status, yesterday's overview. One read of GET /admin/v1/dashboard
// through the data provider on entry and on 【刷新】. The server trims the answer to the account's
// permission points: the page draws what comes back, to-do cards with count 0 included, and the
// system status only when the answer has it. 10403 (dashboard.view withdrawn) leaves for the first
// other permitted menu.
import './dashboard.css';
import { ArrowRightOutlined, ReloadOutlined } from '@ant-design/icons';
import { useDataProvider, type DataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Flex,
  Result,
  Skeleton,
  Statistic,
  Tag,
  Typography,
  theme,
} from 'antd';
import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { HelpTip } from '../../components/help-tip/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPage, usePlanned } from '../../components/planned/index.ts';
import { VisuallyHidden } from '../../components/visually-hidden/index.ts';
import { WHOLE_ADDRESS } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { dashboardTexts as t } from '../../texts/dashboard.ts';
import {
  DASHBOARD_URL,
  PAYOUT_QUEUE_ROUTE,
  STATUS_ROUTES,
  UNBUILT_TODO,
  beijingYesterday,
  formatCount,
  problemsOf,
  queueTags,
  toView,
  type Dashboard,
  type DashboardStatus,
  type DashboardView,
  type StatusTagView,
  type TodoCard,
  type YesterdayView,
} from './model.ts';

/** Time source of the page (AGENTS.md §4 rule 5): the console's injected clock, in epoch ms. */
export interface DashboardClock {
  now(): number;
}

const SYSTEM_CLOCK: DashboardClock = { now: () => Date.now() };

export interface DashboardPageProps {
  readonly access: AccessControl;
  /** Where to go when the server refuses the page (10403): the first other permitted menu. */
  readonly fallback?: string;
  /** Injected clock; tells whether the overview row is yesterday's (+08:00 accounting day). */
  readonly clock?: DashboardClock | undefined;
}

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly view: DashboardView }
  | { readonly status: 'failed' }
  | { readonly status: 'forbidden' };

/** Location state of a card link: the shell shows a placeholder for routes not wired yet. */
export interface DashboardLinkState {
  readonly dashboardTarget: string;
}

/** The placeholder title a card link asked for, if the location came from a card. */
export function dashboardTargetOf(state: unknown): string | undefined {
  if (typeof state !== 'object' || state === null || !('dashboardTarget' in state))
    return undefined;
  return typeof state.dashboardTarget === 'string' ? state.dashboardTarget : undefined;
}

// Cards of one row are equally high, with the footer line at the bottom.
const CARD = {
  size: 'small',
  style: { height: '100%' },
  styles: { body: { height: '100%' } },
} as const;
const VALUE = { fontSize: 28, lineHeight: '36px', fontWeight: 600 } as const;

function SectionHeading({ title, hint }: { readonly title: string; readonly hint?: string }) {
  return (
    <Flex align="baseline" gap={12} wrap>
      <Typography.Title level={5} style={{ margin: 0 }}>
        {title}
      </Typography.Title>
      {hint === undefined ? null : <Typography.Text type="secondary">{hint}</Typography.Text>}
    </Flex>
  );
}

function LinkCard(props: {
  readonly to: string;
  readonly label: string;
  readonly destination: string;
  /** The page behind the link is not built yet: the footer says so, and there is no arrow. */
  readonly unbuilt?: boolean;
  readonly children: ReactNode;
}) {
  const { token } = theme.useToken();
  const state: DashboardLinkState = { dashboardTarget: props.destination };
  const unbuilt = props.unbuilt === true;
  return (
    <Link to={props.to} state={state} aria-label={props.label} className="dashboard-card-link">
      <Card {...CARD} hoverable className="admin-card-action">
        <Flex vertical gap={4} style={{ height: '100%', position: 'relative' }}>
          {unbuilt ? null : (
            <ArrowRightOutlined
              aria-hidden="true"
              style={{
                position: 'absolute',
                insetBlockStart: 4,
                insetInlineEnd: 0,
                color: token.colorTextSecondary,
              }}
            />
          )}
          {props.children}
          {unbuilt ? (
            <Typography.Text
              type="secondary"
              style={{ marginBlockStart: 'auto', fontSize: token.fontSizeSM }}
            >
              {t.todo.unbuilt}
            </Typography.Text>
          ) : null}
        </Flex>
      </Card>
    </Link>
  );
}

function TodoCardView({ card }: { readonly card: TodoCard }) {
  const { token } = theme.useToken();
  const text = t.todo.cards[card.key];
  const unbuilt = UNBUILT_TODO.has(card.key);
  const color =
    card.count === 0
      ? token.colorTextSecondary
      : unbuilt
        ? token.colorText
        : 'var(--color-status-warning-text)';
  return (
    <LinkCard
      to={card.route}
      label={t.todo.linkName(text.title, formatCount(card.count), text.destination)}
      destination={text.destination}
      unbuilt={unbuilt}
    >
      <Statistic
        title={text.title}
        value={card.count}
        groupSeparator=","
        valueStyle={{ ...VALUE, color }}
      />
      {card.detail === undefined ? null : (
        <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
          {card.detail}
        </Typography.Text>
      )}
    </LinkCard>
  );
}

function OverviewCard(props: {
  readonly title: string;
  readonly value: number | string;
  readonly hint: string;
}) {
  return (
    <Card {...CARD}>
      <Statistic
        title={
          <Flex component="span" align="center" gap={4}>
            {props.title}
            <HelpTip label={props.title} text={props.hint} />
          </Flex>
        }
        value={props.value}
        groupSeparator=","
        valueStyle={VALUE}
      />
    </Card>
  );
}

function StatusCard(props: {
  readonly title: string;
  readonly tags: readonly StatusTagView[];
  readonly destination: string;
  readonly to: string;
  readonly hint?: string | undefined;
}) {
  const { token } = theme.useToken();
  const state = props.tags.map(({ text }) => text).join(t.status.stateSeparator);
  return (
    <LinkCard
      to={props.to}
      label={t.status.linkName(props.title, state, props.destination)}
      destination={props.destination}
    >
      <Typography.Text type="secondary">{props.title}</Typography.Text>
      <Flex gap={8} wrap align="center">
        {props.tags.map(({ text, color }) => (
          <Tag key={text} bordered={false} color={color} style={{ marginInlineEnd: 0 }}>
            {text}
          </Tag>
        ))}
      </Flex>
      {props.hint === undefined ? null : (
        <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
          {props.hint}
        </Typography.Text>
      )}
    </LinkCard>
  );
}

function StatusSection({ status }: { readonly status: DashboardStatus }) {
  const s = t.status;
  const expired = status.balance_w_expired;
  return (
    <section className="dashboard-section">
      <SectionHeading title={s.heading} />
      <div className="dashboard-grid dashboard-grid-status">
        <StatusCard
          title={s.queue.title}
          tags={queueTags(status)}
          destination={s.queue.destination}
          to={STATUS_ROUTES.queue}
        />
        <StatusCard
          title={s.balance.title}
          tags={[
            expired === null
              ? { text: s.balance.unknown, color: 'default' }
              : expired
                ? { text: s.balance.expired, color: 'warning' }
                : { text: s.balance.fresh, color: 'success' },
          ]}
          destination={s.balance.destination}
          to={STATUS_ROUTES.balance}
          hint={expired === true ? s.balance.hint : undefined}
        />
        <StatusCard
          title={s.settle.title}
          tags={[
            status.settle_auto_enabled
              ? { text: s.settle.enabled, color: 'success' }
              : { text: s.settle.disabled, color: 'warning' },
          ]}
          destination={s.settle.destination}
          to={STATUS_ROUTES.settle}
        />
      </div>
    </section>
  );
}

function YesterdaySection(props: {
  readonly yesterday: YesterdayView | null;
  /** Yesterday's accounting day by the page clock (`YYYY-MM-DD`). */
  readonly expected: string;
}) {
  const y = props.yesterday;
  if (y === null)
    return (
      <section className="dashboard-section">
        <SectionHeading title={t.yesterday.heading(props.expected)} />
        <Card size="small">
          <Typography.Text type="secondary">{t.yesterday.empty}</Typography.Text>
        </Card>
      </section>
    );
  return (
    <section className="dashboard-section">
      <SectionHeading title={t.yesterday.heading(y.date)} hint={t.yesterday.updatedAt(y.asOf)} />
      {y.date < props.expected ? (
        <Alert
          type="warning"
          showIcon
          message={
            <>
              <span>{t.yesterday.asOfDay(y.date)}</span>
              {t.yesterday.stale}
            </>
          }
        />
      ) : null}
      <div className="dashboard-grid">
        <OverviewCard title={t.yesterday.links} value={y.links} hint={t.yesterday.linksHint} />
        <OverviewCard title={t.yesterday.orders} value={y.orders} hint={t.yesterday.ordersHint} />
        <OverviewCard title={t.yesterday.rebate} value={y.rebate} hint={t.yesterday.rebateHint} />
        <OverviewCard
          title={t.yesterday.newUsers}
          value={y.newUsers}
          hint={t.yesterday.newUsersHint}
        />
      </div>
    </section>
  );
}

/** What stops payouts now, with the one place that deals with it. */
function Problems({ status }: { readonly status: DashboardStatus | undefined }) {
  const navigate = useNavigate();
  const problems = problemsOf(status);
  if (problems.length === 0) return null;
  return (
    <Alert
      type="warning"
      showIcon
      message={
        <Flex vertical gap={4}>
          {problems.map((problem) => (
            <span key={problem}>{problem}</span>
          ))}
        </Flex>
      }
      action={
        <Button onClick={() => void navigate(PAYOUT_QUEUE_ROUTE, { state: WHOLE_ADDRESS })}>
          {t.problems.open}
        </Button>
      }
    />
  );
}

function Loaded({ view, clock }: { readonly view: DashboardView; readonly clock: DashboardClock }) {
  return (
    <>
      <Problems status={view.status} />
      <section className="dashboard-section">
        <SectionHeading title={t.todo.heading} />
        {view.todo.length === 0 ? (
          <Card size="small">
            <Typography.Text type="secondary">{t.todo.empty}</Typography.Text>
          </Card>
        ) : (
          <div className="dashboard-grid">
            {view.todo.map((card) => (
              <TodoCardView key={card.key} card={card} />
            ))}
          </div>
        )}
      </section>
      {view.status === undefined ? null : <StatusSection status={view.status} />}
      <YesterdaySection yesterday={view.yesterday} expected={beijingYesterday(clock.now())} />
    </>
  );
}

function LoadingCards() {
  return (
    <>
      <VisuallyHidden role="status">{t.loading}</VisuallyHidden>
      <div className="dashboard-grid">
        {[0, 1, 2, 3].map((index) => (
          <Card key={index} {...CARD}>
            <Skeleton active title={false} paragraph={{ rows: 3 }} />
          </Card>
        ))}
      </div>
    </>
  );
}

/** One read of the workbench through the data provider; rejects on any failure. */
async function fetchDashboard(provider: DataProvider): Promise<DashboardView> {
  const custom = provider.custom;
  if (custom === undefined) throw new Error('Missing custom data provider');
  const response = await custom<Dashboard>({ url: DASHBOARD_URL, method: 'get' });
  return toView(response.data);
}

/** GET /admin/v1/dashboard not live yet (planned): the placeholder, no read (D10-284). */
export function DashboardPage(props: DashboardPageProps): ReactElement {
  const planned = usePlanned('adminGetDashboard');
  return planned ? <PlannedPage title={t.title} /> : <DashboardContent {...props} />;
}

function DashboardContent({
  access,
  fallback = '/',
  clock = SYSTEM_CLOCK,
}: DashboardPageProps): ReactElement {
  void access;
  const getProvider = useDataProvider();
  const navigate = useNavigate();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  // 【刷新】 under way (manual only, not the first read): the button's icon spins, aria-busy.
  const [refreshing, setRefreshing] = useState(false);
  const sequence = useRef(0);
  const inFlight = useRef(false);

  const read = useCallback((): Promise<void> => {
    const request = ++sequence.current;
    inFlight.current = true;
    return fetchDashboard(getProvider()).then(
      (view) => {
        if (request !== sequence.current) return;
        inFlight.current = false;
        setRefreshing(false);
        setLoad({ status: 'ready', view });
      },
      (cause: unknown) => {
        if (request !== sequence.current) return;
        inFlight.current = false;
        setRefreshing(false);
        // A failed read never keeps the old numbers on screen.
        setLoad(
          cause instanceof AdminApiError && cause.code === 10403
            ? { status: 'forbidden' }
            : { status: 'failed' },
        );
      },
    );
  }, [getProvider]);

  useEffect(() => {
    void read();
    return () => {
      sequence.current += 1;
      inFlight.current = false;
    };
  }, [read]);

  // dashboard.view was withdrawn on the server: open the first other permitted menu, once.
  useEffect(() => {
    if (load.status === 'forbidden') void navigate(fallback, { replace: true });
  }, [load.status, fallback, navigate]);

  const again = (clear: boolean) => {
    // One read at a time: clicks while a read is under way send nothing more.
    if (inFlight.current) return;
    if (clear) setLoad({ status: 'loading' });
    else setRefreshing(true);
    void read();
  };

  let body: ReactNode = null;
  if (load.status === 'loading') body = <LoadingCards />;
  else if (load.status === 'ready') body = <Loaded view={load.view} clock={clock} />;
  else if (load.status === 'failed')
    body = (
      <Card role="alert">
        <Result
          status="error"
          title={t.failedTitle}
          subTitle={t.failedDescription}
          extra={
            <Button autoInsertSpace={false} onClick={() => again(true)}>
              {t.retry}
            </Button>
          }
        />
      </Card>
    );

  return (
    <Flex vertical gap={24}>
      <PageHeader
        title={t.title}
        extra={
          // Not antd loading: its icon would rename the button while it spins.
          <Button
            icon={<ReloadOutlined aria-hidden="true" spin={refreshing} />}
            aria-busy={refreshing}
            onClick={() => again(false)}
          >
            {t.refresh}
          </Button>
        }
      />
      {body}
    </Flex>
  );
}

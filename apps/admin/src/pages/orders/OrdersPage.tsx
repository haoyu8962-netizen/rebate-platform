// Order list (design/specs/admin-orders.md; 01 F-ADM-05, F1-07e): filters applied with 【查询】, the
// contract's columns in the server's order (paid_at descending) and server-side pages, all read
// through the data provider (GET /admin/v1/orders). The two tab rows mirror the 返利状态 and 平台
// filters and apply at once. The applied conditions, page and page size are written to the address
// under the request parameter names, so a reload, a remount or 【返回】 restores them (invalid values
// are ignored). 「列设置」 hides / shows columns, kept in localStorage
// (components/data-table/columns.ts); platform extra columns (./platforms.ts) start hidden.
// A row's 【查看】 opens the detail drawer (./OrderDrawer.tsx) and writes detail=<order_id> to the
// address; closing it drops the parameter and gives the focus back to that 【查看】 (BR-ID-46).
// Coming back also puts the scroll position back (X-1); a new page or condition keeps the rows on
// screen under a loading layer (B-8).
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Empty,
  Flex,
  Input,
  Pagination,
  Popover,
  Select,
  Table,
  Tag,
  Typography,
  theme,
  type TableColumnsType,
} from 'antd';
import { useEffect, useId, useRef, useState, type MouseEvent, type ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { DateRangeField } from '../../components/date-range/index.ts';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPage, plannedButtonProps, usePlanned } from '../../components/planned/index.ts';
import { ProductCell } from '../../components/product-cell/index.ts';
import { StatusTabs } from '../../components/status-tabs/index.ts';
import {
  COL,
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  moneyColumn,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { VisuallyHidden } from '../../components/visually-hidden/index.ts';
import { FROM_LIST, useRestoreScroll } from '../../layout/list-memory.tsx';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import {
  defaultSettings,
  readSettings,
  reconcile,
  writeSettings,
  type ColumnSettings,
} from '../../components/data-table/columns.ts';
import { ordersTexts as t } from '../../texts/orders.ts';
import { platformExtraColumns } from './platforms.ts';
import { OrderDrawer } from './OrderDrawer.tsx';
import { CodeName, FlagTags, StatusTag } from './parts.tsx';
import { RightsImportsView } from './rights-imports/RightsImportsView.tsx';
import { RIGHTS_IMPORTS_ADDRESS, canImport, showsRightsImports } from './rights-imports/model.ts';
import { SyncDialog } from './SyncDialog.tsx';
import { SyncRecords } from './SyncRecords.tsx';
import { SyncStatusBar } from './SyncStatusBar.tsx';
import { nextNoticeId, noticeOf, type SyncNotice } from './sync.ts';
import {
  FIRST_PAGE,
  FLAGS,
  ORDERS_URL,
  PAGE_SIZE,
  PAGE_SIZES,
  PLATFORMS,
  PLATFORM_STATUSES,
  QUERY_MAX,
  REBATE_STATUSES,
  backQueryOf,
  beijingTime,
  canOpenUser,
  cleanQ,
  detailOf,
  failureOf,
  money,
  nameOf,
  platformLabel,
  queryFromSearch,
  requestQuery,
  searchOf,
  showsPager,
  withoutBackState,
  type OrderFlag,
  type OrderPage,
  type OrderQuery,
  type OrderRow,
  type OrdersBackState,
  type SyncOutcome,
} from './model.ts';

export interface OrdersPageProps {
  readonly access: AccessControl;
}

type ListStatus = 'loading' | 'ready' | 'failed' | 'invalid' | 'forbidden';

interface Draft {
  readonly platform: string | undefined;
  readonly platformStatus: string | undefined;
  readonly rebateStatus: string | undefined;
  readonly flag: string | undefined;
  readonly q: string;
  readonly userId: string;
  /** YYYY-MM-DD, '' for none (DateRangeField). */
  readonly paidFrom: string;
  readonly paidTo: string;
}

const ALL = 'all';
/** The least width of the product column, which takes the rest of the table. */
const PRODUCT_MIN = 146;
const PLATFORM_WIDTH = 72;
const FLAGS_WIDTH = 160;
/** localStorage key of this list's column settings. */
const COLUMNS_KEY = 'admin.orders.list.columns';
/** A list column: the antd column plus whether it starts visible (platform extras do not). */
type ListColumn = TableColumnsType<OrderRow>[number] & {
  readonly key: string;
  readonly title: string;
};

/** Columns that 「列设置」 offers but that start hidden (BR-ID-46). */
const HIDDEN_BY_DEFAULT: readonly string[] = ['platformStatus', 'flags'];

/** The columns 「列设置」 offers, in display order; 「操作」 is not among them. */
const configurable: readonly { readonly key: string; readonly defaultVisible?: boolean }[] = [
  ...[
    'orderNo',
    'platform',
    'product',
    'user',
    'paidAt',
    'payAmount',
    'commission',
    'platformStatus',
    'rebateStatus',
    'flags',
  ].map((key) => (HIDDEN_BY_DEFAULT.includes(key) ? { key, defaultVisible: false } : { key })),
  ...platformExtraColumns().map((field) => ({ key: `extra:${field}`, defaultVisible: false })),
];

/**
 * The first conditions: the address; with an empty search, the router state an arrival carries
 * (e.g. a ledger link), which writeAddress then moves into the address and drops; else page 1.
 */
function initialQuery(search: string, state: unknown): OrderQuery {
  if (search !== '' && search !== '?') return queryFromSearch(search);
  return backQueryOf(state) ?? FIRST_PAGE;
}

/**
 * Writes the conditions (and the open drawer's detail=<order_id>) to the address in place (no
 * navigation, so the page is not remounted) and drops the router state of an older 【返回】: from
 * here on the address is the only source.
 */
function writeAddress(query: OrderQuery, detailId: string | undefined): void {
  const params = new URLSearchParams(searchOf(query));
  if (detailId !== undefined) params.set('detail', detailId);
  const text = params.toString();
  const search = text === '' ? '' : `?${text}`;
  const state: unknown = window.history.state;
  const next = withoutBackState(state);
  if (window.location.search === search && next === state) return;
  const { pathname, hash } = window.location;
  window.history.replaceState(next, '', `${pathname}${search}${hash}`);
}

const FLAG_LABELS: Readonly<Record<OrderFlag, string>> = {
  locked: t.flags.locked,
  status_locked: t.flags.statusLocked,
  rights_pending: t.flags.rightsPending,
  hold: t.flags.hold,
};

function draftOf(query: OrderQuery): Draft {
  return {
    platform: query.platform,
    platformStatus: query.platformStatus,
    rebateStatus: query.rebateStatus,
    flag: query.flag,
    q: query.q ?? '',
    userId: query.userId ?? '',
    paidFrom: query.paidFrom ?? '',
    paidTo: query.paidTo ?? '',
  };
}

/** The conditions 【查询】 would apply for this draft. */
function conditionsOf(draft: Draft): Omit<OrderQuery, 'page' | 'pageSize'> {
  return {
    platform: PLATFORMS.find((code) => code === draft.platform),
    platformStatus: PLATFORM_STATUSES.find((code) => code === draft.platformStatus),
    rebateStatus: REBATE_STATUSES.find((code) => code === draft.rebateStatus),
    flag: FLAGS.find((code) => code === draft.flag),
    q: cleanQ(draft.q),
    userId: blank(draft.userId),
    paidFrom: blank(draft.paidFrom),
    paidTo: blank(draft.paidTo),
  };
}

/**
 * The pager item a click landed on (its page number, from the item's title), else undefined. Used
 * only for the item the pager ignores: on a page past the last one the pager clamps its current
 * page to the last page, so pressing that page reports no change.
 */
function pressedPage(event: MouseEvent<HTMLElement>): number | undefined {
  const target = event.target instanceof Element ? event.target : null;
  const title = target?.closest('[title]')?.getAttribute('title') ?? '';
  return /^[1-9]\d*$/.test(title) ? Number(title) : undefined;
}

/** Whether both hold the same conditions (page and page size aside). */
function sameConditions(a: Omit<OrderQuery, 'page' | 'pageSize'>, b: OrderQuery): boolean {
  return (
    a.platform === b.platform &&
    a.platformStatus === b.platformStatus &&
    a.rebateStatus === b.rebateStatus &&
    a.flag === b.flag &&
    a.q === b.q &&
    a.userId === b.userId &&
    a.paidFrom === b.paidFrom &&
    a.paidTo === b.paidTo
  );
}

function blank(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

export function OrdersPage({ access }: OrdersPageProps): ReactElement {
  // 维权/违规导入 is a part of this page with its own address, so 【返回】 and a reload work.
  const { search } = useLocation();
  if (showsRightsImports(search)) return <RightsImportsView access={access} />;
  return <OrdersHome access={access} />;
}

function OrdersHome({ access }: OrdersPageProps): ReactElement {
  // GET /admin/v1/orders not live yet (planned): the placeholder, no read (D10-284).
  const planned = usePlanned('adminListOrders');
  if (planned) return <PlannedPage title={t.title} />;
  if (!access.can('order.view')) {
    return (
      <Flex vertical gap={16}>
        <PageHeader title={t.title} />
        <Card>
          <Forbidden name={t.name} title={t.forbiddenTitle} description={t.forbiddenDescription} />
        </Card>
      </Flex>
    );
  }
  return <OrdersList linkUser={canOpenUser(access)} importable={canImport(access)} />;
}

function OrdersList({
  linkUser,
  importable,
}: {
  readonly linkUser: boolean;
  readonly importable: boolean;
}): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const navigate = useNavigate();
  const location = useLocation();
  const { token } = theme.useToken();
  const ids = {
    platform: useId(),
    platformStatus: useId(),
    rebateStatus: useId(),
    flag: useId(),
    q: useId(),
    user: useId(),
  };
  // The browser address is this page's only when the router shows it (not a memory router).
  const [addressed] = useState(() => window.location.pathname === location.pathname);
  const [query, setQuery] = useState<OrderQuery>(() =>
    initialQuery(addressed ? window.location.search : location.search, location.state),
  );
  const [draft, setDraft] = useState<Draft>(() => draftOf(query));
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ListStatus>('loading');
  const [data, setData] = useState<OrderPage>();
  // Manual sync (F1-07eb): nothing is read until a dialog opens.
  const [syncOpen, setSyncOpen] = useState(false);
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [notice, setNotice] = useState<SyncNotice>();
  const [saved, setSaved] = useState<ColumnSettings | undefined>(() =>
    readSettings(COLUMNS_KEY, configurable),
  );
  // The detail drawer (F1-07edb): the order shown, from detail=<order_id> in the address at first.
  const detailPlanned = usePlanned('adminGetOrder');
  const [detailId, setDetailId] = useState<string | undefined>(() =>
    detailPlanned ? undefined : detailOf(addressed ? window.location.search : location.search),
  );
  // The 【查看】 that opened the drawer: the focus goes back to it on closing.
  const viewTrigger = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (addressed) writeAddress(query, detailId);
  }, [addressed, query, detailId]);

  useEffect(() => {
    if (detailId !== undefined) return;
    const trigger = viewTrigger.current;
    viewTrigger.current = null;
    if (trigger?.isConnected === true) trigger.focus({ preventScroll: true });
  }, [detailId]);

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<OrderPage>({ url: ORDERS_URL, method: 'get', query: requestQuery(query) }).then(
      (response) => {
        if (!current) return;
        setData(response.data);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        // A failed read never leaves the previous rows, amounts or detail entries on screen.
        setData(undefined);
        const kind = failureOf(cause);
        setStatus(kind);
      },
    );
    return () => {
      // A newer query (or leaving the page) drops this answer.
      current = false;
    };
  }, [getProvider, query, attempt]);

  // The rows read last stay on screen (under the table's loading layer) until the answer comes;
  // a failed read still clears them (the effect above).
  const load = (next: OrderQuery) => {
    setStatus('loading');
    setQuery(next);
  };

  useRestoreScroll(status === 'ready');

  const retry = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  const submit = () => {
    if (draft.paidFrom !== '' && draft.paidTo !== '' && draft.paidFrom > draft.paidTo) return;
    // A fresh query object: 【查询】 reads again even when nothing changed.
    load({ page: 1, pageSize: query.pageSize, ...conditionsOf(draft) });
  };

  const reset = () => {
    setDraft(draftOf(FIRST_PAGE));
    load({ page: 1, pageSize: query.pageSize });
  };

  const changePage = (page: number, size: number) => {
    const pageSize = PAGE_SIZES.find((value) => value === size);
    if (pageSize === undefined) return;
    // A new page size starts again from the first page.
    if (pageSize !== (query.pageSize ?? PAGE_SIZE)) {
      load({ ...query, page: 1, pageSize });
      return;
    }
    if (page === query.page) return;
    load({ ...query, page });
  };

  // The pager of the list, also shown under the empty state of a page past the last one.
  const pagination = (total: number) => ({
    current: query.page,
    pageSize: query.pageSize ?? PAGE_SIZE,
    total,
    showSizeChanger: true,
    pageSizeOptions: [...PAGE_SIZES],
    showTotal: (count: number) => t.total(count),
    onChange: changePage,
  });

  // A tab applies that one filter at once (page 1) and keeps the filter form in step with it.
  const choosePlatform = (key: string) => {
    const platform = PLATFORMS.find((code) => code === key);
    setDraft({ ...draft, platform });
    load({ ...query, page: 1, platform });
  };
  const chooseRebate = (key: string) => {
    const rebateStatus = REBATE_STATUSES.find((code) => code === key);
    setDraft({ ...draft, rebateStatus });
    load({ ...query, page: 1, rebateStatus });
  };

  const open = (orderId: string) => {
    const state: OrdersBackState & typeof FROM_LIST = { ordersQuery: query, ...FROM_LIST };
    void navigate(`/orders/${encodeURIComponent(orderId)}`, { state });
  };

  // 【查看】: the drawer over the list; the list is not read again.
  const view = (orderId: string, trigger: HTMLElement) => {
    viewTrigger.current = trigger;
    setDetailId(orderId);
  };

  const mono = { fontFamily: token.fontFamilyCode } as const;
  const small = { fontSize: token.fontSizeSM } as const;

  const columns: ListColumn[] = [
    {
      key: 'orderNo',
      title: t.columns.orderNo,
      width: COL.id,
      render: (_, row) => <IdText value={row.sub_order_id} />,
    },
    {
      key: 'platform',
      title: t.columns.platform,
      width: PLATFORM_WIDTH,
      render: (_, row) => platformLabel(row.platform),
    },
    {
      key: 'product',
      title: t.columns.product,
      render: (_, row) =>
        row.title === null && row.image_url === null ? (
          t.dash
        ) : (
          <ProductCell title={row.title} imageUrl={row.image_url} />
        ),
    },
    {
      key: 'user',
      title: t.columns.user,
      width: COL.id,
      render: (_, row) =>
        row.user === null ? (
          <Typography.Text type="secondary">{t.noUser}</Typography.Text>
        ) : (
          <Flex vertical>
            <IdText value={row.user.user_id} />
            <Typography.Text type="secondary" style={{ ...mono, ...small }}>
              {row.user.phone_masked ?? t.dash}
            </Typography.Text>
          </Flex>
        ),
    },
    {
      key: 'paidAt',
      title: t.columns.paidAt,
      ...timeColumn<OrderRow>('two-line'),
      render: (_, row) => beijingTime(row.paid_at),
    },
    {
      key: 'payAmount',
      title: t.columns.payAmount,
      ...moneyColumn<OrderRow>(),
      render: (_, row) => money(row.pay_amount_fen),
    },
    {
      key: 'commission',
      title: t.columns.commission,
      ...moneyColumn<OrderRow>(),
      render: (_, row) => (
        <Flex vertical>
          <span>{money(row.est_commission_fen)}</span>
          {row.settle_commission_fen === null ? null : (
            <Typography.Text type="secondary" style={small}>
              {t.settledCommission(money(row.settle_commission_fen))}
            </Typography.Text>
          )}
        </Flex>
      ),
    },
    {
      key: 'platformStatus',
      title: t.columns.platformStatus,
      width: COL.status,
      render: (_, row) => (
        <StatusTag kind="platform_status" code={row.platform_status} codeShown={false} />
      ),
    },
    {
      key: 'rebateStatus',
      title: t.columns.rebateStatus,
      width: COL.status,
      render: (_, row) => (
        <StatusTag kind="rebate_status" code={row.rebate_status} codeShown={false} />
      ),
    },
    {
      key: 'flags',
      title: t.columns.flags,
      width: FLAGS_WIDTH,
      render: (_, row) => <FlagTags flags={row.flags} holdReason={row.hold_reason} />,
    },
    ...platformExtraColumns().map((field): ListColumn => ({
      key: `extra:${field}`,
      title: field,
      width: COL.id,
      render: (_, row) => {
        const value: unknown = row[field];
        return typeof value === 'string' || typeof value === 'number' ? String(value) : t.dash;
      },
    })),
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<OrderRow>(2, (row) => (
        <>
          <Button
            {...ROW_ACTION}
            aria-label={t.viewActionName(row.sub_order_id)}
            {...plannedButtonProps(detailPlanned)}
            onClick={(event) => view(row.order_id, event.currentTarget)}
          >
            {t.viewAction}
          </Button>
          <Button
            {...ROW_ACTION}
            aria-label={t.detailActionName(row.sub_order_id)}
            onClick={() => open(row.order_id)}
          >
            {t.detailAction}
          </Button>
        </>
      )),
    },
  ];

  // 「操作」 always shows (fixed at the right); every other column can be hidden.
  const settings = reconcile(saved ?? defaultSettings(configurable), configurable);
  const shownKeys = new Set(settings.filter((one) => one.visible).map((one) => one.key));
  const visibleColumns = columns.filter(
    (column) => !configurable.some((one) => one.key === column.key) || shownKeys.has(column.key),
  );
  const tableWidth = visibleColumns.reduce(
    (sum, column) => sum + (typeof column.width === 'number' ? column.width : PRODUCT_MIN),
    0,
  );
  // Only a setting the storage accepted is shown, so the table never differs from what is kept.
  const saveColumns = (next: ColumnSettings) => {
    if (writeSettings(COLUMNS_KEY, next)) setSaved(next);
  };
  const toggleColumn = (key: string) =>
    saveColumns(settings.map((one) => (one.key === key ? { key, visible: !one.visible } : one)));

  // 「列设置」 belongs to the table: usable with rows only.
  const columnSettings = (
    <Popover
      trigger="click"
      placement="bottomRight"
      arrow={false}
      destroyOnHidden
      // Inside the page's main landmark, where the rest of the list is.
      getPopupContainer={(node) => node.closest('main') ?? document.body}
      content={
        <Flex vertical gap={8}>
          {settings.map((one) => {
            const column = columns.find((candidate) => candidate.key === one.key);
            if (column === undefined) return null;
            return (
              <Checkbox
                key={one.key}
                checked={one.visible}
                disabled={one.visible && shownKeys.size <= 1}
                onChange={() => toggleColumn(one.key)}
              >
                {column.title}
              </Checkbox>
            );
          })}
          <Button size="small" onClick={() => saveColumns(defaultSettings(configurable))}>
            {t.columnDefaults}
          </Button>
        </Flex>
      }
    >
      <Button size="small" disabled={data === undefined || data.items.length === 0}>
        {t.columnSettings}
      </Button>
    </Popover>
  );

  const labels = t.conditionLabels;
  const paidText =
    query.paidFrom === undefined && query.paidTo === undefined
      ? undefined
      : t.range(query.paidFrom ?? t.dash, query.paidTo ?? t.dash);
  const conditions = [
    query.platform === undefined
      ? undefined
      : t.condition(labels.platform, platformLabel(query.platform)),
    query.platformStatus === undefined
      ? undefined
      : t.condition(labels.platformStatus, nameOf('platform_status', query.platformStatus)),
    query.rebateStatus === undefined
      ? undefined
      : t.condition(labels.rebateStatus, nameOf('rebate_status', query.rebateStatus)),
    query.flag === undefined ? undefined : t.condition(labels.flag, FLAG_LABELS[query.flag]),
    query.q === undefined ? undefined : t.condition(labels.query, query.q),
    query.userId === undefined ? undefined : t.condition(labels.user, query.userId),
    paidText === undefined ? undefined : t.condition(labels.paidAt, paidText),
  ].filter((value): value is string => value !== undefined);
  const conditionText = conditions.join(t.conditionSeparator);

  let body: ReactElement;
  if (status === 'forbidden') {
    body = (
      <Forbidden name={t.name} title={t.forbiddenTitle} description={t.forbiddenDescription} />
    );
  } else if (status === 'failed' || status === 'invalid') {
    body = (
      <ListFailed
        name={t.name}
        title={t.loadFailedTitle}
        description={status === 'invalid' ? t.invalidQueryDescription : t.loadFailedDescription}
        onRetry={retry}
      />
    );
  } else if (data === undefined || (status === 'loading' && data.items.length === 0)) {
    body = <FirstLoad />;
  } else if (conditions.length === 0) {
    body = <ListEmpty name={t.name} description={t.empty} />;
  } else {
    body = (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={
          <Flex vertical align="center" gap={4}>
            <Typography.Text>{t.empty}</Typography.Text>
            <Typography.Text type="secondary">{t.emptyConditions(conditionText)}</Typography.Text>
          </Flex>
        }
      >
        <Button onClick={reset}>{t.resetConditions}</Button>
      </Empty>
    );
  }
  const listed = data !== undefined && data.items.length > 0;
  // A page past the last one (total > 0): the pager stays, to go back or change the size. The
  // pager shows the last page as current there and ignores a press on it, so that one press is
  // taken here (F1-07edb).
  const pastLastPage =
    status === 'ready' && data !== undefined && !listed && showsPager(data) ? (
      <Flex
        justify="flex-end"
        style={{ padding: token.padding }}
        onClick={(event) => {
          const pressed = pressedPage(event);
          const size = query.pageSize ?? PAGE_SIZE;
          const last = Math.max(1, Math.ceil(data.total / size));
          if (pressed !== undefined && query.page > last && pressed === last)
            changePage(pressed, size);
        }}
      >
        <Pagination {...pagination(data.total)} />
      </Flex>
    ) : null;

  // Shown with a settled answer for applied conditions; names them and the server's total.
  const applied =
    status === 'ready' && data !== undefined && conditions.length > 0 ? (
      <Flex
        align="center"
        gap={8}
        wrap
        aria-live="polite"
        style={{
          padding: `${token.paddingSM}px ${token.padding}px`,
        }}
      >
        <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
          {t.applied}
        </Tag>
        <Typography.Text>{conditionText}</Typography.Text>
        <Typography.Text type="secondary">{t.total(data.total)}</Typography.Text>
      </Flex>
    ) : null;

  const statusOptions = (kind: 'platform_status' | 'rebate_status', codes: readonly string[]) => [
    { value: ALL, label: t.filters.all },
    ...codes.map((value) => ({
      value,
      label: <CodeName kind={kind} code={value} codeShown={false} />,
    })),
  ];
  const pick = (value: string | undefined) => (value === ALL ? undefined : value);
  const dirty = !sameConditions(conditionsOf(draft), query);

  const openSync = () => {
    setNotice(undefined);
    setSyncOpen(true);
  };

  const syncDone = (outcome: SyncOutcome) => {
    setSyncOpen(false);
    const shown = noticeOf(outcome);
    setNotice(shown === undefined ? undefined : { id: nextNoticeId(), ...shown });
  };

  return (
    <Flex vertical gap={16}>
      <PageHeader
        title={t.title}
        extra={
          <>
            {importable ? (
              <Button onClick={() => void navigate(RIGHTS_IMPORTS_ADDRESS, { state: FROM_LIST })}>
                {t.rightsImports.entry}
              </Button>
            ) : null}
            <Button onClick={() => setRecordsOpen(true)}>{t.sync.recordsEntry}</Button>
            <Button onClick={openSync}>{t.sync.manualEntry}</Button>
          </>
        }
      />
      <SyncStatusBar onRecords={() => setRecordsOpen(true)} onResync={openSync} />
      {notice === undefined ? null : (
        <Alert
          key={notice.id}
          type={notice.type}
          showIcon
          closable
          message={notice.text}
          onClose={() => setNotice(undefined)}
        />
      )}
      {syncOpen ? <SyncDialog onClose={() => setSyncOpen(false)} onDone={syncDone} /> : null}
      {recordsOpen ? <SyncRecords onClose={() => setRecordsOpen(false)} /> : null}
      <OrderDrawer
        orderId={detailId}
        onClose={() => setDetailId(undefined)}
        onOpenFull={detailPlanned ? undefined : open}
        linkUser={linkUser}
      />
      {/* Each Select also carries its label as aria-label: the browser would otherwise read the
          label's generated colon into the accessible name. */}
      <FilterCard onSubmit={submit} onReset={reset} dirty={dirty} collapseAfter={Infinity}>
        <FilterField label={t.filters.query} htmlFor={ids.q}>
          <Input
            id={ids.q}
            allowClear
            maxLength={QUERY_MAX}
            placeholder={t.filters.queryPlaceholder}
            value={draft.q}
            onChange={(event) => setDraft({ ...draft, q: event.target.value })}
            onPressEnter={submit}
          />
        </FilterField>
        <FilterField label={t.filters.user} htmlFor={ids.user}>
          <Input
            id={ids.user}
            allowClear
            placeholder={t.filters.userPlaceholder}
            value={draft.userId}
            onChange={(event) => setDraft({ ...draft, userId: event.target.value })}
            onPressEnter={submit}
          />
        </FilterField>
        <FilterField label={t.filters.platform} htmlFor={ids.platform}>
          <Select<string | undefined>
            id={ids.platform}
            aria-label={t.filters.platform}
            value={draft.platform}
            placeholder={<Typography.Text>{t.filters.platformAll}</Typography.Text>}
            onChange={(value) => setDraft({ ...draft, platform: pick(value) })}
            options={[
              { value: ALL, label: t.filters.platformAll },
              ...PLATFORMS.map((value) => ({ value, label: platformLabel(value) })),
            ]}
          />
        </FilterField>
        <FilterField label={t.filters.platformStatus} htmlFor={ids.platformStatus}>
          <Select<string | undefined>
            id={ids.platformStatus}
            aria-label={t.filters.platformStatus}
            value={draft.platformStatus}
            placeholder={<Typography.Text>{t.filters.all}</Typography.Text>}
            onChange={(value) => setDraft({ ...draft, platformStatus: pick(value) })}
            options={statusOptions('platform_status', PLATFORM_STATUSES)}
          />
        </FilterField>
        <FilterField label={t.filters.rebateStatus} htmlFor={ids.rebateStatus}>
          <Select<string | undefined>
            id={ids.rebateStatus}
            aria-label={t.filters.rebateStatus}
            value={draft.rebateStatus}
            placeholder={<Typography.Text>{t.filters.all}</Typography.Text>}
            onChange={(value) => setDraft({ ...draft, rebateStatus: pick(value) })}
            options={statusOptions('rebate_status', REBATE_STATUSES)}
          />
        </FilterField>
        <FilterField label={t.filters.flag} htmlFor={ids.flag}>
          <Select<string | undefined>
            id={ids.flag}
            aria-label={t.filters.flag}
            value={draft.flag}
            placeholder={<Typography.Text>{t.filters.all}</Typography.Text>}
            onChange={(value) => setDraft({ ...draft, flag: pick(value) })}
            options={[
              { value: ALL, label: t.filters.all },
              ...FLAGS.map((value) => ({ value, label: FLAG_LABELS[value] })),
            ]}
          />
        </FilterField>
        <DateRangeField
          label={t.filters.paidAt}
          startLabel={t.filters.paidFrom}
          endLabel={t.filters.paidTo}
          value={{ start: draft.paidFrom, end: draft.paidTo }}
          onChange={({ start, end }) => setDraft({ ...draft, paidFrom: start, paidTo: end })}
        />
      </FilterCard>
      <Card styles={TABLE_CARD_STYLES}>
        <div role="group" aria-label={t.tabs.rebateName}>
          <StatusTabs
            items={[
              { key: ALL, label: t.tabs.all },
              ...REBATE_STATUSES.map((value) => ({
                key: value,
                label: <CodeName kind="rebate_status" code={value} codeShown={false} />,
              })),
            ]}
            activeKey={query.rebateStatus ?? ALL}
            onChange={chooseRebate}
            extra={columnSettings}
          />
        </div>
        <div role="group" aria-label={t.tabs.platformName}>
          <StatusTabs
            size="small"
            items={[
              { key: ALL, label: t.tabs.all },
              ...PLATFORMS.map((value) => ({ key: value, label: platformLabel(value) })),
            ]}
            activeKey={query.platform ?? ALL}
            onChange={choosePlatform}
          />
        </div>
        {applied}
        {listed ? (
          <>
            {status === 'loading' ? (
              <VisuallyHidden role="status">{t.loading}</VisuallyHidden>
            ) : null}
            <Table<OrderRow>
              rowKey="order_id"
              columns={edgePadded(visibleColumns)}
              dataSource={data.items}
              loading={delayedLoading(status === 'loading', loadingClock)}
              {...tablePreset({ minWidth: tableWidth, pagination: pagination(data.total) })}
            />
          </>
        ) : (
          <div style={{ padding: token.paddingLG }}>{body}</div>
        )}
        {pastLastPage}
      </Card>
    </Flex>
  );
}

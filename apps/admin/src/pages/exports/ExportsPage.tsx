// Export tasks (导出记录, 04 §6.6 exports, BR-ID-42, F1-10j, F1-08fd): GET /admin/v1/exports
// page by page; the status tabs apply at once, 来源页面 and 发起时间 (Beijing days, from inclusive,
// to exclusive) on 【查询】. While the page shown has a pending or running row it is read again
// silently every POLL_MS (same page, same filters; a failed reread keeps the rows). Rows never carry a link: 【下载】 (done and
// not yet past expires_at) asks GET …/{id}/download for a freshly signed link on every click and
// opens it (never cached, the file is never fetched here); 【重试】 (failed only) sends POST
// …/{id}/retry, for an unmasked task after a new reason, verified only when the server answers
// 10003. 30417 means the task moved on meanwhile: the current status is told and the list read again. Without the `export`
// point the page says so and sends nothing. The status tab, the applied conditions and the page
// live in the address (后台体验 X-1), so the browser's back button and a reload bring them back.
import type { Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Flex,
  Select,
  Table,
  Tag,
  Typography,
  message,
  theme,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { DateRangeField } from '../../components/date-range/index.ts';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { StatusTabs } from '../../components/status-tabs/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  AccountStepUpModal,
  type StepUpResult,
  type StepUpTier,
} from '../../components/step-up/index.ts';
import {
  COL,
  ROW_ACTION,
  TABLE_CARD_STYLES,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError, BACKGROUND_REQUEST } from '../../providers/data/index.ts';
import { exportsTexts as t } from '../../texts/exports.ts';
import {
  ADDRESS_KEYS,
  PAGE_SIZE,
  POLL_MS,
  RESOURCES,
  STATUSES,
  beijingTime,
  dayAfter,
  dayStart,
  expiresSoon,
  inFlight,
  listStart,
  nextExpiry,
  outcomeUnknown,
  rejectedStatus,
  resourceLabel,
  shownStatus,
  statusLabel,
  statusMapping,
  type ExportResource,
  type ExportRow,
  type ExportStatus,
} from './model.ts';
import { ReasonModal } from './ReasonModal.tsx';
import { delayedLoading, useLoadingClock } from '../../motion.ts';

const EXPORTS_URL = '/admin/v1/exports';
const STEP_UP_URL = '/admin/v1/auth/step-up';
type StatusFilter = ExportStatus | 'all';
type ResourceFilter = ExportResource | 'all';

/** 来源页面 and 发起时间 as picked (days YYYY-MM-DD); they apply on 【查询】. */
interface Filters {
  readonly resource: ResourceFilter;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}

const ADDRESS = { keys: ADDRESS_KEYS } as const;

/** The first query of the page: what the address gives (X-1). */
function startQuery(values: Readonly<Record<string, string>>): ListQuery {
  const start = listStart(values);
  return {
    page: start.page,
    status: start.status,
    filters: {
      resource: start.resource,
      ...(start.from === undefined ? {} : { from: start.from }),
      ...(start.to === undefined ? {} : { to: start.to }),
    },
  };
}

interface ListQuery {
  readonly page: number;
  readonly status: StatusFilter;
  readonly filters: Filters;
}

/**
 * The page to read instead when `page` came back empty although `total` rows remain: the last
 * page that still has rows (at least 1). Undefined when the answer is to be shown as it is.
 */
function pageBack(page: number, count: number, total: number): number | undefined {
  if (count > 0 || total <= 0 || page <= 1) return undefined;
  const last = Math.max(1, Math.ceil(total / PAGE_SIZE));
  return last < page ? last : undefined;
}

/** Query of one list read: page, size, then only the conditions set. */
function listParams(query: ListQuery): Record<string, string | number> {
  const { filters } = query;
  return {
    page: query.page,
    page_size: PAGE_SIZE,
    ...(query.status === 'all' ? {} : { status: query.status }),
    ...(filters.resource === 'all' ? {} : { resource: filters.resource }),
    ...(filters.from === undefined ? {} : { from: dayStart(filters.from) }),
    ...(filters.to === undefined ? {} : { to: dayAfter(filters.to) }),
  };
}

type ListStatus = 'loading' | 'ready' | 'failed' | 'forbidden';

interface ListData {
  readonly items: readonly ExportRow[];
  readonly total: number;
}

/** Time source of the page (AGENTS.md §4 rule 5): the console's injected clock, in epoch ms. */
export interface ExportsClock {
  now(): number;
}

const SYSTEM_CLOCK: ExportsClock = { now: () => Date.now() };

/** setTimeout keeps a 32-bit delay; a later expiry is checked again after this long. */
const MAX_TIMER_MS = 2_147_483_647;

/** Unmasked retry (BR-ID-34 sudo): a reason, one POST; on a 10003 the step-up, then it again. */
type RetryFlow =
  | { readonly phase: 'idle' }
  | { readonly phase: 'reason'; readonly id: string; readonly reason: string }
  | {
      readonly phase: 'verify';
      readonly id: string;
      readonly reason: string;
      readonly again: boolean;
    };

const IDLE: RetryFlow = { phase: 'idle' };

/** Why a download or a retry did not go through; `warning` when a retry has no definite answer. */
interface Notice {
  readonly type: 'error' | 'warning';
  readonly text: string;
}

export interface ExportsPageProps {
  readonly access: AccessControl;
  /** Injected clock (App options); expiry is judged against it at render and before a download. */
  readonly clock?: ExportsClock | undefined;
}

export function ExportsPage({ access, clock = SYSTEM_CLOCK }: ExportsPageProps): ReactElement {
  if (!access.can('export')) {
    return (
      <Flex vertical gap={16}>
        <PageHeader title={t.title} />
        <Card>
          <Forbidden name={t.title} title={t.forbiddenTitle} />
        </Card>
      </Flex>
    );
  }
  return <ExportsContent clock={clock} />;
}

function ExportsContent({ clock }: { readonly clock: ExportsClock }): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const { token } = theme.useToken();
  const sourceId = useId();
  const address = useListAddress(ADDRESS);
  const [start] = useState(() => startQuery(address.initial));
  const [query, setQuery] = useState<ListQuery>(start);
  const [draft, setDraft] = useState<Filters>(start.filters);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ListStatus>('loading');
  const [data, setData] = useState<ListData>();
  const [notice, setNotice] = useState<Notice>();
  const noticeRef = useRef<HTMLDivElement>(null);
  const [toast, toastHolder] = message.useMessage();
  const [busy, setBusyState] = useState<ReadonlySet<string>>(new Set());
  const [flow, setFlowState] = useState<RetryFlow>(IDLE);
  const busyRef = useRef(new Set<string>());
  const flowRef = useRef<RetryFlow>(IDLE);
  const alive = useRef(true);
  // The query a silent reread moved to (its page past the end went back to the last page): the
  // main read of exactly this query stays silent too. Any query the operator sets is a new object.
  const silentQuery = useRef<ListQuery | undefined>(undefined);
  // Bumped when the earliest expires_at comes: the rows are judged again against the clock.
  const [expiryTick, setExpiryTick] = useState(0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The row acted on may be far down the page: the answer is brought into view.
  useEffect(() => {
    // jsdom has no scrollIntoView.
    if (notice !== undefined) noticeRef.current?.scrollIntoView?.({ block: 'center' });
  }, [notice]);

  const setError = (text: string) => setNotice({ type: 'error', text });

  const setFlow = (next: RetryFlow) => {
    flowRef.current = next;
    setFlowState(next);
  };

  const flowOwnedBy = (id: string): boolean => {
    const current = flowRef.current;
    return current.phase !== 'idle' && current.id === id;
  };

  /** Closes the dialog of `id` only: one task's answer never touches another task's dialog. */
  const endFlowOf = (id: string) => {
    if (flowOwnedBy(id)) setFlow(IDLE);
  };

  const claim = (id: string): boolean => {
    if (busyRef.current.has(id)) return false;
    busyRef.current.add(id);
    setBusyState(new Set(busyRef.current));
    return true;
  };

  const release = (id: string) => {
    busyRef.current.delete(id);
    if (alive.current) setBusyState(new Set(busyRef.current));
  };

  const customOf = () => {
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    return custom;
  };

  useEffect(() => {
    let current = true;
    const silent = silentQuery.current === query;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<Schema<'AdminExportPage'>>({
      url: EXPORTS_URL,
      method: 'get',
      query: listParams(query),
      // Sent by a silent reread, not by the operator: its success does not extend the idle period.
      ...(silent ? { meta: BACKGROUND_REQUEST } : {}),
    }).then(
      (response) => {
        if (!current) return;
        // The page asked for is past the end now (its rows finished or left the filter): go
        // back to the last page that still has rows, same filters, without any message.
        const back = pageBack(query.page, response.data.items.length, response.data.total);
        if (back !== undefined) {
          const next = { ...query, page: back };
          if (silent) silentQuery.current = next;
          setQuery(next);
          return;
        }
        setData({ items: response.data.items, total: response.data.total });
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        // The read of a page a silent reread went back to fails like any reread: the rows shown
        // stay, nothing is told, and the polling (still running for this query) reads again.
        if (silent) return;
        // A failed read never keeps the rows of an earlier answer on screen.
        setData(undefined);
        setStatus(cause instanceof AdminApiError && cause.code === 10403 ? 'forbidden' : 'failed');
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, query, attempt]);

  // Silent rereads while a row of the page shown is pending or running: the same page with the
  // same filters, one at a time, POLL_MS after the last answer. A failed reread keeps the rows and
  // shows nothing; the next one goes ahead. They are background requests: the idle period runs on
  // (F1-08cs), so a console left alone here still ends on time. Any new read (tab, filters, page,
  // reload) or leaving the page drops the timer and ignores an answer still on its way.
  useEffect(() => {
    if (status !== 'ready' || data === undefined || !data.items.some(inFlight)) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      timer = setTimeout(() => {
        const custom = getProvider().custom;
        if (custom === undefined) return;
        custom<Schema<'AdminExportPage'>>({
          url: EXPORTS_URL,
          method: 'get',
          query: listParams(query),
          meta: BACKGROUND_REQUEST,
        }).then(
          (response) => {
            if (!current) return;
            // Same as the first read: an emptied page past the end reads the last page instead
            // (the rows on screen stay until that answer comes; polling then follows that page).
            const back = pageBack(query.page, response.data.items.length, response.data.total);
            if (back !== undefined) {
              const next = { ...query, page: back };
              silentQuery.current = next;
              setQuery(next);
              return;
            }
            setData({ items: response.data.items, total: response.data.total });
          },
          () => {
            if (current) schedule();
          },
        );
      }, POLL_MS);
    };
    schedule();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [getProvider, query, status, data]);

  // The address follows the tab, the applied conditions and the page once they change.
  useEffect(() => {
    if (query === start) return;
    address.write({
      status: query.status === 'all' ? undefined : query.status,
      resource: query.filters.resource === 'all' ? undefined : query.filters.resource,
      from: query.filters.from,
      to: query.filters.to,
      page: query.page > 1 ? String(query.page) : undefined,
    });
  }, [address, start, query]);
  useRestoreScroll(status === 'ready');

  // Judged at every render against the injected clock (never frozen at the time of the read).
  const now = clock.now();

  // A done row turns 已过期 (and loses 【下载】) once its expires_at comes, without a new read.
  // The next expiry is picked against the time this render judged the rows at, not the time the
  // effect runs: the clock may pass an expires_at between the commit and the effect, and that row
  // (still shown as 已完成) must then be judged again at once instead of never.
  useEffect(() => {
    if (data === undefined) return;
    const next = nextExpiry(data.items, now);
    if (next === undefined) return;
    const timer = setTimeout(
      () => setExpiryTick((value) => value + 1),
      Math.min(Math.max(next - clock.now(), 0), MAX_TIMER_MS),
    );
    return () => clearTimeout(timer);
  }, [data, clock, now, expiryTick]);

  const reload = () => {
    silentQuery.current = undefined;
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  const changeStatus = (next: StatusFilter) => {
    if (next === query.status) return;
    setStatus('loading');
    setQuery({ ...query, page: 1, status: next });
  };

  const draftInvalid = draft.from !== undefined && draft.to !== undefined && draft.from > draft.to;

  /** 【查询】: 来源页面 and 发起时间 apply, from page 1 (every press reads once). */
  const submit = () => {
    if (draftInvalid) return;
    setStatus('loading');
    setQuery({ ...query, page: 1, filters: draft });
  };

  /** 【重置】: both conditions cleared and read once from page 1; the status tab stays. */
  const reset = () => {
    const filters: Filters = { resource: 'all' };
    setDraft(filters);
    setStatus('loading');
    setQuery({ ...query, page: 1, filters });
  };

  /** 【重置条件】 of an empty list: the status tab goes back to 全部 too. */
  const resetAll = () => {
    const filters: Filters = { resource: 'all' };
    setDraft(filters);
    setStatus('loading');
    setQuery({ page: 1, status: 'all', filters });
  };

  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === query.page) return;
    setStatus('loading');
    setQuery({ ...query, page: pagination.current });
  };

  /** 30417: tell the task's current status and read the list again (never resend). */
  const handleRejected = (cause: unknown): boolean => {
    if (!(cause instanceof AdminApiError) || cause.code !== 30417) return false;
    const current = rejectedStatus(cause.data);
    setError(t.statusChanged(current === undefined ? t.dash : statusLabel(current)));
    reload();
    return true;
  };

  const download = async (row: ExportRow) => {
    // Judged again at the click: a task that expired since the last render is never requested.
    if (shownStatus(row, clock.now()) !== 'done') {
      setError(t.downloadExpired);
      reload();
      return;
    }
    if (!claim(row.id)) return;
    setNotice(undefined);
    try {
      const response = await customOf()<Schema<'AdminExportDownload'>>({
        url: `${EXPORTS_URL}/${encodeURIComponent(row.id)}/download`,
        method: 'get',
      });
      if (!alive.current) return;
      // A new short-lived link per click; opened, never stored.
      window.open(response.data.url, '_blank', 'noopener,noreferrer');
    } catch (cause) {
      if (!alive.current || handleRejected(cause)) return;
      let text: string = t.downloadFailed;
      if (cause instanceof AdminApiError && cause.code === 10403) text = t.downloadForbidden;
      else if (cause instanceof AdminApiError && cause.code === 20001) text = t.downloadMissing;
      setError(text);
    } finally {
      release(row.id);
    }
  };

  /** Reasons typed for retries that must be verified but could not ask (another dialog was open). */
  const keptReasons = useRef<Readonly<Record<string, string>>>({});

  const sendRetry = async (id: string, reason?: string, stepUpToken?: string) => {
    const payload: Schema<'AdminExportRetryRequest'> = reason === undefined ? {} : { reason };
    try {
      const response = await customOf()<ExportRow>({
        url: `${EXPORTS_URL}/${encodeURIComponent(id)}/retry`,
        method: 'post',
        payload,
        ...(stepUpToken === undefined ? {} : { meta: { stepUpToken } }),
      });
      if (!alive.current) return;
      const task = response.data;
      setData((previous) =>
        previous === undefined
          ? previous
          : {
              ...previous,
              items: previous.items.map((item) => (item.id === task.id ? task : item)),
            },
      );
      void toast.success(t.retried);
      endFlowOf(id);
    } catch (cause) {
      if (!alive.current) return;
      let text: string = t.retryFailed;
      // Only an unmasked retry is ever verified; a masked one takes a 10003 as a plain failure.
      if (reason !== undefined && cause instanceof AdminApiError && cause.code === 10003) {
        if (flowRef.current.phase === 'idle') {
          // Verify (never resend a refused token), then send the same request again.
          setFlow({ phase: 'verify', id, reason, again: stepUpToken !== undefined });
          return;
        }
        // Another task's dialog is open meanwhile: it is left alone; this retry starts over, with
        // the reason still filled in.
        keptReasons.current = { ...keptReasons.current, [id]: reason };
        text = t.retryVerifyAgain;
      } else {
        endFlowOf(id);
        if (handleRejected(cause)) return;
        if (cause instanceof AdminApiError && cause.code === 10403) text = t.retryForbidden;
        else if (cause instanceof AdminApiError && cause.code === 20001) text = t.retryMissing;
        else if (outcomeUnknown(cause)) {
          setNotice({ type: 'warning', text: t.retryUnknown });
          return;
        }
      }
      setError(text);
    } finally {
      // The row stays busy only while its own dialog is open (verify).
      if (!flowOwnedBy(id)) release(id);
    }
  };

  const retry = (row: ExportRow) => {
    if (!claim(row.id)) return;
    setNotice(undefined);
    if (row.masked) {
      void sendRetry(row.id);
      return;
    }
    const reason = keptReasons.current[row.id] ?? '';
    keptReasons.current = { ...keptReasons.current, [row.id]: '' };
    setFlow({ phase: 'reason', id: row.id, reason });
  };

  const cancelFlow = () => {
    const current = flowRef.current;
    if (current.phase === 'idle') return;
    setFlow(IDLE);
    release(current.id);
  };

  const verifyCode = async (code: string, tier: StepUpTier): Promise<StepUpResult> => {
    const request: Schema<'AdminStepUpRequest'> = { tier, code };
    try {
      const response = await customOf()<Schema<'AdminStepUpResponse'>['data']>({
        url: STEP_UP_URL,
        method: 'post',
        payload: request,
      });
      return { ok: true, stepUpToken: response.data.step_up_token };
    } catch (cause) {
      if (cause instanceof AdminApiError)
        return cause.retryAfterSeconds === undefined
          ? { ok: false, code: cause.code }
          : { ok: false, code: cause.code, retryAfterSeconds: cause.retryAfterSeconds };
      return { ok: false, code: 0 };
    }
  };

  /** Back to the reason, still filled in; nothing is sent again. */
  const cancelVerify = () => {
    const current = flowRef.current;
    if (current.phase === 'verify')
      setFlow({ phase: 'reason', id: current.id, reason: current.reason });
  };

  const onVerified = (stepUpToken: string) => {
    const current = flowRef.current;
    if (current.phase !== 'verify') return;
    // Leaves the dialog; the row stays busy until the answer.
    setFlow(IDLE);
    void sendRetry(current.id, current.reason, stepUpToken);
  };

  const small = { fontSize: token.fontSizeSM } as const;

  const columns: TableColumnsType<ExportRow> = [
    {
      key: 'createdAt',
      title: t.columns.createdAt,
      ...timeColumn(),
      width: 116,
      render: (_, row) => beijingTime(row.created_at),
    },
    {
      key: 'resource',
      title: t.columns.resource,
      width: 124,
      render: (_, row) => resourceLabel(row.resource),
    },
    {
      key: 'filters',
      title: t.columns.filters,
      width: 260,
      render: (_, row) => (
        <Flex vertical gap={4} align="flex-start">
          <Typography.Paragraph
            ellipsis={{ rows: 2, tooltip: row.filters_summary }}
            style={{ marginBottom: 0, maxWidth: '100%' }}
          >
            {row.filters_summary}
          </Typography.Paragraph>
          {row.masked ? null : (
            <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
              {t.unmasked}
            </Tag>
          )}
        </Flex>
      ),
    },
    {
      key: 'status',
      title: t.columns.status,
      width: 140,
      render: (_, row) => {
        const shown = shownStatus(row, now);
        return (
          <Flex vertical gap={4} align="flex-start">
            <StatusTag value={shown} mapping={statusMapping(shown)} />
            {shown === 'running' && row.progress !== null ? (
              <Typography.Text type="secondary" style={small}>
                {t.progress(row.progress)}
              </Typography.Text>
            ) : null}
            {shown === 'done' && row.row_count !== null ? (
              <Typography.Text type="secondary" style={small}>
                {t.rows(row.row_count)}
              </Typography.Text>
            ) : null}
            {shown === 'failed' && row.failure_reason !== null ? (
              <Typography.Text type="danger" style={small}>
                {row.failure_reason}
              </Typography.Text>
            ) : null}
          </Flex>
        );
      },
    },
    {
      key: 'createdBy',
      title: t.columns.createdBy,
      width: 96,
      ellipsis: true,
      render: (_, row) => row.created_by_name ?? t.dash,
    },
    {
      key: 'expiresAt',
      title: t.columns.expiresAt,
      ...timeColumn(),
      render: (_, row) =>
        expiresSoon(row, now) ? (
          <Typography.Text type="warning">{beijingTime(row.expires_at)}</Typography.Text>
        ) : (
          beijingTime(row.expires_at)
        ),
    },
    {
      // The cell holds the id and nothing else.
      key: 'id',
      title: t.columns.id,
      width: 106,
      render: (_, row) => (
        <Typography.Text
          type="secondary"
          ellipsis={{ tooltip: row.id }}
          style={{ ...small, fontFamily: token.fontFamilyCode }}
        >
          {row.id}
        </Typography.Text>
      ),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      width: COL.action1,
      render: (_, row) => {
        const shown = shownStatus(row, now);
        if (shown === 'done')
          return (
            <Button {...ROW_ACTION} disabled={busy.has(row.id)} onClick={() => void download(row)}>
              {t.download}
            </Button>
          );
        if (shown === 'failed')
          return (
            <Button {...ROW_ACTION} disabled={busy.has(row.id)} onClick={() => retry(row)}>
              {t.retry}
            </Button>
          );
        return t.dash;
      },
    },
  ];

  const { filters: applied } = query;
  const filtered =
    query.status !== 'all' ||
    applied.resource !== 'all' ||
    applied.from !== undefined ||
    applied.to !== undefined;
  const dirty =
    draft.resource !== applied.resource || draft.from !== applied.from || draft.to !== applied.to;

  let body: ReactElement;
  if (status === 'forbidden') body = <Forbidden name={t.title} title={t.forbiddenTitle} />;
  else if (status === 'failed') body = <ListFailed name={t.name} onRetry={reload} />;
  else if (data === undefined)
    body = (
      <div style={{ padding: 'var(--space-4)' }}>
        <FirstLoad rows={8} />
      </div>
    );
  else
    body = (
      <Table<ExportRow>
        {...tablePreset({
          total: data.total,
          pagination: { current: query.page, pageSize: PAGE_SIZE },
        })}
        rowKey="id"
        columns={edgePadded(columns)}
        dataSource={data.items as ExportRow[]}
        loading={delayedLoading(status === 'loading', loadingClock)}
        locale={{
          emptyText: (
            <ListEmpty
              name={t.name}
              filtered={filtered}
              onReset={resetAll}
              {...(filtered ? {} : { description: t.empty })}
            />
          ),
        }}
        onChange={changePage}
      />
    );

  return (
    <Flex vertical gap={16}>
      {toastHolder}
      <PageHeader title={t.title} />
      {notice === undefined ? null : (
        <div ref={noticeRef}>
          <Alert
            type={notice.type}
            showIcon
            closable
            message={notice.text}
            onClose={() => setNotice(undefined)}
          />
        </div>
      )}
      <FilterCard onSubmit={submit} onReset={reset} submitDisabled={draftInvalid} dirty={dirty}>
        <FilterField label={t.filters.source} htmlFor={sourceId}>
          <Select<ResourceFilter>
            id={sourceId}
            value={draft.resource}
            onChange={(resource) => setDraft({ ...draft, resource })}
            options={[
              { value: 'all', label: t.filters.sourceAll },
              ...RESOURCES.map((item) => ({ value: item, label: resourceLabel(item) })),
            ]}
          />
        </FilterField>
        <DateRangeField
          label={t.filters.time}
          startLabel={t.filters.timeFrom}
          endLabel={t.filters.timeTo}
          value={{ start: draft.from ?? '', end: draft.to ?? '' }}
          onChange={({ start: from, end: to }) =>
            setDraft({ ...draft, from: from || undefined, to: to || undefined })
          }
        />
      </FilterCard>
      <Card styles={TABLE_CARD_STYLES}>
        <StatusTabs
          activeKey={query.status}
          onChange={(key) => changeStatus(key as StatusFilter)}
          items={[
            { key: 'all', label: t.statusAll },
            ...STATUSES.map((item) => ({ key: item, label: statusLabel(item) })),
          ]}
        />
        {body}
      </Card>
      {flow.phase === 'reason' ? (
        <ReasonModal
          initialReason={flow.reason}
          onCancel={cancelFlow}
          onConfirm={(reason) => {
            const current = flowRef.current;
            if (current.phase !== 'reason') return;
            // Leaves the dialog; the row stays busy until the answer.
            setFlow(IDLE);
            void sendRetry(current.id, reason);
          }}
        />
      ) : null}
      <AccountStepUpModal
        open={flow.phase === 'verify'}
        operation={t.reason.operation}
        details={
          flow.phase === 'verify'
            ? [t.reason.stepUpDetail(flow.id), ...(flow.again ? [t.reason.stepUpAgain] : [])]
            : []
        }
        onSubmit={verifyCode}
        onClose={cancelVerify}
        onVerified={onVerified}
      />
    </Flex>
  );
}

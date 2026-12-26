// 提现审核（资源 withdrawals，菜单 资金 / 提现审核；规格 admin-withdrawals.md）。页签：审核列表（withdraw.review
// 或 fund.view）、打款队列与结果待确认（fund.view 或 payout.execute）、自动到账设置（config.business）；
// 后三个进入时才读各自的接口。
// 审核列表：GET /admin/v1/withdrawals（CT-24y listAdminWithdrawals），改了筛选未点【查询】不发请求；【查询】
// 【重置】、换页签或换页清空已选。待审核行（withdraw.review）可勾选给【批量通过】，待执行行可勾选给
// 【批量手动打款】（payout.manual_entry）与【批量自动打款】（payout.execute）；【一键组批】只在前端选中本页
// 可执行的待执行单。【批量自动打款】的逐单结果写进「原因 / 执行结果」列（只取这次回答）。
// 各状态页签的计数是一次 page_size=1 读取返回的 total；读取失败时该页签不显示计数。
// 页签、筛选、页码记在地址里（X-1，layout/list-memory.tsx），新进入只认 status 与 user_id。
// TODO(规划/11 §7): 【导出】 — blocked on be ③ 契约未出
import { useDataProvider } from '@refinedev/core';
import {
  Button,
  Card,
  Flex,
  Input,
  Select,
  Table,
  Tabs,
  Typography,
  theme,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Key,
  type ReactElement,
} from 'react';
import { useNavigate } from 'react-router';
import { DateRangeField } from '../../components/date-range/index.ts';
import { FilterCard, FilterField, errorIdOf } from '../../components/filter-card/index.ts';
import { HelpTip } from '../../components/help-tip/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { StatusTabs } from '../../components/status-tabs/index.ts';
import {
  COL,
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  tablePreset,
} from '../../components/table-preset/index.ts';
import {
  CONSOLE_CLOCK,
  UnknownMarkerBanner,
  useMarkerAccount,
} from '../../components/unknown-marker/index.ts';
import {
  FROM_LIST,
  useListAddress,
  useRestoreScroll,
  type ListAddress,
} from '../../layout/list-memory.tsx';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { withdrawalsTexts as t } from '../../texts/withdrawals.ts';
import { AutoPayoutSettings } from './AutoPayoutSettings.tsx';
import { canReadMaster, canSeeAutoPayout } from './auto-payout.ts';
import { BatchApprove } from './BatchApprove.tsx';
import { BatchPayout, groupable } from './BatchPayout.tsx';
import { MARKER_PAGE, ManualPaid, type ManualPaidClock } from './ManualPaid.tsx';
import { PayoutQueuePanel, UnknownPayoutsPanel } from './PayoutTabs.tsx';
import { MarkTags, RiskTags, StatusWithMode } from './parts.tsx';
import {
  CASH_ENTRY_PERMISSION,
  CHANNELS,
  EMPTY_DRAFT,
  EXECUTE_PERMISSION,
  LIST_ENTRY_KEYS,
  LIST_KEYS,
  LIST_URL,
  MANUAL_ENTRY_PERMISSION,
  PAGE_SIZE,
  REVIEW_MODES,
  REVIEW_PERMISSION,
  RISK_FLAGS,
  STATUSES,
  STATUS_TABS,
  SWITCH_PERMISSIONS,
  beijingTime,
  canApprove,
  canExecute,
  canRead,
  canRecordPaid,
  canSeePayouts,
  channelLabel,
  checkDraft,
  codeOf,
  conditionLabel,
  detailRoute,
  listQuery,
  money,
  netTotal,
  placeFromValues,
  placeValues,
  rejectReasonLabel,
  reviewModeLabel,
  riskLabel,
  sameDraft,
  statusLabel,
  type Draft,
  type DraftErrors,
  type Filters,
  type PayoutChannel,
  type ReviewMode,
  type RiskFlagCode,
  type StatusTab,
  type WithdrawalPage,
  type WithdrawalRow,
  type WithdrawalStatus,
} from './model.ts';

type ListStatus = 'loading' | 'ready' | 'failed' | 'forbidden';

interface ListData {
  readonly items: readonly WithdrawalRow[];
  readonly total: number;
}

export interface WithdrawalsPageProps {
  readonly access: AccessControl;
  /** Injected clock (AGENTS.md §4 rule 5), epoch ms; the paid-time check of 【批量手动打款】. */
  readonly clock?: ManualPaidClock | undefined;
}

/** No clock injected: the console's default clock (the same source as 调账与核销, F1-08at). */
const SYSTEM_CLOCK: ManualPaidClock = CONSOLE_CLOCK;

type PageTab = 'review' | 'queue' | 'unknown' | 'auto';
const PAGE_TABS: readonly PageTab[] = ['review', 'queue', 'unknown', 'auto'];
/** The page tab's address parameter (审核列表 is the default and is not written). */
const PAGE_TAB_KEY = 'tab';

type PlaceValues = Readonly<Record<string, string | undefined>>;

/**
 * Writes the page's place (page tab and the review list's own values) into the address, but only
 * once it differs from where the page started: an address the page opened at (a workbench card's,
 * even with a value the page ignores) stays exactly as it was until the operator changes something.
 */
function usePlaceWriter(address: ListAddress): (values: PlaceValues) => void {
  const baseline = useRef<string | undefined>(undefined);
  const written = useRef(false);
  return useCallback(
    (values: PlaceValues) => {
      const text = JSON.stringify([...LIST_KEYS, PAGE_TAB_KEY].map((key) => values[key] ?? ''));
      if (baseline.current === undefined) {
        baseline.current = text;
        return;
      }
      if (!written.current && text === baseline.current) return;
      written.current = true;
      address.write(values);
    },
    [address],
  );
}

export function WithdrawalsPage({
  access,
  clock = SYSTEM_CLOCK,
}: WithdrawalsPageProps): ReactElement {
  const reader = canRead(access);
  const payouts = canSeePayouts(access);
  const settings = canSeeAutoPayout(access);
  const address = useListAddress({
    keys: [...LIST_KEYS, PAGE_TAB_KEY],
    entryKeys: LIST_ENTRY_KEYS,
  });
  const shown = (key: PageTab): boolean =>
    key === 'review' || (key === 'auto' ? settings : payouts);
  const [tab, setTab] = useState<PageTab>(
    () =>
      PAGE_TABS.find(
        (key) => key === address.initial[PAGE_TAB_KEY] && key !== 'review' && shown(key),
      ) ?? 'review',
  );
  // Only the tab shown first puts the scroll back (a tab entered later starts at the top).
  const [firstTab] = useState(tab);
  const writePlace = usePlaceWriter(address);
  const tabRef = useRef(tab);
  const listRef = useRef<PlaceValues>(
    Object.fromEntries(LIST_KEYS.map((key) => [key, address.initial[key]])),
  );
  const commit = useCallback(() => {
    writePlace({
      ...listRef.current,
      [PAGE_TAB_KEY]: tabRef.current === 'review' ? undefined : tabRef.current,
    });
  }, [writePlace]);
  const listPlaced = useCallback(
    (values: PlaceValues) => {
      listRef.current = values;
      commit();
    },
    [commit],
  );
  useEffect(() => {
    tabRef.current = tab;
    commit();
  }, [commit, tab]);
  // F1-08at: the account whose result-unknown marker of this page is shown on top.
  const account = useMarkerAccount();
  if (!reader && !payouts)
    return (
      <Flex vertical gap={16}>
        <PageHeader title={t.title} />
        <Card>
          <Forbidden name={t.object} />
        </Card>
      </Flex>
    );
  const review = reader ? (
    <WithdrawalsList
      reviewer={access.can(REVIEW_PERMISSION)}
      recorder={access.can(MANUAL_ENTRY_PERMISSION)}
      executor={access.can(EXECUTE_PERMISSION)}
      clock={clock}
      initial={address.initial}
      restoreScroll={firstTab === 'review'}
      onPlace={listPlaced}
    />
  ) : (
    <Card>
      <Forbidden name={t.object} />
    </Card>
  );
  const payoutTabs = [
    {
      key: 'queue',
      label: t.pageTabs.queue,
      children: (
        <PayoutQueuePanel
          restoreScroll={firstTab === 'queue'}
          canList={reader}
          canExecute={access.can(EXECUTE_PERMISSION)}
          canEnter={access.can(CASH_ENTRY_PERMISSION)}
          canSwitch={SWITCH_PERMISSIONS.some((point) => access.can(point))}
        />
      ),
    },
    {
      key: 'unknown',
      label: t.pageTabs.unknown,
      children: (
        <UnknownPayoutsPanel
          restoreScroll={firstTab === 'unknown'}
          canList={access.can(EXECUTE_PERMISSION)}
          clock={clock}
        />
      ),
    },
  ];
  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.title} note={t.exportNote} />
      <UnknownMarkerBanner scope={{ page: MARKER_PAGE, account }} />
      {payouts || settings ? (
        <Tabs
          activeKey={tab}
          onChange={(key) => {
            const next = PAGE_TABS.find((item) => item === key);
            if (next !== undefined) setTab(next);
          }}
          items={[
            { key: 'review', label: t.pageTabs.review, children: review },
            ...(payouts ? payoutTabs : []),
            ...(settings
              ? [
                  {
                    key: 'auto',
                    label: t.pageTabs.auto,
                    // Mounted only once the tab is entered: nothing is read before that.
                    children: (
                      <AutoPayoutSettings canReadMaster={canReadMaster(access)} clock={clock} />
                    ),
                  },
                ]
              : []),
          ]}
        />
      ) : (
        review
      )}
    </Flex>
  );
}
interface WithdrawalsListProps {
  /** withdraw.review: PENDING_REVIEW rows can be ticked for 【批量通过】. */
  readonly reviewer: boolean;
  /** payout.manual_entry: APPROVED rows can be ticked for 【批量手动打款】. */
  readonly recorder: boolean;
  /** payout.execute: APPROVED rows can be ticked for 【批量自动打款】, and 【一键组批】 is shown. */
  readonly executor: boolean;
  readonly clock: ManualPaidClock;
  /** The address values the page opened with (list memory, X-1). */
  readonly initial: Readonly<Record<string, string>>;
  /** Puts the scroll back once the rows are shown (this tab was the one shown first). */
  readonly restoreScroll: boolean;
  /** The list's place changed: its address values (defaults left out). */
  readonly onPlace: (values: Readonly<Record<string, string | undefined>>) => void;
}

/** Column widths; 「原因 / 执行结果」 takes the rest. */
const WIDTHS = {
  number: 152,
  /** A masked phone and 微信零钱 on one line. */
  user: 144,
  amount: COL.money,
  net: COL.money,
  status: COL.status,
  risk: 110,
} as const;

/** Two lines at most, the whole text on hover. */
const TWO_LINES: CSSProperties = {
  display: '-webkit-box',
  overflow: 'hidden',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
};

/** The status tab counts: the `total` of one page_size=1 read per tab (absent: not read / failed). */
type Counts = Partial<Record<StatusTab, number>>;

function WithdrawalsList({
  reviewer,
  recorder,
  executor,
  clock,
  initial: opened,
  restoreScroll,
  onPlace,
}: WithdrawalsListProps): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const navigate = useNavigate();
  const { token } = theme.useToken();
  const ids = {
    status: useId(),
    reviewMode: useId(),
    channel: useId(),
    riskFlag: useId(),
    outBizNo: useId(),
    userId: useId(),
  };
  // A new entry's status (a workbench card) and user_id (【去处理提现单】) are only the starting
  // filter, applied from the first read on; an entry the page wrote itself (back, reload) also
  // brings back its tab, the other applied filters and the page. From then on the page's own
  // draft and applied filters are all there is.
  const [place] = useState(() => placeFromValues(opened));
  const initial = place.draft;
  const [tab, setTab] = useState<StatusTab>(place.tab);
  const [draft, setDraft] = useState<Draft>(initial);
  const [applied, setApplied] = useState<Draft>(initial);
  const [draftErrors, setDraftErrors] = useState<DraftErrors>({});
  const [filters, setFilters] = useState<Filters>(() => {
    const checked = checkDraft(initial);
    return 'filters' in checked ? checked.filters : {};
  });
  const [page, setPage] = useState(place.page);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ListStatus>('loading');
  const [data, setData] = useState<ListData>();
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [approveBusy, setApproveBusy] = useState(false);
  const [manualBusy, setManualBusy] = useState(false);
  const [payoutBusy, setPayoutBusy] = useState(false);
  const batchBusy = approveBusy || manualBusy || payoutBusy;
  const selectable = reviewer || recorder || executor;
  const canTick = useCallback(
    (row: WithdrawalRow) =>
      (reviewer && canApprove(row.status)) || ((recorder || executor) && canRecordPaid(row.status)),
    [reviewer, recorder, executor],
  );
  const [counts, setCounts] = useState<Counts>({});
  const [countAttempt, setCountAttempt] = useState(0);
  /** The per-withdrawal results of the last 【批量自动打款】 answer (the 「执行结果」 column). */
  const [payoutResults, setPayoutResults] = useState<ReadonlyMap<string, string>>(new Map());

  // The list's place goes into the address (the applied filters, not a draft not yet queried).
  useEffect(() => {
    onPlace(placeValues({ tab, draft: applied, page }));
  }, [onPlace, tab, applied, page]);
  useRestoreScroll(restoreScroll && status === 'ready');

  // The list: page `page` of the status tab under the applied `filters`; `attempt` reads again.
  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<WithdrawalPage>({
      url: LIST_URL,
      method: 'get',
      query: listQuery(tab, filters, page),
    }).then(
      (response) => {
        if (!current) return;
        setData({ items: response.data.items, total: response.data.total });
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        // A failed read never keeps the rows of an earlier answer on screen.
        setData(undefined);
        setStatus(codeOf(cause) === 10403 ? 'forbidden' : 'failed');
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, tab, filters, page, attempt]);

  // The tab counts: one page_size=1 read per status tab with only its quick filter (D10-2017); the
  // page shows the answered `total`, never a sum of its own. A failed read shows no count.
  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    for (const key of STATUS_TABS)
      custom<WithdrawalPage>({
        url: LIST_URL,
        method: 'get',
        query: { ...listQuery(key, {}, 1), page_size: 1 },
      }).then(
        (response) => {
          if (!current) return;
          const total: unknown = (response.data as { total?: unknown } | undefined)?.total;
          setCounts((previous) => {
            const next = { ...previous };
            if (typeof total === 'number' && Number.isSafeInteger(total) && total >= 0)
              next[key] = total;
            else delete next[key];
            return next;
          });
        },
        () => {
          if (!current) return;
          setCounts((previous) => {
            const next = { ...previous };
            delete next[key];
            return next;
          });
        },
      );
    return () => {
      current = false;
    };
  }, [getProvider, countAttempt]);

  const reload = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  // The selected rows of the current answer that may be ticked, in list order.
  const selectedRows = useMemo(
    () =>
      data !== undefined
        ? data.items.filter((row) => canTick(row) && selected.includes(row.withdrawal_id))
        : [],
    [canTick, data, selected],
  );
  // 【批量通过】 takes the PENDING_REVIEW ones, 【批量手动打款】 the APPROVED ones.
  const approveRows = useMemo(
    () => (reviewer ? selectedRows.filter((row) => canApprove(row.status)) : []),
    [reviewer, selectedRows],
  );
  const manualRows = useMemo(
    () => (recorder ? selectedRows.filter((row) => canRecordPaid(row.status)) : []),
    [recorder, selectedRows],
  );
  // 【批量自动打款】 takes the APPROVED ones; ticked PENDING_REVIEW ones are listed as 「未审核」.
  const payoutRows = useMemo(
    () =>
      executor
        ? selectedRows.filter((row) => canRecordPaid(row.status) || canApprove(row.status))
        : [],
    [executor, selectedRows],
  );

  /** The one primary button of the selection bar; none when both payout actions apply. */
  const executable = payoutRows.some(canExecute);
  let primary: 'approve' | 'manual' | 'payout' | undefined;
  if (approveRows.length > 0) primary = 'approve';
  else if (manualRows.length > 0 && !executable) primary = 'manual';
  else if (manualRows.length === 0 && executable) primary = 'payout';

  const batchFinished = useCallback(() => {
    setSelected([]);
    setStatus('loading');
    setAttempt((value) => value + 1);
  }, []);
  // 【批量自动打款】 executed (or left to the list): the tab counts are read again as well.
  const payoutFinished = useCallback(() => {
    batchFinished();
    setCountAttempt((value) => value + 1);
  }, [batchFinished]);

  const runQuery = () => {
    const checked = checkDraft(draft);
    if ('errors' in checked) {
      setDraftErrors(checked.errors);
      return;
    }
    setDraftErrors({});
    setApplied(draft);
    setFilters(checked.filters);
    setPage(1);
    setSelected([]);
    setPayoutResults(new Map());
    reload();
  };

  const reset = () => {
    setDraft(EMPTY_DRAFT);
    setApplied(EMPTY_DRAFT);
    setDraftErrors({});
    setFilters({});
    setPage(1);
    setSelected([]);
    setPayoutResults(new Map());
    reload();
  };

  const changeTab = (key: string) => {
    const next = STATUS_TABS.find((item) => item === key);
    if (next === undefined || next === tab) return;
    setTab(next);
    setPage(1);
    setSelected([]);
    setPayoutResults(new Map());
    reload();
  };

  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === page) return;
    setStatus('loading');
    setSelected([]);
    setPage(pagination.current);
  };

  const secondary = { fontSize: token.fontSizeSM, color: token.colorTextSecondary } as const;
  const amount = { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } as const;
  const filtered = Object.keys(filters).length > 0;

  const columns: TableColumnsType<WithdrawalRow> = [
    {
      key: 'number',
      title: t.columns.number,
      width: WIDTHS.number,
      render: (_, row) => (
        <Flex vertical gap={2}>
          <span style={{ fontFamily: token.fontFamilyCode, overflowWrap: 'anywhere' }}>
            {row.out_biz_no}
          </span>
          <span style={{ ...secondary, ...amount }}>{beijingTime(row.created_at)}</span>
        </Flex>
      ),
    },
    {
      key: 'user',
      title: t.columns.user,
      width: WIDTHS.user,
      render: (_, row) => (
        <Flex vertical gap={2} align="flex-start">
          <IdText value={row.user.user_id} />
          <Flex wrap gap={4} style={{ ...secondary, whiteSpace: 'nowrap' }}>
            {row.user.phone_masked === null ? null : <span>{row.user.phone_masked}</span>}
            <span>{channelLabel(row.payout_channel)}</span>
          </Flex>
        </Flex>
      ),
    },
    {
      key: 'amount',
      title: t.columns.amount,
      width: WIDTHS.amount,
      align: 'right',
      render: (_, row) => (
        <Flex vertical gap={2} align="flex-end">
          <span style={amount}>{money(row.amount_fen)}</span>
          {row.fee_fen === 0 ? null : (
            <span style={secondary}>
              {t.fee} <span style={amount}>{money(row.fee_fen)}</span>
            </span>
          )}
          {row.tax_fen === 0 ? null : (
            <span style={secondary}>
              {t.tax} <span style={amount}>{money(row.tax_fen)}</span>
            </span>
          )}
        </Flex>
      ),
    },
    {
      key: 'net',
      title: t.columns.net,
      width: WIDTHS.net,
      align: 'right',
      render: (_, row) => (
        <Typography.Text strong style={amount}>
          {money(row.net_fen)}
        </Typography.Text>
      ),
    },
    {
      key: 'status',
      title: t.columns.status,
      width: WIDTHS.status,
      render: (_, row) => (
        <Flex vertical gap={4} align="flex-start">
          <StatusWithMode row={row} />
          <MarkTags row={row} />
        </Flex>
      ),
    },
    {
      key: 'risk',
      title: t.columns.risk,
      width: WIDTHS.risk,
      render: (_, row) =>
        row.risk_flags.length === 0 ? (
          <span style={secondary}>{t.noRisk}</span>
        ) : (
          <RiskTags codes={row.risk_flags.map((flag) => flag.code)} />
        ),
    },
    {
      key: 'reason',
      title: t.columns.reason,
      render: (_, row) => {
        const conditions = row.auto_decision?.failed_conditions ?? [];
        const outcome = payoutResults.get(row.withdrawal_id);
        const conditionText = t.joinList(conditions.map(conditionLabel));
        const rejected = row.reject_reason_code;
        return (
          <>
            {outcome === undefined ? null : (
              // Never cut: the result of a payout, and below the reject code to check against.
              <div style={{ fontSize: token.fontSizeSM }}>
                <span style={secondary}>{t.colon(t.batchPayout.listResult)}</span>
                {outcome}
              </div>
            )}
            <Flex vertical gap={2} style={{ fontSize: token.fontSizeSM }}>
              {conditions.length === 0 ? null : (
                <span style={TWO_LINES} title={`${t.colon(t.manualReasons)}${conditionText}`}>
                  <span style={secondary}>{t.colon(t.manualReasons)}</span>
                  {conditionText}
                </span>
              )}
              {rejected === null ? null : (
                <span>
                  <span style={secondary}>{t.colon(t.rejectReason)}</span>
                  {rejectReasonLabel(rejected)}
                  {rejectReasonLabel(rejected) === rejected ? null : (
                    <span style={secondary}> {rejected}</span>
                  )}
                </span>
              )}
              {row.reviewer_id === null ? null : (
                <span
                  {...(row.reviewed_at === null
                    ? {}
                    : { title: `${t.detail.reviewedAt} ${beijingTime(row.reviewed_at)}` })}
                >
                  <span style={secondary}>{t.colon(t.reviewer)}</span>
                  <IdText value={row.reviewer_id} copyable={false} />
                </span>
              )}
              {row.batch_id === null ? null : (
                <span>
                  <span style={secondary}>{t.colon(t.batch)}</span>
                  <IdText value={row.batch_id} copyable={false} />
                </span>
              )}
            </Flex>
          </>
        );
      },
    },
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<WithdrawalRow>(1, (row) => (
        <Button
          {...ROW_ACTION}
          onClick={() => void navigate(detailRoute(row.withdrawal_id), { state: { ...FROM_LIST } })}
        >
          {t.detailEntry}
        </Button>
      )),
    },
  ];

  let body: ReactElement;
  if (status === 'forbidden') body = <Forbidden name={t.object} />;
  else if (status === 'failed') body = <ListFailed name={t.object} onRetry={reload} />;
  else if (data === undefined)
    body = (
      <div style={{ padding: token.padding }}>
        <FirstLoad rows={6} />
      </div>
    );
  else
    body = (
      <Table<WithdrawalRow>
        {...tablePreset({
          total: data.total,
          pagination: { current: page, pageSize: PAGE_SIZE },
        })}
        rowKey="withdrawal_id"
        columns={edgePadded(columns, { start: !selectable })}
        {...(selectable
          ? {
              rowSelection: {
                // No select-all box: ticking is per row, 【一键组批】 picks the executable ones; a
                // select-all would mix subsets of different batches.
                hideSelectAll: true,
                columnWidth: COL.select,
                selectedRowKeys: selectedRows.map((row) => row.withdrawal_id),
                onChange: (keys: readonly Key[]) => {
                  if (!batchBusy) setSelected(keys.map(String));
                },
                getCheckboxProps: (row: WithdrawalRow) => ({
                  disabled: batchBusy || !canTick(row),
                }),
              },
            }
          : {})}
        dataSource={data.items as WithdrawalRow[]}
        loading={delayedLoading(status === 'loading', loadingClock)}
        locale={{ emptyText: <ListEmpty name={t.object} filtered={filtered} onReset={reset} /> }}
        onChange={changePage}
      />
    );

  const textField = (field: 'outBizNo' | 'userId', id: string, placeholder: string) => {
    const error = draftErrors[field];
    return (
      <FilterField label={t.filter[field]} htmlFor={id} error={error}>
        <Input
          id={id}
          value={draft[field]}
          placeholder={placeholder}
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={error === undefined ? undefined : errorIdOf(id)}
          onChange={(event) => {
            const value = event.target.value;
            setDraft((previous) => ({ ...previous, [field]: value }));
          }}
          onPressEnter={runQuery}
        />
      </FilterField>
    );
  };

  const kinds = (
    [
      [t.selection.pending, selectedRows.filter((row) => canApprove(row.status))],
      [t.selection.approved, selectedRows.filter((row) => canExecute(row))],
    ] as const
  ).filter(([, rows]) => rows.length > 0);

  return (
    <Flex vertical gap={16}>
      <FilterCard onSubmit={runQuery} onReset={reset} dirty={!sameDraft(draft, applied)}>
        {textField('outBizNo', ids.outBizNo, t.filter.outBizNoPlaceholder)}
        {textField('userId', ids.userId, t.filter.userIdPlaceholder)}
        <FilterField label={t.filter.status} htmlFor={ids.status}>
          <Select<WithdrawalStatus>
            id={ids.status}
            value={draft.status ?? null}
            allowClear
            virtual={false}
            placeholder={t.filter.all}
            options={STATUSES.map((item) => ({ value: item, label: statusLabel(item) }))}
            onChange={(value: WithdrawalStatus | undefined) =>
              setDraft((previous) => ({ ...previous, status: value ?? undefined }))
            }
          />
        </FilterField>
        <FilterField label={t.filter.riskFlag} htmlFor={ids.riskFlag}>
          <Select<RiskFlagCode>
            id={ids.riskFlag}
            value={draft.riskFlag ?? null}
            allowClear
            virtual={false}
            placeholder={t.filter.all}
            options={RISK_FLAGS.map((item) => ({ value: item, label: riskLabel(item) }))}
            onChange={(value: RiskFlagCode | undefined) =>
              setDraft((previous) => ({ ...previous, riskFlag: value ?? undefined }))
            }
          />
        </FilterField>
        <FilterField label={t.filter.reviewMode} htmlFor={ids.reviewMode}>
          <Select<ReviewMode>
            id={ids.reviewMode}
            value={draft.reviewMode ?? null}
            allowClear
            virtual={false}
            placeholder={t.filter.all}
            options={REVIEW_MODES.map((item) => ({ value: item, label: reviewModeLabel(item) }))}
            onChange={(value: ReviewMode | undefined) =>
              setDraft((previous) => ({ ...previous, reviewMode: value ?? undefined }))
            }
          />
        </FilterField>
        <FilterField label={t.filter.channel} htmlFor={ids.channel}>
          <Select<PayoutChannel>
            id={ids.channel}
            value={draft.channel ?? null}
            allowClear
            virtual={false}
            placeholder={t.filter.all}
            options={CHANNELS.map((item) => ({ value: item, label: channelLabel(item) }))}
            onChange={(value: PayoutChannel | undefined) =>
              setDraft((previous) => ({ ...previous, channel: value ?? undefined }))
            }
          />
        </FilterField>
        <DateRangeField
          label={t.filter.created}
          startLabel={t.filter.createdFrom}
          endLabel={t.filter.createdTo}
          value={{ start: draft.dateFrom, end: draft.dateTo }}
          onChange={({ start, end }) =>
            setDraft((previous) => ({ ...previous, dateFrom: start, dateTo: end }))
          }
        />
      </FilterCard>
      <Card styles={TABLE_CARD_STYLES}>
        <StatusTabs
          activeKey={tab}
          onChange={changeTab}
          items={STATUS_TABS.map((key) => ({
            key,
            label: t.statusTabs[key],
            count: counts[key],
          }))}
          extra={
            <Flex align="center" gap={8}>
              <HelpTip label={t.statusTabs.pendingReview} text={t.pendingTabHint} />
              {executor ? (
                <Button
                  autoInsertSpace={false}
                  disabled={batchBusy || status !== 'ready'}
                  onClick={() =>
                    setSelected(
                      (data?.items ?? []).filter(groupable).map((row) => row.withdrawal_id),
                    )
                  }
                >
                  {t.batchPayout.group}
                </Button>
              ) : null}
            </Flex>
          }
        />
        {selectable ? (
          // Hidden, not removed: the batch dialogs inside outlive the selection they were opened for.
          <Flex
            align="center"
            justify="space-between"
            gap={16}
            wrap
            style={{
              ...(selectedRows.length === 0 ? { display: 'none' } : {}),
              padding: `${token.paddingXS}px ${token.padding}px`,
              background: token.colorPrimaryBg,
              borderBottom: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Flex align="center" gap={16} wrap>
              {selectedRows.length === 0 ? null : (
                <Typography.Text strong>
                  <span aria-live="polite">
                    {t.batchApprove.selected(selectedRows.length, netTotal(selectedRows))}
                  </span>
                </Typography.Text>
              )}
              <Typography.Text type="secondary">
                {kinds
                  .map(([name, rows]) => t.selection.kind(name, rows.length, netTotal(rows)))
                  .join(t.selection.separator)}
              </Typography.Text>
              <Button {...ROW_ACTION} disabled={batchBusy} onClick={() => setSelected([])}>
                {t.selection.clear}
              </Button>
            </Flex>
            <Flex gap={8}>
              {recorder ? (
                <ManualPaid
                  rows={manualRows}
                  clock={clock}
                  primary={primary === 'manual'}
                  // C-6: recorded rows move from 「待审」 to 「手动」, so the tab counts are read again too.
                  onFinished={payoutFinished}
                  onBusyChange={setManualBusy}
                />
              ) : null}
              {executor ? (
                <BatchPayout
                  rows={payoutRows}
                  clock={clock}
                  primary={primary === 'payout'}
                  onExecuted={setPayoutResults}
                  onFinished={payoutFinished}
                  onBusyChange={setPayoutBusy}
                />
              ) : null}
              {reviewer ? (
                <BatchApprove
                  rows={approveRows}
                  primary={primary === 'approve'}
                  onFinished={batchFinished}
                  onBusyChange={setApproveBusy}
                />
              ) : null}
            </Flex>
          </Flex>
        ) : null}
        {body}
      </Card>
    </Flex>
  );
}

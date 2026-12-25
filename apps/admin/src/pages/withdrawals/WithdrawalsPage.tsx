// 提现审核（资源 withdrawals，菜单 资金 / 提现审核；规格 admin-withdrawals.md，F1-08a 第一段只读）：
// 「审核列表」——状态页签（全部 / 待审 / 驳回 / 手动 / 自动）、筛选（提现状态、审核方式、收款方式、
// 风险标签、提现单号、用户 ID、申请日期区间；改了未点【查询】不发请求）、页码分页，
// GET /admin/v1/withdrawals（CT-24y listAdminWithdrawals）；行【详情】进 withdrawals/{id}。
// 持 withdraw.review 或 fund.view 可看；两者都没有时本页说明无权限、不发请求。
// 持 withdraw.review（超管持有全部点）时待审核（PENDING_REVIEW）行可勾选，勾选后出现批量栏与
// 【批量通过】（F1-08ai，BatchApprove.tsx）；【查询】【重置】、换页签或换页清空已选。
// 持 fund.view 或 payout.execute 时页面分三个页签「审核列表」「打款队列」「结果待确认」（F1-08ba，
// PayoutTabs.tsx，只读）：审核列表为默认页签；后两个页签进入时才读各自的接口。两个都不持时只有审核列表、
// 不出页签栏。
// 持 payout.manual_entry（超管持有全部点）时待执行（APPROVED，按真实 status）行可勾选，勾到待执行单时
// 批量栏出现【批量手动打款】（F1-08al，ManualPaid.tsx，契约 adminBatchManualPaid）；待审核单的勾选与
// 【批量通过】不受影响。页面时钟由 props 注入（clock，缺省为系统时钟）。
// 持 payout.execute（超管持有全部点）时待执行行也可勾选，列表上方出工具条：【一键组批】不勾选也可用（纯前端
// 选中本页可执行的待执行单），勾到待执行单时出现【批量自动打款】（F1-08an，BatchPayout.tsx，契约
// adminCreatePayoutBatch）；逐单结果写进本页「原因 / 执行结果」列（只取这次回答，列表重读后状态以服务端为准）。
// 各状态页签显示计数：每个页签一次 page_size=1 的 listAdminWithdrawals（只带该页签的快捷筛选），显示返回的
// total；进页时与【批量自动打款】执行后各读一次，读取失败时该页签不显示计数、不报错、不阻塞列表。
// 持 config.business（超管持有全部点）时另有第四个页签「自动到账设置」（F1-08ap，AutoPayoutSettings.tsx，
// BR-WDR-30 细则「后台配置页」）：进入时才读 config-items 与 kill-switches，保存走 config-items/batch（totp）；
// 不持 config.business 的账号页签栏照旧。
// 后台体验（2026-12-16）：页签、筛选、页码记在地址里（X-1，layout/list-memory.tsx），新进入只认
// status 与 user_id；从详情返回、浏览器后退、刷新回到原条目时全部还原，并还原一次滚动位置。
// 长编号只显示前 8 位、悬停看全文（X-2），操作列固定在右侧；顶部说明按权限压成一行（E-4）。
// TODO(规划/11 §7): 【导出】 — blocked on be ③ 契约未出
import { InfoCircleOutlined, ReloadOutlined } from '@ant-design/icons';
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  ConfigProvider,
  Empty,
  Flex,
  Form,
  Input,
  Result,
  Select,
  Table,
  Tabs,
  Tag,
  Typography,
  theme,
  type TableColumnsType,
  type TablePaginationConfig,
  type ThemeConfig,
} from 'antd';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type Key,
  type ReactElement,
} from 'react';
import { useNavigate } from 'react-router';
import { FILTER_THEME } from '../../components/filter-bar/index.ts';
import { IdText } from '../../components/id-text/index.ts';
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
import type { AccessControl } from '../../providers/access-control/index.ts';
import { withdrawalsTexts as t } from '../../texts/withdrawals.ts';
import { AutoPayoutSettings } from './AutoPayoutSettings.tsx';
import { canReadMaster, canSeeAutoPayout } from './auto-payout.ts';
import { BatchApprove } from './BatchApprove.tsx';
import { BatchPayout } from './BatchPayout.tsx';
import { MARKER_PAGE, ManualPaid, type ManualPaidClock } from './ManualPaid.tsx';
import { PayoutQueuePanel, UnknownPayoutsPanel } from './PayoutTabs.tsx';
import {
  CHANNELS,
  EMPTY_DRAFT,
  LIST_ENTRY_KEYS,
  LIST_KEYS,
  LIST_URL,
  PAGE_SIZE,
  REVIEW_MODES,
  REVIEW_PERMISSION,
  SWITCH_PERMISSIONS,
  RISK_FLAGS,
  STATUSES,
  STATUS_TABS,
  beijingTime,
  canApprove,
  canRecordPaid,
  MANUAL_ENTRY_PERMISSION,
  canRead,
  channelLabel,
  checkDraft,
  codeOf,
  canSeePayouts,
  conditionLabel,
  detailRoute,
  CASH_ENTRY_PERMISSION,
  EXECUTE_PERMISSION,
  listQuery,
  marksOf,
  money,
  placeFromValues,
  placeValues,
  rejectReasonLabel,
  reviewModeLabel,
  riskLabel,
  sameDraft,
  statusColor,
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
import { delayedLoading, useLoadingClock } from '../../motion.ts';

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

export function Forbidden(): ReactElement {
  return (
    <Flex vertical gap={16}>
      <Typography.Title level={4} style={{ margin: 0 }}>
        {t.title}
      </Typography.Title>
      <Card>
        <Result status="403" title={t.forbiddenTitle} subTitle={t.forbiddenDescription} />
      </Card>
    </Flex>
  );
}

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
  if (!reader && !payouts) return <Forbidden />;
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
      <Result status="403" title={t.forbiddenTitle} subTitle={t.forbiddenDescription} />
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
        />
      ),
    },
  ];
  return (
    <Flex vertical gap={16}>
      <Typography.Title level={4} style={{ margin: 0 }}>
        {t.title}
      </Typography.Title>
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
export { marksOf };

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

/** The labels here sit beside the 36 high controls: as high as them, so both centre on one line. */
const INLINE_FILTER_THEME: ThemeConfig = {
  components: {
    ...FILTER_THEME.components,
    Form: { ...FILTER_THEME.components?.Form, labelHeight: 36 },
  },
};

/** Width of the 「原因 / 执行结果」 column: each line is cut with an ellipsis (X-2). */
const REASON_WIDTH = 260;

/**
 * The one-line notice on top of the review list (E-4): what this account can do here, by its
 * permission points; the full lines open under 【展开说明】. A view-only account gets one sentence.
 */
export function ListNotice({
  reviewer,
  recorder,
  executor,
}: {
  readonly reviewer: boolean;
  readonly recorder: boolean;
  readonly executor: boolean;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const { token } = theme.useToken();
  const n = t.notice;
  if (!reviewer && !recorder && !executor)
    return <Alert type="info" showIcon role="note" message={n.viewOnly} />;
  const lines = [
    ...(reviewer ? [n.approve] : []),
    ...(recorder ? [n.manual] : []),
    ...(executor ? [n.auto] : []),
  ];
  return (
    <Alert
      type="info"
      showIcon
      role="note"
      message={
        <Flex align="center" justify="space-between" gap={8} wrap>
          <span>{n.summary}</span>
          <Button
            type="link"
            size="small"
            aria-expanded={open}
            style={{ paddingInline: 0, height: 'auto' }}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? n.collapse : n.expand}
          </Button>
        </Flex>
      }
      description={
        open ? (
          <ul style={{ margin: 0, paddingInlineStart: token.paddingLG }}>
            {lines.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        ) : undefined
      }
    />
  );
}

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
    from: useId(),
    to: useId(),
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
  const group = useCallback((ids: readonly string[]) => setSelected(ids), []);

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

  const code = { fontFamily: token.fontFamilyCode, wordBreak: 'break-all' } as const;
  const secondary = { fontSize: token.fontSizeSM, color: token.colorTextSecondary } as const;
  const amount = { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } as const;
  /** One line of the reason column: cut with an ellipsis, the whole text on hover. */
  const clipped = {
    display: 'block',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  } as const;
  const line = { display: 'flex', alignItems: 'center', flexWrap: 'wrap' } as const;

  const columns: TableColumnsType<WithdrawalRow> = [
    {
      key: 'number',
      title: t.columns.number,
      render: (_, row) => <span style={{ ...code, whiteSpace: 'nowrap' }}>{row.out_biz_no}</span>,
    },
    {
      key: 'user',
      title: t.columns.user,
      render: (_, row) => (
        <Flex vertical gap={2} align="flex-start">
          <IdText value={row.user.user_id} />
          <Flex gap={token.marginXS} align="baseline" style={{ whiteSpace: 'nowrap' }}>
            {row.user.phone_masked === null ? null : <span>{row.user.phone_masked}</span>}
            <span style={secondary}>{channelLabel(row.payout_channel)}</span>
          </Flex>
        </Flex>
      ),
    },
    {
      key: 'amount',
      title: t.columns.amount,
      align: 'right',
      render: (_, row) => (
        <Flex vertical gap={2} align="flex-end">
          <span style={amount}>{money(row.amount_fen)}</span>
          {row.fee_fen === 0 ? null : (
            <span style={{ ...secondary, ...amount }}>
              {t.fee} {money(row.fee_fen)}
            </span>
          )}
          {row.tax_fen === 0 ? null : (
            <span style={{ ...secondary, ...amount }}>
              {t.tax} {money(row.tax_fen)}
            </span>
          )}
        </Flex>
      ),
    },
    {
      key: 'net',
      title: t.columns.net,
      align: 'right',
      render: (_, row) => <span style={amount}>{money(row.net_fen)}</span>,
    },
    {
      key: 'status',
      title: t.columns.status,
      render: (_, row) => (
        <Flex vertical gap={4} align="flex-start">
          <Flex gap={token.marginXS} align="center" style={{ whiteSpace: 'nowrap' }}>
            <Tag color={statusColor(row.status)} style={{ marginInlineEnd: 0 }}>
              {statusLabel(row.status)}
            </Tag>
            {row.review_mode === null ? null : (
              <span style={secondary}>{reviewModeLabel(row.review_mode)}</span>
            )}
          </Flex>
          {marksOf(row).map((mark) => (
            <Tag key={mark} color="warning" style={{ marginInlineEnd: 0 }}>
              {mark}
            </Tag>
          ))}
        </Flex>
      ),
    },
    {
      key: 'risk',
      title: t.columns.risk,
      width: 180,
      render: (_, row) =>
        row.risk_flags.length === 0 ? (
          <span style={secondary}>{t.noRisk}</span>
        ) : (
          <Flex wrap gap={4}>
            {row.risk_flags.map((flag) => (
              <Tag key={flag.code} color="error" style={{ marginInlineEnd: 0 }}>
                {riskLabel(flag.code)}
              </Tag>
            ))}
          </Flex>
        ),
    },
    {
      key: 'reason',
      title: t.columns.reason,
      width: REASON_WIDTH,
      render: (_, row) => {
        const conditions = row.auto_decision?.failed_conditions ?? [];
        const outcome = payoutResults.get(row.withdrawal_id);
        const conditionText = t.joinList(conditions.map(conditionLabel));
        return (
          <Flex vertical gap={2} style={{ maxWidth: REASON_WIDTH - token.paddingSM * 2 }}>
            {conditions.length === 0 ? null : (
              <span style={clipped} title={`${t.colon(t.manualReasons)}${conditionText}`}>
                <span style={secondary}>{t.colon(t.manualReasons)}</span>
                {conditionText}
              </span>
            )}
            {row.reviewer_id === null ? null : (
              <span style={line}>
                <span style={secondary}>{t.colon(t.reviewer)}</span>
                <IdText value={row.reviewer_id} />
                {row.reviewed_at === null ? null : (
                  <span style={{ whiteSpace: 'nowrap' }}>{` ${beijingTime(row.reviewed_at)}`}</span>
                )}
              </span>
            )}
            {row.reject_reason_code === null ? null : (
              <span
                style={clipped}
                title={t.withCode(
                  rejectReasonLabel(row.reject_reason_code),
                  row.reject_reason_code,
                )}
              >
                <span style={secondary}>{t.colon(t.rejectReason)}</span>
                {rejectReasonLabel(row.reject_reason_code)}
                {/* 受保护用例要求驳回单行里看得到原因码：中文为主，编码小号灰字。 */}
                {rejectReasonLabel(row.reject_reason_code) === row.reject_reason_code ? null : (
                  <span style={{ ...secondary, ...code, marginInlineStart: token.marginXXS }}>
                    {row.reject_reason_code}
                  </span>
                )}
              </span>
            )}
            {row.batch_id === null ? null : (
              <span style={line}>
                <span style={secondary}>{t.colon(t.batch)}</span>
                <IdText value={row.batch_id} />
              </span>
            )}
            {outcome === undefined ? null : (
              <span style={clipped} title={outcome}>
                <span style={secondary}>{t.colon(t.batchPayout.listResult)}</span>
                {outcome}
              </span>
            )}
          </Flex>
        );
      },
    },
    {
      key: 'createdAt',
      title: t.columns.createdAt,
      render: (_, row) => (
        <span style={{ whiteSpace: 'nowrap' }}>{beijingTime(row.created_at)}</span>
      ),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      width: 80,
      fixed: 'right',
      render: (_, row) => (
        <Button
          type="link"
          size="small"
          style={{ paddingInline: 0 }}
          onClick={() => void navigate(detailRoute(row.withdrawal_id), { state: { ...FROM_LIST } })}
        >
          {t.detailEntry}
        </Button>
      ),
    },
  ];

  const loadingLine =
    status === 'loading' ? (
      <Flex
        align="center"
        gap={8}
        style={{ padding: '12px 16px', borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <Typography.Text type="secondary" role="status">
          {t.loading}
        </Typography.Text>
      </Flex>
    ) : null;

  let body: ReactElement;
  if (status === 'forbidden') {
    body = <Result status="403" title={t.forbiddenTitle} subTitle={t.forbiddenDescription} />;
  } else if (status === 'failed') {
    body = (
      <Result
        status="error"
        title={t.loadFailedTitle}
        subTitle={t.loadFailedDescription}
        extra={
          <Button type="primary" icon={<ReloadOutlined aria-hidden />} onClick={reload}>
            {t.retry}
          </Button>
        }
      />
    );
  } else if (data === undefined) {
    body = loadingLine ?? <span />;
  } else {
    body = (
      <>
        {loadingLine}
        <Table<WithdrawalRow>
          rowKey="withdrawal_id"
          columns={columns}
          {...(selectable
            ? {
                rowSelection: {
                  // No select-all box (as the payout queue): ticking is per row, 【一键组批】
                  // picks the executable ones; a select-all would mix subsets of different batches.
                  hideSelectAll: true,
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
          scroll={{ x: 'max-content' }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  <Flex vertical align="center" gap={4}>
                    <Typography.Text strong>{t.empty}</Typography.Text>
                    <Typography.Text type="secondary">{t.emptyHint}</Typography.Text>
                  </Flex>
                }
              />
            ),
          }}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total: data.total,
            showSizeChanger: false,
            showTotal: (total) => t.total(total),
            style: { paddingInline: 16 },
          }}
          onChange={changePage}
        />
      </>
    );
  }

  const textItem = (
    field: 'outBizNo' | 'userId' | 'dateFrom' | 'dateTo',
    id: string,
    label: string,
    placeholder: string,
    width: number,
  ) => {
    const error = draftErrors[field];
    return (
      <Form.Item
        label={label}
        htmlFor={id}
        validateStatus={error === undefined ? '' : 'error'}
        help={error}
        style={{ marginBottom: 0, marginInlineEnd: 0 }}
      >
        <Input
          id={id}
          value={draft[field]}
          placeholder={placeholder}
          aria-invalid={error === undefined ? undefined : true}
          style={{ width }}
          onChange={(event) => {
            const value = event.target.value;
            setDraft((previous) => ({ ...previous, [field]: value }));
          }}
        />
      </Form.Item>
    );
  };

  return (
    <Flex vertical gap={16}>
      <ListNotice reviewer={reviewer} recorder={recorder} executor={executor} />
      <Card>
        {/* Labels beside the controls (not above): the filters take two short lines, not two tall ones. */}
        <ConfigProvider theme={INLINE_FILTER_THEME}>
          <Form layout="inline" component="div">
            <Flex wrap gap={16} align="center">
              <Form.Item
                label={t.filter.status}
                htmlFor={ids.status}
                style={{ marginBottom: 0, marginInlineEnd: 0 }}
              >
                <Select<WithdrawalStatus>
                  id={ids.status}
                  value={draft.status ?? null}
                  allowClear
                  virtual={false}
                  placeholder={t.filter.all}
                  style={{ width: 140 }}
                  options={STATUSES.map((item) => ({ value: item, label: statusLabel(item) }))}
                  onChange={(value: WithdrawalStatus | undefined) =>
                    setDraft((previous) => ({ ...previous, status: value ?? undefined }))
                  }
                />
              </Form.Item>
              <Form.Item
                label={t.filter.reviewMode}
                htmlFor={ids.reviewMode}
                style={{ marginBottom: 0, marginInlineEnd: 0 }}
              >
                <Select<ReviewMode>
                  id={ids.reviewMode}
                  value={draft.reviewMode ?? null}
                  allowClear
                  virtual={false}
                  placeholder={t.filter.all}
                  style={{ width: 120 }}
                  options={REVIEW_MODES.map((item) => ({
                    value: item,
                    label: reviewModeLabel(item),
                  }))}
                  onChange={(value: ReviewMode | undefined) =>
                    setDraft((previous) => ({ ...previous, reviewMode: value ?? undefined }))
                  }
                />
              </Form.Item>
              <Form.Item
                label={t.filter.channel}
                htmlFor={ids.channel}
                style={{ marginBottom: 0, marginInlineEnd: 0 }}
              >
                <Select<PayoutChannel>
                  id={ids.channel}
                  value={draft.channel ?? null}
                  allowClear
                  virtual={false}
                  placeholder={t.filter.all}
                  style={{ width: 120 }}
                  options={CHANNELS.map((item) => ({ value: item, label: channelLabel(item) }))}
                  onChange={(value: PayoutChannel | undefined) =>
                    setDraft((previous) => ({ ...previous, channel: value ?? undefined }))
                  }
                />
              </Form.Item>
              <Form.Item
                label={t.filter.riskFlag}
                htmlFor={ids.riskFlag}
                style={{ marginBottom: 0, marginInlineEnd: 0 }}
              >
                <Select<RiskFlagCode>
                  id={ids.riskFlag}
                  value={draft.riskFlag ?? null}
                  allowClear
                  virtual={false}
                  placeholder={t.filter.all}
                  style={{ width: 180 }}
                  options={RISK_FLAGS.map((item) => ({ value: item, label: riskLabel(item) }))}
                  onChange={(value: RiskFlagCode | undefined) =>
                    setDraft((previous) => ({ ...previous, riskFlag: value ?? undefined }))
                  }
                />
              </Form.Item>
              {textItem(
                'outBizNo',
                ids.outBizNo,
                t.filter.outBizNo,
                t.filter.outBizNoPlaceholder,
                180,
              )}
              {textItem('userId', ids.userId, t.filter.userId, t.filter.userIdPlaceholder, 200)}
              {textItem('dateFrom', ids.from, t.filter.createdFrom, t.filter.datePlaceholder, 130)}
              {textItem('dateTo', ids.to, t.filter.createdTo, t.filter.datePlaceholder, 130)}
              <Flex gap={8}>
                <Button onClick={reset}>{t.filter.reset}</Button>
                <Button type="primary" onClick={runQuery}>
                  {t.filter.query}
                </Button>
              </Flex>
            </Flex>
          </Form>
        </ConfigProvider>
        {sameDraft(draft, applied) ? null : (
          <Alert
            type="warning"
            showIcon
            role="status"
            style={{ marginTop: 16 }}
            message={t.filter.draftNotice}
          />
        )}
      </Card>
      <Card styles={{ body: { padding: 0 } }}>
        <Tabs
          activeKey={tab}
          onChange={changeTab}
          style={{ paddingInline: 16 }}
          tabBarExtraContent={
            <Flex align="center" gap={token.marginSM}>
              <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                <InfoCircleOutlined aria-hidden style={{ marginInlineEnd: token.marginXXS }} />
                {t.pendingTabHint}
              </Typography.Text>
              {executor ? (
                <BatchPayout
                  inline
                  rows={payoutRows}
                  listed={data?.items ?? []}
                  clock={clock}
                  locked={batchBusy || status !== 'ready'}
                  onGroup={group}
                  onExecuted={setPayoutResults}
                  onFinished={payoutFinished}
                  onBusyChange={setPayoutBusy}
                />
              ) : null}
            </Flex>
          }
          items={STATUS_TABS.map((key) => ({
            key,
            label: (
              <span>
                <span>{t.statusTabs[key]}</span>
                {counts[key] === undefined ? null : (
                  <span style={{ ...secondary, marginInlineStart: token.marginXXS }}>
                    {counts[key]}
                  </span>
                )}
              </span>
            ),
          }))}
        />
        {reviewer ? (
          <BatchApprove
            rows={approveRows}
            onFinished={batchFinished}
            onBusyChange={setApproveBusy}
          />
        ) : null}
        {recorder ? (
          <ManualPaid
            rows={manualRows}
            clock={clock}
            // C-6: recorded rows move from 「待审」 to 「手动」, so the tab counts are read again too.
            onFinished={payoutFinished}
            onBusyChange={setManualBusy}
          />
        ) : null}
        {body}
      </Card>
    </Flex>
  );
}

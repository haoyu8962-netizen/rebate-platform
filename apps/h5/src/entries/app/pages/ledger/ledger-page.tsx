import { call, has } from '@couli/bridge-sdk';
import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import {
  Fragment,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type TouchEvent,
} from 'react';
import {
  Button,
  Card,
  Chip,
  EmptyState,
  ListRow,
  Skeleton,
} from '../../../../components/base/index.ts';
import { ChevronIcon } from '../../../../components/icons/index.tsx';
import { RetryPage } from '../../../../components/retry/index.ts';
import { useApi } from '../../../../shared/api/app-api.ts';
import { ApiError, type H5ApiClient } from '../../../../shared/api/index.ts';
import { ledgerText, ledgerTexts } from '../../../../texts/ledger.ts';
import { Value } from '../amount.tsx';
import { Component as PagePending } from '../page-pending.tsx';
import {
  entryIdentity,
  groupByMonth,
  LEDGER_FILTERS,
  matchesFilter,
  type LedgerFilter,
  isVisible,
  type LedgerEntry,
  type LedgerLink,
  type LedgerListData,
  type LedgerRow,
} from './format.ts';

export type LedgerPageProps = Record<string, never>;

/** 每页条数（契约默认 20，上限 50）。 */
const PAGE_LIMIT = 20;
/** 下拉超过这个距离（px）松手才刷新。 */
const PULL_THRESHOLD = 64;
const QUERY_KEY = ['wallet', 'ledger'] as const;

const CAPTION = 'text-couli-caption leading-couli-caption text-couli-text-secondary';

/**
 * 余额流水（F1-04a，路由 Ledger）：经应用级 API 客户端（内部经桥取 H5 令牌）读 listWalletLedger，
 * 按会计月分组；下拉刷新只重取第一页，滚到底按 next_cursor 取下一页。没有 API 客户端（App 外或
 * 未配置）时显示共用占位页，不发请求。
 */
export function LedgerPage(props: LedgerPageProps): ReactElement {
  void props;
  const api = useApi();
  if (api === null) return <PagePending />;
  return <LedgerList api={api} />;
}

function Page({
  children,
  onTouchStart,
  onTouchMove,
  onTouchEnd,
}: {
  children: ReactNode;
  onTouchStart?: (event: TouchEvent) => void;
  onTouchMove?: (event: TouchEvent) => void;
  onTouchEnd?: () => void;
}): ReactElement {
  return (
    <main
      className="flex min-h-dvh min-w-0 flex-col gap-couli-3 bg-couli-background-canvas px-couli-4 pt-couli-2 pb-couli-6 font-couli-system text-couli-text-primary"
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
    >
      {children}
    </main>
  );
}

const ICON = {
  'aria-hidden': true,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

function ListIcon(): ReactElement {
  return (
    <svg {...ICON}>
      <rect x="5.5" y="3.5" width="13" height="17" rx="2" />
      <path d="M9 8.5h6M9 12h6M9 15.5h6" />
    </svg>
  );
}

function RowSkeleton(): ReactElement {
  return (
    <div className="flex items-center gap-couli-3 py-couli-3">
      <div className="flex min-w-0 flex-1 flex-col gap-couli-1">
        <Skeleton width="45%" height="1.3125rem" />
        <Skeleton width="30%" height="1.125rem" />
      </div>
      <Skeleton width="3.5rem" height="1.3125rem" />
    </div>
  );
}

function LoadingRows({ first = false }: { first?: boolean }): ReactElement {
  return (
    <Card padding="inline">
      <span role="status" className="sr-only">
        {ledgerText('state.loading')}
      </span>
      <RowSkeleton />
      {first && <RowSkeleton />}
      {first && <RowSkeleton />}
    </Card>
  );
}

/** 当前文档是否滚在顶部（下拉刷新只在顶部起手时生效）。 */
function atTop(): boolean {
  const scrolled = document.scrollingElement?.scrollTop ?? 0;
  return scrolled <= 0 && window.scrollY <= 0;
}

function LedgerList({ api }: { api: H5ApiClient }): ReactElement {
  const queryClient = useQueryClient();
  function requestPage(cursor?: string | null): Promise<LedgerListData> {
    return api.request('GET', '/v1/wallet/ledger', {
      params: { query: { limit: PAGE_LIMIT, ...(typeof cursor === 'string' ? { cursor } : {}) } },
    });
  }

  const list = useInfiniteQuery({
    queryKey: QUERY_KEY,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => requestPage(pageParam),
    // 游标原样回传；空串或与上一页相同的游标视为到底，避免死循环。
    getNextPageParam: (last, _pages, lastCursor) =>
      last.next_cursor === null || last.next_cursor === '' || last.next_cursor === lastCursor
        ? undefined
        : last.next_cursor,
    // 请求只来自进页、下拉刷新、用户点重试与翻页：关掉一切自动重取（10405 等错误不得被自动重放）。
    // 共用 QueryClient 只关了 retry 与窗口聚焦，这里逐项显式关闭，不依赖默认值。
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    refetchInterval: false,
    refetchIntervalInBackground: false,
  });
  const { data, hasNextPage, isFetching, isFetchingNextPage } = list;

  // 点按跳转：桥没有 nav.open 时行不可点（不猜路由，不自己拼 URL）。
  const [navFailed, setNavFailed] = useState(false);
  const navOpen = useMemo(() => has('nav.open'), []);
  const open = useMemo(() => {
    if (navOpen === null) return null;
    const navigate = async (link: LedgerLink | { route: 'Home' }) => {
      setNavFailed(false);
      try {
        const { opened } = await call(navOpen, link);
        setNavFailed(!opened);
      } catch {
        setNavFailed(true);
      }
    };
    return (link: LedgerLink | { route: 'Home' }) => {
      void navigate(link);
    };
  }, [navOpen]);

  // 会计日的「同年」按取到数据时的上海日期判断（BR-TEXT-11）。
  const [filter, setFilter] = useState<LedgerFilter>('all');
  const { dataUpdatedAt } = list;
  const groups = useMemo(
    () =>
      groupByMonth(
        data?.pages.flatMap((page) => page.items.filter((entry) => matchesFilter(entry, filter))) ??
          [],
        dataUpdatedAt,
      ),
    [data, dataUpdatedAt, filter],
  );
  const pageCount = data?.pages.length ?? 0;
  const monthPrefix = useId();
  const [showMonths, setShowMonths] = useState(false);
  const jumpTo = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (showMonths || jumpTo.current === null) return;
    const heading = document.getElementById(jumpTo.current);
    jumpTo.current = null;
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView?.({ block: 'start' });
  }, [showMonths]);

  // 同一时间只有一个请求在途：翻页与下拉刷新共用这把锁，另以查询缓存的实时状态兜底
  // （API 客户端不接收取消信号，取消查询并不会真的中止 HTTP 请求，所以只能不重叠发起）。
  const busy = useRef<'more' | 'refresh' | 'page' | null>(null);
  // 翻页或重取一页在途时的下拉刷新先记下，等这一页回来再刷新（只刷新一次）。
  const refreshQueued = useRef(false);
  // 页面仍挂着、且这份查询仍在缓存里且有观察者：退出登录或换号时壳层清空查询并重挂页面树，
  // 之后旧页面里排队或在途的刷新一律作废（不取令牌、不发请求、不把旧账号的数据写回缓存）。
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      refreshQueued.current = false;
    };
  }, []);
  function alive(): boolean {
    const query = queryClient.getQueryCache().find({ queryKey: QUERY_KEY, exact: true });
    return mounted.current && query !== undefined && query.isActive();
  }
  function inFlight(): boolean {
    return busy.current !== null || queryClient.isFetching({ queryKey: QUERY_KEY }) > 0;
  }

  // 行内重取写缓存也会清除查询的错误标记，翻页失败要保留到手动翻页或下拉刷新成功。
  const [moreFailed, setMoreFailed] = useState(list.isFetchNextPageError);

  // 已有数据时刷新失败（含 10405）：保留已显示的流水，顶部显示错误提示与手动重试；
  // 不自动重放。重试进行中只显示刷新提示。
  const [refreshFailure, setRefreshFailure] = useState<unknown>(null);
  const refreshFailed = refreshFailure !== null;
  const refreshError = refreshFailed
    ? refreshFailure instanceof ApiError && refreshFailure.code === 10405
      ? ledgerText('error.10405')
      : ledgerTexts.refreshFailed
    : null;

  // 一行的金额全部没取到时的【重试】：契约没有单行接口，按这一页原来的游标只重取这一页。失败时
  // 这一行保持加载失败，可以再点；别的行不动。
  const [retrying, setRetrying] = useState<LedgerListData | null>(null);
  // 最近一次点【重试】的行：只有它在重取结束后播报失败、接回焦点，同页的其他行不跟着播报。
  const [askedEntry, setAskedEntry] = useState<LedgerEntry | null>(null);
  const clearAsked = useCallback(() => setAskedEntry(null), []);

  // 下拉刷新：只重取第一页一次，成功后才以它替换已加载的全部页（丢掉旧的后续页与游标）；
  // 失败时缓存不动，已加载的流水全部保留。刷新在途时不再发起，翻页在途时排到其后。
  const [isRefreshing, setRefreshing] = useState(false);
  function refresh(): void {
    if (!alive()) return;
    if (busy.current === 'more' || busy.current === 'page') {
      refreshQueued.current = true;
      return;
    }
    if (inFlight()) return;
    busy.current = 'refresh';
    setRefreshing(true);
    requestPage()
      .then(
        (first) => {
          if (!alive()) return;
          queryClient.setQueryData<InfiniteData<LedgerListData, string | null>>(QUERY_KEY, {
            pages: [first],
            pageParams: [null],
          });
          setRefreshFailure(null);
          setMoreFailed(false);
          setAskedEntry(null);
          setShowMonths(false);
          setNavFailed(false);
        },
        (error: unknown) => {
          if (alive()) setRefreshFailure(error ?? new Error('refresh failed'));
        },
      )
      .finally(() => {
        busy.current = null;
        if (mounted.current) setRefreshing(false);
      });
  }

  // 翻页和行内重取结束后，释放请求锁，再处理等待中的下拉刷新。
  function finishPage(): void {
    const wasRetrying = busy.current === 'page';
    busy.current = null;
    if (wasRetrying && mounted.current) setRetrying(null);
    if (refreshQueued.current) {
      refreshQueued.current = false;
      refresh();
    }
  }

  function loadMore(): void {
    if (!hasNextPage || inFlight()) return;
    busy.current = 'more';
    list
      .fetchNextPage({ cancelRefetch: false })
      .then(
        (result) => {
          if (alive()) setMoreFailed(result.isError);
        },
        () => {
          if (alive()) setMoreFailed(true);
        },
      )
      .finally(finishPage);
  }

  function retryPage(entry: LedgerEntry): void {
    const at = data?.pages.findIndex((page) => page.items.includes(entry)) ?? -1;
    const stale = data?.pages[at];
    if (stale === undefined || !alive() || inFlight()) return;
    const cursor = data?.pageParams[at];
    busy.current = 'page';
    setRetrying(stale);
    setAskedEntry(entry);
    requestPage(typeof cursor === 'string' ? cursor : null)
      .then(
        (fresh) => {
          if (!alive()) return;
          const updated = queryClient.setQueryData<InfiniteData<LedgerListData, string | null>>(
            QUERY_KEY,
            (current) => {
              if (current === undefined || current.pages[at] !== stale) return undefined;
              // 下一页游标变了（例如首页多了新流水）：后面的页接不上，丢掉后重新往下翻，免得漏行。
              const rest = fresh.next_cursor === stale.next_cursor ? at + 1 : current.pages.length;
              return {
                pages: [...current.pages.slice(0, at), fresh, ...current.pages.slice(rest)],
                pageParams: [
                  ...current.pageParams.slice(0, at + 1),
                  ...current.pageParams.slice(rest),
                ],
              };
            },
          );
          // 用缓存实际保留的对象接回焦点。游标变化、筛选切换或前后任一页无法唯一匹配时放弃定位。
          const page = updated?.pages[at];
          const identity = entryIdentity(entry);
          const matches = (item: LedgerEntry) => entryIdentity(item) === identity;
          const candidates = page?.items.filter(matches) ?? [];
          const target =
            page?.next_cursor === stale.next_cursor &&
            stale.items.filter(matches).length === 1 &&
            candidates.length === 1
              ? candidates[0]!
              : null;
          setAskedEntry((asked) => (asked === entry ? target : null));
        },
        () => undefined,
      )
      .finally(finishPage);
  }

  // 滚到底：列表末尾的哨兵进入视口时取下一页；每加载一页重建观察器，短列表也能继续触发。
  // 刷新失败时不翻页（旧游标对应的是刷新前的首页）。
  const sentinel = useRef<HTMLDivElement>(null);
  const canLoadMore = hasNextPage && !moreFailed && !refreshFailed;
  const showSentinel = canLoadMore && filter === 'all' && retrying === null;
  const onReachBottom = useEffectEvent(() => {
    if (showSentinel) loadMore();
  });
  useEffect(() => {
    const target = sentinel.current;
    if (!showSentinel || target === null || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((records) => {
      if (records.some((record) => record.isIntersecting)) onReachBottom();
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [showSentinel, pageCount]);

  const pull = useRef<{ startY: number; distance: number } | null>(null);
  function onTouchStart(event: TouchEvent): void {
    const touch = event.touches[0];
    pull.current = touch !== undefined && atTop() ? { startY: touch.clientY, distance: 0 } : null;
  }
  function onTouchMove(event: TouchEvent): void {
    const touch = event.touches[0];
    if (pull.current !== null && touch !== undefined) {
      pull.current.distance = touch.clientY - pull.current.startY;
    }
  }
  function onTouchEnd(): void {
    const gesture = pull.current;
    pull.current = null;
    if (gesture !== null && gesture.distance >= PULL_THRESHOLD) refresh();
  }

  // 首屏失败：H5 加载失败重试页；重试进行中回到骨架。
  if (data === undefined && list.isError && !isFetching) {
    return <RetryPage failure="content" onRetry={() => void list.refetch()} />;
  }

  if (data === undefined) {
    return (
      <Page>
        <LoadingRows first />
      </Page>
    );
  }

  const touch = { onTouchStart, onTouchMove, onTouchEnd };
  const banner = isRefreshing ? (
    <Refreshing />
  ) : refreshError === null ? null : (
    <RefreshFailed message={refreshError} onRetry={refresh} />
  );
  const empty = !data.pages.some((page) => page.items.some(isVisible));
  if (empty && !hasNextPage) {
    return (
      <Page {...touch}>
        {banner}
        <div className="flex justify-center pt-couli-12">
          <EmptyState
            icon={<ListIcon />}
            title={ledgerText('ledger.empty')}
            description={ledgerText('ledger.empty.hint')}
            {...(open === null
              ? {}
              : {
                  action: {
                    label: ledgerText('favorites.go_home'),
                    onClick: () => open({ route: 'Home' }),
                  },
                })}
          />
        </div>
        {navFailed ? (
          <p role="alert" className={`${CAPTION} text-center`}>
            {ledgerTexts.homeFailed}
          </p>
        ) : null}
      </Page>
    );
  }

  const blocked = isFetching || isRefreshing || retrying !== null;
  let footer: ReactElement | null = null;
  if (isFetchingNextPage) {
    footer = <LoadingRows />;
  } else if (moreFailed && hasNextPage) {
    footer = (
      <div className="flex min-h-11 items-center justify-center gap-couli-3">
        <p role="alert" className={CAPTION}>
          {ledgerText('state.load_failed.title')}
        </p>
        <Button variant="text" disabled={blocked} onClick={loadMore}>
          {ledgerTexts.retry}
        </Button>
      </div>
    );
  } else if (canLoadMore && (filter !== 'all' || typeof IntersectionObserver === 'undefined')) {
    footer = (
      <Button variant="secondary" fullWidth disabled={blocked} onClick={loadMore}>
        {ledgerTexts.loadEarlier}
      </Button>
    );
  } else if (!hasNextPage && groups.length > 0) {
    footer = <p className={`${CAPTION} px-couli-1 text-center`}>{ledgerTexts.end}</p>;
  }

  return (
    <Page {...touch}>
      {banner}
      {navFailed ? (
        <p role="alert" className={CAPTION}>
          {ledgerTexts.navigationFailed}
        </p>
      ) : null}
      <div role="group" aria-label={ledgerTexts.filterBy} className="h5-ledger-filters">
        {LEDGER_FILTERS.map((item) => (
          <Chip
            key={item}
            selected={filter === item}
            onSelectedChange={() => {
              setFilter(item);
              setAskedEntry(null);
              setShowMonths(false);
              setNavFailed(false);
            }}
          >
            {ledgerTexts.filters[item]}
          </Chip>
        ))}
      </div>
      {filter !== 'all' && groups.length === 0 ? (
        <p role="status" className={`${CAPTION} py-couli-6 text-center`}>
          {hasNextPage ? ledgerTexts.noLoadedMatches : ledgerTexts.noMatches}
        </p>
      ) : filter !== 'all' && hasNextPage && !refreshFailed ? (
        <p className={CAPTION}>{ledgerTexts.partial}</p>
      ) : null}
      {groups.length > 1 ? (
        <nav aria-label={ledgerTexts.jump} className="h5-ledger-months">
          <Button variant="text" onClick={() => setShowMonths(!showMonths)}>
            {showMonths
              ? ledgerTexts.collapse
              : hasNextPage
                ? ledgerTexts.jumpLoaded
                : ledgerTexts.jump}
            <ChevronIcon className={showMonths ? 'size-4 -rotate-90' : 'size-4 rotate-90'} />
          </Button>
          {showMonths ? (
            <Card padding="none" className="w-full divide-y divide-couli-border-subtle">
              {groups.map((group) => (
                <ListRow
                  key={group.key}
                  title={group.title}
                  trailing={<ChevronIcon className="size-4" />}
                  onClick={() => {
                    jumpTo.current = monthPrefix + group.key;
                    setShowMonths(false);
                  }}
                />
              ))}
            </Card>
          ) : null}
        </nav>
      ) : null}
      {groups.map((group) => (
        <section key={group.key} className="flex flex-col gap-couli-2">
          <h2
            tabIndex={-1}
            id={monthPrefix + group.key}
            className="text-couli-footnote leading-couli-footnote font-couli-semibold text-couli-text-secondary"
          >
            {group.title}
          </h2>
          <Card
            as="ul"
            padding="none"
            className="flex flex-col overflow-hidden [&>li>button]:gap-couli-2 [&>li>button]:px-0"
          >
            {group.rows.map(({ key, row, entry }) => (
              <LedgerItem
                key={key}
                row={row}
                open={open}
                retrying={retrying?.items.includes(entry) ?? false}
                blocked={blocked}
                asked={askedEntry === entry}
                onRestored={clearAsked}
                onRetry={() => retryPage(entry)}
              />
            ))}
          </Card>
        </section>
      ))}
      {footer}
      {showSentinel ? <div ref={sentinel} aria-hidden="true" className="h-px" /> : null}
    </Page>
  );
}

function Refreshing(): ReactElement {
  return (
    <p role="status" className={`${CAPTION} text-center`}>
      {ledgerTexts.refreshing}
    </p>
  );
}

function RefreshFailed({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}): ReactElement {
  return (
    <div className="flex min-h-11 items-center justify-center gap-couli-3 rounded-couli-button bg-couli-background-muted px-couli-3">
      <p role="alert" className={`${CAPTION} min-w-0 [overflow-wrap:anywhere]`}>
        {message}
      </p>
      <Button variant="text" onClick={onRetry}>
        {ledgerTexts.retry}
      </Button>
    </div>
  );
}

const ROW = 'flex min-h-11 w-full items-center gap-couli-2 py-couli-3 text-left';
const TITLE =
  'text-couli-footnote leading-couli-footnote font-couli-semibold [overflow-wrap:anywhere]';

/** Signed amount and, below it, the balance after the entry. */
function Figures({ row }: { row: LedgerRow }): ReactElement {
  return (
    <span className="h5-ledger-figures">
      <span
        className={`text-couli-body leading-couli-body font-couli-semibold tabular-nums [overflow-wrap:anywhere] ${
          row.accent ? 'text-couli-rebate-text' : 'text-couli-text-primary'
        }`}
      >
        <Value text={row.amount} />
      </span>
      {row.balance === null ? null : (
        <span className={`${CAPTION} tabular-nums [overflow-wrap:anywhere]`}>
          <Value text={row.balance} />
        </span>
      )}
    </span>
  );
}

function RowContent({ row }: { row: LedgerRow }): ReactElement {
  return (
    // Keep the sign, amount and balance together at their natural width. When the
    // row is too narrow, move the figures below the title before wrapping digits.
    <span className="flex w-full min-w-0 flex-wrap items-center gap-couli-2">
      <span className="flex min-w-0 flex-1 basis-24 flex-col gap-couli-1">
        <span className={TITLE}>{row.name}</span>
        {row.failed ? null : <Details row={row} />}
        <span className={`${CAPTION} tabular-nums [overflow-wrap:anywhere]`}>
          {row.hint === null ? row.date : `${row.hint} · ${row.date}`}
        </span>
      </span>
      {row.failed ? null : <Figures row={row} />}
    </span>
  );
}

/** WITHDRAW_PAID: 代扣个税 and 手续费 in one small line under the name; each pair stays unbroken. */
function Details({ row }: { row: LedgerRow }): ReactElement | null {
  if (row.details === null) return null;
  return (
    <span className={`${CAPTION} tabular-nums`}>
      {row.details.map((item, index) => (
        <Fragment key={item.label}>
          {index === 0 ? null : ' · '}
          <span className="inline-block max-w-full [overflow-wrap:anywhere]">
            {item.label} <Value text={item.amount} />
          </span>
        </Fragment>
      ))}
    </span>
  );
}

/** No amount of this row could be read: inline failure and 【重试】 in place of the figures. */
function RowFailed({
  asked,
  retrying,
  blocked,
  onRetry,
}: {
  asked: boolean;
  retrying: boolean;
  blocked: boolean;
  onRetry: () => void;
}): ReactElement {
  // 连同按钮一起重挂，避免换行后旧按钮仍占有焦点。只播报被点过且仍失败的那一行。
  return (
    <div key={retrying ? 'retrying' : 'settled'} className="h5-ledger-failure">
      <div
        role={asked && !retrying ? 'alert' : undefined}
        className="flex min-w-0 flex-col gap-couli-1"
      >
        <p className="text-couli-footnote leading-couli-footnote font-couli-semibold">
          {ledgerText('state.load_failed.title')}
        </p>
        <p className={CAPTION}>{ledgerText('state.load_failed.desc')}</p>
      </div>
      <Button variant="secondary" disabled={retrying || blocked} onClick={onRetry}>
        {retrying ? ledgerText('state.loading') : ledgerText('state.retry')}
      </Button>
    </div>
  );
}

function LedgerItem({
  row,
  open,
  asked,
  onRestored,
  retrying,
  blocked,
  onRetry,
}: {
  row: LedgerRow;
  open: ((link: LedgerLink) => void) | null;
  asked: boolean;
  onRestored: () => void;
  /** This row's page is being read again. */
  retrying: boolean;
  /** Another read is in flight: 【重试】 waits for it. */
  blocked: boolean;
  onRetry: () => void;
}): ReactElement {
  const labelId = useId();
  // 【重试】按下后按钮会禁用、成功后消失：这次重取结束时焦点若落空，移回点了【重试】的这一行
  // （同一页的其他行也在重取，但不抢焦点）。
  const self = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!asked || retrying) return;
    if (document.activeElement === document.body) self.current?.focus({ preventScroll: true });
    if (!row.failed) onRestored();
  }, [asked, retrying, row.failed, onRestored]);
  const link = row.link;
  const clickable = link !== null && open !== null;
  const content = <RowContent row={row} />;
  // 可点时用整行内容为按钮命名，否则为列表项命名。失败提示和重试按钮独立于行内容。
  return (
    <li
      ref={self}
      tabIndex={-1}
      className="mx-couli-4 border-b border-couli-border-subtle last:border-b-0"
      aria-labelledby={clickable ? undefined : labelId}
    >
      {clickable ? (
        <ListRow
          labelFrom="content"
          title={content}
          trailing={<ChevronIcon className="size-4" />}
          onClick={() => open(link)}
        />
      ) : (
        <div id={labelId} className={ROW}>
          {content}
          <span aria-hidden="true" className="size-4 flex-none" />
        </div>
      )}
      {row.failed ? (
        <RowFailed asked={asked} retrying={retrying} blocked={blocked} onRetry={onRetry} />
      ) : null}
    </li>
  );
}

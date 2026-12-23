import { call, has } from '@couli/bridge-sdk';
import { useQuery } from '@tanstack/react-query';
import { useRef, useState, type ReactElement, type ReactNode, type TouchEvent } from 'react';
import {
  Button,
  Card,
  Chip,
  ErrorState,
  Segmented,
  Sheet,
  Skeleton,
} from '../../../../components/base/index.ts';
import { FOCUS_RING } from '../../../../components/base/styles.ts';
import { ChevronIcon } from '../../../../components/icons/index.tsx';
import jdIcon from '../../../../components/platform/assets/jd.png?no-inline';
import pinduoduoIcon from '../../../../components/platform/assets/pinduoduo.png?no-inline';
import taobaoIcon from '../../../../components/platform/assets/taobao.png?no-inline';
import { RetryPage } from '../../../../components/retry/index.ts';
import { useApi } from '../../../../shared/api/app-api.ts';
import { ApiError, type H5ApiClient } from '../../../../shared/api/index.ts';
import { t } from '../../../../shared/texts.ts';
import { earningsText, earningsTexts } from '../../../../texts/earnings.ts';
import { getPlatformName } from '../../../../texts/platform.ts';
import { AmountFailure } from '../amount-failure.tsx';
import { Value } from '../amount.tsx';
import { useSearchParams } from '../help/router.ts';
import { Component as PagePending } from '../page-pending.tsx';
import {
  CONFIG_KEYS,
  DEFAULT_PERIOD,
  MONTHS,
  PERIODS,
  asPlatform,
  formatAsOf,
  formatFen,
  formatPaidCount,
  noAmounts,
  isEmptyPeriod,
  parsePlatforms,
  type EarningsPlatform,
  type EarningsSummary,
  type PeriodKey,
} from './model.ts';
import { MonthCompare, type Column } from './month-compare.tsx';

export type EarningsPageProps = Record<string, never>;

const SUMMARY_PATH = '/v1/earnings/summary';
/** 下拉超过这个距离（px）松手才刷新。 */
const PULL_THRESHOLD = 64;

/**
 * 请求只来自进页、切平台、下拉刷新与用户点重试：逐项关掉自动重取（10405 等错误不得被自动重放），
 * 不依赖共享默认值。切平台换查询键：没取过的平台发一次请求，取过的先显示缓存再按该平台重取一次。
 */
const NO_AUTO_FETCH = {
  // 断网时让请求立即失败，避免挂起后无法重试。
  networkMode: 'always',
  retry: false,
  refetchOnMount: false,
  refetchOnReconnect: false,
  refetchOnWindowFocus: false,
  refetchInterval: false,
  refetchIntervalInBackground: false,
} as const;

/** 平台胶囊里的 16px 官方平台图标（与 PlatformBadge 同一组内置图，装饰用，读屏读平台名）。 */
const PLATFORM_ICONS: Readonly<Record<EarningsPlatform, string>> = {
  taobao: taobaoIcon,
  jd: jdIcon,
  pdd: pinduoduoIcon,
};

const CAPTION = 'text-couli-caption leading-couli-caption text-couli-text-secondary';
const AMOUNT = 'font-couli-semibold tabular-nums [overflow-wrap:anywhere]';
const INLINE_ACTION =
  '[&>button]:px-couli-1 [&>button]:py-couli-1 [&>button]:text-couli-footnote [&>button]:leading-couli-footnote';

/**
 * 收益看板（F1-12a，路由 Earnings）：经应用级 API 客户端（内部经桥取 H5 令牌）读 getEarningsSummary，
 * 自购 / 分享 / 邀请三栏 × 四期间（切期间只换显示）、平台筛选（只筛自购与分享）与指标说明。
 * 没有 API 客户端（App 外或未配置）时显示共用占位页，不发请求。
 */
export function EarningsPage(props: EarningsPageProps): ReactElement {
  void props;
  const api = useApi();
  if (api === null) return <PagePending />;
  return <Dashboard api={api} />;
}

/** 经桥读平台状态；桥没有该能力或调用失败时只显示「全部」，不让整页失败。 */
async function loadPlatforms(): Promise<EarningsPlatform[]> {
  const getConfig = has('app.getConfig');
  if (getConfig === null) return [];
  try {
    const result = await call(getConfig, { keys: CONFIG_KEYS });
    return parsePlatforms(result.values);
  } catch {
    return [];
  }
}

/** 当前文档是否滚在顶部（下拉刷新只在顶部起手时生效）。 */
function atTop(): boolean {
  const scrolled = document.scrollingElement?.scrollTop ?? 0;
  return scrolled <= 0 && window.scrollY <= 0;
}

function Dashboard({ api }: { api: H5ApiClient }): ReactElement {
  const [params] = useSearchParams();
  // 路由参数 platform（可选）：在胶囊列表里时预选，首个请求即带它；否则按「全部」。
  const wanted = asPlatform(params.get('platform'));
  const [chosen, setChosen] = useState<EarningsPlatform | null | undefined>(
    wanted === null ? null : undefined,
  );
  const [period, setPeriod] = useState<PeriodKey>(DEFAULT_PERIOD);
  const [comparison, setComparison] = useState<Column | null>(null);
  const [note, setNote] = useState<{ name: string; hint: string } | null>(null);

  const config = useQuery({
    queryKey: ['earnings', 'config'],
    queryFn: loadPlatforms,
    staleTime: Infinity,
    ...NO_AUTO_FETCH,
  });
  const platforms = config.data ?? [];
  const platform: EarningsPlatform | null | undefined =
    chosen !== undefined
      ? chosen
      : config.isPending
        ? undefined
        : wanted !== null && platforms.includes(wanted)
          ? wanted
          : null;

  const summary = useQuery({
    queryKey: ['earnings', 'summary', platform ?? 'all'],
    queryFn: () =>
      api.request('GET', SUMMARY_PATH, {
        params: { query: platform === null || platform === undefined ? {} : { platform } },
      }),
    enabled: platform !== undefined,
    staleTime: 0,
    ...NO_AUTO_FETCH,
  });

  // 下拉刷新：按当前平台重取一次；在途时不再发起。
  const busy = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  function refresh(): void {
    if (busy.current || summary.isFetching || platform === undefined) return;
    busy.current = true;
    setRefreshing(true);
    summary
      .refetch()
      .catch(() => undefined)
      .finally(() => {
        busy.current = false;
        setRefreshing(false);
      });
  }
  const pull = useRef<{ startY: number; distance: number } | null>(null);
  function onTouchStart(event: TouchEvent): void {
    const touch = event.touches[0];
    pull.current =
      note === null && comparison === null && touch !== undefined && atTop()
        ? { startY: touch.clientY, distance: 0 }
        : null;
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

  const data = summary.data;
  const settledError = summary.isError && !summary.isFetching ? summary.error : null;
  const errorCode = settledError instanceof ApiError ? settledError.code : null;
  // 30701（看板关闭）：无论有没有旧数据（下拉刷新、切回取过的平台）都整页换成关闭提示，不显示旧数字。
  // 10405（版本过低）：没有可显示的数据时整页提示；有旧数据时走下方的刷新失败横条。两者都不重试。
  if (errorCode === 30701 || (data === undefined && errorCode === 10405)) {
    return (
      <Page>
        <div className="flex flex-1 items-center justify-center py-couli-16">
          <ErrorState
            title={errorCode === 30701 ? t('error.30701') : t('error.10405')}
            description=""
            icon={<ChartIcon />}
          />
        </div>
      </Page>
    );
  }
  // 「全部」首次加载失败：整页重试。选了具体平台时失败只在内容区显示重试，保留胶囊与期间切换以便切回。
  const loadFailed = data === undefined && settledError !== null;
  if (loadFailed && platform === null) {
    return <RetryPage failure="content" onRetry={() => void summary.refetch()} />;
  }

  function choose(next: EarningsPlatform | null): void {
    setChosen(next);
  }

  const refreshFailed = data !== undefined && summary.isRefetchError && !summary.isFetching;
  const refreshError = refreshFailed
    ? summary.error instanceof ApiError && summary.error.code === 10405
      ? t('error.10405')
      : t('h5.load_failed')
    : null;

  return (
    <Page
      inert={note !== null || (comparison !== null && data !== undefined)}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
    >
      {refreshing ? (
        <p role="status" className={`${CAPTION} text-center`}>
          {earningsTexts.refreshing}
        </p>
      ) : null}
      {refreshError === null ? null : (
        <div className="flex min-h-11 items-center justify-center gap-couli-3 rounded-couli-button bg-couli-background-muted px-couli-3">
          <p role="alert" className={`${CAPTION} min-w-0 [overflow-wrap:anywhere]`}>
            {refreshError}
          </p>
          <Button variant="text" onClick={refresh}>
            {t('h5.retry')}
          </Button>
        </div>
      )}
      <div className="flex flex-col gap-couli-1 [&>[role=radiogroup]]:rounded-couli-card [&>[role=radiogroup]]:bg-couli-background-placeholder [&>[role=radiogroup]>button]:min-h-couli-interaction-target-minimum [&>[role=radiogroup]>button]:min-w-0 [&>[role=radiogroup]>button]:rounded-couli-button [&>[role=radiogroup]>button]:px-couli-1">
        <PeriodSwitch selected={period} onSelect={setPeriod} />
        <PlatformPills
          platforms={platforms}
          selected={platform ?? null}
          onSelect={choose}
          disabled={platform === undefined}
        />
      </div>
      {loadFailed ? (
        <div className="flex flex-1 items-center justify-center py-couli-16">
          <ErrorState
            title={t('h5.load_failed')}
            description=""
            icon={<ChartIcon />}
            action={{ label: t('h5.retry'), onClick: () => void summary.refetch() }}
          />
        </div>
      ) : data === undefined ? (
        <LoadingCards />
      ) : (
        <>
          <MonthCompare
            refreshError={settledError}
            errorCount={summary.errorUpdateCount}
            onRetry={errorCode === 10405 ? undefined : refresh}
            pending={summary.isFetching}
            summary={data}
            platform={platform ?? null}
            column={comparison}
            onChange={setComparison}
            onMonth={(month) => {
              setPeriod(month);
              setComparison(null);
            }}
          />
          <Figures
            onReset={() => choose(null)}
            onRetry={refresh}
            retryDisabled={summary.isFetching}
            onCompare={setComparison}
            summary={data}
            nowMs={summary.dataUpdatedAt}
            period={period}
            filtered={platform !== null && platform !== undefined}
            onNote={(name, hint) => setNote({ name, hint })}
          />
        </>
      )}
      <Sheet
        open={note !== null}
        title={note?.name ?? ''}
        description={note?.hint ?? ''}
        closeLabel={earningsTexts.close}
        onClose={() => setNote(null)}
        primaryAction={{ label: earningsTexts.confirm, onClick: () => setNote(null) }}
      />
    </Page>
  );
}

function Page({
  children,
  inert,
  onTouchStart,
  onTouchMove,
  onTouchEnd,
}: {
  children: ReactNode;
  inert?: boolean;
  onTouchStart?: (event: TouchEvent) => void;
  onTouchMove?: (event: TouchEvent) => void;
  onTouchEnd?: () => void;
}): ReactElement {
  return (
    <main
      inert={inert === true}
      className="flex min-h-dvh min-w-0 flex-col gap-couli-3 bg-couli-background-canvas px-couli-4 pt-couli-2 pb-couli-6 font-couli-system text-couli-text-primary"
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
    >
      <h1 className="sr-only">{earningsText('earnings.title')}</h1>
      {children}
    </main>
  );
}

/** 平台筛选：「全部」加开放中的平台；32 高胶囊，按钮命中区 44（规格 §2、§6），选中项以 aria-pressed 播报。 */
function PlatformPills({
  platforms,
  selected,
  onSelect,
  disabled,
}: {
  platforms: readonly EarningsPlatform[];
  selected: EarningsPlatform | null;
  onSelect: (platform: EarningsPlatform | null) => void;
  disabled: boolean;
}): ReactElement {
  const items: (EarningsPlatform | null)[] = [null, ...platforms];
  return (
    <div
      role="group"
      aria-label={earningsText('earnings.platform.label')}
      className="-mx-couli-4 flex flex-none gap-couli-1 overflow-x-auto px-couli-4 [scrollbar-width:none] [&>button]:flex-auto [&>button>span]:w-full [&>button[aria-pressed=false]>span]:border-transparent"
    >
      {items.map((item) => {
        const on = item === selected;
        return (
          <Chip
            key={item ?? 'all'}
            selected={on}
            disabled={disabled}
            onSelectedChange={() => {
              if (!on) onSelect(item);
            }}
          >
            {item === null ? null : (
              <img
                src={PLATFORM_ICONS[item]}
                alt=""
                aria-hidden="true"
                className="block size-4 flex-none"
              />
            )}
            {item === null ? earningsText('earnings.platform.all') : getPlatformName(item)}
          </Chip>
        );
      })}
    </div>
  );
}

/** 期间分段控件：只换显示，不重新请求。 */
function PeriodSwitch({
  selected,
  onSelect,
}: {
  selected: PeriodKey;
  onSelect: (period: PeriodKey) => void;
}): ReactElement {
  return (
    <Segmented
      aria-label={earningsText('earnings.period.label')}
      options={PERIODS.map((key) => ({
        value: key,
        label: earningsText(`earnings.period.${key}`),
      }))}
      value={selected}
      onChange={(value) => {
        const next = PERIODS.find((key) => key === value);
        if (next !== undefined) onSelect(next);
      }}
    />
  );
}

function LoadingCards(): ReactElement {
  return (
    <>
      <Skeleton width="40%" height="1.125rem" />
      {[0, 1, 2].map((index) => (
        <Card key={index} className="flex flex-col gap-couli-3">
          <Skeleton width="35%" height="1.5rem" />
          <div className="grid grid-cols-2 gap-couli-3">
            <Skeleton width="70%" height="2.75rem" />
            <Skeleton width="70%" height="2.75rem" />
          </div>
        </Card>
      ))}
    </>
  );
}

type OnNote = (name: string, hint: string) => void;

function Figures({
  onReset,
  onRetry,
  retryDisabled,
  onCompare,
  summary,
  nowMs,
  period,
  filtered,
  onNote,
}: {
  onReset: () => void;
  onRetry: () => void;
  retryDisabled: boolean;
  onCompare: (column: Column) => void;
  summary: EarningsSummary;
  /** 「今天 / 昨天」按取到数据时的上海日期判断（BR-TEXT-11）。 */
  nowMs: number;
  period: PeriodKey;
  filtered: boolean;
  onNote: OnNote;
}): ReactElement {
  const asOf = earningsText('earnings.as_of', { time: formatAsOf(summary.as_of, nowMs) });
  const empty = isEmptyPeriod(summary, period);
  function failed(column: Column | 'referral', title: string) {
    return (
      <Card key={column} as="section" padding="inline">
        <CardTitle column={column} title={title} />
        <AmountFailure onRetry={onRetry} pending={retryDisabled} />
      </Card>
    );
  }
  const estHint = earningsText('earnings.metric.est.hint');
  const creditedName = earningsText('earnings.metric.credited.name');
  const creditedHint = earningsText('earnings.metric.credited.hint');
  const countName = earningsText('earnings.metric.paid_count.name');
  const countHint = earningsText('earnings.metric.paid_count.hint');
  return (
    <>
      <div
        className={`${CAPTION} -my-couli-2 flex flex-wrap items-center gap-x-couli-2 px-couli-1 ${INLINE_ACTION}`}
      >
        <span>{asOf}</span>
        {empty ? (
          <span className="order-last w-full pb-couli-2">
            {earningsText('earnings.empty_hint', {
              period: earningsText(`earnings.period.${period}`),
            })}
          </span>
        ) : null}
        <span className={`ml-auto ${INLINE_ACTION}`}>
          <Button
            variant="text"
            aria-haspopup="dialog"
            onClick={() => onNote(earningsTexts.statistics, earningsTexts.billing)}
          >
            <span className="text-couli-text-secondary">{earningsTexts.statistics}</span>
            <QuestionIcon />
          </Button>
        </span>
      </div>
      {empty && filtered ? (
        <Button variant="secondary" fullWidth onClick={onReset}>
          {earningsTexts.filterReset}
        </Button>
      ) : null}
      {(['self', 'share'] as const).map((column) => {
        const figures = summary[column]?.[period];
        const title =
          column === 'self'
            ? earningsText('earnings.section.self')
            : earningsText('earnings.section.share');
        if (noAmounts(figures)) return failed(column, title);
        const estimate = formatFen(figures?.est_fen);
        const credited = formatFen(figures?.credited_fen);
        const size =
          estimate.length > 7 || credited.length > 7
            ? 'text-couli-title leading-couli-title'
            : 'text-couli-heading leading-couli-heading';
        const estName =
          column === 'self'
            ? earningsText('earnings.metric.est.name_self')
            : earningsText('earnings.metric.est.name_promo');
        return (
          <Card
            key={column}
            as="section"
            padding="inline"
            className="flex flex-col gap-couli-1 py-couli-1"
          >
            <CardTitle column={column} title={title}>
              <Button
                variant="text"
                aria-haspopup="dialog"
                aria-label={earningsTexts.compareColumn[column]}
                onClick={() => onCompare(column)}
              >
                <span className="text-couli-text-secondary">{earningsTexts.compare}</span>
                <ChevronIcon className="size-4 text-couli-text-secondary" />
              </Button>
            </CardTitle>
            <div className="grid grid-cols-2 divide-x divide-couli-border-subtle pb-couli-1">
              <Metric
                name={estName}
                hint={estHint}
                value={estimate}
                size={size}
                accent
                onNote={onNote}
              />
              <Metric
                name={creditedName}
                hint={creditedHint}
                value={credited}
                size={size}
                accent={false}
                onNote={onNote}
              />
            </div>
            <div className="flex min-h-11 flex-wrap items-center gap-x-couli-3 border-t border-couli-border-subtle">
              <NoteLabel name={countName} hint={countHint} onNote={onNote} />
              <span className="min-w-0 text-couli-footnote leading-couli-footnote font-couli-semibold tabular-nums [overflow-wrap:anywhere]">
                <Value text={formatPaidCount(figures?.paid_count)} />
              </span>
            </div>
          </Card>
        );
      })}
      {!summary.referral ? null : (
        <Referral
          referral={summary.referral}
          failed={failed}
          filtered={filtered}
          estHint={estHint}
          creditedName={creditedName}
          creditedHint={creditedHint}
          onNote={onNote}
        />
      )}
    </>
  );
}

const SECTION_TONES = {
  self: 'bg-couli-brand-subtle text-couli-brand-emphasis',
  share: 'bg-couli-status-success-background text-couli-status-success-text',
  referral: 'bg-couli-status-warning-background text-couli-status-warning-text',
} as const;

function CardTitle({
  column,
  title,
  children,
}: {
  column: Column | 'referral';
  title: string;
  children?: ReactNode;
}): ReactElement {
  return (
    <div
      className={`flex min-h-11 flex-wrap items-center justify-between gap-x-couli-2 ${INLINE_ACTION}`}
    >
      <h2
        tabIndex={-1}
        className={`flex min-w-0 items-center gap-couli-2 text-couli-body leading-couli-body font-couli-semibold [overflow-wrap:anywhere] ${FOCUS_RING}`}
      >
        <span
          className={`flex size-8 flex-none items-center justify-center rounded-couli-button ${SECTION_TONES[column]}`}
        >
          <svg {...ICON} className="size-5">
            {column === 'self' ? (
              <path d="M4 5h16l1 5H3l1-5ZM5 10v9h14v-9M9 19v-5h5v5" />
            ) : column === 'share' ? (
              <path d="M12 15V3m-4 4 4-4 4 4M5 11v8q0 2 2 2h10q2 0 2-2v-8" />
            ) : (
              <>
                <circle cx="9" cy="8" r="4" />
                <path d="M2 20a7 7 0 0 1 14 0M16 5a4 4 0 0 1 0 7m2 3q3 1 4 5" />
              </>
            )}
          </svg>
        </span>
        {title}
      </h2>
      {children}
    </div>
  );
}

interface NoteProps {
  name: string;
  hint: string;
  onNote: OnNote;
}

function NoteLabel({ name, hint, onNote }: NoteProps): ReactElement {
  return (
    <span className={`inline-flex min-w-0 items-center gap-couli-1 ${CAPTION}`}>
      <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
      <span className="-mx-couli-3 flex flex-none">
        <Button
          variant="icon"
          aria-label={earningsText('earnings.metric.note_label', { name })}
          aria-haspopup="dialog"
          onClick={() => onNote(name, hint)}
        >
          <QuestionIcon />
        </Button>
      </span>
    </span>
  );
}

function Metric({
  value,
  size,
  accent,
  ...note
}: NoteProps & {
  value: string;
  size: string;
  accent: boolean;
}): ReactElement {
  return (
    <div className={`flex min-w-0 flex-col ${accent ? 'pr-couli-2' : 'pl-couli-3'}`}>
      <div className="-mb-couli-1 flex min-w-0 items-center gap-couli-1">
        <svg
          {...ICON}
          className={`size-4 flex-none ${accent ? 'text-couli-brand-emphasis' : 'text-couli-status-success-text'}`}
        >
          <circle cx="12" cy="12" r="9" />
          <path d={accent ? 'M12 6v6l4 2' : 'm8 12 3 3 6-6'} />
        </svg>
        <NoteLabel {...note} />
      </div>
      <span
        className={`${AMOUNT} ${size} ${accent ? 'text-couli-rebate-text' : 'text-couli-text-primary'}`}
      >
        <Value text={value} />
      </span>
    </div>
  );
}

/** Only this and last month. Referrals never inherit the platform or period filter. */
function Referral({
  referral,
  failed,
  filtered,
  estHint,
  creditedName,
  creditedHint,
  onNote,
}: {
  referral: NonNullable<EarningsSummary['referral']>;
  failed: (column: 'referral', title: string) => ReactElement;
  filtered: boolean;
  estHint: string;
  creditedName: string;
  creditedHint: string;
  onNote: OnNote;
}): ReactElement {
  const title = earningsText('earnings.section.referral');
  if (MONTHS.every((month) => noAmounts(referral[month]))) return failed('referral', title);
  const estName = earningsText('earnings.metric.est.name_promo');
  return (
    <Card key="referral" as="section" padding="inline" className="flex flex-col py-couli-1">
      <CardTitle column="referral" title={title}>
        {filtered ? (
          <span className={CAPTION}>{earningsText('earnings.referral.platform_note')}</span>
        ) : null}
      </CardTitle>
      <p className={CAPTION}>{earningsText('earnings.referral.note')}</p>
      <table
        aria-label={title}
        className="w-full table-fixed text-right text-couli-footnote leading-couli-footnote tabular-nums [overflow-wrap:anywhere]"
      >
        <thead>
          <tr className={CAPTION}>
            <th scope="col" className="w-1/5 text-left font-couli-medium">
              {earningsTexts.month}
            </th>
            <th scope="col" className="font-couli-medium">
              <NoteLabel name={estName} hint={estHint} onNote={onNote} />
            </th>
            <th scope="col" className="font-couli-medium">
              <NoteLabel name={creditedName} hint={creditedHint} onNote={onNote} />
            </th>
          </tr>
        </thead>
        <tbody>
          {MONTHS.map((month) => (
            <tr key={month} className="border-t border-couli-border-subtle">
              <th scope="row" className="py-couli-1 text-left font-couli-medium">
                {earningsText(`earnings.period.${month}`)}
              </th>
              <td className="pl-couli-1 font-couli-semibold text-couli-rebate-text">
                <Value text={formatFen(referral[month]?.est_fen)} />
              </td>
              <td className="pl-couli-1 font-couli-semibold">
                <Value text={formatFen(referral[month]?.credited_fen)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className={`flex justify-end ${INLINE_ACTION}`}>
        <Button
          variant="text"
          aria-haspopup="dialog"
          onClick={() => onNote(earningsTexts.checkInvitation, earningsTexts.checkReferral)}
        >
          {earningsTexts.checkInvitation}
          <ChevronIcon className="size-4 flex-none" />
        </Button>
      </div>
    </Card>
  );
}

const ICON = {
  'aria-hidden': true,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

function QuestionIcon(): ReactElement {
  return (
    <svg {...ICON} className="size-3.5 text-couli-text-secondary">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5" />
      <path d="M12 8v.2" />
    </svg>
  );
}

function ChartIcon(): ReactElement {
  return (
    <svg {...ICON}>
      <path d="M4.5 19.5h15" />
      <path d="M7.5 16v-5M12 16V7M16.5 16v-3" />
    </svg>
  );
}

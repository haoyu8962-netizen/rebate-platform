// 平台资金台账（资源 fund-ledger，菜单 资金 / 平台资金台账；规格 admin-fund-dashboard.md）：「按日台账」
// 与「联盟回款」（ReceiptsTab.tsx，持 fund.cash_entry 时页头有【录入联盟回款】）两个页签。按日台账 = 资产快照列表 GET /admin/v1/asset-snapshots（快照日期区间筛选，页码分页）。
// 读要 fund.view（菜单仍只认 fund.cash_entry，只持 fund.view 时直达地址可看）；没有时本页说明无权限、
// 不发请求。金额照快照原样显示、不在页面上求和；没写快照的日子没有行。
// TODO(规划/11 §7): 台账概览卡、垫资水位（W / P / 状态）、导出 — blocked on 契约未出
import { useDataProvider } from '@refinedev/core';
import {
  Button,
  Card,
  Flex,
  Result,
  Table,
  Tabs,
  Tag,
  theme,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { Link } from 'react-router';
import { DateRangeField } from '../../components/date-range/index.ts';
import { FilterCard } from '../../components/filter-card/index.ts';
import { HelpTip } from '../../components/help-tip/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { MoneyText } from '../../components/money-text/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPage, PlannedPanel, usePlanned } from '../../components/planned/index.ts';
import {
  TABLE_CARD_STYLES,
  edgePadded,
  moneyColumn,
  tablePreset,
} from '../../components/table-preset/index.ts';
import { CONSOLE_CLOCK, type MarkerClock } from '../../components/unknown-marker/index.ts';
import { VisuallyHidden } from '../../components/visually-hidden/index.ts';
import { WHOLE_ADDRESS, useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { fundLedgerTexts as t } from '../../texts/fund-ledger.ts';
import { canSeePayouts } from '../withdrawals/model.ts';
import {
  ADDRESS_KEYS,
  EMPTY_DRAFT,
  LIST_URL,
  PAGE_SIZE,
  checkDraft,
  codeOf,
  draftDiffers,
  fenOf,
  listQuery,
  listStart,
  platformLabel,
  receivableTotal,
  tabFrom,
  type AssetSnapshot,
  type AssetSnapshotPage,
  type AssetSnapshotReceivable,
  type Draft,
  type Filters,
  type FundTab,
} from './model.ts';
import { RECEIPT_WRITE } from './receipts.ts';
import { ReceiptsTab } from './ReceiptsTab.tsx';

type ListStatus = 'loading' | 'ready' | 'failed' | 'invalid' | 'forbidden';

interface ListData {
  readonly items: readonly AssetSnapshot[];
  readonly total: number;
}

/** fund.view reads the snapshots (contract listAdminAssetSnapshots). */
export function canReadFundLedger(access: AccessControl): boolean {
  return access.can('fund.view');
}

/** The title with the parts still missing and where the balance is entered instead. */
function LedgerHeader({
  access,
  extra,
}: {
  readonly access: AccessControl;
  readonly extra?: ReactElement | undefined;
}): ReactElement {
  const { balance } = t;
  return (
    <PageHeader
      title={t.title}
      extra={extra}
      note={
        <>
          {t.notYet}
          {balance.before}
          {canSeePayouts(access) ? (
            <Link to="/withdrawals?tab=queue" state={WHOLE_ADDRESS}>
              {balance.link}
            </Link>
          ) : (
            balance.link
          )}
          {balance.after}
        </>
      }
    />
  );
}

export interface FundLedgerPageProps {
  readonly access: AccessControl;
  /** Console clock (epoch ms): today's date in the receipt entry, the unknown-result marker. */
  readonly clock?: MarkerClock | undefined;
}

export function FundLedgerPage({
  access,
  clock = CONSOLE_CLOCK,
}: FundLedgerPageProps): ReactElement {
  const planned = usePlanned('listAdminAssetSnapshots');
  if (planned) return <PlannedPage title={t.title} />;
  if (!canReadFundLedger(access))
    return (
      <Flex vertical gap={16}>
        <LedgerHeader access={access} />
        <Card>
          <Forbidden name={t.title} />
        </Card>
      </Flex>
    );
  return <LedgerTabs access={access} clock={clock} />;
}

const TAB_ADDRESS = { keys: ['tab'] } as const;

/** Both tabs read with fund.view; only the tab opened reads its list. */
function LedgerTabs({
  access,
  clock,
}: {
  readonly access: AccessControl;
  readonly clock: MarkerClock;
}): ReactElement {
  const address = useListAddress(TAB_ADDRESS);
  const [first] = useState<FundTab>(() => tabFrom(address.initial['tab']));
  const [tab, setTab] = useState<FundTab>(first);
  const [creating, setCreating] = useState(false);
  const receiptsPlanned = usePlanned('adminListUnionReceipts');
  const entryPlanned = usePlanned('adminCreateUnionReceipt');
  const changeTab = (key: string) => {
    const next = tabFrom(key);
    setTab(next);
    address.write({ tab: next === 'daily' ? undefined : next });
  };
  const entry =
    tab === 'receipts' && access.can(RECEIPT_WRITE) && !receiptsPlanned && !entryPlanned ? (
      <Button type="primary" autoInsertSpace={false} onClick={() => setCreating(true)}>
        {t.receipts.entry}
      </Button>
    ) : undefined;
  return (
    <Flex vertical gap={16}>
      <LedgerHeader access={access} extra={entry} />
      <Tabs
        activeKey={tab}
        onChange={changeTab}
        items={[
          {
            key: 'daily',
            label: t.tabs.daily,
            children: (
              <Flex vertical gap={16}>
                <FundLedgerContent restoreScroll={first === 'daily'} />
              </Flex>
            ),
          },
          {
            key: 'receipts',
            label: t.tabs.receipts,
            children: receiptsPlanned ? (
              <PlannedPanel />
            ) : (
              <ReceiptsTab
                access={access}
                clock={clock}
                creating={creating}
                onCreateClose={() => setCreating(false)}
                restoreScroll={first === 'receipts'}
              />
            ),
          },
        ]}
      />
    </Flex>
  );
}

/** The day's total, then each platform's receivable as the snapshot wrote it (contract order). */
function Receivables({
  items,
}: {
  readonly items: readonly AssetSnapshotReceivable[];
}): ReactElement {
  const { token } = theme.useToken();
  if (items.length === 0) return <>{componentsTexts.placeholder}</>;
  return (
    <Flex vertical gap={token.marginXXS}>
      <Flex justify="flex-end" gap={token.marginXS} style={{ fontWeight: token.fontWeightStrong }}>
        <span>{t.receivableTotal}</span>
        <MoneyText fen={receivableTotal(items)} />
      </Flex>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          columnGap: token.margin,
          color: token.colorTextSecondary,
          fontSize: token.fontSizeSM,
          lineHeight: token.lineHeightSM,
        }}
      >
        {items.map((item) => (
          <Flex key={item.platform} justify="space-between" gap={token.marginXXS}>
            <span>{platformLabel(item.platform)}</span>
            <MoneyText fen={fenOf(item.union_receivable_fen)} />
          </Flex>
        ))}
      </div>
    </Flex>
  );
}

const columns: TableColumnsType<AssetSnapshot> = [
  {
    key: 'date',
    title: t.columns.date,
    width: 120,
    render: (_, row) => (
      <>
        <div style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
          {row.snapshot_date}
        </div>
        {row.waiting_comparable ? null : (
          <Flex align="center">
            <Tag bordered={false} color="warning" style={{ marginInlineEnd: 0 }}>
              {t.notComparable}
            </Tag>
            <HelpTip label={t.notComparable} text={t.notComparableHint} />
          </Flex>
        )}
      </>
    ),
  },
  {
    key: 'available',
    title: t.columns.available,
    ...moneyColumn<AssetSnapshot>(),
    render: (_, row) => <MoneyText fen={fenOf(row.total_available_positive_fen)} />,
  },
  {
    key: 'negative',
    title: t.columns.negative,
    ...moneyColumn<AssetSnapshot>(),
    render: (_, row) => <MoneyText fen={fenOf(row.total_negative_fen)} />,
  },
  {
    key: 'frozen',
    title: t.columns.frozen,
    ...moneyColumn<AssetSnapshot>(),
    render: (_, row) => <MoneyText fen={fenOf(row.total_frozen_fen)} />,
  },
  {
    key: 'waiting',
    title: t.columns.waiting,
    ...moneyColumn<AssetSnapshot>('wide'),
    render: (_, row) => <MoneyText fen={fenOf(row.total_waiting_fen)} />,
  },
  {
    key: 'estimated',
    title: t.columns.estimated,
    ...moneyColumn<AssetSnapshot>(),
    render: (_, row) => <MoneyText fen={fenOf(row.total_estimated_fen)} />,
  },
  {
    // The column that takes the room left.
    key: 'receivables',
    title: t.columns.receivables,
    align: 'right',
    render: (_, row) => <Receivables items={row.receivables} />,
  },
];

function FundLedgerContent({ restoreScroll }: { readonly restoreScroll: boolean }): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const address = useListAddress({ keys: ADDRESS_KEYS });
  const [start] = useState(() => listStart(address.initial));
  const [draft, setDraft] = useState<Draft>(start.draft);
  const [draftError, setDraftError] = useState<string>();
  const [filters, setFilters] = useState<Filters>(start.filters);
  const [page, setPage] = useState(start.page);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<ListStatus>('loading');
  const [data, setData] = useState<ListData>();

  // The list: page `page` under the applied `filters`; `attempt` reads the same again.
  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<AssetSnapshotPage>({
      url: LIST_URL,
      method: 'get',
      query: listQuery(filters, page),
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
        const code = codeOf(cause);
        if (code === 10403) {
          setStatus('forbidden');
        } else if (code === 20001) {
          // 20001 (date format, or date_from after date_to): the notice goes next to the dates.
          setDraftError(t.filter.serverInvalid);
          setStatus('invalid');
        } else {
          setStatus('failed');
        }
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, filters, page, attempt]);

  // The address follows the applied range and the page, without a new history entry; it stays as
  // it was opened until the operator changes something.
  useEffect(() => {
    if (filters === start.filters && page === start.page) return;
    address.write({
      date_from: filters.dateFrom,
      date_to: filters.dateTo,
      page: page === 1 ? undefined : String(page),
    });
  }, [address, start, filters, page]);

  useRestoreScroll(restoreScroll && status === 'ready');

  const reload = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  const runQuery = () => {
    const checked = checkDraft(draft);
    if ('error' in checked) {
      setDraftError(checked.error);
      return;
    }
    setDraftError(undefined);
    setFilters(checked.filters);
    setPage(1);
    reload();
  };

  const reset = () => {
    setDraft(EMPTY_DRAFT);
    setDraftError(undefined);
    setFilters({});
    setPage(1);
    reload();
  };

  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === page) return;
    setStatus('loading');
    setPage(pagination.current);
  };

  let body: ReactElement;
  if (status === 'forbidden') {
    body = (
      <Card>
        <Forbidden name={t.title} />
      </Card>
    );
  } else if (status === 'invalid') {
    body = (
      <Card>
        <Result status="warning" title={t.invalidTitle} />
      </Card>
    );
  } else if (status === 'failed') {
    body = (
      <Card>
        <ListFailed name={t.title} onRetry={reload} />
      </Card>
    );
  } else if (data === undefined) {
    body = (
      <Card>
        <FirstLoad />
      </Card>
    );
  } else {
    body = (
      <Card styles={TABLE_CARD_STYLES}>
        {status === 'loading' ? (
          <VisuallyHidden role="status">{componentsTexts.listState.loading}</VisuallyHidden>
        ) : null}
        <Table<AssetSnapshot>
          {...tablePreset({
            total: data.total,
            pagination: { current: page, pageSize: PAGE_SIZE },
          })}
          rowKey="snapshot_date"
          columns={edgePadded(columns)}
          dataSource={data.items as AssetSnapshot[]}
          loading={delayedLoading(status === 'loading', loadingClock)}
          locale={{
            emptyText: (
              <ListEmpty
                name={t.title}
                filtered={Object.keys(filters).length > 0}
                onReset={reset}
                description={t.empty}
              />
            ),
          }}
          onChange={changePage}
        />
      </Card>
    );
  }

  return (
    <>
      <FilterCard onSubmit={runQuery} onReset={reset} dirty={draftDiffers(draft, filters)}>
        <DateRangeField
          label={t.filter.date}
          startLabel={t.filter.dateFrom}
          endLabel={t.filter.dateTo}
          value={{ start: draft.dateFrom, end: draft.dateTo }}
          onChange={({ start: dateFrom, end: dateTo }) => setDraft({ dateFrom, dateTo })}
          error={draftError}
        />
      </FilterCard>
      {body}
    </>
  );
}

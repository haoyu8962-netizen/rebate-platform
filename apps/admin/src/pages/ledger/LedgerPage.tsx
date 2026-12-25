// 余额流水（资源 ledger，菜单 资金 / 余额流水；F1-08fa 只读）：按用户 UID 读资金摘要
// （adminGetUserFundSummary）与该用户的余额流水（adminListLedgerEntries，页码分页，筛选：流水类型、
// 子类型、子户、会计日起止、业务单号）。读要 fund.view 或 user.lookup（菜单仍只认 fund.view，只持
// user.lookup 时直达地址可用）；都没有时本页说明无权限、不发请求。只读：余额不能在这里改动；标题行
// 有【导出记录】（跳 /exports），F1-08fb 起另有【导出当前筛选】：持 export 且能读本页、已查过用户时
// 才出现，点一次只发一次 POST /admin/v1/exports（resource=ledger，filters 为已生效的 user_id 与
// 筛选，不带分页，不带 Idempotency-Key 与二次验证），在途不再发；失败不自动重发，结果未知时提示先
// 到【导出记录】核对；导出不重读流水、不跳转。金额经 @couli/money 显示，不在页面上求和或重算。
// F1-08fe 只加导航：「业务单号」按 link 链到关联单据的现有后台页（link 为 null 保持纯文字，文字仍是
// biz_id）；资金摘要卡有【查看用户详情】；进页按地址 /ledger?user_id=…&ref=… 预填 UID 与业务单号并照常查询。
import { ExportOutlined, SearchOutlined } from '@ant-design/icons';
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
  theme,
  type TableColumnsType,
} from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { Link } from 'react-router';
import { FILTER_THEME } from '../../components/filter-bar/index.ts';
import { DayField } from '../../components/date-range/index.ts';
import { FilterCard, FilterField, errorIdOf } from '../../components/filter-card/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPage, usePlanned } from '../../components/planned/index.ts';
import {
  COL,
  TABLE_CARD_STYLES,
  edgePadded,
  moneyColumn,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { VisuallyHidden } from '../../components/visually-hidden/index.ts';
import { useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { ledgerTexts as t } from '../../texts/ledger.ts';
import { linkTarget, userDetailTarget } from './links.ts';
import {
  ADDRESS_ENTRY_KEYS,
  ADDRESS_KEYS,
  EMPTY_DRAFT,
  EXPORTS_URL,
  LEDGER_TYPES,
  LEDGER_URL,
  PAGE_SIZE,
  SUB_ACCOUNTS,
  beijingTime,
  addressStart,
  addressValues,
  checkDraft,
  draftDiffers,
  exportRejected,
  exportRequest,
  exportResolved,
  failureOf,
  holdKindName,
  ledgerQuery,
  ledgerTypeName,
  money,
  signedMoney,
  subAccountName,
  summaryUrl,
  type Draft,
  type DraftErrors,
  type ExportOutcome,
  type ExportTask,
  type Filters,
  type FundSummary,
  type LedgerEntry,
  type LedgerEntryPage,
} from './model.ts';

/** fund.view or user.lookup reads both operations (contract). */
export function canReadLedger(access: AccessControl): boolean {
  return access.can('fund.view') || access.can('user.lookup');
}

type SummaryState =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'ready'; readonly data: FundSummary };

type LedgerState =
  | { readonly status: 'loading'; readonly data?: LedgerEntryPage }
  | { readonly status: 'failed' }
  | { readonly status: 'invalid' }
  | { readonly status: 'ready'; readonly data: LedgerEntryPage };

function LedgerForbidden(): ReactElement {
  return (
    <Card>
      <Forbidden name={t.title} title={t.forbiddenTitle} description={t.forbiddenDescription} />
    </Card>
  );
}

export interface LedgerPageProps {
  readonly access: AccessControl;
}

export function LedgerPage({ access }: LedgerPageProps): ReactElement {
  const planned = usePlanned('adminListLedgerEntries');
  if (planned) return <PlannedPage title={t.title} />;
  if (!canReadLedger(access))
    return (
      <Flex vertical gap={16}>
        <PageHeader title={t.title} />
        <LedgerForbidden />
      </Flex>
    );
  return <LedgerContent canExport={access.can('export')} />;
}

type ExportNotice = { readonly type: 'success' | 'error' | 'warning'; readonly text: string };

function exportNotice(outcome: ExportOutcome): ExportNotice {
  switch (outcome.kind) {
    case 'created':
      return { type: 'success', text: t.export.created(outcome.id) };
    case 'forbidden':
      return { type: 'error', text: t.export.forbidden };
    case 'dateRange':
      return { type: 'error', text: t.export.dateRange };
    case 'failed':
      return { type: 'error', text: t.export.failed };
    case 'unknown':
      return { type: 'warning', text: t.export.unknown };
  }
}

function holdText(summary: FundSummary): string {
  const { blocked, hold_kinds: kinds } = summary.withdraw_block;
  if (!blocked) return t.summary.noHold;
  if (kinds.length === 0) return componentsTexts.placeholder;
  return kinds.map((kind) => holdKindName(kind)).join(t.summary.holdJoiner);
}

/** The summary as dt / dd pairs, not Descriptions: the ledger is the page's one table. */
function SummaryList({
  items,
}: {
  readonly items: readonly (readonly [string, string])[];
}): ReactElement {
  const { token } = theme.useToken();
  return (
    <dl
      style={{
        display: 'grid',
        // The first column holds the whole UID.
        gridTemplateColumns: 'minmax(0, 3fr) repeat(2, minmax(0, 2fr))',
        gap: `${token.marginXS}px ${token.margin}px`,
        margin: 0,
      }}
    >
      {items.map(([label, value]) => (
        <Flex key={label} gap={token.marginXS} align="baseline">
          <dt style={{ color: token.colorTextSecondary, margin: 0, whiteSpace: 'nowrap' }}>
            {label}
          </dt>
          <dd style={{ margin: 0, fontVariantNumeric: 'tabular-nums', wordBreak: 'break-word' }}>
            {value}
          </dd>
        </Flex>
      ))}
    </dl>
  );
}

/** Lines up with the filter in the table card below. */
const PADDED = { body: { padding: 'var(--space-4)' } } as const;

/** `first`: a time with the padding of the card's edge. */
const WIDTH = { first: 120, date: 96, type: 104, subAccount: 64 } as const;

const columns: TableColumnsType<LedgerEntry> = [
  {
    key: 'booked_at',
    title: t.columns.bookedAt,
    ...timeColumn<LedgerEntry>(),
    width: WIDTH.first,
    render: (_, row) => beijingTime(row.booked_at),
  },
  {
    key: 'accounting_date',
    title: t.columns.accountingDate,
    width: WIDTH.date,
    onCell: () => ({ style: { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } }),
    render: (_, row) => row.accounting_date,
  },
  {
    key: 'ledger_type',
    title: t.columns.ledgerType,
    width: WIDTH.type,
    render: (_, row) => ledgerTypeName(row.ledger_type),
  },
  {
    // The column that takes the room left.
    key: 'sub_type',
    title: t.columns.subType,
    onCell: () => ({ style: { wordBreak: 'break-word' } }),
    render: (_, row) => row.sub_type ?? componentsTexts.placeholder,
  },
  {
    key: 'sub_account',
    title: t.columns.subAccount,
    width: WIDTH.subAccount,
    render: (_, row) => subAccountName(row.sub_account),
  },
  {
    key: 'amount',
    title: t.columns.amount,
    ...moneyColumn<LedgerEntry>('wide'),
    render: (_, row) => signedMoney(row.amount_fen),
  },
  {
    key: 'balance_after',
    title: t.columns.balanceAfter,
    ...moneyColumn<LedgerEntry>('wide'),
    render: (_, row) =>
      row.balance_after_fen === null ? componentsTexts.placeholder : money(row.balance_after_fen),
  },
  {
    key: 'voucher',
    title: t.columns.voucher,
    width: COL.id,
    render: (_, row) => <IdText value={row.voucher.uniq_key} />,
  },
  {
    key: 'biz_id',
    title: t.columns.bizId,
    width: COL.id,
    render: (_, row) => {
      const target = row.link === null ? undefined : linkTarget(row.link);
      // No copy button: the cell holds one link at most (F1-08fe).
      return (
        <IdText value={row.voucher.biz_id} to={target?.to} state={target?.state} copyable={false} />
      );
    },
  },
];

function LedgerContent({ canExport }: { readonly canExport: boolean }): ReactElement {
  const loadingClock = useLoadingClock();
  const getProvider = useDataProvider();
  const { token } = theme.useToken();
  const ids = {
    uid: useId(),
    ledgerType: useId(),
    subType: useId(),
    subAccount: useId(),
    dateFrom: useId(),
    dateTo: useId(),
    ref: useId(),
  };
  // 后台体验 X-1: the queried user, filters and page live in the address. A new entry (【查看凭证】 of
  // 调账与核销: user_id and ref) takes only those two as the starting query; coming back (back,
  // reload) takes everything the page wrote there.
  const address = useListAddress({ keys: ADDRESS_KEYS, entryKeys: ADDRESS_ENTRY_KEYS });
  const [start] = useState(() => addressStart(address.initial));
  const [uidDraft, setUidDraft] = useState(start.userId ?? '');
  const [uidError, setUidError] = useState<string>();
  const [userId, setUserId] = useState<string | undefined>(start.userId);
  // Bumped by every 【查询】 of the UID form: both reads start afresh, earlier answers are dropped.
  const [generation, setGeneration] = useState(0);
  const [forbidden, setForbidden] = useState(false);
  const [summary, setSummary] = useState<SummaryState>({ status: 'loading' });
  const [summaryAttempt, setSummaryAttempt] = useState(0);
  const [ledger, setLedger] = useState<LedgerState>({ status: 'loading' });
  const [ledgerAttempt, setLedgerAttempt] = useState(0);
  const [draft, setDraft] = useState<Draft>(start.draft);
  const [draftErrors, setDraftErrors] = useState<DraftErrors>({});
  const [filters, setFilters] = useState<Filters>(start.filters);
  const [page, setPage] = useState(start.page);
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState<ExportNotice>();
  const exportingRef = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const writeAddress = address.write;
  useEffect(() => {
    writeAddress(addressValues(userId, filters, page));
  }, [writeAddress, userId, filters, page]);
  useRestoreScroll(ledger.status === 'ready');

  // The fund summary of the queried user; `summaryAttempt` reads it again (【重试】).
  useEffect(() => {
    if (userId === undefined) return undefined;
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<FundSummary>({ url: summaryUrl(userId), method: 'get' }).then(
      (response) => {
        if (current) setSummary({ status: 'ready', data: response.data });
      },
      (cause: unknown) => {
        if (!current) return;
        const failure = failureOf(cause);
        if (failure === 'uid') {
          // user_id rejected (unknown, malformed, of another app): nothing of it stays on screen.
          setUidError(t.uid.unknown);
          setUserId(undefined);
        } else if (failure === 'forbidden') setForbidden(true);
        else setSummary({ status: 'failed' });
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, userId, generation, summaryAttempt]);

  // The ledger of the queried user: page `page` under the applied `filters`; `ledgerAttempt`
  // reads the same again (filter 【查询】【重置】, 【重试】).
  useEffect(() => {
    if (userId === undefined) return undefined;
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<LedgerEntryPage>({
      url: LEDGER_URL,
      method: 'get',
      query: ledgerQuery(userId, filters, page),
    }).then(
      (response) => {
        if (current) setLedger({ status: 'ready', data: response.data });
      },
      (cause: unknown) => {
        if (!current) return;
        const failure = failureOf(cause);
        // A failed read never keeps the rows of an earlier answer on screen.
        if (failure === 'uid') {
          // user_id rejected (unknown, malformed, of another app): nothing of it stays on screen.
          setUidError(t.uid.unknown);
          setUserId(undefined);
        } else if (failure === 'forbidden') setForbidden(true);
        else setLedger(failure === 'invalid' ? { status: 'invalid' } : { status: 'failed' });
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, userId, generation, filters, page, ledgerAttempt]);

  const queryUser = () => {
    const value = uidDraft.trim();
    if (value === '') {
      setUidError(t.uid.required);
      return;
    }
    setUidError(undefined);
    setForbidden(false);
    setExportResult(undefined);
    setUserId(value);
    setGeneration((count) => count + 1);
    setSummary({ status: 'loading' });
    setLedger({ status: 'loading' });
    setDraft(EMPTY_DRAFT);
    setDraftErrors({});
    setFilters({});
    setPage(1);
  };

  const rereadLedger = () => {
    setLedger((previous) =>
      previous.status === 'ready'
        ? { status: 'loading', data: previous.data }
        : { status: 'loading' },
    );
    setLedgerAttempt((count) => count + 1);
  };

  const applyFilters = () => {
    const checked = checkDraft(draft);
    if ('errors' in checked) {
      setDraftErrors(checked.errors);
      return;
    }
    setDraftErrors({});
    setFilters(checked.filters);
    setPage(1);
    rereadLedger();
  };

  const resetFilters = () => {
    setDraft(EMPTY_DRAFT);
    setDraftErrors({});
    setFilters({});
    setPage(1);
    rereadLedger();
  };

  const retrySummary = () => {
    setSummary({ status: 'loading' });
    setSummaryAttempt((count) => count + 1);
  };

  const changePage = (next: number) => {
    if (next === page) return;
    setLedger((previous) =>
      previous.status === 'ready'
        ? { status: 'loading', data: previous.data }
        : { status: 'loading' },
    );
    setPage(next);
  };

  // One click, one POST: the ref stops a second click before the disabled state renders; a failure
  // is never resent (the endpoint has no Idempotency-Key, every call is a new task).
  const createExport = async (user: string) => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    setExportResult(undefined);
    const custom = getProvider().custom;
    let outcome: ExportOutcome;
    try {
      if (custom === undefined) throw new Error('Missing custom data provider');
      const response = await custom<ExportTask>({
        url: EXPORTS_URL,
        method: 'post',
        payload: exportRequest(user, filters),
      });
      outcome = exportResolved(response.data);
    } catch (cause) {
      outcome = exportRejected(cause);
    }
    exportingRef.current = false;
    if (!alive.current) return;
    setExporting(false);
    setExportResult(exportNotice(outcome));
  };

  const exportAction =
    canExport && userId !== undefined && !forbidden ? (
      <Button
        icon={<ExportOutlined aria-hidden />}
        disabled={exporting}
        loading={exporting}
        onClick={() => void createExport(userId)}
      >
        {t.export.action}
      </Button>
    ) : null;

  const header = (
    <>
      <PageHeader
        title={t.title}
        extra={
          <Flex align="center" gap={16}>
            <Link to="/exports">{t.exportsEntry}</Link>
            {exportAction}
          </Flex>
        }
      />
      {exportResult === undefined ? null : (
        <Alert
          type={exportResult.type}
          showIcon
          closable
          message={exportResult.text}
          onClose={() => setExportResult(undefined)}
        />
      )}
    </>
  );

  const uidErrorId = errorIdOf(ids.uid);
  const uidForm = (
    <ConfigProvider theme={FILTER_THEME}>
      <Form layout="vertical" onFinish={queryUser}>
        <Form.Item
          label={t.uid.label}
          htmlFor={ids.uid}
          style={{ marginBottom: 0 }}
          {...(uidError === undefined
            ? {}
            : { validateStatus: 'error', help: <span id={uidErrorId}>{uidError}</span> })}
        >
          <Flex gap={8}>
            <Input
              id={ids.uid}
              value={uidDraft}
              placeholder={t.uid.placeholder}
              {...(uidError === undefined
                ? {}
                : { 'aria-invalid': true, 'aria-describedby': uidErrorId })}
              style={{ maxWidth: 360 }}
              onChange={(event) => setUidDraft(event.target.value)}
            />
            <Button type="primary" htmlType="submit" icon={<SearchOutlined aria-hidden />}>
              {componentsTexts.filterBar.submit}
            </Button>
          </Flex>
        </Form.Item>
      </Form>
    </ConfigProvider>
  );

  if (userId === undefined)
    return (
      <Flex vertical gap={16}>
        {header}
        <Card styles={PADDED}>{uidForm}</Card>
        <Card>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.uid.before} />
        </Card>
      </Flex>
    );

  if (forbidden)
    return (
      <Flex vertical gap={16}>
        {header}
        <Card styles={PADDED}>{uidForm}</Card>
        <LedgerForbidden />
      </Flex>
    );

  const userDetail = userDetailTarget(userId);
  let summaryBody: ReactElement;
  if (summary.status === 'loading') {
    summaryBody = <FirstLoad rows={2} />;
  } else if (summary.status === 'failed') {
    summaryBody = <ListFailed name={t.summary.title} onRetry={retrySummary} />;
  } else {
    const data = summary.data;
    summaryBody = (
      <SummaryList
        items={[
          [t.summary.userId, data.user_id],
          [t.summary.available, money(data.available_fen)],
          [t.summary.frozen, money(data.frozen_fen)],
          [t.summary.negativeSince, data.negative_since ?? componentsTexts.placeholder],
          [t.summary.withdrawn, money(data.withdrawn_fen)],
          [t.summary.block, holdText(data)],
        ]}
      />
    );
  }

  const dayField = (field: 'dateFrom' | 'dateTo') => (
    <FilterField label={t.filter[field]} htmlFor={ids[field]} error={draftErrors[field]}>
      <DayField
        id={ids[field]}
        value={draft[field]}
        describedBy={draftErrors[field] === undefined ? undefined : errorIdOf(ids[field])}
        onChange={(day) => setDraft((previous) => ({ ...previous, [field]: day }))}
      />
    </FilterField>
  );

  // Its own form, apart from the UID one: Enter in a text box submits it.
  const filterForm = (
    <FilterCard
      as="form"
      onSubmit={applyFilters}
      onReset={resetFilters}
      dirty={draftDiffers(draft, filters)}
    >
      <FilterField label={t.filter.ref} htmlFor={ids.ref}>
        <Input
          id={ids.ref}
          value={draft.ref}
          placeholder={t.filter.refPlaceholder}
          onChange={(event) => {
            const value = event.target.value;
            setDraft((previous) => ({ ...previous, ref: value }));
          }}
        />
      </FilterField>
      <FilterField label={t.filter.ledgerType} htmlFor={ids.ledgerType}>
        <Select
          id={ids.ledgerType}
          value={draft.ledgerType}
          placeholder={t.filter.all}
          allowClear
          virtual={false}
          options={LEDGER_TYPES.map((code) => ({ value: code, label: ledgerTypeName(code) }))}
          onChange={(value) => setDraft((previous) => ({ ...previous, ledgerType: value }))}
        />
      </FilterField>
      <FilterField label={t.filter.subType} htmlFor={ids.subType}>
        <Input
          id={ids.subType}
          value={draft.subType}
          placeholder={t.filter.subTypePlaceholder}
          onChange={(event) => {
            const value = event.target.value;
            setDraft((previous) => ({ ...previous, subType: value }));
          }}
        />
      </FilterField>
      <FilterField label={t.filter.subAccount} htmlFor={ids.subAccount}>
        <Select
          id={ids.subAccount}
          value={draft.subAccount}
          placeholder={t.filter.all}
          allowClear
          virtual={false}
          options={SUB_ACCOUNTS.map((code) => ({ value: code, label: subAccountName(code) }))}
          onChange={(value) => setDraft((previous) => ({ ...previous, subAccount: value }))}
        />
      </FilterField>
      {dayField('dateFrom')}
      {dayField('dateTo')}
    </FilterCard>
  );

  let ledgerBody: ReactElement;
  if (ledger.status === 'failed') {
    ledgerBody = <ListFailed name={t.title} onRetry={rereadLedger} />;
  } else if (ledger.status === 'invalid') {
    ledgerBody = <Result status="warning" title={t.list.invalid} />;
  } else if (ledger.data === undefined) {
    ledgerBody = (
      <div style={{ padding: 'var(--space-4)' }}>
        <FirstLoad />
      </div>
    );
  } else {
    const data = ledger.data;
    ledgerBody = (
      <>
        {ledger.status === 'loading' ? (
          <VisuallyHidden role="status">{componentsTexts.listState.loading}</VisuallyHidden>
        ) : null}
        <Table<LedgerEntry>
          {...tablePreset({
            total: data.total,
            pagination: { current: page, pageSize: PAGE_SIZE, onChange: changePage },
          })}
          rowKey="entry_id"
          columns={edgePadded(columns)}
          dataSource={data.items}
          loading={delayedLoading(ledger.status === 'loading', loadingClock)}
          locale={{
            emptyText: (
              <ListEmpty
                name={t.title}
                filtered={Object.keys(filters).length > 0}
                onReset={resetFilters}
              />
            ),
          }}
        />
      </>
    );
  }

  return (
    <Flex vertical gap={16}>
      {header}
      <Card styles={PADDED}>
        <Flex vertical gap={16}>
          <Flex justify="space-between" align="flex-end" gap={16} wrap>
            <div style={{ flex: '1 1 320px' }}>{uidForm}</div>
            <Flex align="center" style={{ minHeight: token.controlHeight }}>
              <Link to={userDetail.to} state={userDetail.state}>
                {t.summary.viewUser}
              </Link>
            </Flex>
          </Flex>
          {summaryBody}
        </Flex>
      </Card>
      {filterForm}
      <Card styles={TABLE_CARD_STYLES}>{ledgerBody}</Card>
    </Flex>
  );
}

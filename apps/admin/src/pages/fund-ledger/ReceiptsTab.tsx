// 「联盟回款」页签：回款记录 GET /admin/v1/union-receipts（平台、回款日期区间筛选，页码分页，fund.view），
// 持 fund.cash_entry 时可【录入联盟回款】（按钮在页头）与逐条【红冲】。已红冲的记录留在列表里，金额照原样。
// 成功后重新读取列表；提交结果未知过的，页签顶部提示先核对。
import { Alert, Button, Flex, Select, theme, type TableColumnsType } from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { DateRangeField } from '../../components/date-range/index.ts';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { MoneyText } from '../../components/money-text/index.ts';
import {
  COL,
  ROW_ACTION,
  actionsColumn,
  moneyColumn,
} from '../../components/table-preset/index.ts';
import {
  UnknownMarkerBanner,
  useMarkerAccount,
  type MarkerClock,
} from '../../components/unknown-marker/index.ts';
import { usePlanned } from '../../components/planned/index.ts';
import { useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { fundLedgerTexts } from '../../texts/fund-ledger.ts';
import { pageFrom, pageParam } from '../pay-orders/model.ts';
import { PagedCard, usePagedRead } from '../pay-orders/PagedList.tsx';
import { checkDraft, fenOf, platformLabel } from './model.ts';
import { ReceiptCreateDialog } from './ReceiptCreateDialog.tsx';
import { ReceiptReverseDialog } from './ReceiptReverseDialog.tsx';
import {
  PLATFORMS,
  RECEIPTS_URL,
  RECEIPT_KEYS,
  RECEIPT_MARKER,
  RECEIPT_WRITE,
  accountLabel,
  beijingTime,
  methodLabel,
  money,
  searchable,
  type PlatformCode,
  type UnionReceipt,
} from './receipts.ts';
import { useMistypedDays } from './useMistypedDays.ts';

const t = fundLedgerTexts.receipts;

interface Applied {
  readonly platform?: PlatformCode;
  readonly dateFrom?: string;
  readonly dateTo?: string;
}
interface Draft {
  readonly platform: PlatformCode | undefined;
  readonly dateFrom: string;
  readonly dateTo: string;
}
const EMPTY: Draft = { platform: undefined, dateFrom: '', dateTo: '' };

function applied(draft: Draft): { readonly filters: Applied } | { readonly error: string } {
  const checked = checkDraft(draft);
  if ('error' in checked) return checked;
  return {
    filters: {
      ...(draft.platform === undefined ? {} : { platform: draft.platform }),
      ...checked.filters,
    },
  };
}

function params(filters: Applied): Record<string, string> {
  return {
    ...(filters.platform === undefined ? {} : { platform: filters.platform }),
    ...(filters.dateFrom === undefined ? {} : { date_from: filters.dateFrom }),
    ...(filters.dateTo === undefined ? {} : { date_to: filters.dateTo }),
  };
}

const ADDRESS = { keys: RECEIPT_KEYS } as const;

interface Notice {
  readonly type: 'success' | 'warning';
  readonly text: string;
}
const CHECK_NOW: Notice = { type: 'warning', text: fundLedgerTexts.write.checkNow };

export interface ReceiptsTabProps {
  readonly access: AccessControl;
  readonly clock: MarkerClock;
  /** 【录入联盟回款】 of the page header is open. */
  readonly creating: boolean;
  readonly onCreateClose: () => void;
  /** This tab was shown first: its rows put the scroll position back after a return. */
  readonly restoreScroll?: boolean;
}

export function ReceiptsTab({
  access,
  clock,
  creating,
  onCreateClose,
  restoreScroll = false,
}: ReceiptsTabProps): ReactElement {
  const { token } = theme.useToken();
  const platformId = useId();
  const account = useMarkerAccount();
  const address = useListAddress(ADDRESS);
  const [start] = useState(() => {
    const draft: Draft = {
      platform: PLATFORMS.find((item) => item === address.initial['receipt_platform']),
      dateFrom: address.initial['receipt_from'] ?? '',
      dateTo: address.initial['receipt_to'] ?? '',
    };
    const checked = applied(draft);
    return 'error' in checked
      ? { draft: EMPTY, filters: {} as Applied, page: 1 }
      : { draft, filters: checked.filters, page: pageFrom(address.initial['receipt_page']) };
  });
  const [draft, setDraft] = useState<Draft>(start.draft);
  const [draftError, setDraftError] = useState<string>();
  const [filters, setFilters] = useState<Applied>(start.filters);
  const read = usePagedRead<UnionReceipt>(RECEIPTS_URL, params(filters), start.page);
  useEffect(() => {
    if (filters === start.filters && read.page === start.page) return;
    address.write({
      receipt_platform: filters.platform,
      receipt_from: filters.dateFrom,
      receipt_to: filters.dateTo,
      receipt_page: pageParam(read.page),
    });
  }, [address, start, filters, read.page]);
  useRestoreScroll(restoreScroll && read.status === 'ready');

  const canWrite = access.can(RECEIPT_WRITE);
  const reversePlanned = usePlanned('adminReverseUnionReceipt');
  const [reversing, setReversing] = useState<UnionReceipt>();
  const [notice, setNotice] = useState<Notice>();
  const mistyped = useMistypedDays<'dateFrom' | 'dateTo'>();
  // While the list is read again its rows are the earlier ones: no reversal from them.
  const rereading = read.status !== 'ready';

  const runQuery = () => {
    const wrong = mistyped.take();
    if (wrong.size > 0) {
      setDraft((previous) => ({
        ...previous,
        ...(wrong.has('dateFrom') ? { dateFrom: '' } : {}),
        ...(wrong.has('dateTo') ? { dateTo: '' } : {}),
      }));
      setDraftError(fundLedgerTexts.filter.dateInvalid);
      return;
    }
    const checked = applied(draft);
    if ('error' in checked) {
      setDraftError(checked.error);
      return;
    }
    setDraftError(undefined);
    setFilters(checked.filters);
    read.restart();
  };
  const reset = () => {
    mistyped.forget();
    setDraft(EMPTY);
    setDraftError(undefined);
    setFilters({});
    read.restart();
  };

  const secondary = { fontSize: token.fontSizeSM, color: token.colorTextSecondary } as const;
  /** Who and when, on two lines. */
  const byAt = (name: string | null, iso: string | null): ReactElement => (
    <Flex vertical>
      <span>{name ?? componentsTexts.placeholder}</span>
      <span style={{ ...secondary, fontVariantNumeric: 'tabular-nums' }}>{beijingTime(iso)}</span>
    </Flex>
  );

  const columns: TableColumnsType<UnionReceipt> = [
    {
      key: 'date',
      title: t.columns.date,
      width: 112,
      onCell: () => ({ style: { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } }),
      render: (_, row) => row.receipt_date,
    },
    {
      key: 'platform',
      title: t.columns.platform,
      width: 136,
      render: (_, row) => (
        <Flex vertical>
          <span>{platformLabel(row.platform)}</span>
          <span style={secondary}>{accountLabel(row.cash_account)}</span>
        </Flex>
      ),
    },
    {
      key: 'amount',
      title: t.columns.amount,
      ...moneyColumn<UnionReceipt>('wide'),
      render: (_, row) => <MoneyText fen={fenOf(row.amount_fen)} />,
    },
    {
      key: 'voucher',
      title: t.columns.voucher,
      width: COL.id,
      render: (_, row) => (
        <Flex vertical>
          <IdText value={row.voucher_id} />
          <span style={secondary}>{methodLabel(row.method)}</span>
        </Flex>
      ),
    },
    {
      key: 'created',
      title: t.columns.created,
      width: 152,
      render: (_, row) => byAt(row.created_by_name, row.created_at),
    },
    {
      key: 'reversed',
      title: t.columns.reversed,
      width: 152,
      render: (_, row) =>
        row.reversed_at === null
          ? componentsTexts.placeholder
          : byAt(row.reversed_by_name, row.reversed_at),
    },
    {
      // The column that takes the room left.
      key: 'note',
      title: t.columns.note,
      onCell: () => ({ style: { overflowWrap: 'anywhere' } }),
      render: (_, row) =>
        row.note === null || row.note === '' ? componentsTexts.placeholder : row.note,
    },
    ...(canWrite
      ? [
          {
            key: 'actions',
            title: t.columns.actions,
            ...actionsColumn<UnionReceipt>(1, (row) => (
              <Button
                {...ROW_ACTION}
                danger
                autoInsertSpace={false}
                aria-label={t.reverseOf(row.receipt_id)}
                {...(row.reversed_at === null ? {} : { title: t.alreadyReversed })}
                disabled={rereading || reversePlanned || row.reversed_at !== null}
                onClick={() => {
                  setNotice(undefined);
                  setReversing(row);
                }}
              >
                {t.reverseEntry}
              </Button>
            )),
          },
        ]
      : []),
  ];

  const noteTyped = ({ target }: { readonly target: EventTarget }) => {
    const label = target instanceof HTMLInputElement ? target.getAttribute('aria-label') : null;
    if (label === t.filter.dateFrom) mistyped.note('dateFrom', target);
    if (label === t.filter.dateTo) mistyped.note('dateTo', target);
  };
  const filter = (
    <div onChange={noteTyped}>
      <FilterCard
        onSubmit={runQuery}
        onReset={reset}
        dirty={
          draft.platform !== filters.platform ||
          draft.dateFrom !== (filters.dateFrom ?? '') ||
          draft.dateTo !== (filters.dateTo ?? '')
        }
      >
        <FilterField label={t.filter.platform} htmlFor={platformId}>
          <Select<PlatformCode, { readonly label: string; readonly value: PlatformCode }>
            id={platformId}
            {...searchable}
            value={draft.platform ?? null}
            allowClear
            virtual={false}
            placeholder={t.filter.all}
            options={PLATFORMS.map((item) => ({ value: item, label: platformLabel(item) }))}
            onChange={(value: PlatformCode | undefined) =>
              setDraft((previous) => ({ ...previous, platform: value ?? undefined }))
            }
          />
        </FilterField>
        <DateRangeField
          label={t.filter.date}
          startLabel={t.filter.dateFrom}
          endLabel={t.filter.dateTo}
          value={{ start: draft.dateFrom, end: draft.dateTo }}
          onChange={({ start: dateFrom, end: dateTo }) => {
            if (dateFrom !== draft.dateFrom) mistyped.forget('dateFrom');
            if (dateTo !== draft.dateTo) mistyped.forget('dateTo');
            setDraft((previous) => ({ ...previous, dateFrom, dateTo }));
          }}
          error={draftError}
        />
      </FilterCard>
    </div>
  );

  return (
    <Flex vertical gap={16}>
      <UnknownMarkerBanner scope={{ page: RECEIPT_MARKER, account }} />
      {notice === undefined ? null : (
        <Alert
          type={notice.type}
          showIcon
          closable
          role={notice.type === 'warning' ? 'alert' : 'status'}
          message={notice.text}
          onClose={() => setNotice(undefined)}
        />
      )}
      <PagedCard<UnionReceipt>
        read={read}
        filter={filter}
        name={t.name}
        rowKey="receipt_id"
        columns={columns}
        filtered={Object.keys(filters).length > 0}
        onReset={reset}
      />
      {creating && canWrite ? (
        <ReceiptCreateDialog
          clock={clock}
          onClose={onCreateClose}
          onCreated={(receipt) => {
            onCreateClose();
            setNotice({ type: 'success', text: t.created(money(receipt.amount_fen)) });
            read.restart();
          }}
          onCheck={() => {
            onCreateClose();
            setNotice(CHECK_NOW);
            // Without conditions, so that a recorded entry is among the rows.
            reset();
          }}
        />
      ) : null}
      {reversing === undefined ? null : (
        <ReceiptReverseDialog
          key={reversing.receipt_id}
          receipt={reversing}
          clock={clock}
          onClose={() => setReversing(undefined)}
          onReversed={(receipt) => {
            setReversing(undefined);
            setNotice({ type: 'success', text: t.reversedDone(money(receipt.amount_fen)) });
            read.reload();
          }}
          onStale={(text) => {
            setReversing(undefined);
            setNotice({ type: 'warning', text });
            read.reload();
          }}
          onCheck={() => {
            setReversing(undefined);
            setNotice(CHECK_NOW);
            read.reload();
          }}
        />
      )}
    </Flex>
  );
}

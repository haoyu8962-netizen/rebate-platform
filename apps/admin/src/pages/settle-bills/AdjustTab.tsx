// 「结算补差」页签：入账后正差的补差候选 GET /admin/v1/settle-adjustments（候选状态、补差批次筛选，页码
// 分页，fund.settle_adjust 或 fund.view）。接口只给逐条候选、没有批次列表，所以批准 / 驳回放在待处理的行上，
// 作用于这一行所在的整个批次（AdjustDecisionDialog）。【生成补差候选】在页头。参考差额照契约原样显示、
// 不在列表里求和。批准结果按子订单分类留在页签顶部，直到关闭或下一次操作。
import { Alert, Button, Flex, Input, Select, theme, type TableColumnsType } from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { FilterCard, FilterField, errorIdOf } from '../../components/filter-card/index.ts';
import { HelpTip } from '../../components/help-tip/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { MoneyText } from '../../components/money-text/index.ts';
import { usePlanned } from '../../components/planned/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  COL,
  ROW_ACTION,
  actionsColumn,
  moneyColumn,
  timeColumn,
} from '../../components/table-preset/index.ts';
import {
  UnknownMarkerBanner,
  useMarkerAccount,
  type MarkerClock,
} from '../../components/unknown-marker/index.ts';
import { FROM_LIST, useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { fundLedgerTexts } from '../../texts/fund-ledger.ts';
import { settleBillsTexts } from '../../texts/settle-bills.ts';
import { UUID, pageFrom, pageParam } from '../pay-orders/model.ts';
import { PagedCard, usePagedRead } from '../pay-orders/PagedList.tsx';
import {
  ADJUSTMENTS_URL,
  ADJUST_KEYS,
  ADJUST_MARKER,
  ADJUST_STATUS,
  ADJUST_STATUSES,
  ADJUST_WRITE,
  adjustStatusLabel,
  adjustStatusParts,
  approvedLines,
  type SettleAdjustment,
  type SettleAdjustmentStatus,
} from './adjust.ts';
import { AdjustDecisionDialog } from './AdjustDecisionDialog.tsx';
import { AdjustRunDialog } from './AdjustRunDialog.tsx';
import { beijingTime, fenOf, roleLabel } from './model.ts';

const t = settleBillsTexts.adjust;

interface Applied {
  readonly status?: SettleAdjustmentStatus;
  readonly batchId?: string;
}
interface Draft {
  readonly status: SettleAdjustmentStatus | undefined;
  readonly batchId: string;
}
const EMPTY: Draft = { status: undefined, batchId: '' };

/** The conditions of the draft; undefined when the batch number is not a whole id. */
function applied(draft: Draft): Applied | undefined {
  const batchId = draft.batchId.trim();
  if (batchId !== '' && !UUID.test(batchId)) return undefined;
  return {
    ...(draft.status === undefined ? {} : { status: draft.status }),
    ...(batchId === '' ? {} : { batchId }),
  };
}

const params = (filters: Applied): Record<string, string> => ({
  ...(filters.status === undefined ? {} : { status: filters.status }),
  ...(filters.batchId === undefined ? {} : { batch_id: filters.batchId }),
});

const ADDRESS = { keys: ADJUST_KEYS } as const;

interface Notice {
  readonly type: 'success' | 'warning' | 'info';
  readonly title: string;
  readonly lines?: readonly string[];
}

export interface AdjustTabProps {
  readonly access: AccessControl;
  readonly clock: MarkerClock;
  /** 【生成补差候选】 of the page header is open. */
  readonly running: boolean;
  readonly onRunClose: () => void;
  /** This tab was shown first: its rows put the scroll position back after a return. */
  readonly restoreScroll?: boolean;
}

export function AdjustTab({
  access,
  clock,
  running,
  onRunClose,
  restoreScroll = false,
}: AdjustTabProps): ReactElement {
  const { token } = theme.useToken();
  const ids = { status: useId(), batch: useId() };
  const account = useMarkerAccount();
  const address = useListAddress(ADDRESS);
  const [start] = useState(() => {
    const draft: Draft = {
      status: ADJUST_STATUSES.find((item) => item === address.initial['adjust_status']),
      batchId: address.initial['adjust_batch'] ?? '',
    };
    const filters = applied(draft);
    return filters === undefined
      ? { draft: EMPTY, filters: {} as Applied, page: 1 }
      : { draft, filters, page: pageFrom(address.initial['adjust_page']) };
  });
  const [draft, setDraft] = useState<Draft>(start.draft);
  const [batchError, setBatchError] = useState<string>();
  const [filters, setFilters] = useState<Applied>(start.filters);
  const read = usePagedRead<SettleAdjustment>(ADJUSTMENTS_URL, params(filters), start.page);
  useEffect(() => {
    if (filters === start.filters && read.page === start.page) return;
    address.write({
      adjust_status: filters.status,
      adjust_batch: filters.batchId,
      adjust_page: pageParam(read.page),
    });
  }, [address, start, filters, read.page]);
  useRestoreScroll(restoreScroll && read.status === 'ready');

  const canWrite = access.can(ADJUST_WRITE);
  const approvePlanned = usePlanned('adminApproveSettleAdjustBatch');
  const rejectPlanned = usePlanned('adminRejectSettleAdjustBatch');
  const [deciding, setDeciding] = useState<{
    readonly decision: 'approve' | 'reject';
    readonly batchId: string;
  }>();
  const [notice, setNotice] = useState<Notice>();
  // While the list is read again its rows are the earlier ones: no decision from them.
  const rereading = read.status !== 'ready';

  const runQuery = () => {
    const next = applied(draft);
    if (next === undefined) {
      setBatchError(t.filter.batchInvalid);
      return;
    }
    setBatchError(undefined);
    setFilters(next);
    read.restart();
  };
  const reset = () => {
    setDraft(EMPTY);
    setBatchError(undefined);
    setFilters({});
    read.restart();
  };
  /** Closes the decision dialog, says what happened and reads the list again. */
  const finish = (next: Notice) => {
    setDeciding(undefined);
    setNotice(next);
    read.reload();
  };
  const checkNow: Notice = { type: 'warning', title: fundLedgerTexts.write.checkNow };

  const secondary = { fontSize: token.fontSizeSM, color: token.colorTextSecondary } as const;
  const linksOrders = access.can('order.view');

  const columns: TableColumnsType<SettleAdjustment> = [
    {
      key: 'batch',
      title: t.columns.batch,
      width: 152,
      render: (_, row) => (
        <Flex vertical>
          <IdText value={row.batch_id} />
          <span style={{ ...secondary, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
            {beijingTime(row.created_at)}
          </span>
        </Flex>
      ),
    },
    {
      key: 'order',
      title: t.columns.order,
      width: COL.id,
      render: (_, row) => (
        <Flex vertical>
          <IdText
            value={row.order_id}
            {...(linksOrders
              ? { to: `/orders/${encodeURIComponent(row.order_id)}`, state: FROM_LIST }
              : {})}
          />
          <span style={secondary}>{t.seq(row.settle_seq)}</span>
        </Flex>
      ),
    },
    {
      key: 'user',
      title: t.columns.user,
      width: 152,
      render: (_, row) =>
        row.user === null ? (
          t.platformRow
        ) : (
          <Flex vertical>
            <IdText value={row.user.user_id} />
            <span style={secondary}>
              {[row.role === null ? '' : roleLabel(row.role), row.user.phone_masked ?? '']
                .filter((part) => part !== '')
                .join(' ')}
            </span>
          </Flex>
        ),
    },
    {
      key: 'diff',
      title: (
        <span style={{ whiteSpace: 'nowrap' }}>
          {t.columns.diff}
          <HelpTip label={t.columns.diff} text={t.diffHelp} />
        </span>
      ),
      ...moneyColumn<SettleAdjustment>(),
      render: (_, row) => <MoneyText fen={fenOf(row.diff_fen)} />,
    },
    {
      key: 'status',
      title: t.columns.status,
      width: 128,
      render: (_, row) => {
        const { label, detail } = adjustStatusParts(row.status);
        return (
          <Flex vertical gap={4} align="flex-start">
            <StatusTag
              value={row.status}
              mapping={{ [row.status]: { ...ADJUST_STATUS[row.status], label } }}
            />
            {detail === undefined ? null : <span style={secondary}>{detail}</span>}
            {row.rights_waiting ? <span style={secondary}>{t.rightsWaiting}</span> : null}
          </Flex>
        );
      },
    },
    {
      // The column that takes the room left.
      key: 'reason',
      title: t.columns.reason,
      onCell: () => ({ style: { overflowWrap: 'anywhere' } }),
      render: (_, row) =>
        row.reason === null || row.reason === '' ? componentsTexts.placeholder : row.reason,
    },
    {
      key: 'decided',
      title: t.columns.decided,
      ...timeColumn<SettleAdjustment>(),
      render: (_, row) => (
        <span {...(row.approver_id === null ? {} : { title: t.approver(row.approver_id) })}>
          {beijingTime(row.decided_at)}
        </span>
      ),
    },
    ...(canWrite
      ? [
          {
            key: 'actions',
            title: t.columns.actions,
            ...actionsColumn<SettleAdjustment>(2, (row) => {
              if (row.status !== 'pending') return componentsTexts.placeholder;
              const open = (decision: 'approve' | 'reject') => () => {
                setNotice(undefined);
                setDeciding({ decision, batchId: row.batch_id });
              };
              return (
                <>
                  <Button
                    {...ROW_ACTION}
                    autoInsertSpace={false}
                    aria-label={t.actionOf(t.approveEntry, row.batch_id)}
                    disabled={rereading || approvePlanned}
                    onClick={open('approve')}
                  >
                    {t.approveEntry}
                  </Button>
                  <Button
                    {...ROW_ACTION}
                    danger
                    autoInsertSpace={false}
                    aria-label={t.actionOf(t.rejectEntry, row.batch_id)}
                    disabled={rereading || rejectPlanned}
                    onClick={open('reject')}
                  >
                    {t.rejectEntry}
                  </Button>
                </>
              );
            }),
          },
        ]
      : []),
  ];

  const filter = (
    <FilterCard
      onSubmit={runQuery}
      onReset={reset}
      dirty={draft.status !== filters.status || draft.batchId.trim() !== (filters.batchId ?? '')}
    >
      <FilterField label={t.filter.status} htmlFor={ids.status}>
        <Select<SettleAdjustmentStatus>
          id={ids.status}
          value={draft.status ?? null}
          allowClear
          virtual={false}
          placeholder={t.filter.all}
          options={ADJUST_STATUSES.map((item) => ({ value: item, label: adjustStatusLabel(item) }))}
          onChange={(value: SettleAdjustmentStatus | undefined) =>
            setDraft((previous) => ({ ...previous, status: value ?? undefined }))
          }
        />
      </FilterField>
      <FilterField label={t.filter.batch} htmlFor={ids.batch} error={batchError}>
        <Input
          id={ids.batch}
          value={draft.batchId}
          allowClear
          autoComplete="off"
          placeholder={t.filter.batchPlaceholder}
          {...(batchError === undefined
            ? {}
            : { 'aria-invalid': true, 'aria-describedby': errorIdOf(ids.batch) })}
          onChange={(event) => {
            const batchId = event.target.value;
            setDraft((previous) => ({ ...previous, batchId }));
          }}
          onPressEnter={runQuery}
        />
      </FilterField>
    </FilterCard>
  );

  return (
    <Flex vertical gap={16}>
      <UnknownMarkerBanner scope={{ page: ADJUST_MARKER, account }} />
      {notice === undefined ? null : (
        <Alert
          type={notice.type}
          showIcon
          closable
          role={notice.type === 'warning' ? 'alert' : 'status'}
          message={notice.title}
          description={notice.lines?.map((line) => (
            <div key={line}>{line}</div>
          ))}
          onClose={() => setNotice(undefined)}
        />
      )}
      <PagedCard<SettleAdjustment>
        read={read}
        filter={filter}
        name={t.name}
        rowKey="id"
        columns={columns}
        filtered={Object.keys(filters).length > 0}
        onReset={reset}
      />
      {running && canWrite ? (
        <AdjustRunDialog
          clock={clock}
          onClose={onRunClose}
          onSubmitted={() => {
            onRunClose();
            setNotice({ type: 'info', title: t.submitted });
            read.reload();
          }}
          onCheck={() => {
            onRunClose();
            setNotice(checkNow);
            read.reload();
          }}
        />
      ) : null}
      {deciding === undefined ? null : (
        <AdjustDecisionDialog
          key={`${deciding.batchId}:${deciding.decision}`}
          decision={deciding.decision}
          batchId={deciding.batchId}
          clock={clock}
          onClose={() => setDeciding(undefined)}
          onApproved={(data) =>
            finish({
              type: 'success',
              title: t.approved.title(data.batch_id),
              lines: approvedLines(data),
            })
          }
          onRejected={(data) => finish({ type: 'success', title: t.rejected(data.rejected_count) })}
          onStale={(text) => finish({ type: 'warning', title: text })}
          onCheck={() => finish(checkNow)}
        />
      )}
    </Flex>
  );
}

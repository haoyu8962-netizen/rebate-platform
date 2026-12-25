// 「调账单」页签（adminListAdjustments）：状态 / 原因 / 用户 ID 筛选（契约只有这三项，AND），页码分页，
// 行【详情】打开调账单详情抽屉（adminGetAdjustment）。持 fund.adjust 时已生效、非红冲单、未被红冲的行与
// 详情另有【红冲】（F1-08cb，ReverseDialog）；成功或 20902 后列表与打开着的详情重新读取，提示交给页面。
// 页面的 `version` 变了（新建调账生效）也重新读取；每次列表读有了回答都告诉页面（`onListRead`，带上读成功
// 与否）。页面的 `resetSeq` 变了（新建调账结果未知后【去列表核对】，F1-08cr）时筛选与页码回到第一页全量再读；
// 在那之后才挂载的列表直接从第一页全量起步，不先按地址里的条件读。
// 红冲结果未知时【去列表核对】关对话框并重新读取。持 fund.adjust 时待批准（系统预填）的行与详情另有
// 【批准】（F1-08cc，ApproveDialog：批准并短信验证 / 驳回）；成功、20902、结果未定后读回已不是待批准，或结果
// 未知时【去列表核对】，都关对话框并重新读取列表与打开着的详情。
import { ReloadOutlined } from '@ant-design/icons';
import {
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
  Tag,
  Typography,
  theme,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { FILTER_THEME } from '../../components/filter-bar/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { plannedButtonProps, usePlanned } from '../../components/planned/index.ts';
import { useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import { adjustmentsTexts } from '../../texts/adjustments.ts';
import { ApproveDialog } from './ApproveDialog.tsx';
import { DetailDrawer, type DetailState } from './DetailDrawer.tsx';
import { voucherOf } from './links.ts';
import { ReverseDialog } from './ReverseDialog.tsx';
import {
  ADJUSTMENTS_ADDRESS_KEYS,
  ADJUSTMENTS_URL,
  EMPTY_DRAFT,
  PAGE_SIZE,
  REASONS,
  STATUSES,
  adjustmentUrl,
  adjustmentsAddress,
  adjustmentsQuery,
  adjustmentsStart,
  beijingTime,
  clearedStart,
  codeOf,
  directionLabel,
  fieldsOf,
  filtersOf,
  money,
  reasonLabel,
  statusColor,
  statusLabel,
  type Adjustment,
  type AdjustmentDetail,
  type AdjustmentPage,
  type AdjustmentStatus,
  type Draft,
  type Filters,
  type ReasonCode,
} from './model.ts';
import { useRead } from './useRead.ts';
import { reversible, type Executed, type Rejection } from './write.ts';
import type { LedgerPrefill } from '../ledger/prefill.ts';

const t = adjustmentsTexts.adjustments;

/**
 * F1-08cz: column widths in CSS px, cell padding included (middle size): an id shows its 8
 * characters and the copy button, 原因 its longest name and 创建时间 the time to the second on one
 * line, 操作 its three links side by side. The table scrolls by their sum.
 * F1-08czb: 金额 fits ¥99,999,999.99 inside its 16px padding (about 100–112px of text by font,
 * hence 128); the 24px come from the three id columns (8 characters and the copy button take about
 * 95px, 100 left inside). 创建时间 keeps 164 (F1-08cr: shown whole beside 操作 at 1280) and the sum
 * stays 1138.
 */
const WIDTHS = {
  id: 116,
  user: 116,
  direction: 56,
  amount: 128,
  reason: 144,
  status: 76,
  created: 164,
  reversal: 72,
  creator: 116,
  actions: 150,
} as const;
const TABLE_WIDTH = Object.values(WIDTHS).reduce((sum, width) => sum + width, 0);

/** A prompt of the page after a write (success, or the original reversed meanwhile). */
export interface Notice {
  readonly type: 'success' | 'warning';
  /** One element per line (the new form id, then the available balance before / after). */
  readonly lines: readonly string[];
  /**
   * The voucher a success wrote (F1-08fe): 【查看凭证】 opens 余额流水 for its user and biz_id.
   * Left out when nothing was written (warnings, a cancelled write-off).
   */
  readonly voucher?: LedgerPrefill;
}

export interface AdjustmentsTabProps {
  /** fund.adjust: 【红冲】 and 【批准】 entries. */
  readonly canAdjust: boolean;
  /** adminCreateAdjustment is still planned: the entries are greyed out. */
  readonly planned: boolean;
  /** Bumped by the page after a write: the list (and an open detail) is read again. */
  readonly version: number;
  /** The page's injected clock: the moment of the result-unknown marker (F1-08at). */
  readonly clock: MarkerClock;
  readonly onNotice: (notice: Notice) => void;
  /** The list read for `version` has answered: `ok` true when it was read, false when it failed. */
  readonly onListRead?: (version: number, ok: boolean) => void;
  /**
   * Bumped by the page on 【去列表核对】 of a new adjustment (F1-08cr): the conditions and the page go
   * back to page 1 without conditions, read together with the bumped `version` (one read). A list
   * mounted after a bump (resetSeq > 0) starts there instead of from the address. Default 0.
   */
  readonly resetSeq?: number;
  /** adjust_id whose detail opens with the tab (F1-08fe: 余额流水「关联单据」). */
  readonly initialDetail?: string;
}

interface Reversal {
  readonly item: Adjustment;
  /** The 【红冲】 that opened the dialog (focus goes back to it on cancel). */
  readonly trigger: HTMLElement;
}

interface Approval {
  readonly item: Adjustment;
  /** The 【批准】 that opened the dialog (focus goes back to it on cancel). */
  readonly trigger: HTMLElement;
}

export function AdjustmentsTab({
  canAdjust,
  planned,
  version,
  onNotice,
  onListRead,
  initialDetail,
  clock,
  resetSeq = 0,
}: AdjustmentsTabProps): ReactElement {
  const loadingClock = useLoadingClock();
  const { token } = theme.useToken();
  const ids = { status: useId(), reason: useId(), user: useId() };
  // 后台体验 X-1: conditions, page and the open form live in the address (read back on return).
  const address = useListAddress({ keys: ADJUSTMENTS_ADDRESS_KEYS });
  const [start] = useState(() => {
    const at = adjustmentsStart(address.initial);
    return resetSeq > 0 ? clearedStart(at) : at;
  });
  const [draft, setDraft] = useState<Draft>(start.draft);
  const [filters, setFilters] = useState<Filters>(start.filters);
  const [page, setPage] = useState(start.page);
  // F1-08cr: a new `resetSeq` clears the conditions and the page while rendering (before any
  // effect), so the read that goes with the page's bumped `version` is already page 1 without
  // conditions. The open detail stays; the address follows through the effect below.
  const [resetSeen, setResetSeen] = useState(resetSeq);
  if (resetSeq !== resetSeen) {
    setResetSeen(resetSeq);
    setDraft(EMPTY_DRAFT);
    setFilters({});
    setPage(1);
  }
  const [attempt, setAttempt] = useState(0);
  /** The form shown in the detail drawer (undefined: closed). */
  const [target, setTarget] = useState<string | undefined>(initialDetail ?? start.detail);
  /** Bumped on every open and retry of the drawer: each one is a new read. */
  const [detailAttempt, setDetailAttempt] = useState(0);
  /** The open reversal dialog (undefined: closed). */
  const [reversal, setReversal] = useState<Reversal>();
  /** The open approval dialog (undefined: closed). */
  const [approval, setApproval] = useState<Approval>();
  const approvePlanned = usePlanned('adminApproveAdjustment');
  const rejectPlanned = usePlanned('adminRejectAdjustment');
  const entryPlanned = approvePlanned && rejectPlanned;

  // Both reads are also repeated whenever the page bumps `version` (attempt + version grows).
  const list = useRead<AdjustmentPage>(
    ADJUSTMENTS_URL,
    adjustmentsQuery(filters, page),
    attempt + version,
  );
  const detail = useRead<AdjustmentDetail>(
    target === undefined ? undefined : adjustmentUrl(target),
    undefined,
    detailAttempt + version,
  );

  const writeAddress = address.write;
  useEffect(() => {
    writeAddress(adjustmentsAddress(filters, page, target));
  }, [writeAddress, filters, page, target]);
  useRestoreScroll(list.status === 'ready');

  /** The answer of the current list read: true read, false failed, undefined not yet. */
  const answered = list.status === 'ready' ? true : list.status === 'failed' ? false : undefined;
  useEffect(() => {
    if (answered !== undefined) onListRead?.(version, answered);
  }, [answered, version, onListRead]);

  const reload = () => setAttempt((value) => value + 1);
  /** After a reversal (or a 20902): the list and the open detail are read again. */
  const refresh = () => {
    reload();
    setDetailAttempt((value) => value + 1);
  };
  const openReverse = (item: Adjustment, trigger: HTMLElement) => setReversal({ item, trigger });
  const cancelReverse = () => {
    const trigger = reversal?.trigger;
    setReversal(undefined);
    if (trigger?.isConnected === true) trigger.focus();
  };
  const reversed = (executed: Executed) => {
    setReversal(undefined);
    const w = adjustmentsTexts.write;
    onNotice({
      type: 'success',
      lines: [
        w.reversed(executed.adjustment.adjust_id),
        w.reversedBefore(money(executed.available_before_fen)),
        w.reversedAfter(money(executed.available_after_fen)),
      ],
      voucher: voucherOf(executed),
    });
    refresh();
  };
  const stale = () => {
    setReversal(undefined);
    onNotice({ type: 'warning', lines: [adjustmentsTexts.write.errors.alreadyReversed] });
    refresh();
  };
  /** 【去列表核对】 of a reversal whose result is unknown. */
  const checkReverse = () => {
    cancelReverse();
    refresh();
  };
  const openApprove = (item: Adjustment, trigger: HTMLElement) => setApproval({ item, trigger });
  const cancelApprove = (uncertain: boolean) => {
    const trigger = approval?.trigger;
    setApproval(undefined);
    if (uncertain) refresh();
    if (trigger?.isConnected === true) trigger.focus();
  };
  const approved = (executed: Executed) => {
    setApproval(undefined);
    const w = adjustmentsTexts.write;
    onNotice({
      type: 'success',
      lines: [
        adjustmentsTexts.approve.approved(
          executed.adjustment.adjust_id,
          money(executed.adjustment.amount_fen),
        ),
        w.createdBefore(money(executed.available_before_fen)),
        w.createdAfter(money(executed.available_after_fen)),
      ],
    });
    refresh();
  };
  const rejected = (rejection: Rejection) => {
    setApproval(undefined);
    onNotice({
      type: 'success',
      lines: [adjustmentsTexts.approve.rejected(rejection.adjustment.adjust_id)],
    });
    refresh();
  };
  const approvalStale = () => {
    setApproval(undefined);
    onNotice({ type: 'warning', lines: [adjustmentsTexts.approve.errors.stale] });
    refresh();
  };
  /** 【去列表核对】 of a decision whose result is unknown. */
  const checkApprove = () => {
    cancelApprove(false);
    refresh();
  };
  const openForm = (adjustId: string) => {
    setTarget(adjustId);
    setDetailAttempt((value) => value + 1);
  };

  const runQuery = () => {
    setFilters(filtersOf(draft));
    setPage(1);
    reload();
  };
  const reset = () => {
    setDraft(EMPTY_DRAFT);
    setFilters({});
    setPage(1);
    reload();
  };
  const changePage = (pagination: TablePaginationConfig) => {
    if (pagination.current === undefined || pagination.current === page) return;
    setPage(pagination.current);
  };

  let detailState: DetailState = { status: 'loading' };
  if (detail.status === 'ready') detailState = { status: 'ready', data: detail.data.adjustment };
  else if (detail.status === 'failed') {
    const errorCode = codeOf(detail.cause);
    if (errorCode === 20001 && fieldsOf(detail.cause).includes('adjust_id'))
      detailState = { status: 'missing' };
    else if (errorCode === 10403) detailState = { status: 'forbidden' };
    else detailState = { status: 'failed' };
  }

  const nowrap = { whiteSpace: 'nowrap' } as const;
  const amount = { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } as const;
  const c = t.columns;

  // F1-08cz: every column has its own width and the table scrolls by their sum (WIDTHS, 1138), with
  // 操作 fixed on the right as in the other tables. On a 1440 screen the table fits and does not
  // scroll. On a 1280 screen it scrolls sideways: 操作 stays on the right (antd shades its left edge
  // while there is more to the left of it), and scrolled to the end it covers no column.
  const columns: TableColumnsType<Adjustment> = [
    // 后台体验 X-2: ids show their first 8 characters (the cell's text is still the full id), so
    // the status and the actions fit a 1280 screen.
    {
      key: 'id',
      title: c.id,
      width: WIDTHS.id,
      render: (_, row) => <IdText value={row.adjust_id} />,
    },
    {
      key: 'user',
      title: c.user,
      width: WIDTHS.user,
      render: (_, row) => <IdText value={row.user_id} />,
    },
    {
      key: 'direction',
      title: c.direction,
      width: WIDTHS.direction,
      render: (_, row) => <span style={nowrap}>{directionLabel(row.direction)}</span>,
    },
    {
      key: 'amount',
      title: c.amount,
      width: WIDTHS.amount,
      align: 'right',
      render: (_, row) => <span style={amount}>{money(row.amount_fen)}</span>,
    },
    {
      key: 'reason',
      title: c.reason,
      width: WIDTHS.reason,
      render: (_, row) => <span style={nowrap}>{reasonLabel(row.reason_code)}</span>,
    },
    {
      key: 'status',
      title: c.status,
      width: WIDTHS.status,
      render: (_, row) => (
        <Tag color={statusColor(row.status)} style={{ marginInlineEnd: 0 }}>
          {statusLabel(row.status)}
        </Tag>
      ),
    },
    // F1-08cr: 创建时间 right after 状态 (with the middle size below) so that it is shown whole, beside
    // the fixed 操作 column, on a 1280 screen.
    {
      key: 'created',
      title: c.created,
      width: WIDTHS.created,
      render: (_, row) => <span style={nowrap}>{beijingTime(row.created_at)}</span>,
    },
    {
      key: 'reversal',
      title: c.reversal,
      width: WIDTHS.reversal,
      render: (_, row) =>
        row.reversed_by_adjust_id === null ? (
          adjustmentsTexts.dash
        ) : (
          <Tag color="warning" style={{ marginInlineEnd: 0 }}>
            {t.reversed}
          </Tag>
        ),
    },
    {
      key: 'creator',
      title: c.creator,
      width: WIDTHS.creator,
      render: (_, row) =>
        row.created_by === null ? adjustmentsTexts.system : <IdText value={row.created_by} />,
    },
    {
      key: 'actions',
      title: c.actions,
      width: WIDTHS.actions,
      fixed: 'right',
      render: (_, row) => (
        <Flex gap={4} wrap={false}>
          <Button
            type="link"
            size="small"
            autoInsertSpace={false}
            onClick={() => openForm(row.adjust_id)}
          >
            {t.detailEntry}
          </Button>
          {canAdjust && reversible(row) ? (
            <Button
              type="link"
              size="small"
              danger
              autoInsertSpace={false}
              {...plannedButtonProps(planned)}
              onClick={(event) => openReverse(row, event.currentTarget)}
            >
              {t.reverseEntry}
            </Button>
          ) : null}
          {canAdjust && row.status === 'PENDING' ? (
            <Button
              type="link"
              size="small"
              autoInsertSpace={false}
              {...plannedButtonProps(entryPlanned)}
              onClick={(event) => openApprove(row, event.currentTarget)}
            >
              {t.approveEntry}
            </Button>
          ) : null}
        </Flex>
      ),
    },
  ];

  const loading = list.status === 'loading' || list.status === 'idle';
  const rows = list.status === 'ready' || list.status === 'loading' ? list.data : undefined;

  let body: ReactElement;
  if (list.status === 'failed' && codeOf(list.cause) === 10403) {
    body = (
      <Result
        status="403"
        title={adjustmentsTexts.forbidden}
        subTitle={adjustmentsTexts.forbiddenDescription}
      />
    );
  } else if (list.status === 'failed') {
    body = (
      <Result
        status="error"
        title={t.failed}
        subTitle={t.failedDescription}
        extra={
          <Button type="primary" icon={<ReloadOutlined aria-hidden />} onClick={reload}>
            {adjustmentsTexts.retry}
          </Button>
        }
      />
    );
  } else if (rows === undefined) {
    body = (
      <Flex
        align="center"
        gap={8}
        style={{
          padding: `${token.paddingSM}px ${token.padding}px`,
          borderBottom: `${token.lineWidth}px ${token.lineType} ${token.colorBorderSecondary}`,
        }}
      >
        <Typography.Text type="secondary" role="status">
          {t.loading}
        </Typography.Text>
      </Flex>
    );
  } else {
    body = (
      <Table<Adjustment>
        rowKey="adjust_id"
        size="middle"
        columns={columns}
        dataSource={rows.items}
        loading={delayedLoading(loading, loadingClock)}
        scroll={{ x: TABLE_WIDTH }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={<Typography.Text>{t.empty}</Typography.Text>}
            />
          ),
        }}
        pagination={{
          current: page,
          pageSize: PAGE_SIZE,
          total: rows.total,
          showSizeChanger: false,
          showTotal: (total) => adjustmentsTexts.total(total),
          style: { paddingInline: token.padding },
        }}
        onChange={changePage}
      />
    );
  }

  return (
    <Flex vertical gap={16}>
      <Card>
        <ConfigProvider theme={FILTER_THEME}>
          <Form layout="vertical" component="div">
            <Flex wrap gap={16} align="flex-end">
              <Form.Item label={t.filter.status} htmlFor={ids.status} style={{ marginBottom: 0 }}>
                <Select<AdjustmentStatus>
                  id={ids.status}
                  value={draft.status ?? null}
                  allowClear
                  virtual={false}
                  placeholder={adjustmentsTexts.all}
                  style={{ width: 160 }}
                  options={STATUSES.map((value) => ({ value, label: statusLabel(value) }))}
                  onChange={(value: AdjustmentStatus | undefined) =>
                    setDraft((previous) => ({ ...previous, status: value ?? undefined }))
                  }
                />
              </Form.Item>
              <Form.Item label={t.filter.reason} htmlFor={ids.reason} style={{ marginBottom: 0 }}>
                <Select<ReasonCode>
                  id={ids.reason}
                  value={draft.reasonCode ?? null}
                  allowClear
                  virtual={false}
                  placeholder={adjustmentsTexts.all}
                  style={{ width: 200 }}
                  options={REASONS.map((value) => ({ value, label: reasonLabel(value) }))}
                  onChange={(value: ReasonCode | undefined) =>
                    setDraft((previous) => ({ ...previous, reasonCode: value ?? undefined }))
                  }
                />
              </Form.Item>
              <Form.Item label={t.filter.user} htmlFor={ids.user} style={{ marginBottom: 0 }}>
                <Input
                  id={ids.user}
                  value={draft.userId}
                  allowClear
                  style={{ width: 320 }}
                  onChange={(event) => {
                    const value = event.target.value;
                    setDraft((previous) => ({ ...previous, userId: value }));
                  }}
                  onPressEnter={runQuery}
                />
              </Form.Item>
              <Flex gap={8}>
                <Button onClick={reset}>{adjustmentsTexts.reset}</Button>
                <Button type="primary" onClick={runQuery}>
                  {adjustmentsTexts.query}
                </Button>
              </Flex>
            </Flex>
          </Form>
        </ConfigProvider>
      </Card>
      <Card styles={{ body: { padding: 0 } }}>
        <div aria-busy={loading}>{body}</div>
      </Card>
      <DetailDrawer
        open={target !== undefined}
        state={detailState}
        onClose={() => setTarget(undefined)}
        onRetry={() => setDetailAttempt((value) => value + 1)}
        onOpenForm={openForm}
        {...(canAdjust ? { onReverse: openReverse, onApprove: openApprove } : {})}
        planned={planned}
        approvePlanned={entryPlanned}
      />
      {reversal === undefined ? null : (
        <ReverseDialog
          key={reversal.item.adjust_id}
          item={reversal.item}
          clock={clock}
          planned={planned}
          onClose={cancelReverse}
          onReversed={reversed}
          onStale={stale}
          onCheck={checkReverse}
        />
      )}
      {approval === undefined ? null : (
        <ApproveDialog
          key={approval.item.adjust_id}
          item={approval.item}
          clock={clock}
          approvePlanned={approvePlanned}
          rejectPlanned={rejectPlanned}
          onClose={cancelApprove}
          onApproved={approved}
          onRejected={rejected}
          onStale={approvalStale}
          onCheck={checkApprove}
        />
      )}
    </Flex>
  );
}

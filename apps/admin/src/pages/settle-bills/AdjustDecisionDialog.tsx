// 补差批次的【批准】【驳回】（adminApproveSettleAdjustBatch / adminRejectSettleAdjustBatch，
// fund.settle_adjust，Idempotency-Key，不做二次验证，BR-FUND-09 ②）：一次处理整个批次，不能只处理其中
// 几条。打开时重新读取这个批次全部待处理的候选（超过一页就读完），数量与参考差额都以这次读到的为准，
// 没读到不能提交。批准不带金额：服务端逐单重算，结果交回页签显示。批准途中有子订单失败时服务端答 5xx，
// 已成功的保留，【重试】用同一个键只补没成功的（结果未知后的处理见 fund-ledger/useKeyedWrite）。
import { Alert, Button, Descriptions, Flex, Table, Typography } from 'antd';
import { useState, type ReactElement } from 'react';
import { DIALOG, NoteField } from '../../components/dialog/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad } from '../../components/list-state/index.ts';
import { MoneyText } from '../../components/money-text/index.ts';
import { COL, moneyColumn, tablePreset } from '../../components/table-preset/index.ts';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { codePointLength } from '../../text-length.ts';
import { componentsTexts } from '../../texts/components.ts';
import { settleBillsTexts } from '../../texts/settle-bills.ts';
import { KeyedWriteModal } from '../fund-ledger/KeyedWriteModal.tsx';
import { refusalText } from '../fund-ledger/receipts.ts';
import { useKeyedWrite } from '../fund-ledger/useKeyedWrite.ts';
import { useReadAll } from '../fund-ledger/useReadAll.ts';
import {
  ADJUSTMENTS_URL,
  ADJUST_MARKER,
  REASON_MAX,
  decideUrl,
  summaryOf,
  type BatchApproved,
  type BatchRejected,
  type SettleAdjustment,
} from './adjust.ts';
import { codeOf, fenOf, fieldsOf, roleLabel } from './model.ts';

const a = settleBillsTexts.adjust;
const t = a.decide;

const CONFLICT = 20902;
/** Candidates shown at a time. */
const SHOWN_ROWS = 5;
const TABLE_WIDTH = 640;

export interface AdjustDecisionDialogProps {
  readonly decision: 'approve' | 'reject';
  readonly batchId: string;
  readonly clock: MarkerClock;
  readonly onClose: () => void;
  readonly onApproved: (data: BatchApproved) => void;
  readonly onRejected: (data: BatchRejected) => void;
  /** Decided meanwhile, or gone: the list says so and is read again. */
  readonly onStale: (text: string) => void;
  /** 【去列表核对】 while the result is unknown. */
  readonly onCheck: () => void;
}

export function AdjustDecisionDialog({
  decision,
  batchId,
  clock,
  onClose,
  onApproved,
  onRejected,
  onStale,
  onCheck,
}: AdjustDecisionDialogProps): ReactElement {
  const approving = decision === 'approve';
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  // Every pending candidate of the batch, all pages of it.
  const pending = useReadAll<SettleAdjustment>(
    ADJUSTMENTS_URL,
    { status: 'pending', batch_id: batchId },
    'id',
    attempt,
  );
  const write = useKeyedWrite<BatchApproved | BatchRejected>({
    page: ADJUST_MARKER,
    clock,
    onDone: (data) => {
      if ('results' in data) onApproved(data);
      else onRejected(data);
    },
    onRefused: (cause) => {
      const fields = fieldsOf(cause);
      if (codeOf(cause) === CONFLICT) onStale(a.stale);
      else if (fields.includes('batch_id')) onStale(a.missing);
      else {
        if (fields.includes('reason')) setReasonError(t.reasonRejected);
        return false;
      }
      return true;
    },
  });

  const summary = pending.status === 'ready' ? summaryOf(pending.rows) : undefined;
  const nothing = summary?.rows === 0;
  const submit = () => {
    if (summary === undefined || nothing) return;
    const url = decideUrl(batchId, decision);
    if (approving) {
      write.submit({ url, payload: {} });
      return;
    }
    // Sent as typed: only a reason of nothing but blanks counts as none.
    if (reason.trim() === '') return setReasonError(t.reasonRequired);
    if (codePointLength(reason) > REASON_MAX) return setReasonError(t.reasonLong);
    setReasonError(undefined);
    write.submit({ url, payload: { reason } });
  };
  const atField = fieldsOf(write.refusal).includes('reason');

  return (
    <KeyedWriteModal
      title={approving ? t.approveTitle : t.rejectTitle}
      width={DIALOG.table}
      write={write}
      submitText={approving ? t.approve : t.reject}
      danger={!approving}
      canSubmit={summary !== undefined && !nothing}
      dirty={reason !== ''}
      refusal={write.refusal === undefined || atField ? undefined : refusalText(write.refusal)}
      onSubmit={submit}
      // Closing then reads the list again: its rows are out of date.
      onClose={nothing ? () => onStale(a.stale) : onClose}
      onCheck={onCheck}
    >
      <Descriptions
        size="small"
        column={1}
        items={[
          {
            key: 'batch',
            label: t.batch,
            children: <IdText value={batchId} full copyable={!write.unknown} />,
          },
          {
            key: 'scope',
            label: t.scope,
            children:
              summary !== undefined
                ? t.scopeOf(summary.orders, summary.rows)
                : pending.status === 'failed'
                  ? '—'
                  : t.reading,
          },
          {
            key: 'members',
            label: t.members,
            children: (
              <Typography.Text strong>
                <MoneyText fen={summary?.membersFen ?? null} />
              </Typography.Text>
            ),
          },
          {
            key: 'platform',
            label: t.platform,
            children: <MoneyText fen={summary?.platformFen ?? null} />,
          },
        ]}
      />
      {pending.status === 'failed' ? (
        <Alert
          type="error"
          showIcon
          message={componentsTexts.listState.failed(a.name)}
          action={
            <Button
              size="small"
              autoInsertSpace={false}
              onClick={() => setAttempt((value) => value + 1)}
            >
              {componentsTexts.listState.retry}
            </Button>
          }
        />
      ) : pending.status !== 'ready' ? (
        <FirstLoad />
      ) : nothing ? (
        <Alert type="info" showIcon message={t.nothing} />
      ) : (
        <Flex vertical gap={8}>
          <Typography.Text strong>{t.rows}</Typography.Text>
          <PendingTable rows={pending.rows} locked={write.unknown} />
        </Flex>
      )}
      {summary !== undefined && summary.waitingOrders > 0 ? (
        <Alert type="warning" showIcon message={t.waiting(summary.waitingOrders)} />
      ) : null}
      <Alert
        type="warning"
        showIcon
        role="note"
        message={approving ? t.approveConsequence : t.rejectConsequence}
      />
      {approving ? null : (
        <NoteField
          label={t.reason}
          required
          placeholder={t.reasonPlaceholder}
          value={reason}
          max={REASON_MAX}
          count={codePointLength}
          error={reasonError}
          disabled={write.busy}
          locked={write.unknown}
          onChange={(value) => {
            setReason(value);
            setReasonError(undefined);
          }}
        />
      )}
    </KeyedWriteModal>
  );
}

function PendingTable({
  rows,
  locked,
}: {
  readonly rows: readonly SettleAdjustment[];
  /** The result is unknown: only the two buttons of the dialog can be pressed. */
  readonly locked: boolean;
}): ReactElement {
  return (
    <Table<SettleAdjustment>
      {...tablePreset({
        minWidth: TABLE_WIDTH,
        pagination: rows.length > SHOWN_ROWS ? { pageSize: SHOWN_ROWS, disabled: locked } : false,
      })}
      size="small"
      rowKey="id"
      dataSource={[...rows]}
      columns={[
        {
          key: 'order',
          title: a.columns.order,
          width: COL.id,
          render: (_, row) => <IdText value={row.order_id} copyable={!locked} />,
        },
        {
          key: 'user',
          title: a.columns.user,
          render: (_, row) =>
            row.user === null
              ? a.platformRow
              : [row.role === null ? '' : roleLabel(row.role), row.user.phone_masked ?? '']
                  .filter((part) => part !== '')
                  .join(' '),
        },
        {
          key: 'diff',
          title: a.columns.diff,
          ...moneyColumn<SettleAdjustment>(),
          render: (_, row) => <MoneyText fen={fenOf(row.diff_fen)} />,
        },
        {
          key: 'waiting',
          title: a.columns.rights,
          width: 136,
          render: (_, row) => (row.rights_waiting ? a.rightsWaiting : componentsTexts.placeholder),
        },
      ]}
    />
  );
}

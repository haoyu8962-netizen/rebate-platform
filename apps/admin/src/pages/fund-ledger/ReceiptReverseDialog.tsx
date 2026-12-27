// 联盟回款【红冲】（adminReverseUnionReceipt，fund.cash_entry，Idempotency-Key，不做二次验证，
// BR-FUND-20 细则「联盟回款凭证」）：整笔、每条一次，金额只读、请求体只有原因。没有单条读接口，打开时按
// 「平台 + 回款日期」重新读列表取回这一条，对话框里的金额以这次读到的为准；读不到时不能提交，读到已被
// 红冲或 20902 时交回列表。结果未知后的处理见 useKeyedWrite。
import { Alert, Button, Descriptions, Typography } from 'antd';
import { useState, type ReactElement } from 'react';
import { DIALOG, NoteField } from '../../components/dialog/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { codePointLength } from '../../text-length.ts';
import { componentsTexts } from '../../texts/components.ts';
import { fundLedgerTexts } from '../../texts/fund-ledger.ts';
import { useRead } from '../adjustments/useRead.ts';
import { KeyedWriteModal } from './KeyedWriteModal.tsx';
import { codeOf, platformLabel } from './model.ts';
import {
  READ_MAX,
  REASON_MAX,
  RECEIPTS_URL,
  RECEIPT_MARKER,
  accountLabel,
  money,
  refusalText,
  rejectedFields,
  reverseUrl,
  type ReceiptReverseRequest,
  type UnionReceipt,
  type UnionReceiptPage,
  type UnionReceiptResult,
} from './receipts.ts';
import { useKeyedWrite } from './useKeyedWrite.ts';

const t = fundLedgerTexts.receipts.reverse;
const r = fundLedgerTexts.receipts;

const CONFLICT = 20902;

export interface ReceiptReverseDialogProps {
  readonly receipt: UnionReceipt;
  readonly clock: MarkerClock;
  readonly onClose: () => void;
  readonly onReversed: (receipt: UnionReceipt) => void;
  /** It was reversed meanwhile, or it is gone: the list says so and is read again. */
  readonly onStale: (text: string) => void;
  /** 【去列表核对】 while the result is unknown. */
  readonly onCheck: () => void;
}

export function ReceiptReverseDialog({
  receipt,
  clock,
  onClose,
  onReversed,
  onStale,
  onCheck,
}: ReceiptReverseDialogProps): ReactElement {
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const read = useRead<UnionReceiptPage>(
    RECEIPTS_URL,
    {
      page: 1,
      page_size: READ_MAX,
      platform: receipt.platform,
      date_from: receipt.receipt_date,
      date_to: receipt.receipt_date,
    },
    attempt,
  );
  const fresh =
    read.status === 'ready'
      ? read.data.items.find((item) => item.receipt_id === receipt.receipt_id)
      : undefined;
  const reversedMeanwhile = fresh !== undefined && fresh.reversed_at !== null;

  const write = useKeyedWrite<UnionReceiptResult>({
    page: RECEIPT_MARKER,
    clock,
    onDone: (data) => onReversed(data.receipt),
    onRefused: (cause) => {
      const fields = rejectedFields(cause);
      if (codeOf(cause) === CONFLICT) onStale(r.stale);
      else if (fields.includes('receipt_id')) onStale(r.missing);
      else {
        if (fields.includes('reason')) setReasonError(t.reasonRejected);
        return false;
      }
      return true;
    },
  });

  const submit = () => {
    if (fresh === undefined) return;
    const text = reason.trim();
    if (text === '') return setReasonError(t.reasonRequired);
    if (codePointLength(text) > REASON_MAX) return setReasonError(t.reasonLong);
    setReasonError(undefined);
    const payload: ReceiptReverseRequest = { reason: text };
    write.submit({ url: reverseUrl(receipt.receipt_id), payload });
  };

  // Read but not found (more than a page on one day, or gone) counts as not read.
  const unread = read.status === 'failed' || (read.status === 'ready' && fresh === undefined);
  const atField = rejectedFields(write.refusal).includes('reason');
  return (
    <KeyedWriteModal
      title={t.title}
      width={DIALOG.form}
      write={write}
      submitText={t.submit}
      danger
      canSubmit={fresh !== undefined && !reversedMeanwhile}
      dirty={reason !== ''}
      refusal={write.refusal === undefined || atField ? undefined : refusalText(write.refusal)}
      onSubmit={submit}
      // Closing then reads the list again: its row is out of date.
      onClose={reversedMeanwhile ? () => onStale(r.stale) : onClose}
      onCheck={onCheck}
    >
      <Descriptions
        size="small"
        column={1}
        items={[
          {
            key: 'id',
            label: t.id,
            children: <IdText value={receipt.receipt_id} full copyable={false} />,
          },
          {
            key: 'platform',
            label: r.filter.platform,
            children: platformLabel(receipt.platform),
          },
          { key: 'date', label: r.columns.date, children: receipt.receipt_date },
          {
            key: 'account',
            label: r.create.account,
            children: accountLabel(receipt.cash_account),
          },
          {
            key: 'voucher',
            label: t.voucher,
            children: <IdText value={receipt.voucher_id} copyable={false} />,
          },
          {
            key: 'createdBy',
            label: t.createdBy,
            children: receipt.created_by_name ?? componentsTexts.placeholder,
          },
          {
            key: 'amount',
            label: t.amount,
            children:
              fresh === undefined ? (
                unread ? (
                  componentsTexts.placeholder
                ) : (
                  t.reading
                )
              ) : (
                <Typography.Text strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {money(fresh.amount_fen)}
                </Typography.Text>
              ),
          },
        ]}
      />
      {unread ? (
        <Alert
          type="error"
          showIcon
          message={componentsTexts.listState.failed(t.id)}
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
      ) : null}
      <Alert
        type="warning"
        showIcon
        role="note"
        message={reversedMeanwhile ? r.alreadyReversed : t.consequence}
      />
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
    </KeyedWriteModal>
  );
}

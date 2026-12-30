// 【录入联盟回款】对话框（adminCreateUnionReceipt，fund.cash_entry，Idempotency-Key，不做二次验证，
// BR-FUND-20）：平台、回款日期（不晚于北京时间今天）、金额（元，经 @couli/money 换成整数分）、到账账户、
// 备注（选填）。选了平台先列出该平台近 30 天已录入的回款防重复，全部读完才能提交。同平台、
// 同日期、同金额的未红冲回款只提醒不拦（可能真是两笔）。结果未知后的处理见 useKeyedWrite。
import { Alert, Button, Flex, Form, Input, Select, Table, Typography, theme } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { DayField } from '../../components/date-range/index.ts';
import { DIALOG, NoteField, useRevealField } from '../../components/dialog/index.ts';
import { MoneyText } from '../../components/money-text/index.ts';
import { moneyColumn, tablePreset } from '../../components/table-preset/index.ts';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { codePointLength } from '../../text-length.ts';
import { componentsTexts } from '../../texts/components.ts';
import { fundLedgerTexts } from '../../texts/fund-ledger.ts';
import { KeyedWriteModal } from './KeyedWriteModal.tsx';
import { fenOf, isDay, platformLabel } from './model.ts';
import {
  CASH_ACCOUNTS,
  NOTE_MAX,
  PLATFORMS,
  RECEIPTS_URL,
  RECEIPT_MARKER,
  accountLabel,
  beijingDay,
  hasTwin,
  methodLabel,
  money,
  receiptFen,
  recentFrom,
  recentQuery,
  refusalText,
  rejectedFields,
  searchable,
  type CashAccount,
  type PlatformCode,
  type ReceiptCreateRequest,
  type UnionReceipt,
  type UnionReceiptResult,
} from './receipts.ts';
import { useKeyedWrite } from './useKeyedWrite.ts';
import { useMistypedDays } from './useMistypedDays.ts';
import { useReadAll } from './useReadAll.ts';

const t = fundLedgerTexts.receipts.create;
const c = fundLedgerTexts.receipts.columns;

/** Rows of the recent receipts shown at a time. */
const RECENT_ROWS = 5;
const RECENT_WIDTH = 640;

interface Draft {
  readonly platform: PlatformCode | undefined;
  readonly day: string;
  readonly amount: string;
  readonly account: CashAccount;
  readonly note: string;
}
/** The company's Alipay account is the open one; the bank account waits for its channel. */
const EMPTY: Draft = {
  platform: undefined,
  day: '',
  amount: '',
  account: 'CASH_ALIPAY',
  note: '',
};

type Errors = { readonly [K in keyof Draft]?: string };

/** The request body, or what is wrong with the draft (`today`: the Beijing day of the clock). */
function checkDraft(
  draft: Draft,
  today: string,
): { readonly body: ReceiptCreateRequest } | { readonly errors: Errors } {
  const { platform } = draft;
  const fen = receiptFen(draft.amount);
  const note = draft.note.trim();
  const errors: { -readonly [K in keyof Errors]: Errors[K] } = {};
  if (platform === undefined) errors.platform = t.platformRequired;
  if (draft.day === '') errors.day = t.dateRequired;
  else if (!isDay(draft.day)) errors.day = t.dateInvalid;
  else if (draft.day > today) errors.day = t.dateLate;
  if (fen === 'empty') errors.amount = t.amountRequired;
  else if (fen === 'invalid') errors.amount = t.amountInvalid;
  if (codePointLength(note) > NOTE_MAX) errors.note = t.noteLong;
  if (Object.keys(errors).length > 0 || platform === undefined || typeof fen === 'string')
    return { errors };
  return {
    body: {
      platform,
      receipt_date: draft.day,
      amount_fen: fen,
      cash_account: draft.account,
      ...(note === '' ? {} : { note }),
    },
  };
}

/** The field messages of a 20001 by data.fields (empty: a line above the buttons instead). */
function fieldErrors(cause: unknown): Errors {
  const fields = rejectedFields(cause);
  return {
    ...(fields.includes('receipt_date') ? { day: t.dateLate } : {}),
    ...(fields.includes('amount_fen') ? { amount: t.amountRejected } : {}),
    ...(fields.includes('cash_account') ? { account: t.accountRejected } : {}),
    ...(fields.includes('note') ? { note: t.noteRejected } : {}),
  };
}

export interface ReceiptCreateDialogProps {
  readonly clock: MarkerClock;
  readonly onClose: () => void;
  readonly onCreated: (receipt: UnionReceipt) => void;
  /** 【去列表核对】 while the result is unknown. */
  readonly onCheck: () => void;
}

export function ReceiptCreateDialog({
  clock,
  onClose,
  onCreated,
  onCheck,
}: ReceiptCreateDialogProps): ReactElement {
  const { token } = theme.useToken();
  const id = useId();
  const ids = {
    platform: `${id}-platform`,
    day: `${id}-day`,
    amount: `${id}-amount`,
    account: `${id}-account`,
  };
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [attempt, setAttempt] = useState(0);
  // The recent list is read up to this instant's Beijing day. Past midnight it is read again, so the
  // day the date is checked against is never later than the last day of the list.
  const [readAt, setReadAt] = useState(() => clock.now());
  const from = recentFrom(draft.day, readAt);
  /** Whether a new Beijing day began since the list was read (which reads it again). */
  const dayTurned = (): boolean => {
    const now = clock.now();
    if (beijingDay(now) === beijingDay(readAt)) return false;
    setReadAt(now);
    return true;
  };
  const recent = useReadAll<UnionReceipt>(
    draft.platform === undefined ? undefined : RECEIPTS_URL,
    draft.platform === undefined ? {} : recentQuery(draft.platform, from, readAt),
    'receipt_id',
    attempt,
  );
  const mistyped = useMistypedDays<'day'>();
  const reveal = useRevealField();
  const write = useKeyedWrite<UnionReceiptResult>({
    page: RECEIPT_MARKER,
    clock,
    onDone: ({ receipt }) => onCreated(receipt),
    onRefused: (cause) => {
      setErrors(fieldErrors(cause));
      return false;
    },
  });
  const frozen = write.busy || write.unknown;

  const edit = (change: Partial<Draft>) => {
    dayTurned();
    setDraft((previous) => ({ ...previous, ...change }));
    setErrors((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([key]) => !Object.hasOwn(change, key))),
    );
  };
  const check = () => checkDraft(draft, beijingDay(clock.now()));
  const shown = check();
  const submit = () => {
    // The list has to cover today before anything is sent; the button waits for it and is pressed again.
    if (dayTurned() && draft.platform !== undefined) return;
    const checked = check();
    const noDate = mistyped.take().size > 0;
    if (noDate) setDraft((previous) => ({ ...previous, day: '' }));
    if (noDate || 'errors' in checked) {
      const found: Errors = {
        ...('errors' in checked ? checked.errors : {}),
        ...(noDate ? { day: t.dateInvalid } : {}),
      };
      setErrors(found);
      const first = (['platform', 'day', 'amount'] as const).find(
        (field) => found[field] !== undefined,
      );
      if (first !== undefined) reveal(ids[first]);
      return;
    }
    setErrors({});
    write.submit({ url: RECEIPTS_URL, payload: checked.body });
  };

  const placed = write.refusal !== undefined && Object.keys(fieldErrors(write.refusal)).length > 0;
  const status = (error: string | undefined, field: string) =>
    error === undefined
      ? {}
      : {
          validateStatus: 'error' as const,
          help: <span id={`${field}-error`}>{error}</span>,
        };
  const described = (error: string | undefined, field: string) =>
    error === undefined ? {} : { 'aria-invalid': true, 'aria-describedby': `${field}-error` };

  return (
    <KeyedWriteModal
      title={t.title}
      width={DIALOG.table}
      write={write}
      submitText={t.submit}
      canSubmit={draft.platform === undefined || recent.status === 'ready'}
      dirty={draft !== EMPTY}
      refusal={write.refusal === undefined || placed ? undefined : refusalText(write.refusal)}
      onSubmit={submit}
      onClose={onClose}
      onCheck={onCheck}
    >
      <Form component="div" layout="vertical">
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
            gap: token.margin,
          }}
        >
          <Form.Item
            label={t.platform}
            htmlFor={ids.platform}
            required
            style={{ marginBottom: 0 }}
            {...status(errors.platform, ids.platform)}
          >
            <Select<PlatformCode, { readonly label: string; readonly value: PlatformCode }>
              id={ids.platform}
              {...described(errors.platform, ids.platform)}
              {...searchable}
              value={draft.platform ?? null}
              virtual={false}
              disabled={frozen}
              placeholder={t.platformPlaceholder}
              options={PLATFORMS.map((item) => ({ value: item, label: platformLabel(item) }))}
              onChange={(platform) => edit({ platform })}
            />
          </Form.Item>
          <Form.Item
            label={t.date}
            htmlFor={ids.day}
            required
            style={{ marginBottom: 0 }}
            {...status(errors.day, ids.day)}
          >
            <div onChange={(event) => mistyped.note('day', event.target)}>
              <DayField
                id={ids.day}
                value={draft.day}
                disabled={frozen}
                placeholder={t.datePlaceholder}
                describedBy={errors.day === undefined ? undefined : `${ids.day}-error`}
                onChange={(day) => {
                  mistyped.forget('day');
                  edit({ day });
                }}
              />
            </div>
          </Form.Item>
          <Form.Item
            label={t.amount}
            htmlFor={ids.amount}
            required
            style={{ marginBottom: 0 }}
            {...status(errors.amount, ids.amount)}
          >
            <Input
              id={ids.amount}
              {...described(errors.amount, ids.amount)}
              prefix={t.currency}
              inputMode="decimal"
              autoComplete="off"
              placeholder={t.amountPlaceholder}
              value={draft.amount}
              disabled={frozen}
              onChange={(event) => edit({ amount: event.target.value })}
            />
          </Form.Item>
          <Form.Item
            label={t.account}
            htmlFor={ids.account}
            required
            style={{ marginBottom: 0 }}
            {...status(errors.account, ids.account)}
          >
            <Select<CashAccount>
              id={ids.account}
              {...described(errors.account, ids.account)}
              value={draft.account}
              virtual={false}
              disabled={frozen}
              options={CASH_ACCOUNTS.map((item) => ({ value: item, label: accountLabel(item) }))}
              onChange={(account) => edit({ account })}
            />
          </Form.Item>
        </div>
      </Form>
      <NoteField
        label={t.note}
        placeholder={t.notePlaceholder}
        value={draft.note}
        max={NOTE_MAX}
        count={codePointLength}
        error={errors.note}
        disabled={write.busy}
        locked={write.unknown}
        onChange={(note) => edit({ note })}
      />
      <Flex vertical gap={8}>
        <Typography.Text strong>
          {draft.platform === undefined
            ? t.recentName
            : t.recentTitle(platformLabel(draft.platform), from)}
        </Typography.Text>
        {draft.platform === undefined ? (
          <Typography.Text type="secondary">{t.recentPick}</Typography.Text>
        ) : recent.status === 'failed' ? (
          <Alert
            type="error"
            showIcon
            message={componentsTexts.listState.failed(t.recentName)}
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
        ) : (
          <RecentReceipts
            items={recent.status === 'ready' ? recent.rows : []}
            loading={recent.status !== 'ready'}
            locked={write.unknown}
          />
        )}
      </Flex>
      {'body' in shown && draft.platform !== undefined ? (
        <>
          {recent.status === 'ready' && hasTwin(recent.rows, shown.body) ? (
            <Alert type="warning" showIcon message={t.duplicate} />
          ) : null}
          <Typography.Text strong>
            {t.summary(
              platformLabel(shown.body.platform),
              shown.body.receipt_date,
              money(shown.body.amount_fen),
              accountLabel(shown.body.cash_account),
            )}
          </Typography.Text>
        </>
      ) : null}
      <Alert type="warning" showIcon role="note" message={t.consequence} />
    </KeyedWriteModal>
  );
}

function RecentReceipts({
  items,
  loading,
  locked,
}: {
  readonly items: readonly UnionReceipt[];
  readonly loading: boolean;
  /** The result is unknown: only the two buttons of the dialog can be pressed. */
  readonly locked: boolean;
}): ReactElement {
  return (
    <Table<UnionReceipt>
      {...tablePreset({
        minWidth: RECENT_WIDTH,
        pagination:
          items.length > RECENT_ROWS ? { pageSize: RECENT_ROWS, disabled: locked } : false,
      })}
      size="small"
      rowKey="receipt_id"
      loading={loading}
      dataSource={[...items]}
      locale={{ emptyText: componentsTexts.listState.empty(t.recentName) }}
      columns={[
        { key: 'date', title: c.date, width: 112, render: (_, row) => row.receipt_date },
        {
          key: 'amount',
          title: c.amount,
          ...moneyColumn<UnionReceipt>('wide'),
          render: (_, row) => (
            <Typography.Text delete={row.reversed_at !== null}>
              <MoneyText fen={fenOf(row.amount_fen)} />
            </Typography.Text>
          ),
        },
        {
          key: 'state',
          title: c.reversed,
          width: 80,
          render: (_, row) =>
            row.reversed_at === null ? componentsTexts.placeholder : t.recentReversed,
        },
        {
          key: 'method',
          title: c.created,
          width: 136,
          render: (_, row) =>
            [methodLabel(row.method), row.created_by_name ?? ''].filter(Boolean).join(' '),
        },
        {
          key: 'note',
          title: c.note,
          ellipsis: true,
          render: (_, row) => row.note ?? componentsTexts.placeholder,
        },
      ]}
    />
  );
}

// 月结账单写操作的对话框（F1-08db，契约 CT-24zd）：确认立即 / 定时（一次确认全部待确认批次）、驳回
// （必填原因）、撤销定时、继续执行、发起补充批次。每个对话框：说明 → 提交 → 动态码 → 写请求；成功、
// 20902（状态已变化）与批次不可见交回详情页（关框、提示、重新读取账单），其余失败留在对话框里提示。
// 确认、驳回、撤销定时、继续执行拿不到明确结果（F1-08co，判定见 providers/data/write-outcome.ts）时同样
// 交回详情页，提示「结果未知」（页面上常驻、不自动消失）并重读；这几个写请求不带幂等键、靠行版本
// 防并发，页面从不自动重发。
// 发起补充批次有自己的幂等键，失败留在对话框里、同框再提交沿用原键；有过结果未知的提交之后关闭对话框，
// 才同样交回详情页提示并重读。
// 发起补充批次的 Idempotency-Key 在对话框打开时生成，同一对话框再次提交沿用，重新打开换新；有过结果
// 未知的提交之后平台锁定，只能原样再提交。
import {
  Alert,
  Button,
  ConfigProvider,
  Flex,
  Form,
  Modal,
  Radio,
  Table,
  Tag,
  Typography,
  theme,
  type TableColumnsType,
} from 'antd';
import { useId, useState, type ReactElement, type ReactNode } from 'react';
import {
  DIALOG,
  DIALOG_BODY,
  DIALOG_PROPS,
  NoteField,
  useDiscard,
} from '../../components/dialog/index.ts';
import { DayField } from '../../components/date-range/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { StepUpModal } from '../../components/step-up/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { codePointLength } from '../../text-length.ts';
import { settleBillsTexts } from '../../texts/settle-bills.ts';
import {
  batchKindLabel,
  batchOrderTotal,
  batchProgress,
  batchWriteUrl,
  beijingIso,
  billPlatforms,
  codeOf,
  confirmUrl,
  draftBatches,
  expectedBatches,
  fieldsOf,
  newRequestKey,
  platformLabel,
  reasonOf,
  supplementUrl,
  type BatchWrite,
  type ConfirmRequest,
  type PlatformCode,
  type SettleBatch,
  type SettleBillDetail,
  type SupplementResult,
} from './model.ts';
import { useSettleWrite, type SettleWrite } from './useSettleWrite.ts';

const t = settleBillsTexts.writes;
const d = settleBillsTexts.detail;

const CONFLICT = 20902;
const INVALID = 20001;
const FORBIDDEN = 10403;
const KEY_CONFLICT = 20901;
const RUNNING = 40901;
const REASON_MAX = 200;

/** What the detail page does once a write is over: close the dialog, tell, read the bill again. */
export type WriteNotice =
  | {
      readonly type: 'success' | 'info' | 'warning';
      readonly text: string;
      readonly sticky?: false;
    }
  | {
      readonly type: 'warning';
      readonly text: string;
      /**
       * Stays on the page (not a floating message) until dismissed or the next write: set only for
       * an unknown outcome, which the administrator must check before deciding. `text` is then the
       * body under the page's title, above the line that follows the bill being read again.
       */
      readonly sticky: true;
      /** F1-08czd: which write it was (its step-up operation line), named in the notice's title. */
      readonly operation: string;
    };

interface DialogBase {
  readonly onClose: () => void;
  readonly onFinished: (notice: WriteNotice) => void;
}

/** Failures every write hands back to the page: the state moved on, or the batch is gone. */
function pageNotice(cause: unknown): WriteNotice | undefined {
  const code = codeOf(cause);
  if (code === CONFLICT) return { type: 'warning', text: t.changed };
  // An unknown batch is 20001 [batch_id] without a reason; the resume guard adds data.reason.
  if (code === INVALID && fieldsOf(cause).includes('batch_id') && reasonOf(cause) === undefined)
    return { type: 'warning', text: t.batchMissing };
  return undefined;
}

/**
 * After the specific refusals of a confirm / batch write: no definite answer (network, unreadable
 * reply, 5xx) is handed back to the page like a state change — the write may have taken effect, so
 * the dialog closes and the bill is read again; nothing is resent. 10403 keeps its own text.
 */
function unknownNotice(cause: unknown, operation: string): WriteNotice | undefined {
  if (codeOf(cause) === FORBIDDEN || !writeOutcomeUnknown(cause)) return undefined;
  return { type: 'warning', text: t.outcomeUnknown.body, sticky: true, operation };
}

/** Text of a failure shown in the dialog when nothing more specific applies. */
function generalText(cause: unknown): string {
  return codeOf(cause) === FORBIDDEN ? t.forbidden : t.failed;
}

interface ShellProps {
  readonly title: string;
  readonly submitText: string;
  readonly canSubmit: boolean;
  /** The write takes something away: a red submit button. */
  readonly danger?: boolean;
  /** Something is filled in: Esc must not throw it away. */
  readonly dirty?: boolean;
  /** 【取消】 drops the input without asking (F1-08cp pins it for the reject dialog); × asks. */
  readonly closesAtOnce?: boolean;
  /** One of DIALOG (default DIALOG.form). */
  readonly width?: number;
  readonly write: SettleWrite;
  readonly operation: string;
  readonly details: readonly string[];
  /** An earlier submit without a definite answer. */
  readonly warning?: string | undefined;
  readonly error: string | undefined;
  readonly onClose: () => void;
  readonly onSubmit: () => void;
  readonly children: ReactNode;
}

/** The dialog, its footer and its step-up. */
function WriteShell(props: ShellProps): ReactElement {
  const { write, onClose, dirty = false } = props;
  const busy = write.phase !== 'idle';
  const discard = useDiscard({
    dirty,
    buttonAsks: props.closesAtOnce !== true,
    disabled: write.phase === 'sending',
    text: t.cancel,
    onClose,
  });
  // While the code dialog is open this dialog is taken out (its state stays in the caller): antd
  // gives every dialog title the same id outside production builds, so two dialogs on the page
  // would share one accessible name.
  const verifying = write.phase === 'verify';
  return (
    <>
      {verifying ? null : (
        <Modal
          {...DIALOG_PROPS}
          open
          width={props.width ?? DIALOG.form}
          styles={{ body: DIALOG_BODY }}
          title={props.title}
          destroyOnHidden
          keyboard={!busy && !dirty}
          closable={!busy}
          onCancel={discard.close}
          footer={
            <Flex justify="flex-end" gap={8}>
              {discard.button}
              <Button
                type="primary"
                danger={props.danger ?? false}
                autoInsertSpace={false}
                loading={write.phase === 'sending'}
                disabled={!props.canSubmit}
                onClick={props.onSubmit}
              >
                {props.submitText}
              </Button>
            </Flex>
          }
        >
          <Flex vertical gap={12}>
            {props.children}
            {props.warning === undefined ? null : (
              <Alert type="warning" showIcon role="alert" message={props.warning} />
            )}
            {props.error === undefined ? null : (
              <Alert type="error" showIcon role="alert" message={props.error} />
            )}
          </Flex>
        </Modal>
      )}
      <StepUpModal
        open={verifying}
        tier="totp"
        operation={props.operation}
        details={[...props.details, ...(write.again ? [t.stepUpAgain] : [])]}
        onSubmit={write.verify}
        onClose={write.cancel}
        onVerified={write.onVerified}
        confirmed={!write.again}
      />
    </>
  );
}

/** The batches a write is about. */
function BatchTable({ batches }: { readonly batches: readonly SettleBatch[] }): ReactElement {
  const columns: TableColumnsType<SettleBatch> = [
    {
      key: 'platform',
      title: d.batchColumns.platform,
      render: (_, batch) => <span title={batch.platform}>{platformLabel(batch.platform)}</span>,
    },
    {
      key: 'kind',
      title: d.batchColumns.kind,
      render: (_, batch) => (
        <Flex align="center" gap={8}>
          {batchKindLabel(batch.kind)}
          {batch.in_current_round ? null : (
            <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
              {t.outsideRound}
            </Tag>
          )}
        </Flex>
      ),
    },
    {
      key: 'orders',
      title: d.batchColumns.orders,
      align: 'right',
      render: (_, batch) => batch.order_count,
    },
    {
      key: 'id',
      title: d.batchColumns.id,
      render: (_, batch) => <IdText value={batch.batch_id} />,
    },
  ];
  return (
    <Table<SettleBatch>
      size="small"
      rowKey="batch_id"
      columns={columns}
      dataSource={[...batches]}
      pagination={false}
    />
  );
}

// ---- 确认立即执行 / 定时执行 (SB2) ---------------------------------------------------------

export interface ConfirmDialogProps extends DialogBase {
  readonly bill: SettleBillDetail;
  readonly mode: 'IMMEDIATE' | 'SCHEDULED';
}

export function ConfirmDialog({
  bill,
  mode,
  onClose,
  onFinished,
}: ConfirmDialogProps): ReactElement {
  const timeId = useId();
  const timeErrorId = useId();
  const [time, setTime] = useState('');
  const [timeError, setTimeError] = useState<string>();
  const [error, setError] = useState<string>();
  const drafts = draftBatches(bill);
  const c = t.confirm;
  const scheduled = mode === 'SCHEDULED';
  const scope = c.scope(drafts.length, batchOrderTotal(drafts));
  const operation = scheduled ? c.operationSchedule(bill.bill_id) : c.operationNow(bill.bill_id);

  const write = useSettleWrite<SettleBillDetail>({
    onDone: () => onFinished({ type: 'success', text: c.done(drafts.length) }),
    onFailed: (cause) => {
      const notice = pageNotice(cause);
      if (notice !== undefined) {
        onFinished(notice);
        return;
      }
      if (codeOf(cause) === INVALID) {
        if (fieldsOf(cause).includes('scheduled_at')) {
          setTimeError(c.timeInvalid);
          return;
        }
        if (reasonOf(cause) === 'bill_not_ready') {
          setError(c.notReady);
          return;
        }
        setError(c.bodyInvalid);
        return;
      }
      const unknown = unknownNotice(cause, operation);
      if (unknown !== undefined) {
        onFinished(unknown);
        return;
      }
      setError(generalText(cause));
    },
  });

  const submit = () => {
    if (write.phase !== 'idle') return;
    setError(undefined);
    const body: ConfirmRequest = { expected_batches: expectedBatches(bill) };
    if (scheduled) {
      const at = beijingIso(time);
      if (at === undefined) {
        setTimeError(c.timeRequired);
        return;
      }
      if (Date.parse(at) <= Date.now()) {
        setTimeError(c.timeInvalid);
        return;
      }
      setTimeError(undefined);
      body.settle_mode = 'SCHEDULED';
      body.scheduled_at = at;
    } else {
      body.settle_mode = 'IMMEDIATE';
    }
    write.start({ url: confirmUrl(bill.bill_id), payload: body });
  };

  return (
    <WriteShell
      title={scheduled ? c.titleSchedule(bill.bill_id) : c.titleNow(bill.bill_id)}
      submitText={scheduled ? c.submitSchedule : c.submitNow}
      canSubmit={drafts.length > 0 && (!scheduled || time.trim() !== '')}
      write={write}
      operation={operation}
      details={[scope]}
      dirty={time !== ''}
      width={DIALOG.table}
      error={error}
      onClose={onClose}
      onSubmit={submit}
    >
      <Typography.Text>{scope}</Typography.Text>
      <BatchTable batches={drafts} />
      <Alert type="warning" showIcon message={scheduled ? c.scheduleNote : c.nowNote} />
      {scheduled ? (
        <Form layout="vertical" component={false}>
          <Form.Item
            label={c.time}
            htmlFor={timeId}
            required
            extra={c.timeExtra}
            validateStatus={timeError === undefined ? '' : 'error'}
            help={timeError === undefined ? undefined : <span id={timeErrorId}>{timeError}</span>}
            style={{ marginBottom: 0 }}
          >
            <div style={{ width: 200 }}>
              <DayField
                id={timeId}
                value={time}
                showTime
                placeholder={c.timePlaceholder}
                disabled={write.phase !== 'idle'}
                describedBy={timeError === undefined ? undefined : timeErrorId}
                onChange={(value) => {
                  setTime(value);
                  setTimeError(undefined);
                }}
              />
            </div>
          </Form.Item>
        </Form>
      ) : null}
    </WriteShell>
  );
}

// ---- 驳回 / 撤销定时 / 继续执行 (SB4 / SB3 / SB8) -----------------------------------------

export interface BatchDialogProps extends DialogBase {
  readonly batch: SettleBatch;
  readonly action: BatchWrite;
}

function batchCopy(action: BatchWrite) {
  if (action === 'reject') return t.reject;
  if (action === 'cancel-schedule') return t.cancelSchedule;
  return t.resume;
}

export function BatchDialog({
  batch,
  action,
  onClose,
  onFinished,
}: BatchDialogProps): ReactElement {
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string>();
  const [error, setError] = useState<string>();
  const copy = batchCopy(action);
  const operation = copy.operation(batch.batch_id);
  const rejecting = action === 'reject';
  const trimmed = reason.trim();
  const progress = batchProgress(batch);

  const write = useSettleWrite<SettleBillDetail>({
    onDone: () => onFinished({ type: 'success', text: copy.done }),
    onFailed: (cause) => {
      const notice = pageNotice(cause);
      if (notice !== undefined) {
        onFinished(notice);
        return;
      }
      if (codeOf(cause) === INVALID) {
        if (rejecting && fieldsOf(cause).includes('reason')) {
          setReasonError(t.reject.reasonInvalid);
          return;
        }
        const why = reasonOf(cause);
        if (action === 'resume' && why === 'switches_off') {
          setError(t.resume.switchesOff);
          return;
        }
        if (action === 'resume' && why === 'snapshot_pending') {
          setError(t.resume.snapshotPending);
          return;
        }
      }
      const unknown = unknownNotice(cause, operation);
      if (unknown !== undefined) {
        onFinished(unknown);
        return;
      }
      setError(generalText(cause));
    },
  });

  const submit = () => {
    if (write.phase !== 'idle') return;
    setError(undefined);
    if (rejecting) {
      if (trimmed === '' || codePointLength(trimmed) > REASON_MAX) {
        setReasonError(trimmed === '' ? t.reject.reasonInvalid : t.reject.reasonTooLong);
        return;
      }
      write.start({
        url: batchWriteUrl(batch.batch_id, action),
        payload: { expected_row_version: batch.row_version, reason: trimmed },
      });
      return;
    }
    write.start({
      url: batchWriteUrl(batch.batch_id, action),
      payload: { expected_row_version: batch.row_version },
    });
  };

  return (
    <WriteShell
      title={copy.title}
      submitText={copy.submit}
      danger={rejecting}
      dirty={reason !== ''}
      closesAtOnce
      canSubmit={!rejecting || (trimmed !== '' && codePointLength(trimmed) <= REASON_MAX)}
      write={write}
      operation={operation}
      details={[]}
      error={error}
      onClose={onClose}
      onSubmit={submit}
    >
      <BatchTable batches={[batch]} />
      {action === 'resume' && progress !== undefined ? (
        <Typography.Text>{progress}</Typography.Text>
      ) : null}
      <Typography.Text type="secondary">{copy.note}</Typography.Text>
      {rejecting ? (
        <NoteField
          label={t.reject.reason}
          required
          placeholder={t.reject.reasonPlaceholder}
          value={reason}
          max={REASON_MAX}
          // Counted as the check and the server do: code points of the trimmed text.
          count={(text) => codePointLength(text.trim())}
          error={reasonError}
          disabled={write.phase !== 'idle'}
          // F1-08cz: readable while the write is verified and sent.
          locked={write.phase !== 'idle'}
          onChange={(value) => {
            setReason(value);
            setReasonError(
              codePointLength(value) > REASON_MAX ? t.reject.reasonTooLong : undefined,
            );
          }}
        />
      ) : null}
    </WriteShell>
  );
}

// ---- 发起补充批次 --------------------------------------------------------------------------

/** The launch may have taken effect, or is still being handled. */
function supplementUnknown(cause: unknown): boolean {
  const code = codeOf(cause);
  return code === RUNNING || (code !== FORBIDDEN && writeOutcomeUnknown(cause));
}

function supplementFailure(cause: unknown): string {
  const s = t.supplement;
  const code = codeOf(cause);
  if (code === INVALID) {
    const why = reasonOf(cause);
    if (why === 'pending_draft') return s.pendingDraft;
    if (why === 'credit_disabled') return s.creditDisabled;
    if (why === 'bill_not_ready') return s.notReady;
  }
  if (code === KEY_CONFLICT) return s.keyConflict;
  if (code === RUNNING) return s.running;
  if (supplementUnknown(cause)) return s.unknown;
  return generalText(cause);
}

export interface SupplementDialogProps extends DialogBase {
  readonly bill: SettleBillDetail;
}

export function SupplementDialog({
  bill,
  onClose,
  onFinished,
}: SupplementDialogProps): ReactElement {
  const s = t.supplement;
  const { token } = theme.useToken();
  const platforms = billPlatforms(bill);
  // One key per opening: a second submission of the same dialog replays it.
  const [requestKey] = useState(newRequestKey);
  const preset = platforms.length === 1 ? platforms[0] : undefined;
  const [platform, setPlatform] = useState<PlatformCode | undefined>(preset);
  const [error, setError] = useState<string>();
  // A submit of this dialog may have taken effect: its key only goes with the platform sent, and
  // its notice stays whatever a later submit is answered.
  const [earlier, setEarlier] = useState<string>();
  const locked = earlier !== undefined;
  /** Refused for a pending batch: the page, which offered the launch, has not read it yet. */
  const [outdated, setOutdated] = useState(false);

  const write = useSettleWrite<SupplementResult>({
    onDone: (result) => {
      if (result.outcome === 'duplicate') {
        onFinished({ type: 'info', text: s.duplicate });
        return;
      }
      onFinished(
        result.batch_ids.length === 0
          ? { type: 'info', text: s.nothing }
          : { type: 'success', text: s.generated(result.batch_ids.length) },
      );
    },
    onFailed: (cause) => {
      const text = supplementFailure(cause);
      if (reasonOf(cause) === 'pending_draft') setOutdated(true);
      if (supplementUnknown(cause)) {
        setEarlier(text);
        setError(undefined);
      } else setError(text);
    },
  });

  const submit = () => {
    if (write.phase !== 'idle' || platform === undefined) return;
    setError(undefined);
    write.start({
      url: supplementUrl(bill.bill_id),
      payload: { platform },
      idempotencyKey: requestKey,
    });
  };

  const operation = s.operation(
    bill.bill_id,
    platform === undefined ? '' : platformLabel(platform),
  );
  // Reopening takes a new key: after an unknown outcome the page has to read the bill again first.
  const close = () => {
    if (locked)
      onFinished({ type: 'warning', text: t.outcomeUnknown.body, sticky: true, operation });
    else if (outdated) onFinished({ type: 'warning', text: s.pendingDraft });
    else onClose();
  };

  return (
    <WriteShell
      title={s.title(bill.bill_id)}
      submitText={s.submit}
      canSubmit={platform !== undefined}
      write={write}
      operation={operation}
      details={[]}
      dirty={platform !== preset && !locked}
      warning={earlier}
      error={error}
      onClose={close}
      onSubmit={submit}
    >
      <Typography.Text type="secondary">{s.note}</Typography.Text>
      <Form layout="vertical" component={false}>
        <Form.Item label={s.platform} required style={{ marginBottom: 0 }}>
          {/* The locked choice stays readable. */}
          <ConfigProvider theme={locked ? { token: { colorTextDisabled: token.colorText } } : {}}>
            <Radio.Group
              value={platform}
              disabled={write.phase !== 'idle' || locked}
              options={platforms.map((code) => ({
                value: code,
                label: <span title={code}>{platformLabel(code)}</span>,
              }))}
              onChange={(event) => setPlatform(event.target.value as PlatformCode)}
            />
          </ConfigProvider>
        </Form.Item>
      </Form>
    </WriteShell>
  );
}

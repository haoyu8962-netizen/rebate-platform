// 【核销】的确认对话框（R2 迟到成功 → 提现 W11）：说明会凭账单行把原提现单记为接口打款成功、
// 不会重复打款，并解除以本差错单为来源的提现冻结；备注选填（去首尾空白后最多 200 字，前端先查）。
// 动态码与请求由页面处理（同一对话框内重试与 10003 重放沿用同一个 Idempotency-Key），这里只收
// 备注、显示字段旁错误与本次提交的结果提示。
import { Alert, Button, Flex, Modal, Typography } from 'antd';
import { useRef, useState, type ReactElement } from 'react';
import {
  DIALOG,
  DIALOG_BODY,
  DIALOG_PROPS,
  NoteField,
  useDiscard,
  useRevealNotices,
} from '../../components/dialog/index.ts';
import { reconTexts } from '../../texts/recon.ts';
import { codePointLength } from '../../text-length.ts';
import { NOTE_MAX } from './model.ts';
import { UnknownOutcomeAlert, type UnknownOutcomeView } from './UnknownOutcome.tsx';

const t = reconTexts.writeOff;
const noop = (): void => {};

export interface WriteOffModalProps {
  /** The difference being written off (shown in the dialog). */
  readonly reconDiffId: string;
  /** Its withdrawal reference (ref_id). */
  readonly withdrawalRef: string;
  /** 后台体验 D-7: its type and amounts, as the drawer labels them (display only). */
  readonly summary?: string | undefined;
  /** A step-up or the request is under way. */
  readonly busy: boolean;
  /**
   * The step-up dialog is open above: no antd title meanwhile (this dialog is inert then). Under
   * NODE_ENV=test antd gives every title the same id, so a title here would name that dialog.
   */
  readonly covered: boolean;
  /** The note can no longer change (a sent request's outcome is unknown: a retry resends it). */
  readonly locked: boolean;
  /** Error next to the note field (server 20001 [note]). */
  readonly fieldError: string | undefined;
  /** Outcome of the last submit that keeps the dialog open (20901, 40901, …). */
  readonly error: string | undefined;
  /**
   * F1-08co: the last submit has an unknown outcome — shown as its own warning (title, what to check,
   * the state read again since, 【重新读取】), never as a failure; the submit stays usable.
   */
  readonly unknown?: UnknownOutcomeView | undefined;
  /** 【重新读取】 of the unknown-outcome notice: reads only, never a write. */
  readonly onReadAgain?: () => void;
  /** False after an answer that must not be resent from this dialog (20901, 10403). */
  readonly canSubmit: boolean;
  readonly onCancel: () => void;
  /** The trimmed note, or undefined when none was typed. */
  readonly onSubmit: (note: string | undefined) => void;
}

const noteTooLong = (note: string): boolean => codePointLength(note) > NOTE_MAX;

export function WriteOffModal({
  reconDiffId,
  withdrawalRef,
  summary,
  busy,
  covered,
  locked,
  fieldError,
  error,
  unknown,
  onReadAgain = noop,
  canSubmit,
  onCancel,
  onSubmit,
}: WriteOffModalProps): ReactElement {
  // r2: a new notice is scrolled into view inside the capped body (not on every render).
  const content = useRef<HTMLElement>(null);
  useRevealNotices(content, { covered, unknown: unknown !== undefined, error });
  const [note, setNote] = useState('');
  const [invalid, setInvalid] = useState(false);
  const shownError = invalid ? t.invalid : fieldError;

  const submit = () => {
    if (busy || !canSubmit) return;
    if (noteTooLong(note)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    const trimmed = note.trim();
    onSubmit(trimmed === '' ? undefined : trimmed);
  };

  // What was sent with an unknown outcome, or can no longer be sent, is not input to lose.
  const filled = note.trim() !== '' && !busy && !locked && canSubmit;
  const discard = useDiscard({
    dirty: filled,
    // F1-08cp pins it: after a refusal 【取消】 closes at once (the close icon still asks).
    buttonAsks: error === undefined,
    text: t.cancel,
    onClose: onCancel,
  });

  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={covered ? undefined : t.title}
      destroyOnHidden
      keyboard={!filled}
      onCancel={discard.close}
      footer={
        <Flex justify="end" gap={8}>
          {discard.button}
          <Button type="primary" danger loading={busy} disabled={!canSubmit} onClick={submit}>
            {t.submit}
          </Button>
        </Flex>
      }
    >
      <Flex ref={content} vertical gap={16}>
        <Flex vertical gap={4}>
          {summary === undefined ? null : (
            <Typography.Text style={{ fontVariantNumeric: 'tabular-nums' }}>
              {summary}
            </Typography.Text>
          )}
          <Typography.Text type="secondary" style={{ wordBreak: 'break-all' }}>
            {t.target(reconDiffId)}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ wordBreak: 'break-all' }}>
            {t.withdrawal(withdrawalRef)}
          </Typography.Text>
        </Flex>
        <Alert role="note" type="warning" showIcon message={t.note} />
        <NoteField
          label={t.label}
          placeholder={t.placeholder}
          value={note}
          max={NOTE_MAX}
          count={codePointLength}
          error={shownError}
          disabled={busy}
          locked={locked}
          onChange={(value) => {
            setNote(value);
            if (invalid) setInvalid(noteTooLong(value));
          }}
        />
        {error === undefined ? null : <Alert type="error" showIcon message={error} />}
        {unknown === undefined ? null : (
          <UnknownOutcomeAlert
            // G2: once this dialog can no longer submit, the text does not invite a submit here.
            text={canSubmit ? t.unknown : t.unknownNoSubmit}
            view={unknown}
            onReadAgain={onReadAgain}
          />
        )}
      </Flex>
    </Modal>
  );
}

// 【核销】的确认对话框（R2 迟到成功 → 提现 W11）：说明会凭账单行把原提现单记为接口打款成功、
// 不会重复打款，并解除以本差错单为来源的提现冻结；备注选填（去首尾空白后最多 200 字，前端先查）。
// 动态码与请求由页面处理（同一对话框内重试与 10003 重放沿用同一个 Idempotency-Key），这里只收
// 备注、显示字段旁错误与本次提交的结果提示。
import { Alert, Button, Flex, Input, Modal, Typography, theme } from 'antd';
import { useId, useRef, useState, type ReactElement } from 'react';
import { reconTexts } from '../../texts/recon.ts';
import { codePointLength } from '../../text-length.ts';
import { CountRoom } from './CountRoom.tsx';
import { NOTE_MAX } from './model.ts';
import { useDialogStyles, useRevealNotices } from './dialog-body.ts';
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
  const errorId = useId();
  const { token } = theme.useToken();
  const dialogStyles = useDialogStyles();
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

  return (
    <Modal
      open
      centered
      width={520}
      styles={dialogStyles}
      title={covered ? undefined : t.title}
      destroyOnHidden
      maskClosable={false}
      onCancel={onCancel}
      footer={
        <Flex justify="end" gap={8}>
          <Button onClick={onCancel}>{t.cancel}</Button>
          <Button type="primary" danger loading={busy} disabled={!canSubmit} onClick={submit}>
            {t.submit}
          </Button>
        </Flex>
      }
    >
      <Flex ref={content} vertical gap={12} style={{ paddingTop: 8 }}>
        <Alert role="note" type="warning" showIcon message={t.note} />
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
        <CountRoom>
          <Input.TextArea
            aria-label={t.label}
            aria-invalid={shownError === undefined ? undefined : true}
            aria-describedby={shownError === undefined ? undefined : errorId}
            value={note}
            rows={3}
            showCount
            count={{ max: NOTE_MAX, strategy: codePointLength }}
            status={shownError === undefined ? '' : 'error'}
            placeholder={t.placeholder}
            disabled={busy || locked}
            // F1-08cz: locked after an unknown outcome, the text stays readable (body colour, not
            // the faint disabled one); it stays disabled.
            {...(locked ? { styles: { textarea: { color: token.colorText } } } : {})}
            onChange={(event) => {
              setNote(event.target.value);
              if (invalid) setInvalid(noteTooLong(event.target.value));
            }}
          />
        </CountRoom>
        {shownError === undefined ? null : (
          <Typography.Text id={errorId} type="danger">
            {shownError}
          </Typography.Text>
        )}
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

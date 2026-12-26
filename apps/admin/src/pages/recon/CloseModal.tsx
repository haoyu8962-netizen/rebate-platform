// 【已关闭（不处理）】的对话框：必填原因（去首尾空白后 1–200 字，前端先查），提示会随单解除提现
// 冻结。请求与动态码由页面处理（服务端回 10003 才验证；同一对话框内重试与验证后重发沿用同一个
// Idempotency-Key），这里只收原因、显示字段旁错误与本次提交的结果提示；验证期间与结果未知之后原因锁定
// （结果未知时页面重发已发出的那份请求体）。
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
import { REASON_MAX } from './model.ts';
import { UnknownOutcomeAlert, type UnknownOutcomeView } from './UnknownOutcome.tsx';

const t = reconTexts.close;
const noop = (): void => {};

export interface CloseModalProps {
  /** The difference being closed (shown in the dialog). */
  readonly reconDiffId: string;
  /** 后台体验 D-7: its type and amounts, as the drawer labels them (display only). */
  readonly summary?: string | undefined;
  readonly sending: boolean;
  /**
   * The step-up dialog is open above: the reason is locked and there is no antd title meanwhile
   * (under NODE_ENV=test antd gives every title the same id, so a title here would name that dialog).
   */
  readonly covered?: boolean;
  /** A sent close has an unknown outcome: the reason stays as sent (only that body is resent). */
  readonly locked?: boolean;
  /** Error next to the reason field (server 20001 [reason]). */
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
  /** False after an answer that must not be resent from this dialog (20901). */
  readonly canSubmit: boolean;
  readonly onCancel: () => void;
  readonly onSubmit: (reason: string) => void;
}

function validReason(reason: string): boolean {
  const length = codePointLength(reason);
  return length >= 1 && length <= REASON_MAX;
}

export function CloseModal({
  reconDiffId,
  summary,
  sending,
  covered = false,
  locked = false,
  fieldError,
  error,
  unknown,
  onReadAgain = noop,
  canSubmit,
  onCancel,
  onSubmit,
}: CloseModalProps): ReactElement {
  // r2: a new notice is scrolled into view inside the capped body (not on every render).
  const content = useRef<HTMLElement>(null);
  useRevealNotices(content, { covered, unknown: unknown !== undefined, error });
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState(false);
  const shownError = invalid ? t.invalid : fieldError;

  const submit = () => {
    if (sending || covered || !canSubmit) return;
    if (!validReason(reason)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    onSubmit(reason.trim());
  };

  // What was sent with an unknown outcome, or can no longer be sent, is not input to lose.
  const filled = reason.trim() !== '' && !sending && !covered && !locked && canSubmit;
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
          <Button
            type="primary"
            danger
            loading={sending || covered}
            disabled={!canSubmit}
            onClick={submit}
          >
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
        </Flex>
        <Alert role="note" type="warning" showIcon message={t.note} />
        <NoteField
          label={t.label}
          required
          placeholder={t.placeholder}
          value={reason}
          max={REASON_MAX}
          count={codePointLength}
          error={shownError}
          disabled={sending || covered}
          locked={locked}
          onChange={(value) => {
            setReason(value);
            if (invalid) setInvalid(!validReason(value));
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

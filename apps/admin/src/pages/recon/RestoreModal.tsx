// 【确认恢复】的确认对话框（restoreAdminReconDiff，申诉恢复 / 平台恢复，F1-08ef）：显示差错单号、
// 类型、关联单据与差错单金额 expected_fen（后台金额格式，只作展示），并注明实补以服务端计算为准；
// 不读 resolution（订单申诉恢复没有 shares）。备注选填（去首尾空白后最多 200 字，按 Unicode 码点计，
// 前端先查）。不走二次验证（BR-ID-34 把 ADMIN_RESTORE 归 none，D10-3425 ①）。请求由页面发出；
// 结果未知时（D10-1731 / D10-1739）备注锁定为已发出的那份，只给【原样重试】（同键同体）与核对
// 入口，不出【确认恢复】。请求体只有可选 note，金额从不由控制台发送。
import { Alert, Button, Flex, Modal, Typography } from 'antd';
import { useState, type ReactElement } from 'react';
import {
  DIALOG,
  DIALOG_BODY,
  DIALOG_PROPS,
  NoteField,
  useDiscard,
} from '../../components/dialog/index.ts';
import { reconTexts } from '../../texts/recon.ts';
import { NOTE_MAX, money, noteLength } from './model.ts';

const t = reconTexts.restore;

export interface RestoreModalProps {
  readonly reconDiffId: string;
  /** Console name of the difference type. */
  readonly typeName: string;
  readonly refId: string;
  /** expected_fen of the difference (display only; the server calculates what is paid). */
  readonly expectedFen: number;
  /** A request is under way. */
  readonly busy: boolean;
  /** The last send's outcome is unknown: the note stays as sent, only a retry resends it. */
  readonly unknown: boolean;
  /** A line under the unknown notice (why it stays unknown), if any. */
  readonly unknownHint: string | undefined;
  /** Error next to the note field (server 20001 [note]). */
  readonly fieldError: string | undefined;
  /** Outcome of the last submit that keeps the dialog open (10403, 10001, 10003, 429). */
  readonly error: string | undefined;
  /** False after an answer that must not be resent from this dialog (10403). */
  readonly canSubmit: boolean;
  readonly onCancel: () => void;
  /** The trimmed note, or undefined when none was typed. */
  readonly onSubmit: (note: string | undefined) => void;
  /** Resends the same key and body (unknown outcome only). */
  readonly onRetry: () => void;
  /** Leaves the dialog to check the difference as the server now has it. */
  readonly onCheck: () => void;
}

// Counted in code points after trimming, as the contract and the server count (not UTF-16 units).
const noteTooLong = (note: string): boolean => noteLength(note) > NOTE_MAX;

export function RestoreModal({
  reconDiffId,
  typeName,
  refId,
  expectedFen,
  busy,
  unknown,
  unknownHint,
  fieldError,
  error,
  canSubmit,
  onCancel,
  onSubmit,
  onRetry,
  onCheck,
}: RestoreModalProps): ReactElement {
  const [note, setNote] = useState('');
  const [invalid, setInvalid] = useState(false);
  const shownError = invalid ? t.invalid : fieldError;

  const submit = () => {
    if (busy || unknown || !canSubmit) return;
    if (noteTooLong(note)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    const trimmed = note.trim();
    // The field shows what is sent: after an unknown outcome it stays locked on exactly that.
    setNote(trimmed);
    onSubmit(trimmed === '' ? undefined : trimmed);
  };

  // What was sent or answered, or can no longer be sent, is not input to lose.
  const dirty = note.trim() !== '' && !busy && !unknown && canSubmit && error === undefined;
  const discard = useDiscard({
    dirty,
    disabled: busy,
    text: t.cancel,
    onClose: onCancel,
  });

  const footer = unknown ? (
    <Flex justify="end" gap={8}>
      {discard.button}
      <Button disabled={busy} onClick={() => !busy && onCheck()}>
        {t.check}
      </Button>
      <Button type="primary" loading={busy} onClick={() => !busy && onRetry()}>
        {t.retry}
      </Button>
    </Flex>
  ) : (
    <Flex justify="end" gap={8}>
      {discard.button}
      <Button type="primary" loading={busy} disabled={!canSubmit} onClick={submit}>
        {t.submit}
      </Button>
    </Flex>
  );

  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={t.title}
      destroyOnHidden
      keyboard={!dirty}
      onCancel={discard.close}
      footer={footer}
    >
      <Flex vertical gap={16}>
        <Flex vertical gap={4}>
          <Typography.Text type="secondary" style={{ wordBreak: 'break-all' }}>
            {t.target(reconDiffId)}
          </Typography.Text>
          <Typography.Text>{t.type(typeName)}</Typography.Text>
          <Typography.Text style={{ wordBreak: 'break-all' }}>{t.ref(refId)}</Typography.Text>
          <Typography.Text strong style={{ fontVariantNumeric: 'tabular-nums' }}>
            {t.expected(money(expectedFen))}
          </Typography.Text>
        </Flex>
        <Alert role="note" type="warning" showIcon message={t.note} />
        <NoteField
          label={t.label}
          placeholder={t.placeholder}
          value={note}
          max={NOTE_MAX}
          count={noteLength}
          error={shownError}
          disabled={busy}
          locked={unknown}
          onChange={(value) => {
            setNote(value);
            if (invalid) setInvalid(noteTooLong(value));
          }}
        />
        {unknown ? (
          <Alert
            type="warning"
            showIcon
            message={t.unknown}
            {...(unknownHint === undefined ? {} : { description: unknownHint })}
          />
        ) : null}
        {error === undefined ? null : <Alert type="error" showIcon message={error} />}
      </Flex>
    </Modal>
  );
}

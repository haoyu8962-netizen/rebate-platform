// useKeyedWrite 的对话框外壳：内容 → 结果提示 → 按钮。平时【取消】【确认…】；结果未知时不能关闭、内容由
// 调用方锁定，只剩【去列表核对】与【重试】。按钮上方写明拒绝原因或「没有收到确定的结果」。
import { LoadingOutlined } from '@ant-design/icons';
import { Alert, Button, Flex, Modal } from 'antd';
import { Fragment, useRef, type ReactElement, type ReactNode } from 'react';
import {
  DIALOG_BODY,
  DIALOG_PROPS,
  useDiscard,
  useRevealNotices,
} from '../../components/dialog/index.ts';
import { fundLedgerTexts } from '../../texts/fund-ledger.ts';
import type { KeyedWrite } from './useKeyedWrite.ts';

const t = fundLedgerTexts.write;

export interface KeyedWriteModalProps {
  readonly title: string;
  /** One of DIALOG. */
  readonly width: number;
  readonly write: KeyedWrite;
  readonly submitText: string;
  /** The write takes something away: a red submit button. */
  readonly danger?: boolean;
  readonly canSubmit: boolean;
  /** Something is filled in: closing asks first. */
  readonly dirty: boolean;
  /** Why the last send was refused, in words (undefined: shown at a field, or not refused). */
  readonly refusal: string | undefined;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
  /** 【去列表核对】: close and read the list again. */
  readonly onCheck: () => void;
  readonly children: ReactNode;
}

export function KeyedWriteModal({
  title,
  width,
  write,
  submitText,
  danger = false,
  canSubmit,
  dirty,
  refusal,
  onSubmit,
  onClose,
  onCheck,
  children,
}: KeyedWriteModalProps): ReactElement {
  const { busy, unknown } = write;
  const content = useRef<HTMLDivElement>(null);
  useRevealNotices(content, { covered: busy, unknown, error: refusal });
  const discard = useDiscard({ dirty, disabled: busy || unknown, text: t.cancel, onClose });
  // Hidden from readers: antd's own `loading` would add its icon's name to the button's.
  const busyIcon = busy ? <LoadingOutlined aria-hidden spin /> : undefined;
  const footer = unknown
    ? [
        <Button
          key="check"
          autoInsertSpace={false}
          disabled={busy}
          onClick={() => {
            write.leave();
            onCheck();
          }}
        >
          {t.check}
        </Button>,
        <Button
          key="retry"
          type="primary"
          autoInsertSpace={false}
          disabled={busy}
          icon={busyIcon}
          onClick={write.retry}
        >
          {t.retry}
        </Button>,
      ]
    : [
        <Fragment key="cancel">{discard.button}</Fragment>,
        <Button
          key="submit"
          type="primary"
          danger={danger}
          autoInsertSpace={false}
          disabled={busy || !canSubmit}
          icon={busyIcon}
          onClick={onSubmit}
        >
          {submitText}
        </Button>,
      ];
  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={width}
      styles={{ body: DIALOG_BODY }}
      title={title}
      keyboard={!busy && !unknown && !dirty}
      closable={!busy && !unknown}
      destroyOnHidden
      footer={footer}
      onCancel={discard.close}
    >
      <Flex vertical gap={16} ref={content}>
        {children}
        {unknown ? (
          <Alert type="warning" showIcon message={t.unknown} description={t.unknownHelp} />
        ) : null}
        {refusal === undefined ? null : (
          <Alert type={unknown ? 'warning' : 'error'} showIcon message={refusal} />
        )}
      </Flex>
    </Modal>
  );
}

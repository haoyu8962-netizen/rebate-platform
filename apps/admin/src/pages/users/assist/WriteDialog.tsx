// 填写后提交的对话框外框：填了内容时 Esc 不关闭、【取消】先问；结果未知后内容锁定，只留【关闭】。
import { Button, Flex, Form, Modal } from 'antd';
import { useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS, useDiscard } from '../../../components/dialog/index.ts';
import { usersTexts } from '../../../texts/users.ts';
import { FailureNotice, type WriteFailure } from '../relations/parts.tsx';

export interface WriteDialogProps {
  readonly title: string;
  readonly width?: number | undefined;
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly failure: WriteFailure | undefined;
  readonly submitText: string;
  readonly danger?: boolean | undefined;
  /** Beside 【取消】, for a dialog of two steps. */
  readonly back?: ReactNode;
  readonly submitDisabled?: boolean | undefined;
  /** 结果未知后【关闭】旁的下一步（不是重发）。 */
  readonly lockedAction?: ReactNode;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export function WriteDialog({
  title,
  width = DIALOG.form,
  dirty,
  busy,
  failure,
  submitText,
  danger = false,
  back,
  submitDisabled = false,
  lockedAction,
  onSubmit,
  onClose,
  children,
}: WriteDialogProps): ReactElement {
  const locked = failure?.unknown === true;
  const discard = useDiscard({
    dirty: dirty && !locked,
    disabled: busy,
    text: usersTexts.relations.cancel,
    onClose,
  });
  // 内容长到要滚动时，提示出现在底部看不见：带到可见处。
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failure !== undefined) notice.current?.scrollIntoView?.({ block: 'nearest' });
  }, [failure]);

  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={width}
      styles={{ body: DIALOG_BODY }}
      title={title}
      keyboard={!busy && (!dirty || locked)}
      closable={!busy}
      onCancel={discard.close}
      footer={
        locked ? (
          <Flex justify="end" gap={8}>
            <Button autoInsertSpace={false} onClick={onClose}>
              {usersTexts.relations.close}
            </Button>
            {lockedAction}
          </Flex>
        ) : (
          <Flex justify="end" gap={8}>
            {discard.button}
            {back}
            <Button
              type="primary"
              autoInsertSpace={false}
              danger={danger}
              loading={busy}
              disabled={submitDisabled}
              onClick={onSubmit}
            >
              {submitText}
            </Button>
          </Flex>
        )
      }
    >
      <Form layout="vertical" component={false} disabled={busy || locked}>
        <Flex vertical gap={16}>
          {children}
          {failure === undefined ? null : (
            <div ref={notice}>
              <FailureNotice failure={failure} />
            </div>
          )}
        </Flex>
      </Form>
    </Modal>
  );
}

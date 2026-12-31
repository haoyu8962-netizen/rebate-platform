// Reason step of 【查看完整手机号】: the operator states why (1–200 characters, sent with the
// reveal and kept in the audit log). Nothing is sent here; 【验证并查看】 hands over to the totp
// step-up.
import { Alert, Button, Flex, Form, Input, Modal } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS, useDiscard } from '../../components/dialog/index.ts';
import { useStepUpWaived } from '../../components/step-up/index.ts';
import { rawCodePointLength } from '../../text-length.ts';
import { usersTexts } from '../../texts/users.ts';
import { REASON_MAX, validReason } from './model.ts';

const t = usersTexts.reveal;

export interface ReasonModalProps {
  readonly initialReason: string;
  readonly onCancel: () => void;
  readonly onConfirm: (reason: string) => void;
}

export function ReasonModal({
  initialReason,
  onCancel,
  onConfirm,
}: ReasonModalProps): ReactElement {
  const waived = useStepUpWaived();
  const reasonId = useId();
  const errorId = useId();
  const [reason, setReason] = useState(initialReason);
  const [invalid, setInvalid] = useState(false);
  const confirm = () => {
    if (!validReason(reason)) {
      setInvalid(true);
      return;
    }
    onConfirm(reason);
  };
  const dirty = reason !== initialReason;
  const discard = useDiscard({ dirty, text: t.cancel, onClose: onCancel });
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
      footer={
        <Flex justify="end" gap={8}>
          {discard.button}
          <Button type="primary" onClick={confirm}>
            {waived ? t.submitWaived : t.submit}
          </Button>
        </Flex>
      }
    >
      <Form layout="vertical" component="div">
        <Flex vertical gap={16}>
          <Alert role="note" type="info" showIcon message={t.note} />
          <Form.Item
            label={t.reasonLabel}
            htmlFor={reasonId}
            required
            validateStatus={invalid ? 'error' : ''}
            help={invalid ? <span id={errorId}>{t.reasonInvalid}</span> : undefined}
          >
            <Input.TextArea
              id={reasonId}
              aria-invalid={invalid ? true : undefined}
              aria-describedby={invalid ? errorId : undefined}
              aria-required
              value={reason}
              rows={3}
              showCount
              count={{ max: REASON_MAX, strategy: rawCodePointLength }}
              placeholder={t.reasonPlaceholder}
              onChange={(event) => {
                setReason(event.target.value);
                if (invalid) setInvalid(!validReason(event.target.value));
              }}
            />
          </Form.Item>
        </Flex>
      </Form>
    </Modal>
  );
}

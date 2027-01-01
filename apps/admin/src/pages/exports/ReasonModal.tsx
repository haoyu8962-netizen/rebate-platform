// Reason step of 【重试】 for an unmasked export (masked=false): the operator states why (1–200
// characters, sent with the retry and kept in the audit log). Nothing is sent here: the caller
// sends it, and brings the reason back when the verification it was asked for is cancelled.
import { Button, Flex, Form, Input, Modal, Typography, theme } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { DIALOG } from '../../components/dialog/index.ts';
import { exportsTexts } from '../../texts/exports.ts';
import { rawCodePointLength } from '../../text-length.ts';
import { REASON_MAX, validReason } from './model.ts';

const t = exportsTexts.reason;

export interface ReasonModalProps {
  /** The reason already typed for this retry. */
  readonly initialReason?: string;
  readonly onCancel: () => void;
  readonly onConfirm: (reason: string) => void;
}

export function ReasonModal({
  initialReason = '',
  onCancel,
  onConfirm,
}: ReasonModalProps): ReactElement {
  const { token } = theme.useToken();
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
  return (
    <Modal
      open
      centered
      width={DIALOG.confirm}
      title={t.title}
      destroyOnHidden
      maskClosable={false}
      // F1-08cv: Esc does not drop a reason already typed.
      keyboard={reason === ''}
      onCancel={onCancel}
      footer={
        <Flex justify="end" gap={8}>
          <Button onClick={onCancel}>{t.cancel}</Button>
          <Button type="primary" onClick={confirm}>
            {t.submit}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        <Typography.Text>{t.note}</Typography.Text>
        <Form layout="vertical" component="div">
          {/* The character count sits below the box: one line of room keeps it clear of the footer. */}
          <Form.Item
            label={t.label}
            htmlFor={reasonId}
            required
            validateStatus={invalid ? 'error' : ''}
            help={invalid ? <span id={errorId}>{t.invalid}</span> : undefined}
            style={{ marginBottom: Math.ceil(token.fontSize * token.lineHeight) }}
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
              placeholder={t.placeholder}
              onChange={(event) => {
                setReason(event.target.value);
                if (invalid) setInvalid(!validReason(event.target.value));
              }}
            />
          </Form.Item>
        </Form>
      </Flex>
    </Modal>
  );
}

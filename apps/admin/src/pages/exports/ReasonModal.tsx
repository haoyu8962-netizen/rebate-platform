// Reason step of 【重试】 for an unmasked export (masked=false): the operator states why (1–200
// characters, sent with the retry and kept in the audit log). Nothing is sent here; the confirm
// button hands over to the totp step-up.
import { SafetyOutlined } from '@ant-design/icons';
import { Alert, Button, Flex, Input, Modal, Typography, theme } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { exportsTexts } from '../../texts/exports.ts';
import { rawCodePointLength } from '../../text-length.ts';
import { REASON_MAX, validReason } from './model.ts';

const t = exportsTexts.reason;

export interface ReasonModalProps {
  readonly onCancel: () => void;
  readonly onConfirm: (reason: string) => void;
}

export function ReasonModal({ onCancel, onConfirm }: ReasonModalProps): ReactElement {
  const { token } = theme.useToken();
  const labelId = useId();
  const errorId = useId();
  const [reason, setReason] = useState('');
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
      width={520}
      title={t.title}
      destroyOnHidden
      maskClosable={false}
      // F1-08cv: Esc does not drop a reason already typed.
      keyboard={reason === ''}
      onCancel={onCancel}
      footer={
        <Flex justify="end" gap={8}>
          <Button onClick={onCancel}>{t.cancel}</Button>
          <Button type="primary" icon={<SafetyOutlined aria-hidden />} onClick={confirm}>
            {t.submit}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={12} style={{ paddingTop: 8 }}>
        <Alert role="note" type="info" showIcon message={t.note} />
        {/* The character count sits below the box: one line of room keeps it clear of the footer. */}
        <Flex vertical gap={6} style={{ paddingBottom: token.fontSize * token.lineHeight }}>
          <Typography.Text id={labelId}>{t.label}</Typography.Text>
          <Input.TextArea
            aria-labelledby={labelId}
            aria-invalid={invalid ? true : undefined}
            aria-describedby={invalid ? errorId : undefined}
            aria-required
            value={reason}
            rows={3}
            showCount
            count={{ max: REASON_MAX, strategy: rawCodePointLength }}
            status={invalid ? 'error' : ''}
            placeholder={t.placeholder}
            onChange={(event) => {
              setReason(event.target.value);
              if (invalid) setInvalid(!validReason(event.target.value));
            }}
          />
        </Flex>
        {invalid ? (
          <Typography.Text id={errorId} type="danger">
            {t.invalid}
          </Typography.Text>
        ) : null}
      </Flex>
    </Modal>
  );
}

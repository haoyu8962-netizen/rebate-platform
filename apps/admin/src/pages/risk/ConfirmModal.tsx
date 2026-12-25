// Enable / disable confirmation of one risk rule: the rule, what changes, the consequence and the
// optional reason (≤200 characters, sent with the change); the totp step-up follows. Nothing is written here; 【确认…】 hands over to the step-up dialog, and this dialog
// is not rendered while that one is open (one dialog at a time; the reason is kept by the page).
import { Alert, Button, Descriptions, Flex, Form, Input, Modal } from 'antd';
import { useId, useRef, useState, type ReactElement } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS } from '../../components/dialog/index.ts';
import { rawCodePointLength } from '../../text-length.ts';
import { riskTexts } from '../../texts/risk.ts';
import {
  REASON_MAX,
  actionLabel,
  sceneLabel,
  statusLabel,
  targetOf,
  type RiskRule,
  type RiskRuleChange,
} from './model.ts';

const t = riskTexts.rules;

export interface ConfirmModalProps {
  readonly rule: RiskRule;
  readonly change: RiskRuleChange;
  /** The reason typed before (kept when the step-up dialog is cancelled back to here). */
  readonly reason: string;
  readonly onCancel: () => void;
  readonly onConfirm: (reason: string) => void;
}

const LABEL_WIDTH = 72;

export function ConfirmModal({
  rule,
  change,
  reason: initialReason,
  onCancel,
  onConfirm,
}: ConfirmModalProps): ReactElement {
  const reasonId = useId();
  const errorId = useId();
  const reason = useRef(initialReason);
  const [tooLong, setTooLong] = useState(false);
  const [filled, setFilled] = useState(initialReason !== '');
  const verb = change === 'enable' ? t.enable : t.disable;
  const stopping = change === 'disable';
  const confirm = () => {
    // Sent as typed: counted in code points as typed, as the server does.
    if (rawCodePointLength(reason.current) > REASON_MAX) {
      setTooLong(true);
      return;
    }
    onConfirm(reason.current);
  };
  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={t.confirm.title(verb)}
      destroyOnHidden
      keyboard={!filled}
      onCancel={onCancel}
      footer={
        <Flex justify="end" gap={8}>
          <Button onClick={onCancel}>{t.confirm.cancel}</Button>
          <Button type="primary" danger={stopping} onClick={confirm}>
            {t.confirm.submit(verb)}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        <Descriptions
          column={1}
          size="small"
          colon={false}
          styles={{ label: { width: LABEL_WIDTH, flex: 'none' } }}
          items={[
            { key: 'rule', label: t.confirm.rule, children: rule.name },
            { key: 'scene', label: t.confirm.scene, children: sceneLabel(rule.scene) },
            { key: 'action', label: t.confirm.action, children: actionLabel(rule.risk_action) },
            {
              key: 'change',
              label: t.confirm.change,
              children: `${statusLabel(rule.status)} → ${statusLabel(targetOf(change))}`,
            },
          ]}
        />
        <Alert type={stopping ? 'warning' : 'info'} showIcon message={t.confirm.effect(verb)} />
        <Form layout="vertical" component="div">
          <Form.Item
            label={t.confirm.reasonLabel}
            htmlFor={reasonId}
            validateStatus={tooLong ? 'error' : ''}
            help={
              tooLong ? <span id={errorId}>{t.confirm.reasonTooLong(REASON_MAX)}</span> : undefined
            }
          >
            <Input.TextArea
              id={reasonId}
              aria-describedby={tooLong ? errorId : undefined}
              aria-invalid={tooLong ? true : undefined}
              defaultValue={initialReason}
              showCount
              count={{ max: REASON_MAX, strategy: rawCodePointLength }}
              rows={3}
              placeholder={t.confirm.reasonPlaceholder}
              onChange={(event) => {
                reason.current = event.target.value;
                setFilled(event.target.value !== '');
                if (rawCodePointLength(event.target.value) <= REASON_MAX) setTooLong(false);
              }}
            />
          </Form.Item>
        </Form>
      </Flex>
    </Modal>
  );
}

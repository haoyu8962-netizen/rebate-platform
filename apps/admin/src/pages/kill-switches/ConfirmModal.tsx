// Change confirmation: what changes, what the chosen direction does, and the optional operation
// note (≤200 characters, sent with the change). Nothing is written here; 【验证并…】 hands over to
// the totp step-up.
import {
  Alert,
  Button,
  Descriptions,
  Flex,
  Form,
  Input,
  Modal,
  Radio,
  Typography,
  theme,
} from 'antd';
import { useId, useRef, useState, type ReactElement } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS } from '../../components/dialog/index.ts';
import { useStepUpWaived } from '../../components/step-up/index.ts';
import { rawCodePointLength } from '../../text-length.ts';
import { killSwitchesTexts as t } from '../../texts/kill-switches.ts';
import {
  changeImpact,
  changeTitle,
  currentLabel,
  currentOf,
  displayName,
  isStopping,
  isUnconnected,
  targetLabel,
  unsetNote,
  verbOf,
  type SwitchRow,
  type SwitchValue,
} from './model.ts';
import { EnumText } from './EnumText.tsx';

export const REASON_MAX = 200;

export interface ConfirmModalProps {
  readonly row: SwitchRow;
  readonly next: SwitchValue;
  /** Enum rows: another option picked in the dialog. */
  readonly onNext: (next: SwitchValue) => void;
  readonly onCancel: () => void;
  /** The operation note as typed (≤200 code points as typed; longer notes cannot be confirmed). */
  readonly onConfirm: (reason: string) => void;
}

export function ConfirmModal({
  row,
  next,
  onNext,
  onCancel,
  onConfirm,
}: ConfirmModalProps): ReactElement {
  const { token } = theme.useToken();
  const reasonId = useId();
  const optionsId = useId();
  // Uncontrolled: the note never round-trips through page state on every keystroke.
  const reason = useRef('');
  const [tooLong, setTooLong] = useState(false);
  /** The note holds text now, or another option was picked: Esc keeps the dialog (F1-08cv). */
  const [filled, setFilled] = useState(false);
  const [opened] = useState(next);
  // F1-08ct: nothing reads the switch yet, so no line may say that the change takes effect.
  const unconnected = isUnconnected(row.key);
  const unset = unsetNote(row);
  const waived = useStepUpWaived();
  const submitText = waived ? t.submitWaived : t.submit;
  const submitUnconnected = waived ? t.unconnected.submitWaived : t.unconnected.submit;
  const small = { fontSize: token.fontSizeSM } as const;
  return (
    <Modal
      {...DIALOG_PROPS}
      open
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={changeTitle(row, next)}
      destroyOnHidden
      keyboard={!filled && next === opened}
      onCancel={onCancel}
      footer={
        <Flex justify="end" gap={8}>
          <Button onClick={onCancel}>{t.cancel}</Button>
          <Button
            type="primary"
            danger={!unconnected && isStopping(row, next)}
            disabled={tooLong}
            onClick={() => onConfirm(reason.current)}
          >
            {unconnected ? submitUnconnected : submitText(verbOf(row, next))}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={16} style={{ paddingTop: token.paddingXS }}>
        <Descriptions
          column={1}
          size="small"
          colon={false}
          styles={{ label: { width: 72, flex: 'none' } }}
          items={[
            {
              key: 'target',
              label: t.target,
              children: (
                <Flex vertical>
                  <Typography.Text strong>{displayName(row.key)}</Typography.Text>
                  {displayName(row.key) === row.key ? null : (
                    <Typography.Text
                      type="secondary"
                      style={{ ...small, fontFamily: token.fontFamilyCode }}
                    >
                      {row.key}
                    </Typography.Text>
                  )}
                </Flex>
              ),
            },
            {
              key: 'change',
              label: t.change,
              children: (
                <Flex vertical>
                  <Typography.Text strong>
                    {`${currentLabel(row)} → ${targetLabel(row, next)}`}
                  </Typography.Text>
                  {unset === null ? null : (
                    <Typography.Text type="secondary" style={small}>
                      {unset}
                    </Typography.Text>
                  )}
                </Flex>
              ),
            },
            {
              key: 'effective',
              label: t.effectiveAt,
              children: unconnected
                ? t.unconnected.effect
                : waived
                  ? t.effectiveWaived
                  : t.effective,
            },
          ]}
        />
        {row.value_type === 'enum' ? (
          <Flex vertical gap={8}>
            <Typography.Text id={optionsId}>{t.newValue}</Typography.Text>
            <Radio.Group
              aria-labelledby={optionsId}
              value={typeof next === 'string' ? next : null}
              onChange={(event) => onNext(event.target.value as SwitchValue)}
            >
              <Flex vertical gap={8}>
                {(row.options ?? []).map((option) => (
                  <Radio key={option} value={option} disabled={option === currentOf(row)}>
                    <EnumText option={option} />
                  </Radio>
                ))}
              </Flex>
            </Radio.Group>
          </Flex>
        ) : null}
        <Alert
          role="note"
          type={unconnected ? 'info' : 'warning'}
          showIcon
          message={t.impact}
          description={changeImpact(row, next)}
        />
        <Form layout="vertical" component={false}>
          {/* The counter is drawn below the box: the margin keeps it inside the dialog. */}
          <Form.Item
            label={t.reasonLabel}
            htmlFor={reasonId}
            style={{ marginBottom: 24 }}
            {...(tooLong ? { validateStatus: 'error', help: t.reasonTooLong(REASON_MAX) } : {})}
          >
            <Input.TextArea
              id={reasonId}
              defaultValue=""
              aria-invalid={tooLong ? true : undefined}
              showCount
              count={{ max: REASON_MAX, strategy: rawCodePointLength }}
              status={tooLong ? 'error' : ''}
              rows={3}
              placeholder={t.reasonPlaceholder}
              onChange={(event) => {
                reason.current = event.target.value;
                setFilled(event.target.value !== '');
                setTooLong(rawCodePointLength(event.target.value) > REASON_MAX);
              }}
            />
          </Form.Item>
        </Form>
      </Flex>
    </Modal>
  );
}

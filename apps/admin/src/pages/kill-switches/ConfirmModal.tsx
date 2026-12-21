// Change confirmation (design-hifi AdmSwitchOff): what changes, its effect, the optional
// operation note (≤200 characters, sent with the change) and the step-up that follows. Nothing is
// written here; 【验证并…】 hands over to the totp step-up.
import { SafetyOutlined } from '@ant-design/icons';
import { Alert, Button, Flex, Input, Modal, Radio, Typography, theme } from 'antd';
import { useId, useRef, useState, type ReactElement } from 'react';
import { rawCodePointLength } from '../../text-length.ts';
import { killSwitchesTexts as t } from '../../texts/kill-switches.ts';
import {
  displayName,
  currentLabel,
  impactOf,
  isStopping,
  isUnconnected,
  neverWritten,
  rawCurrentLabel,
  rawLabel,
  stateLabel,
  targetLabel,
  verbOf,
  currentOf,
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
  /** The note holds text now: Esc keeps the dialog (F1-08cv). */
  const [filled, setFilled] = useState(false);
  const name = displayName(row.key);
  const verb = verbOf(row, next);
  const current = currentOf(row);
  const from = currentLabel(row);
  const to = targetLabel(row, next);
  // F1-10kd: never written: say what is in force now (its default, or nothing) and that this is
  // the first setting; the raw value line never shows 「null」.
  const rawFrom = rawCurrentLabel(row);
  // F1-08ct: nothing reads the switch yet, so no line may say that the change takes effect.
  const unconnected = isUnconnected(row.key);
  const unsetLine = !neverWritten(row)
    ? null
    : unconnected
      ? t.unconnected.unset
      : row.default === null
        ? t.unsetNoDefault
        : t.unsetByDefault(stateLabel(row, row.default));
  const impact = impactOf(row.key);
  const turningOff = isStopping(row, next);
  const label = (text: string) => (
    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
      {text}
    </Typography.Text>
  );
  return (
    <Modal
      open
      centered
      width={640}
      title={unconnected ? t.unconnected.confirmTitle(name) : t.confirmTitle(verb, name)}
      destroyOnHidden
      maskClosable={false}
      keyboard={!filled}
      onCancel={onCancel}
      footer={
        <Flex justify="end" gap={8}>
          <Button onClick={onCancel}>{t.cancel}</Button>
          <Button
            type={turningOff ? 'default' : 'primary'}
            danger={turningOff}
            disabled={tooLong}
            icon={<SafetyOutlined aria-hidden />}
            onClick={() => onConfirm(reason.current)}
          >
            {unconnected ? t.unconnected.submit : t.submit(verb)}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={16} style={{ paddingTop: 8 }}>
        <Typography.Paragraph style={{ margin: 0 }}>
          {unconnected ? t.unconnected.effect : t.effect(verb, name)}
          {impact === null ? null : impact}
        </Typography.Paragraph>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 12,
            padding: 16,
            borderRadius: token.borderRadius,
            background: token.colorFillQuaternary,
          }}
        >
          <Flex vertical gap={2}>
            {label(t.feature)}
            <Typography.Text strong>{name}</Typography.Text>
            <Typography.Text style={{ fontFamily: token.fontFamilyCode, fontSize: 12 }}>
              {row.key}
            </Typography.Text>
          </Flex>
          <Flex vertical gap={2}>
            {label(t.change)}
            <Typography.Text strong>{`${from} → ${to}`}</Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t.valueChange(rawFrom, rawLabel(next))}
            </Typography.Text>
          </Flex>
        </div>
        {unsetLine === null ? null : (
          <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
            {unsetLine}
          </Typography.Text>
        )}
        {row.value_type === 'enum' ? (
          <Flex vertical gap={6}>
            <Typography.Text id={optionsId} strong>
              {t.newValue}
            </Typography.Text>
            <Radio.Group
              aria-labelledby={optionsId}
              value={typeof next === 'string' ? next : null}
              onChange={(event) => onNext(event.target.value as SwitchValue)}
            >
              <Flex vertical gap={8}>
                {(row.options ?? []).map((option) => (
                  <Radio key={option} value={option} disabled={option === current}>
                    <EnumText option={option} />
                  </Radio>
                ))}
              </Flex>
            </Radio.Group>
          </Flex>
        ) : null}
        {/* 后台体验 N-3：字数计数画在文本框下方框外，底部留出一行高，不被下方提示条压住。 */}
        <Flex
          vertical
          gap={6}
          style={{ paddingBottom: Math.ceil(token.fontSize * token.lineHeight) }}
        >
          <Typography.Text id={reasonId} style={{ fontSize: 12 }}>
            {t.reasonLabel}
          </Typography.Text>
          <Input.TextArea
            aria-labelledby={reasonId}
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
        </Flex>
        <Alert
          role="note"
          type="warning"
          showIcon
          style={{
            border: 0,
            alignItems: 'flex-start',
            background: 'var(--color-status-warning-background)',
          }}
          message={
            <Flex vertical gap={4}>
              <Typography.Text strong style={{ color: token.colorWarning }}>
                {t.alertTitle}
              </Typography.Text>
              <Typography.Text>
                {t.alertBody(name, row.key, rawFrom, rawLabel(next))}
                {unconnected ? t.unconnected.alertNote : null}
              </Typography.Text>
            </Flex>
          }
        />
        <Flex vertical gap={4}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            <SafetyOutlined aria-hidden /> {unconnected ? t.unconnected.stepUpHint : t.stepUpHint}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t.permissionLine(row.permissions.join(' / '))}
          </Typography.Text>
        </Flex>
      </Flex>
    </Modal>
  );
}

// Dialogs of the home page configuration page: publish a draft (gray 1–99 or full 100), adjust
// the gray percentage, and the plain confirmation of 转为全量 / 停止灰度 / 回滚. Each names the page
// and what users will see. The percentage is checked as typed (an integer 1–99, never rounded or
// turned into 100); nothing is sent until the operator confirms, the confirm button stays disabled
// while the write is under way, and a refused write shows its reason above the buttons.
import { LoadingOutlined } from '@ant-design/icons';
import { Alert, Button, Descriptions, Flex, Form, Input, Modal, Radio } from 'antd';
import { useId, useState, type ReactElement, type ReactNode } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS } from '../../components/dialog/index.ts';
import { homeConfigTexts as t } from '../../texts/home-config.ts';
import { checkGrayPercent } from './model.ts';

interface DialogProps {
  /** Name of the page the write goes to. */
  readonly page: string;
  readonly writing: boolean;
  /** Why the server refused the last attempt. */
  readonly refusal: ReactNode;
  readonly onCancel: () => void;
}

interface FrameProps extends DialogProps {
  readonly title: string;
  readonly submit: string;
  readonly danger?: boolean;
  /** Label and value of what the write touches and what follows from it. */
  readonly facts: readonly (readonly [string, string])[];
  readonly children?: ReactNode;
  readonly onSubmit: () => void;
}

function Frame({
  page,
  title,
  submit,
  danger = false,
  facts,
  writing,
  refusal,
  children,
  onCancel,
  onSubmit,
}: FrameProps): ReactElement {
  return (
    <Modal
      {...DIALOG_PROPS}
      open
      width={DIALOG.confirm}
      styles={{ body: DIALOG_BODY }}
      title={title}
      destroyOnHidden
      closable={!writing}
      onCancel={() => {
        if (!writing) onCancel();
      }}
      footer={
        <Flex justify="end" gap={8}>
          <Button disabled={writing} onClick={onCancel}>
            {t.actions.cancel}
          </Button>
          <Button
            type="primary"
            danger={danger}
            // The icon stays out of the button's name.
            loading={writing ? { icon: <LoadingOutlined aria-hidden /> } : false}
            disabled={writing}
            onClick={() => {
              if (!writing) onSubmit();
            }}
          >
            {submit}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        {children}
        <Descriptions
          size="small"
          column={1}
          colon={false}
          styles={{ label: { width: 72, flex: 'none' } }}
          items={[[t.confirm.page, page] as const, ...facts].map(([label, value]) => ({
            key: label,
            label,
            children: value,
          }))}
        />
        {refusal}
      </Flex>
    </Modal>
  );
}

function PercentField({
  label,
  value,
  error,
  hint,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly error: string | undefined;
  readonly hint: string;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <Form.Item
      label={label}
      htmlFor={id}
      validateStatus={error === undefined ? '' : 'error'}
      help={error ?? hint}
      style={{ marginBottom: 0 }}
    >
      <Input
        id={id}
        role="spinbutton"
        inputMode="numeric"
        autoComplete="off"
        aria-label={label}
        aria-invalid={error === undefined ? undefined : true}
        disabled={disabled}
        value={value}
        suffix={t.publish.percentSuffix}
        onChange={(event) => onChange(event.target.value)}
        style={{ width: 160 }}
      />
    </Form.Item>
  );
}

export interface PublishModalProps extends DialogProps {
  readonly version: number;
  /** The editor holds unsaved changes: say that `version` is published without them. */
  readonly dirty: boolean;
  /** The fully released version; without one only 100 is accepted. */
  readonly current: number | null;
  readonly onSubmit: (grayPercent: number) => void;
}

export function PublishModal({
  version,
  dirty,
  current,
  onSubmit,
  ...dialog
}: PublishModalProps): ReactElement {
  const [mode, setMode] = useState<'partial' | 'full'>(current === null ? 'full' : 'partial');
  const [percent, setPercent] = useState('10');
  const [error, setError] = useState<string>();
  const checked = checkGrayPercent(percent);
  const submit = () => {
    if (mode === 'full') {
      onSubmit(100);
      return;
    }
    if (!checked.ok) {
      setError(checked.message);
      return;
    }
    setError(undefined);
    onSubmit(checked.value);
  };
  return (
    <Frame
      {...dialog}
      title={t.publish.title(version)}
      submit={t.publish.submit}
      onSubmit={submit}
      facts={[
        [t.confirm.current, current === null ? t.history.none : t.version(current)],
        [
          t.confirm.effect,
          mode === 'full' || current === null
            ? t.publish.fullEffect(version)
            : t.publish.grayEffect(version, checked.ok ? checked.value : null, current),
        ],
      ]}
    >
      {dirty ? (
        <Alert role="note" type="warning" showIcon message={t.publish.savedOnlyAlert(version)} />
      ) : null}
      <Form layout="vertical" requiredMark={false}>
        <Flex vertical gap={16}>
          <Form.Item
            label={t.publish.mode}
            style={{ marginBottom: 0 }}
            help={current === null ? t.publish.onlyFull : undefined}
          >
            <Radio.Group
              value={mode}
              disabled={dialog.writing}
              onChange={(event) => {
                setMode(event.target.value as 'partial' | 'full');
                setError(undefined);
              }}
            >
              <Radio value="partial" disabled={current === null}>
                {t.publish.gray}
              </Radio>
              <Radio value="full">{t.publish.full}</Radio>
            </Radio.Group>
          </Form.Item>
          {mode === 'partial' ? (
            <PercentField
              label={t.publish.percent}
              value={percent}
              error={error}
              hint={t.publish.bucketHint}
              disabled={dialog.writing}
              onChange={(value) => {
                setPercent(value);
                setError(undefined);
              }}
            />
          ) : null}
        </Flex>
      </Form>
    </Frame>
  );
}

export interface GrayModalProps extends DialogProps {
  readonly version: number;
  readonly percent: number;
  readonly onSubmit: (grayPercent: number) => void;
}

export function GrayModal({
  version,
  percent: current,
  onSubmit,
  ...dialog
}: GrayModalProps): ReactElement {
  const [percent, setPercent] = useState(String(current));
  const [error, setError] = useState<string>();
  const checked = checkGrayPercent(percent);
  const submit = () => {
    if (!checked.ok) {
      setError(checked.message);
      return;
    }
    setError(undefined);
    onSubmit(checked.value);
  };
  return (
    <Frame
      {...dialog}
      title={t.gray.title(version)}
      submit={t.gray.submit}
      onSubmit={submit}
      facts={[
        [t.gray.now, t.percent(current)],
        [t.confirm.effect, t.gray.effect(version, checked.ok ? checked.value : null)],
      ]}
    >
      <Form layout="vertical" requiredMark={false}>
        <PercentField
          label={t.gray.percent}
          value={percent}
          error={error}
          hint={t.gray.hint}
          disabled={dialog.writing}
          onChange={(value) => {
            setPercent(value);
            setError(undefined);
          }}
        />
      </Form>
    </Frame>
  );
}

export interface ConfirmActionModalProps extends DialogProps {
  readonly title: string;
  readonly effect: string;
  readonly submit: string;
  readonly danger: boolean;
  readonly onSubmit: () => void;
}

export function ConfirmActionModal({ effect, ...frame }: ConfirmActionModalProps): ReactElement {
  return <Frame {...frame} facts={[[t.confirm.effect, effect]]} />;
}

// Dialogs of the home page configuration page: publish a draft (gray 1–99 or full 100), adjust
// the gray percentage, and the plain confirmation of 转为全量 / 停止灰度 / 回滚. Each names the page
// and what users will see. The percentage is checked as typed (an integer 1–99, never rounded or
// turned into 100); nothing is sent until the operator confirms, the confirm button stays disabled
// while the write is under way, and a refused write shows its reason above the buttons. A changed
// choice or percentage is not dropped by Esc, and 【取消】 and the X ask first.
import { LoadingOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, Descriptions, Flex, Form, Input, Modal, Radio } from 'antd';
import { useId, useState, type ReactElement, type ReactNode } from 'react';
import { DayField } from '../../components/date-range/index.ts';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS, useDiscard } from '../../components/dialog/index.ts';
import { errorIdOf } from '../../components/filter-card/index.ts';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { homeConfigTexts as t } from '../../texts/home-config.ts';
import { beijingMinute, checkGrayPercent, scheduleTime, type PageSchedule } from './model.ts';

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
  /** Something was chosen or typed that closing would lose. */
  readonly changed?: boolean;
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
  changed = false,
  facts,
  writing,
  refusal,
  children,
  onCancel,
  onSubmit,
}: FrameProps): ReactElement {
  const discard = useDiscard({
    dirty: changed,
    disabled: writing,
    text: t.actions.cancel,
    onClose: onCancel,
  });
  return (
    <Modal
      {...DIALOG_PROPS}
      open
      width={DIALOG.confirm}
      styles={{ body: DIALOG_BODY }}
      title={title}
      destroyOnHidden
      closable={!writing}
      keyboard={!writing && !changed}
      onCancel={discard.close}
      footer={
        <Flex justify="end" gap={8}>
          {discard.button}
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

/** The gray percentage a publish starts from. */
const FIRST_PERCENT = '10';
const MINUTES = { format: 'HH:mm' } as const;

function GrayNote({ text }: { readonly text: string | undefined }): ReactElement | null {
  return text === undefined ? null : <Alert role="note" type="warning" showIcon message={text} />;
}

export interface PublishModalProps extends DialogProps {
  readonly version: number;
  /** The editor holds unsaved changes: say that `version` is published without them. */
  readonly dirty: boolean;
  /** The fully released version; without one only 100 is accepted. */
  readonly current: number | null;
  readonly clock: MarkerClock;
  /** What to know about a gray release of this page. */
  readonly grayNote?: string | undefined;
  /** Start from a full release also when a version is released; gray can still be chosen. */
  readonly fullFirst?: boolean;
  /** `publishAt` only for a scheduled publish. */
  readonly onSubmit: (grayPercent: number, publishAt?: string) => void;
}

export function PublishModal({
  version,
  dirty,
  current,
  clock,
  grayNote,
  fullFirst = false,
  onSubmit,
  ...dialog
}: PublishModalProps): ReactElement {
  const firstMode = current === null || fullFirst ? 'full' : 'partial';
  const [mode, setMode] = useState<'partial' | 'full'>(firstMode);
  const [percent, setPercent] = useState(FIRST_PERCENT);
  const [error, setError] = useState<string>();
  const [timed, setTimed] = useState(false);
  const [at, setAt] = useState('');
  const [atError, setAtError] = useState<string>();
  const atId = useId();
  const checked = checkGrayPercent(percent);
  const submit = () => {
    const publishAt = timed ? scheduleTime(at, clock.now()) : undefined;
    const badTime = timed && publishAt === undefined;
    const badPercent = mode === 'partial' && !checked.ok;
    setAtError(badTime ? t.publish.scheduleInvalid : undefined);
    setError(mode === 'partial' && !checked.ok ? checked.message : undefined);
    if (badTime || badPercent) return;
    const share = mode === 'full' || !checked.ok ? 100 : checked.value;
    if (publishAt === undefined) onSubmit(share);
    else onSubmit(share, publishAt);
  };
  const effect =
    mode === 'full' || current === null
      ? t.publish.fullEffect(version)
      : t.publish.grayEffect(version, checked.ok ? checked.value : null, current);
  return (
    <Frame
      {...dialog}
      title={t.publish.title(version)}
      submit={timed ? t.publish.scheduleSubmit : t.publish.submit}
      changed={mode !== firstMode || percent !== FIRST_PERCENT || timed}
      onSubmit={submit}
      facts={[
        [t.confirm.current, current === null ? t.history.none : t.version(current)],
        [t.confirm.effect, timed && at !== '' ? t.publish.scheduleEffect(at, effect) : effect],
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
            <>
              <GrayNote text={grayNote} />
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
            </>
          ) : null}
          <Checkbox
            checked={timed}
            disabled={dialog.writing}
            onChange={(event) => {
              setTimed(event.target.checked);
              setAtError(undefined);
            }}
          >
            {t.publish.schedule}
          </Checkbox>
          {timed ? (
            <Form.Item
              label={t.publish.scheduleAt}
              htmlFor={atId}
              validateStatus={atError === undefined ? '' : 'error'}
              help={<span id={errorIdOf(atId)}>{atError ?? t.publish.scheduleHint}</span>}
              style={{ marginBottom: 0 }}
            >
              <DayField
                id={atId}
                placeholder={t.publish.schedulePlaceholder}
                showTime={MINUTES}
                value={at}
                disabled={dialog.writing}
                describedBy={errorIdOf(atId)}
                onChange={(value) => {
                  setAt(value);
                  setAtError(undefined);
                }}
              />
            </Form.Item>
          ) : null}
        </Flex>
      </Form>
    </Frame>
  );
}

export interface GrayModalProps extends DialogProps {
  readonly version: number;
  readonly percent: number;
  readonly grayNote?: string | undefined;
  readonly onSubmit: (grayPercent: number) => void;
}

export function GrayModal({
  version,
  percent: current,
  grayNote,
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
      changed={percent !== String(current)}
      onSubmit={submit}
      facts={[
        [t.gray.now, t.percent(current)],
        [t.confirm.effect, t.gray.effect(version, checked.ok ? checked.value : null)],
      ]}
    >
      <GrayNote text={grayNote} />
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

export interface CancelScheduleModalProps extends DialogProps {
  readonly schedule: PageSchedule;
  readonly onSubmit: () => void;
}

export function CancelScheduleModal({
  schedule,
  ...frame
}: CancelScheduleModalProps): ReactElement {
  return (
    <Frame
      {...frame}
      title={t.scheduled.cancelTitle(schedule.version)}
      submit={t.scheduled.cancelSubmit}
      danger
      facts={[
        [t.scheduled.at, beijingMinute(schedule.publish_at)],
        [t.confirm.effect, t.scheduled.cancelBody(schedule.version)],
      ]}
    />
  );
}

/** What is going to be published by itself, with the way to stop it. */
export function ScheduleNotice({
  schedule,
  disabled,
  onCancel,
}: {
  readonly schedule: PageSchedule;
  readonly disabled: boolean;
  readonly onCancel: () => void;
}): ReactElement {
  return (
    <Alert
      type="info"
      showIcon
      message={t.scheduled.title(
        schedule.version,
        schedule.gray_percent,
        beijingMinute(schedule.publish_at),
      )}
      description={
        schedule.scheduled_by === null
          ? t.scheduled.note
          : t.scheduled.noteBy(schedule.scheduled_by)
      }
      action={
        <Button size="small" danger disabled={disabled} onClick={onCancel}>
          {t.actions.cancelSchedule}
        </Button>
      }
    />
  );
}

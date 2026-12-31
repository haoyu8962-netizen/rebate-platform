// Parts shared by the write dialogs of the user detail: summary, reason, failure notice, footer.
import { Alert, Button, Descriptions, Flex, Form, Input } from 'antd';
import { useRef, type ReactElement, type ReactNode } from 'react';
import { useRevealNotices } from '../../../components/dialog/index.ts';
import { AdminApiError } from '../../../providers/data/index.ts';
import { writeOutcomeUnknown } from '../../../providers/data/write-outcome.ts';
import { useStepUpWaived } from '../../../components/step-up/index.ts';
import { usersTexts } from '../../../texts/users.ts';
import { rawCodePointLength } from '../../../text-length.ts';
import { REASON_MAX } from '../model.ts';

const t = usersTexts.relations;

/** 原因：去首尾空白后非空，按发送的原值计码点不超过契约上限（AdminUserReason）。 */
export function reasonError(reason: string): string | undefined {
  if (reason.trim() === '') return t.reasonEmpty;
  if (rawCodePointLength(reason) > REASON_MAX) return t.reasonTooLong(REASON_MAX);
  return undefined;
}

export function fieldsOf(cause: unknown): readonly unknown[] {
  if (!(cause instanceof AdminApiError)) return [];
  const data = cause.data;
  if (typeof data === 'object' && data !== null && 'fields' in data && Array.isArray(data.fields))
    return data.fields as unknown[];
  return [];
}

/** A failure that belongs to no single field. */
export function failureOf(cause: unknown): WriteFailure {
  if (cause instanceof AdminApiError && cause.code === 10403)
    return { unknown: false, text: t.forbidden };
  const unknown = writeOutcomeUnknown(cause);
  return { unknown, text: unknown ? t.unknown : t.failed };
}

export interface SummaryItem {
  readonly key: string;
  readonly label: string;
  readonly value: ReactNode;
}

/** Fits the longest label. */
const LABEL_WIDTH = 96;

/** What the write acts on: the first block of every write dialog. */
export function Summary({ items }: { readonly items: readonly SummaryItem[] }): ReactElement {
  return (
    <Descriptions
      column={1}
      size="small"
      colon={false}
      styles={{ label: { width: LABEL_WIDTH, flex: 'none' } }}
      items={items.map((item) => ({ key: item.key, label: item.label, children: item.value }))}
    />
  );
}

export interface WriteFailure {
  /** The write may have been applied. */
  readonly unknown: boolean;
  readonly text: string;
}

/** Why the last write failed, right above the buttons; stays until the next submit. */
export function FailureNotice({ failure }: { readonly failure: WriteFailure }): ReactElement {
  const anchor = useRef<HTMLDivElement>(null);
  useRevealNotices(anchor, {
    covered: false,
    unknown: failure.unknown,
    error: failure.unknown ? undefined : failure.text,
  });
  return (
    <div ref={anchor}>
      <Alert type={failure.unknown ? 'warning' : 'error'} showIcon message={failure.text} />
    </div>
  );
}

export interface ReasonFieldProps {
  readonly id: string;
  readonly value: string;
  readonly error: string | undefined;
  readonly extra?: string | undefined;
  readonly placeholder?: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}

export function ReasonField({
  id,
  value,
  error,
  extra = t.reasonExtra,
  placeholder = t.reasonPlaceholder,
  disabled,
  onChange,
}: ReasonFieldProps): ReactElement {
  return (
    <Form.Item
      label={t.reasonLabel}
      htmlFor={id}
      required
      validateStatus={error === undefined ? '' : 'error'}
      help={error}
      extra={extra}
      style={{ marginBottom: 0 }}
    >
      <Input.TextArea
        id={id}
        value={value}
        rows={3}
        aria-required
        disabled={disabled}
        showCount
        count={{ max: REASON_MAX, strategy: rawCodePointLength }}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </Form.Item>
  );
}

export interface DialogFooterProps {
  readonly busy: boolean;
  readonly submitText?: string | undefined;
  /** For actions that stop something or cannot be undone. */
  readonly danger?: boolean | undefined;
  /** 【取消】 (useDiscard). */
  readonly cancel: ReactElement;
  readonly onSubmit: () => void;
}

export function DialogFooter({
  busy,
  submitText,
  danger = false,
  cancel,
  onSubmit,
}: DialogFooterProps): ReactElement {
  const waived = useStepUpWaived();
  return (
    <Flex justify="end" gap={8}>
      {cancel}
      <Button type="primary" danger={danger} disabled={busy} onClick={onSubmit}>
        {submitText ?? (waived ? t.submitWaived : t.submit)}
      </Button>
    </Flex>
  );
}

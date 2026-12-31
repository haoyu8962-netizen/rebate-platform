// The parts every form field shares: label with error text, a value only the JSON text can change,
// and the start and end of a section or an item.
import { Flex, Form, Typography, theme } from 'antd';
import { useId, type ReactElement, type ReactNode } from 'react';
import { DayField } from '../../../components/date-range/index.ts';
import { errorIdOf } from '../../../components/filter-card/index.ts';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { beijingMinute } from '../model.ts';
import { errorAt, withKey, type Errors, type Json } from './convert.ts';

const t = homeConfigTexts.slots;

export interface FieldProps {
  readonly label: string;
  readonly required?: boolean;
  /** Also written on the element as `data-error`, for SlotDrawer and the search words cards to find it. */
  readonly error?: string | undefined;
  readonly hint?: string | undefined;
  /** `describedBy` is there while an error shows. */
  readonly children: (id: string, describedBy: string | undefined) => ReactNode;
}

export function Field({
  label,
  required = false,
  error,
  hint,
  children,
}: FieldProps): ReactElement {
  const id = useId();
  return (
    <Form.Item
      label={label}
      data-error={error}
      htmlFor={id}
      required={required}
      style={{ marginBottom: 0 }}
      {...(hint === undefined ? {} : { extra: hint })}
      {...(error === undefined
        ? {}
        : { validateStatus: 'error', help: <span id={errorIdOf(id)}>{error}</span> })}
    >
      {children(id, error === undefined ? undefined : errorIdOf(id))}
    </Form.Item>
  );
}

/** The attributes of a plain input in a Field. */
export function inputProps(id: string, describedBy: string | undefined) {
  return describedBy === undefined
    ? { id }
    : { id, 'aria-invalid': true, 'aria-describedby': describedBy };
}

/** A value the form does not know: shown as written, kept as it is. */
export function RawValue({
  value,
  hint = t.raw,
}: {
  readonly value: unknown;
  readonly hint?: string;
}): ReactElement {
  const { token } = theme.useToken();
  return (
    <Flex vertical gap={4}>
      <Typography.Text style={{ fontFamily: token.fontFamilyCode, overflowWrap: 'anywhere' }}>
        {typeof value === 'string' ? value : JSON.stringify(value)}
      </Typography.Text>
      <Typography.Text type="secondary">{hint}</Typography.Text>
    </Flex>
  );
}

const TO_THE_MINUTE = { format: 'HH:mm' } as const;

/** A moment to the minute, written with the +08:00 offset; one that is not touched stays as read. */
export function InstantField({
  label,
  value,
  error,
  onChange,
}: {
  readonly label: string;
  readonly value: unknown;
  readonly error: string | undefined;
  readonly onChange: (value: string | undefined) => void;
}): ReactElement {
  const known =
    value === undefined || (typeof value === 'string' && !Number.isNaN(Date.parse(value)));
  return (
    <Field label={label} error={error}>
      {(id, describedBy) =>
        known ? (
          <DayField
            id={id}
            describedBy={describedBy}
            value={value === undefined ? '' : beijingMinute(value)}
            showTime={TO_THE_MINUTE}
            placeholder={homeConfigTexts.publish.schedulePlaceholder}
            onChange={(next) =>
              onChange(next === '' ? undefined : `${next.replace(' ', 'T')}:00+08:00`)
            }
          />
        ) : (
          <RawValue value={value} />
        )
      }
    </Field>
  );
}

export function RangeFields({
  value,
  errors,
  labels = t.itemRanges,
  onChange,
}: {
  /** A section or an item. */
  readonly value: Json;
  readonly errors: Errors;
  readonly labels?: Readonly<Record<'start_at' | 'end_at', string>>;
  readonly onChange: (change: (value: Json) => Json) => void;
}): ReactElement {
  return (
    <Flex gap={16}>
      {(['start_at', 'end_at'] as const).map((key) => (
        <div key={key} style={{ flex: 1, minWidth: 0 }}>
          <InstantField
            label={labels[key]}
            value={value[key]}
            error={errorAt(errors, key)}
            onChange={(next) => onChange((record) => withKey(record, key, next))}
          />
        </div>
      ))}
    </Flex>
  );
}

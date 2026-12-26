// Single date controls with string values in Beijing time.
import type { Dayjs } from 'dayjs';
import type { FormEvent, KeyboardEvent, ReactElement } from 'react';
import {
  BeijingPicker,
  DAY_FORMAT,
  MONTH_FORMAT,
  END_OF_DAY,
  START_OF_DAY,
  fromText,
} from './beijing.ts';

/** `true`: to the second. */
export type ShowTime = boolean | { readonly format: 'HH:mm' | 'HH:mm:ss' };

export interface DayFieldProps {
  readonly id?: string | undefined;
  /** Accessible name; leave it out when a visible label points at `id`. */
  readonly label?: string | undefined;
  /** '' for no date; text that is not a date in the field's format shows as no date. */
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly showTime?: ShowTime | undefined;
  readonly placeholder?: string | undefined;
  /** Days before this one (`YYYY-MM-DD…`) cannot be picked; typed ones still reach `onChange`. */
  readonly min?: string | undefined;
  readonly disabled?: boolean | undefined;
  /** `id` of the text that explains the field, such as its error (`errorIdOf`). */
  readonly describedBy?: string | undefined;
  /** A day picked without a time means its last moment, so a range includes its end day. */
  readonly endOfDay?: boolean | undefined;
  /** No calendar icon, for two boxes in one filter cell. */
  readonly compact?: boolean | undefined;
}

export type MonthFieldProps = Omit<DayFieldProps, 'showTime' | 'min' | 'endOfDay'>;

function timeFormat(showTime: ShowTime | undefined): string | undefined {
  if (showTime === undefined || showTime === false) return undefined;
  return showTime === true ? 'HH:mm:ss' : showTime.format;
}

/** Enter picks the date; it must not also submit a form around the field. */
function keepEnter(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
}

function Picker({
  picker,
  id,
  label,
  value,
  onChange,
  showTime,
  placeholder,
  min,
  disabled,
  describedBy,
  endOfDay,
  compact,
}: DayFieldProps & { readonly picker: 'date' | 'month' }): ReactElement {
  const time = timeFormat(showTime);
  const day = picker === 'month' ? MONTH_FORMAT : DAY_FORMAT;
  const format = time === undefined ? day : `${day} ${time}`;
  // antd also reports a cleared box as undefined, whatever its types say.
  const report = (date: Dayjs | null | undefined): void => {
    const next = date?.format(format) ?? '';
    if (next !== value) onChange(next);
  };
  // The picker puts the old date back when its text is deleted; its clear icon is for the mouse only.
  const clearEmptied = (event: FormEvent<HTMLDivElement>): void => {
    if (event.target instanceof HTMLInputElement && event.target.value === '') report(null);
  };
  return (
    <div onKeyDown={keepEnter} onInput={clearEmptied} style={{ flex: 1, minWidth: 0 }}>
      <BeijingPicker
        {...(id === undefined ? {} : { id })}
        {...(label === undefined ? {} : { 'aria-label': label })}
        {...(describedBy === undefined ? {} : { 'aria-describedby': describedBy })}
        {...(placeholder === undefined ? {} : { placeholder })}
        {...(disabled === undefined ? {} : { disabled })}
        {...(compact === true ? { suffixIcon: null } : {})}
        {...(min === undefined
          ? {}
          : { disabledDate: (date: Dayjs) => date.format(DAY_FORMAT) < min.slice(0, 10) })}
        picker={picker}
        format={format}
        showTime={
          time === undefined
            ? false
            : { format: time, defaultOpenValue: endOfDay === true ? END_OF_DAY : START_OF_DAY }
        }
        value={fromText(value) ?? null}
        onChange={report}
        // Every pick counts at once: with a time the picker would otherwise drop it unless its
        // confirm button is pressed.
        onCalendarChange={(date) => report(Array.isArray(date) ? date[0] : date)}
        style={{ width: '100%' }}
      />
    </div>
  );
}

export function DayField(props: DayFieldProps): ReactElement {
  return <Picker {...props} picker="date" />;
}

export function MonthField(props: MonthFieldProps): ReactElement {
  return <Picker {...props} picker="month" />;
}

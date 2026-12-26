// A date (or date and time) range as two pickers in one filter field; never antd's RangePicker.
import { ConfigProvider, Flex, Typography, theme } from 'antd';
import { useId, type ReactElement } from 'react';
import { componentsTexts } from '../../texts/components.ts';
import { FilterField, errorIdOf } from '../filter-card/FilterField.tsx';
import { DayField, type ShowTime } from './fields.tsx';

export interface DateRange {
  readonly start: string;
  readonly end: string;
}

export interface DateRangeFieldProps {
  readonly label: string;
  /** Accessible names of the two boxes. */
  readonly startLabel: string;
  readonly endLabel: string;
  /** Beijing wall-clock text, `YYYY-MM-DD` or with ` HH:mm[:ss]` as `showTime` says; '' for none. */
  readonly value: DateRange;
  readonly onChange: (value: DateRange) => void;
  /** With a time the field takes two cells; `true`: to the second. */
  readonly showTime?: ShowTime | undefined;
  /** The page's own message; it replaces the built-in one for an end before the start. */
  readonly error?: string | undefined;
}

const t = componentsTexts.dateRange;

/** Goes straight into a FilterCard, not into a FilterField. */
export function DateRangeField({
  label,
  startLabel,
  endLabel,
  value,
  onChange,
  showTime = false,
  error,
}: DateRangeFieldProps): ReactElement {
  const { token } = theme.useToken();
  const startId = useId();
  const timed = showTime !== false;
  // Two whole dates fit into one cell at 1280 with this padding, not with antd's own.
  const narrowBoxes = { components: { DatePicker: { paddingInline: token.paddingXS } } };
  // Texts of one format order as text.
  const reversed = value.start !== '' && value.end !== '' && value.end < value.start;
  const shownError = error ?? (reversed ? (timed ? t.timeOrder : t.dayOrder) : undefined);
  const describedBy = shownError === undefined ? undefined : errorIdOf(startId);
  return (
    <FilterField label={label} htmlFor={startId} span={timed ? 2 : 1} error={shownError}>
      <ConfigProvider theme={timed ? {} : narrowBoxes}>
        <Flex align="center" gap={timed ? 8 : 4}>
          <DayField
            id={startId}
            label={startLabel}
            placeholder={t.start}
            value={value.start}
            onChange={(start) => onChange({ ...value, start })}
            showTime={showTime}
            describedBy={describedBy}
            compact={!timed}
          />
          <Typography.Text type="secondary">
            {componentsTexts.filterBar.rangeSeparator}
          </Typography.Text>
          <DayField
            label={endLabel}
            placeholder={t.end}
            value={value.end}
            onChange={(end) => onChange({ ...value, end })}
            showTime={showTime}
            endOfDay
            describedBy={describedBy}
            compact={!timed}
          />
        </Flex>
      </ConfigProvider>
    </FilterField>
  );
}

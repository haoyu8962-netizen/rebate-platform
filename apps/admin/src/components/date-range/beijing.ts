// Date strings of the filters (Beijing wall-clock time) as picker values, never through the
// browser's time zone: a picker value is a UTC-mode Dayjs whose fields are the wall-clock fields.
// A local Dayjs could not hold a time the browser's zone skips when daylight saving starts.
import { DatePicker } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import zhCn from 'dayjs/locale/zh-cn.js';
import utc from 'dayjs/plugin/utc.js';

dayjs.extend(utc);

export const DAY_FORMAT = 'YYYY-MM-DD';
export const MONTH_FORMAT = 'YYYY-MM';
/** The time a date gets when it is picked before any time. */
export const START_OF_DAY = dayjs.utc(0);
export const END_OF_DAY = dayjs.utc(0).endOf('day');

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const WALL_CLOCK = /^(\d{4})-(\d{2})(?:-(\d{2})(?: (\d{2}):(\d{2})(?::(\d{2}))?)?)?$/;

/**
 * `YYYY-MM[-DD[ HH:mm[:ss]]]` as a picker value (missing parts at their start); undefined when it
 * is not a real date and time.
 */
export function fromText(text: string): Dayjs | undefined {
  const match = WALL_CLOCK.exec(text.trim());
  if (match === null) return undefined;
  const [year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0] = match
    .slice(1)
    .map((part: string | undefined) => (part === undefined ? undefined : Number(part)));
  const date = new Date(0);
  // Not Date.UTC: it reads the years 0–99 as 1900–1999.
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second);
  const real =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second;
  return real ? dayjs.utc(date) : undefined;
}

type GenerateConfig = Parameters<typeof DatePicker.generatePicker<Dayjs>>[0];

/** antd's own Dayjs configuration in UTC mode, for `date` and `month` pickers in Chinese. */
export const beijingConfig: GenerateConfig = {
  getNow: () => dayjs.utc(Date.now() + BEIJING_OFFSET_MS),
  getFixedDate: (text) => dayjs.utc(text),
  getEndDate: (date) => date.endOf('month'),
  getWeekDay: (date) => date.day(),
  getYear: (date) => date.year(),
  getMonth: (date) => date.month(),
  getDate: (date) => date.date(),
  getHour: (date) => date.hour(),
  getMinute: (date) => date.minute(),
  getSecond: (date) => date.second(),
  getMillisecond: (date) => date.millisecond(),
  addYear: (date, diff) => date.add(diff, 'year'),
  addMonth: (date, diff) => date.add(diff, 'month'),
  addDate: (date, diff) => date.add(diff, 'day'),
  setYear: (date, year) => date.year(year),
  setMonth: (date, month) => date.month(month),
  setDate: (date, day) => date.date(day),
  setHour: (date, hour) => date.hour(hour),
  setMinute: (date, minute) => date.minute(minute),
  setSecond: (date, second) => date.second(second),
  setMillisecond: (date, millisecond) => date.millisecond(millisecond),
  isAfter: (left, right) => left.isAfter(right),
  isValidate: (date) => date.isValid(),
  locale: {
    getWeekFirstDay: () => 1,
    getWeekFirstDate: (_locale, date) => date.subtract((date.day() + 6) % 7, 'day'),
    // Week numbers are shown by week pickers only.
    getWeek: () => 0,
    getShortWeekDays: () => [...(zhCn.weekdaysMin ?? [])],
    getShortMonths: () => [...(zhCn.monthsShort ?? [])],
    format: (_locale, date, format) => date.format(format),
    // The text must be complete: a date typed into a date-time box is not yet a value.
    parse: (_locale, text, formats) => {
      const date = fromText(text);
      return date !== undefined && formats.some((format) => date.format(format) === text.trim())
        ? date
        : null;
    },
  },
};

export const BeijingPicker: ReturnType<typeof DatePicker.generatePicker<Dayjs>> =
  DatePicker.generatePicker<Dayjs>(beijingConfig);

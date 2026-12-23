import { relativeTimeTexts } from '../../../texts/relative-time.ts';

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 上海时区（UTC+8，无夏令时）的 YYYY-MM-DD 与 HH:mm。 */
function shanghai(ms: number): { date: string; time: string } {
  const iso = new Date(ms + BEIJING_OFFSET_MS).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

/**
 * BR-TEXT-11 过去时间：上海日期同一天「今天 HH:mm」、前一天「昨天 HH:mm」、同年更早 MM-DD、
 * 其他 YYYY-MM-DD。按日历日判断，不按 24 小时窗口；无法解析时原样返回。
 */
export function formatRelativeTime(value: string, nowMs: number): string {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return value;
  const at = shanghai(ms);
  const today = shanghai(nowMs).date;
  const yesterday = shanghai(nowMs - DAY_MS).date;
  if (at.date === today) return `${relativeTimeTexts.today} ${at.time}`;
  if (at.date === yesterday) return `${relativeTimeTexts.yesterday} ${at.time}`;
  return at.date.slice(0, 4) === today.slice(0, 4) ? at.date.slice(5) : at.date;
}

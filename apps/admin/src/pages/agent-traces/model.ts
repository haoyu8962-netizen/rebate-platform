// AI 助手记录页的数据辅助：契约类型、接口地址、北京时间显示与输入、两张列表的筛选预检与查询参数、
// 状态标签的叫法与颜色、错误分类。文案在 texts/agent-traces.ts。超时只取行里的 overdue / deadline_at，这里不读时钟。
import type { Schema } from '@couli/contracts-ts';
import type { StatusMapping } from '../../components/status-tag/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { agentTracesTexts } from '../../texts/agent-traces.ts';
import { codePointLength } from '../../text-length.ts';

export type SessionItem = Schema<'AdminAgentSessionListItem'>;
export type SessionPage = Schema<'AdminAgentSessionPage'>;
export type SessionDetail = Schema<'AdminAgentSessionDetail'>;
export type TraceMessage = Schema<'AdminAgentTraceMessage'>;
export type TraceRun = Schema<'AdminAgentTraceRun'>;
export type TraceToolCall = Schema<'AdminAgentTraceToolCall'>;
export type TraceCard = Schema<'AgentHistoryCard'>;
export type Report = Schema<'AdminAgentReport'>;
export type ReportPage = Schema<'AdminAgentReportPage'>;
export type ReportStatus = Schema<'AdminAgentReportStatus'>;
export type HandleBody = Schema<'AdminAgentReportHandleRequest'>;

export const SESSIONS_URL = '/admin/v1/agent-traces/sessions';
export const REPORTS_URL = '/admin/v1/agent-traces/reports';
export const sessionUrl = (id: string): string => `${SESSIONS_URL}/${encodeURIComponent(id)}`;
export const handleUrl = (id: string): string => `${REPORTS_URL}/${encodeURIComponent(id)}/handle`;

/** page_size of both lists (contract ≤ 200). */
export const PAGE_SIZE = 20;
/** The handling note: 1–500 code points after trimming (contract AdminAgentReportHandleRequest). */
export const NOTE_MAX = 500;

export const REPORT_STATUSES: readonly ReportStatus[] = ['pending', 'handled'];

export const REPORT_STATUS = {
  pending: { label: agentTracesTexts.reports.statuses.pending, color: 'warning' },
  handled: { label: agentTracesTexts.reports.statuses.handled, color: 'default' },
} satisfies StatusMapping;

export const SESSION_STATE = {
  live: { label: agentTracesTexts.sessions.live, color: 'processing' },
  expired: { label: agentTracesTexts.sessions.expired, color: 'default' },
} satisfies StatusMapping;

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function two(value: number): string {
  return String(value).padStart(2, '0');
}

/** YYYY-MM-DD HH:mm:ss in Beijing time; unreadable input is shown as is. */
export function beijingTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const date = new Date(ms + BEIJING_OFFSET_MS);
  return `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())}`;
}

const TIME_INPUT = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

/**
 * A typed Beijing time (YYYY-MM-DD[ HH:mm[:ss]]) as ISO 8601 with the +08:00 offset; undefined
 * when it is not a real date and time.
 */
export function beijingInput(value: string): string | undefined {
  const parts = TIME_INPUT.exec(value.trim());
  if (parts === null) return undefined;
  const [, year, month, day, hour = '00', minute = '00', second = '00'] = parts;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return undefined;
  // Reject overflowing values (2026-02-30 rolls over in Date).
  const back = new Date(ms + BEIJING_OFFSET_MS);
  if (
    back.getUTCFullYear() !== Number(year) ||
    back.getUTCMonth() + 1 !== Number(month) ||
    back.getUTCDate() !== Number(day) ||
    back.getUTCHours() !== Number(hour) ||
    back.getUTCMinutes() !== Number(minute) ||
    back.getUTCSeconds() !== Number(second)
  )
    return undefined;
  return iso;
}

/** Errors of the time window: a field that is not a time, or from not earlier than to. */
export interface WindowErrors {
  readonly from?: 'format' | 'range';
  readonly to?: 'format' | 'range';
}

/** The typed window as ISO times; from must be earlier than to (the server refuses from ≥ to). */
export function checkWindow(
  from: string,
  to: string,
): { readonly from?: string; readonly to?: string } | { readonly errors: WindowErrors } {
  const fromText = from.trim();
  const toText = to.trim();
  const fromIso = fromText === '' ? undefined : beijingInput(fromText);
  const toIso = toText === '' ? undefined : beijingInput(toText);
  const errors: { from?: 'format' | 'range'; to?: 'format' | 'range' } = {};
  if (fromText !== '' && fromIso === undefined) errors.from = 'format';
  if (toText !== '' && toIso === undefined) errors.to = 'format';
  if (
    errors.from === undefined &&
    errors.to === undefined &&
    fromIso !== undefined &&
    toIso !== undefined &&
    Date.parse(fromIso) >= Date.parse(toIso)
  ) {
    errors.from = 'range';
    errors.to = 'range';
  }
  if (errors.from !== undefined || errors.to !== undefined) return { errors };
  return {
    ...(fromIso === undefined ? {} : { from: fromIso }),
    ...(toIso === undefined ? {} : { to: toIso }),
  };
}

/** A yes / no filter as typed (undefined: all). */
export type Flag = 'true' | 'false' | undefined;

export interface SessionDraft {
  readonly user: string;
  readonly session: string;
  readonly badcase: Flag;
  readonly reported: Flag;
  readonly from: string;
  readonly to: string;
}

export const EMPTY_SESSION_DRAFT: SessionDraft = {
  user: '',
  session: '',
  badcase: undefined,
  reported: undefined,
  from: '',
  to: '',
};

/** Applied session list conditions (contract parameter names, blank ones left out). */
export type SessionFilters = Readonly<Record<string, string>>;

export function checkSessionDraft(
  draft: SessionDraft,
): { readonly filters: SessionFilters } | { readonly errors: WindowErrors } {
  const window = checkWindow(draft.from, draft.to);
  if ('errors' in window) return { errors: window.errors };
  const user = draft.user.trim();
  const session = draft.session.trim();
  return {
    filters: {
      ...(user === '' ? {} : { user_id: user }),
      ...(session === '' ? {} : { session_id: session }),
      ...(draft.badcase === undefined ? {} : { badcase: draft.badcase }),
      ...(draft.reported === undefined ? {} : { reported: draft.reported }),
      ...(window.from === undefined ? {} : { from: window.from }),
      ...(window.to === undefined ? {} : { to: window.to }),
    },
  };
}

export interface ReportDraft {
  readonly status: ReportStatus | undefined;
  readonly overdue: boolean;
  readonly from: string;
  readonly to: string;
}

export const EMPTY_REPORT_DRAFT: ReportDraft = {
  status: undefined,
  overdue: false,
  from: '',
  to: '',
};

/** Applied report list conditions (contract parameter names, blank ones left out). */
export type ReportFilters = Readonly<Record<string, string>>;

export function checkReportDraft(
  draft: ReportDraft,
): { readonly filters: ReportFilters } | { readonly errors: WindowErrors } {
  const window = checkWindow(draft.from, draft.to);
  if ('errors' in window) return { errors: window.errors };
  return {
    filters: {
      ...(draft.status === undefined ? {} : { status: draft.status }),
      ...(draft.overdue ? { overdue: 'true' } : {}),
      ...(window.from === undefined ? {} : { from: window.from }),
      ...(window.to === undefined ? {} : { to: window.to }),
    },
  };
}

// ---- 列表记忆（后台体验 X-1）：已提交的条件与页码写进网址，后退、刷新时读回 ----------------------

/** 会话留痕页签在网址里的参数（接口查询参数名）。 */
export const SESSION_ADDRESS_KEYS = [
  'user_id',
  'session_id',
  'badcase',
  'reported',
  'from',
  'to',
  'page',
] as const;
/** AI 举报页签在网址里的参数；时间与页码加 report_ 前缀，和会话留痕页签的同名参数分开。 */
export const REPORT_ADDRESS_KEYS = [
  'status',
  'overdue',
  'report_from',
  'report_to',
  'report_page',
] as const;

/** 一个页签读回的起点：输入框里的草稿、已提交的条件、页码。 */
export interface ListStart<D, F> {
  readonly draft: D;
  readonly filters: F;
  readonly page: number;
}

/** 网址里的页码：正整数，否则第 1 页。 */
export function pageOf(value: string | undefined): number {
  const page = Number(value);
  return Number.isInteger(page) && page > 0 ? page : 1;
}

const flagOf = (value: string | undefined): Flag =>
  value === 'true' || value === 'false' ? value : undefined;
const timeOf = (iso: string | undefined): string => (iso === undefined ? '' : beijingTime(iso));

/** 会话留痕页签从网址读回的条件；读不懂（时间不合法等）时整组当没给。 */
export function sessionStartOf(
  values: Readonly<Record<string, string>>,
): ListStart<SessionDraft, SessionFilters> {
  const draft: SessionDraft = {
    user: values['user_id'] ?? '',
    session: values['session_id'] ?? '',
    badcase: flagOf(values['badcase']),
    reported: flagOf(values['reported']),
    from: timeOf(values['from']),
    to: timeOf(values['to']),
  };
  const checked = checkSessionDraft(draft);
  if ('errors' in checked) return { draft: EMPTY_SESSION_DRAFT, filters: {}, page: 1 };
  return { draft, filters: checked.filters, page: pageOf(values['page']) };
}

/** 会话留痕页签写进网址的值（默认值不写）。 */
export function sessionAddressOf(
  filters: SessionFilters,
  page: number,
): Record<string, string | undefined> {
  return {
    user_id: filters['user_id'],
    session_id: filters['session_id'],
    badcase: filters['badcase'],
    reported: filters['reported'],
    from: filters['from'],
    to: filters['to'],
    page: page > 1 ? String(page) : undefined,
  };
}

/**
 * AI 举报页签从网址读回的条件。`overdue`：工作台卡片（/agent/reports?overdue=true）带来的只看超时，
 * 与网址里的 overdue 任一为真即勾上。读不懂时只保留只看超时。
 */
export function reportStartOf(
  values: Readonly<Record<string, string>>,
  overdue: boolean,
): ListStart<ReportDraft, ReportFilters> {
  const status = REPORT_STATUSES.find((value) => value === values['status']);
  const draft: ReportDraft = {
    status,
    overdue: overdue || values['overdue'] === 'true',
    from: timeOf(values['report_from']),
    to: timeOf(values['report_to']),
  };
  const checked = checkReportDraft(draft);
  if ('errors' in checked) {
    const fallback = { ...EMPTY_REPORT_DRAFT, overdue: draft.overdue };
    return { draft: fallback, filters: draft.overdue ? { overdue: 'true' } : {}, page: 1 };
  }
  return { draft, filters: checked.filters, page: pageOf(values['report_page']) };
}

/** AI 举报页签写进网址的值（默认值不写）。 */
export function reportAddressOf(
  filters: ReportFilters,
  page: number,
): Record<string, string | undefined> {
  return {
    status: filters['status'],
    overdue: filters['overdue'],
    report_from: filters['from'],
    report_to: filters['to'],
    report_page: page > 1 ? String(page) : undefined,
  };
}

/** Query of a list page under `filters` (page and page_size always sent). */
export function listQuery(
  filters: Readonly<Record<string, string>>,
  page: number,
): Record<string, string | number> {
  return { page, page_size: PAGE_SIZE, ...filters };
}

/** The handling note fits: 1–500 code points once trimmed (apps/admin/src/text-length.ts). */
export function validNote(note: string): boolean {
  const length = codePointLength(note);
  return length >= 1 && length <= NOTE_MAX;
}

export const codeOf = (cause: unknown): number | undefined =>
  cause instanceof AdminApiError ? cause.code : undefined;

/** A write without a definite answer: no connection, an unreadable answer, a server failure. */
export const outcomeUnknown = (cause: unknown): boolean =>
  !(cause instanceof AdminApiError) ||
  cause.kind !== 'api' ||
  cause.httpStatus >= 500 ||
  cause.code === 50000;

/** The rejected fields of a 20001 answer (data.fields), else none. */
export function rejectedFields(cause: unknown): readonly string[] {
  if (!(cause instanceof AdminApiError)) return [];
  const data = cause.data;
  if (typeof data !== 'object' || data === null) return [];
  const fields = (data as { fields?: unknown }).fields;
  return Array.isArray(fields)
    ? fields.filter((one): one is string => typeof one === 'string')
    : [];
}

/** The overdue filter of an address (?overdue=true, as the workbench card agent_report_overdue sends). */
export function overdueOf(search: string): boolean {
  return new URLSearchParams(search).get('overdue') === 'true';
}

/** Tool arguments as stored (masked), one line; none stored: undefined. */
export function argsText(args: TraceToolCall['args']): string | undefined {
  if (args === null) return undefined;
  return JSON.stringify(args);
}

/** Milliseconds as seconds, nothing rounded away: 3200 → 3.2. */
export function secondsText(ms: number): string {
  return String(ms / 1000);
}

/** A model cost in milli-fen (1/1000 fen) as yuan, every digit kept: 12345 → ¥0.12345. */
export function costText(mfen: number): string {
  const digits = String(mfen).padStart(6, '0');
  return `¥${digits.slice(0, -5)}.${digits.slice(-5).replace(/0{1,3}$/, '')}`;
}

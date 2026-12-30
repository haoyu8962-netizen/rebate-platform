// Send log list (contract adminListNotifyLogs; notify.channels, read only): the conditions, what
// goes into the request and into the address, and how a row's state reads.
import type { Schema } from '@couli/contracts-ts';
import type { StatusMapping } from '../../components/status-tag/index.ts';
import { messagesTexts } from '../../texts/messages.ts';

const t = messagesTexts.logs;

export type SendLog = Schema<'AdminNotifyLogListItem'>;
export type SendLogPage = Schema<'AdminNotifyLogPage'>;
export type LogChannel = SendLog['channel'];
export type LogStatus = SendLog['status'];

export const SEND_LOGS_URL = '/admin/v1/notify-logs';
export const PAGE_SIZE = 20;
export const LOG_CHANNELS = Object.keys(t.channels) as readonly LogChannel[];
export const LOG_STATUSES = Object.keys(t.statuses) as readonly LogStatus[];

const DAY_MS = 86_400_000;
/** The server's longest window. */
const MAX_WINDOW_MS = 31 * DAY_MS;

/** Times are Beijing wall-clock text; both are needed to query. */
export interface LogFilters {
  readonly from: string;
  readonly to: string;
  readonly userId: string;
  readonly code: string | undefined;
  readonly channel: LogChannel | undefined;
  readonly status: LogStatus | undefined;
}

/** The last 7 Beijing days, today included, and nothing else. */
export function defaultFilters(now: number): LogFilters {
  const day = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
  return {
    from: `${day(now - 6 * DAY_MS)} 00:00:00`,
    to: `${day(now)} 23:59:59`,
    userId: '',
    code: undefined,
    channel: undefined,
    status: undefined,
  };
}

const TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
function instantOf(text: string): number | undefined {
  if (!TIME.test(text)) return undefined;
  const ms = Date.parse(`${text.replace(' ', 'T')}+08:00`);
  return Number.isNaN(ms) ? undefined : ms;
}

/** The window as sent: the end is shown as the last second included, the server leaves `to` out. */
function windowOf({ from, to }: Pick<LogFilters, 'from' | 'to'>) {
  const start = instantOf(from);
  const last = instantOf(to);
  if (start === undefined || last === undefined) return undefined;
  const end = last + 1000;
  return start < end && end - start <= MAX_WINDOW_MS ? { start, end } : undefined;
}

export const windowValid = (filters: Pick<LogFilters, 'from' | 'to'>): boolean =>
  windowOf(filters) !== undefined;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const userValid = (userId: string): boolean => userId === '' || UUID.test(userId);

/** The request of conditions that passed windowValid and userValid. */
export function queryOf(filters: LogFilters, page: number): Record<string, string | number> {
  const window = windowOf(filters);
  return {
    page,
    page_size: PAGE_SIZE,
    ...(window === undefined
      ? {}
      : {
          from: new Date(window.start).toISOString(),
          to: new Date(window.end).toISOString(),
        }),
    ...(filters.userId === '' ? {} : { user_id: filters.userId }),
    ...(filters.code === undefined ? {} : { code: filters.code }),
    ...(filters.channel === undefined ? {} : { channel: filters.channel }),
    ...(filters.status === undefined ? {} : { status: filters.status }),
  };
}

export const sameFilters = (a: LogFilters, b: LogFilters): boolean =>
  a.from === b.from &&
  a.to === b.to &&
  a.userId === b.userId &&
  a.code === b.code &&
  a.channel === b.channel &&
  a.status === b.status;

/** Own names: the page's other parameters stay in the same address. */
export const LOG_ADDRESS = {
  keys: ['log_from', 'log_to', 'log_user', 'log_code', 'log_channel', 'log_status', 'log_page'],
} as const;

/** The default window is left out, so that a saved address keeps meaning the last 7 days. */
export function addressOf(
  filters: LogFilters,
  page: number,
  defaults: LogFilters,
): Record<string, string | undefined> {
  const defaultWindow = filters.from === defaults.from && filters.to === defaults.to;
  return {
    log_from: defaultWindow ? undefined : filters.from,
    log_to: defaultWindow ? undefined : filters.to,
    log_user: filters.userId,
    log_code: filters.code,
    log_channel: filters.channel,
    log_status: filters.status,
    log_page: page > 1 ? String(page) : undefined,
  };
}

/** Conditions read back from the address; an unreadable one falls back to its default. */
export function startOf(
  values: Readonly<Record<string, string>>,
  codes: readonly string[],
  defaults: LogFilters,
): { readonly filters: LogFilters; readonly page: number } {
  const given = { from: values['log_from'] ?? '', to: values['log_to'] ?? '' };
  const userId = values['log_user'] ?? '';
  const page = Number(values['log_page']);
  return {
    filters: {
      ...(windowValid(given) ? given : { from: defaults.from, to: defaults.to }),
      userId: userValid(userId) ? userId : '',
      code: codes.find((one) => one === values['log_code']),
      channel: LOG_CHANNELS.find((one) => one === values['log_channel']),
      status: LOG_STATUSES.find((one) => one === values['log_status']),
    },
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

export const LOG_STATES = {
  written: { label: t.states.written, color: 'success' },
  accepted: { label: t.states.accepted, color: 'success' },
  queued: { label: t.states.queued, color: 'processing' },
  failed: { label: t.states.failed, color: 'error' },
  suppressed: { label: t.states.suppressed, color: 'default' },
  unconfirmed: { label: t.states.unconfirmed, color: 'warning' },
} satisfies StatusMapping;

/** What a row's state reads as: accepted by the provider is not delivered. */
export function stateOf(
  row: Pick<SendLog, 'channel' | 'status' | 'unconfirmed'>,
): keyof typeof LOG_STATES {
  if (row.unconfirmed) return 'unconfirmed';
  if (row.status === 'success') return row.channel === 'inbox' ? 'written' : 'accepted';
  return row.status;
}

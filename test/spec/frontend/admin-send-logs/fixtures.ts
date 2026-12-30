// F1-10q fixtures (claude-independent): a fake GET /admin/v1/notify-logs in front of the fake server
// of ../admin-messages/fixtures.ts, which answers everything else the page reads. Rows have the ten
// fields of the rule; ids and users are obvious samples.
import {
  FULL_GRANTS,
  createServer as createMessagesServer,
  failure,
  ok,
  type Grants,
  type RequestLog,
} from '../admin-messages/fixtures.ts';

export const LOGS = '/admin/v1/notify-logs';
export const DAY_MS = 86_400_000;
/** 2026-12-30 00:30 in Beijing, still 2026-12-29 in UTC. */
export const NOW = '2026-12-29T16:30:00Z';
export const USER = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5c01';

export interface LogItem {
  readonly id: string;
  readonly user_id: string | null;
  readonly code: string;
  readonly channel: 'inbox' | 'push' | 'sms';
  readonly status: 'queued' | 'success' | 'failed' | 'suppressed';
  readonly unconfirmed: boolean;
  readonly suppress_reason: 'push_disabled' | null;
  readonly planned_at: string | null;
  readonly sent_at: string | null;
  readonly created_at: string;
}

function item(index: number, patch: Partial<LogItem>): LogItem {
  // One row per minute from 2026-12-29 09:01 (+08:00): the minute tells the rows apart.
  const created_at = `2026-12-29T01:0${index}:08Z`;
  return {
    id: `0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7c0${index}`,
    user_id: USER,
    code: 'WD_SUCCESS',
    channel: 'inbox',
    status: 'success',
    unconfirmed: false,
    suppress_reason: null,
    planned_at: created_at,
    sent_at: null,
    created_at,
    ...patch,
  };
}

/** Beijing 「MM-DD HH:mm」 of a row's created_at, spaces removed. */
export const minuteOf = (index: number): string => `12-2909:0${index}`;

/** Each channel and status the page has words for, in the order of `minuteOf(1…9)`. */
export const ITEMS: readonly LogItem[] = [
  item(1, { sent_at: '2026-12-29T03:21:30Z' }),
  item(2, { channel: 'push', sent_at: '2026-12-29T03:22:30Z' }),
  item(3, { code: 'WD_FAILED', channel: 'sms', sent_at: '2026-12-29T03:23:30Z' }),
  item(4, { channel: 'push', status: 'queued' }),
  item(5, { channel: 'push', status: 'queued', unconfirmed: true }),
  item(6, { code: 'WD_FAILED', channel: 'sms', status: 'failed' }),
  item(7, {
    code: 'UNION_AUTH_EXPIRING',
    channel: 'sms',
    status: 'failed',
    unconfirmed: true,
    user_id: null,
  }),
  item(8, { channel: 'push', status: 'suppressed', suppress_reason: 'push_disabled' }),
  item(9, { channel: 'push', status: 'failed' }),
];

export interface ServerOptions {
  readonly permissions?: Grants;
  readonly items?: readonly LogItem[];
  /** `total` of every page; defaults to the number of matching rows. */
  readonly total?: number;
}

export function createServer(options: ServerOptions = {}) {
  const permissions = options.permissions ?? FULL_GRANTS;
  const rows = options.items ?? ITEMS;
  const messages = createMessagesServer(undefined, { permissions });
  const reads: RequestLog[] = [];
  const failures: Response[] = [];
  let inFlight = 0;

  function answer({ query }: RequestLog): Response {
    if (!permissions.includes('notify.channels'))
      return failure(10403, { reason: 'admin_permission_denied' }, '无权限');
    const from = Date.parse(query['from'] ?? '');
    const to = Date.parse(query['to'] ?? '');
    if (!(from < to && to - from <= 31 * DAY_MS)) return failure(20001, { fields: ['from', 'to'] });
    const matching = rows.filter((row) => {
      const at = Date.parse(row.created_at);
      if (at < from || at >= to) return false;
      const { user_id = row.user_id, code = row.code } = query;
      const { channel = row.channel, status = row.status } = query;
      return (
        user_id === row.user_id &&
        code === row.code &&
        channel === row.channel &&
        status === row.status
      );
    });
    const page = Number(query['page'] ?? '1');
    const page_size = Number(query['page_size'] ?? '20');
    return ok({
      items: matching.toReversed().slice(0, page_size),
      page,
      page_size,
      total: options.total ?? matching.length,
    });
  }

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname !== LOGS) return messages.fetch(input, init);
    const request: RequestLog = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: new Headers(init?.headers),
      body: undefined,
    };
    reads.push(request);
    inFlight += 1;
    try {
      await Promise.resolve();
      return failures.shift() ?? answer(request);
    } finally {
      inFlight -= 1;
    }
  };

  return {
    fetch,
    permissions,
    /** Every request to /admin/v1/notify-logs, in order. */
    reads,
    get pending() {
      return inFlight + messages.pending;
    },
    /** The next list read fails with 50001. */
    failNext() {
      failures.push(failure(50001, undefined, '服务暂时不可用'));
    },
  };
}
export type Server = ReturnType<typeof createServer>;

// F1-10q: the read-only query behind GET /admin/v1/notify-logs (adminListNotifyLogs; 01 F-ADM-15,
// F-MSG-05). Reads only notification's own table app.notify_logs, scoped to the console's app_id;
// writes nothing (no audit record). The window [from, to) on created_at is required and at most
// 31 days, so neither the page nor the count ever scans the whole table. Newest first, id as the
// stable second key. Never returned: dedupe_key (it holds business document ids), sms_biz_id.
//
// Also compiled by the `test` project: erasable syntax only, `import type` for type-only imports,
// relative imports with `.ts`.
import type { Schema } from '@couli/contracts-ts';
import type { DB } from '@couli/db';
import { sql, type Kysely } from 'kysely';

/** Contract AdminPage / AdminPageSize defaults. */
const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The query of the list as the route schema leaves it (from and to required). */
export interface AdminNotifyLogListQuery {
  readonly page?: number;
  readonly page_size?: number;
  readonly from: string;
  readonly to: string;
  readonly user_id?: string;
  readonly code?: string;
  readonly channel?: string;
  readonly status?: string;
}

export type AdminNotifyLogPage = Schema<'AdminNotifyLogPage'>;
type Item = Schema<'AdminNotifyLogListItem'>;

/** A refusal of the list (20001 data.fields), thrown for the controller. */
export class AdminNotifyLogFieldsError extends Error {
  readonly fields: readonly string[];

  constructor(fields: readonly string[]) {
    super('notification: admin send log list refused');
    this.name = 'AdminNotifyLogFieldsError';
    this.fields = fields;
  }
}

function selectItems(db: Kysely<DB>) {
  return db
    .withSchema('app')
    .selectFrom('notify_logs')
    .select([
      'id',
      'user_id',
      'code',
      'channel',
      'status',
      'row_version',
      'suppress_reason',
      'planned_at',
      'sent_at',
      'created_at',
    ]);
}

type Row = Awaited<ReturnType<ReturnType<typeof selectItems>['executeTakeFirstOrThrow']>>;

/**
 * Sent, or about to be, with no result written: a push claimed by push-send.ts (still queued,
 * row_version raised) and a site alert claimed by site-auth-alert (V_CLAIMED: failed, no sent_at,
 * row_version 1; a concluded failure is row_version 2).
 */
export function isUnconfirmed(
  row: Pick<Row, 'channel' | 'status' | 'row_version' | 'sent_at'>,
): boolean {
  if (row.channel === 'push') return row.status === 'queued' && row.row_version >= 1;
  return (
    row.channel === 'sms' &&
    row.status === 'failed' &&
    row.sent_at === null &&
    row.row_version === 1
  );
}

function viewOf(row: Row): Item {
  return {
    id: row.id,
    user_id: row.user_id,
    code: row.code,
    channel: row.channel as Item['channel'],
    status: row.status as Item['status'],
    unconfirmed: isUnconfirmed(row),
    suppress_reason: row.suppress_reason as Item['suppress_reason'],
    planned_at: row.planned_at.toISOString(),
    sent_at: row.sent_at === null ? null : row.sent_at.toISOString(),
    created_at: row.created_at.toISOString(),
  };
}

/**
 * `from` not earlier than `to` (equal included), or more than 31 days between them. Judged by
 * PostgreSQL on the same casts the filters use, at full precision.
 */
async function windowRefused(db: Kysely<DB>, from: string, to: string): Promise<boolean> {
  const { rows } = await sql<{ refused: boolean }>`SELECT (
    ${from}::timestamptz >= ${to}::timestamptz
    OR ${to}::timestamptz - ${from}::timestamptz > interval '31 days'
  ) AS refused`.execute(db);
  return rows[0]?.refused === true;
}

/**
 * One page of the app's send log, newest first. The page and the total are read in one READ ONLY,
 * REPEATABLE READ transaction (as identity's admin-user-device-reads.ts): a push concluded in
 * between changes neither. The total has its own count, so a page past the end still has it.
 */
export async function listAdminNotifyLogs(
  db: Kysely<DB>,
  appId: string,
  query: AdminNotifyLogListQuery,
): Promise<AdminNotifyLogPage> {
  const { from, to, user_id: userId, code, channel, status } = query;
  if (userId !== undefined && !UUID.test(userId)) throw new AdminNotifyLogFieldsError(['user_id']);
  if (await windowRefused(db, from, to)) throw new AdminNotifyLogFieldsError(['from', 'to']);
  const page = query.page ?? DEFAULT_PAGE;
  const pageSize = query.page_size ?? DEFAULT_PAGE_SIZE;
  const [items, total] = await db
    .transaction()
    .setIsolationLevel('repeatable read')
    .setAccessMode('read only')
    .execute(async (snapshot) => {
      let rows = selectItems(snapshot)
        .where('app_id', '=', appId)
        .where('created_at', '>=', sql<Date>`${from}::timestamptz`)
        .where('created_at', '<', sql<Date>`${to}::timestamptz`);
      let count = snapshot
        .withSchema('app')
        .selectFrom('notify_logs')
        .select(sql<string>`count(*)`.as('total'))
        .where('app_id', '=', appId)
        .where('created_at', '>=', sql<Date>`${from}::timestamptz`)
        .where('created_at', '<', sql<Date>`${to}::timestamptz`);
      if (userId !== undefined) {
        rows = rows.where('user_id', '=', userId);
        count = count.where('user_id', '=', userId);
      }
      if (code !== undefined) {
        rows = rows.where('code', '=', code);
        count = count.where('code', '=', code);
      }
      if (channel !== undefined) {
        rows = rows.where('channel', '=', channel);
        count = count.where('channel', '=', channel);
      }
      if (status !== undefined) {
        rows = rows.where('status', '=', status);
        count = count.where('status', '=', status);
      }
      const listed = await rows
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .limit(pageSize)
        .offset((page - 1) * pageSize)
        .execute();
      const counted = await count.executeTakeFirstOrThrow();
      return [listed, Number(counted.total)] as const;
    });
  return {
    items: items.map(viewOf),
    page,
    page_size: pageSize,
    total,
  };
}

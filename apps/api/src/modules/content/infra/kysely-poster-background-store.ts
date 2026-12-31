// B1-15zg: app.poster_backgrounds (content is its only writer), on the primary handle; admin's audit
// port shares each write transaction. Times are written explicitly from the injected Clock, never
// left to now() defaults.
import type { DB } from '@couli/db';
import { sql, type Kysely } from 'kysely';
import type { AuditPort } from '../../platform/index.ts';
import type {
  ActivePosterBackground,
  PosterBackgroundRow,
  PosterBackgroundStore,
  PosterBackgroundTx,
} from '../application/poster-background-admin.ts';
import type {
  PosterBackgroundFormat,
  PosterBackgroundResult,
} from '../domain/poster-background.ts';

/**
 * Namespace of the per-app transaction lock every write takes first
 * (pg_advisory_xact_lock(hashtextextended(namespace || app_id, 0))); distinct from every other text
 * key in the code base.
 */
const POSTER_BACKGROUND_LOCK = 'content.poster_backgrounds:';

const COLUMNS = [
  'id',
  'version',
  'sha256',
  'format',
  'bytes',
  'width',
  'height',
  'uploaded_by',
  'created_at',
  'review_result',
  'reviewed_by',
  'reviewed_at',
  'review_note',
  'disabled_by',
  'disabled_at',
] as const;

interface StoredRow {
  readonly id: string;
  readonly version: number;
  readonly sha256: string;
  readonly format: string;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly uploaded_by: string;
  readonly created_at: Date;
  readonly review_result: string | null;
  readonly reviewed_by: string | null;
  readonly reviewed_at: Date | null;
  readonly review_note: string | null;
  readonly disabled_by: string | null;
  readonly disabled_at: Date | null;
}

function rowOf(row: StoredRow): PosterBackgroundRow {
  return {
    id: row.id,
    version: row.version,
    sha256: row.sha256,
    format: row.format as PosterBackgroundFormat, // poster_backgrounds_format_check
    bytes: row.bytes,
    width: row.width,
    height: row.height,
    uploadedBy: row.uploaded_by,
    createdAt: row.created_at,
    reviewResult: row.review_result as PosterBackgroundResult | null, // …_review_result_check
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    reviewNote: row.review_note,
    disabledBy: row.disabled_by,
    disabledAt: row.disabled_at,
  };
}

/** The app's background in use; null when there is none (then no poster is drawn). */
export async function activePosterBackground(
  db: Kysely<DB>,
  appId: string,
): Promise<ActivePosterBackground | null> {
  const row = await db
    .withSchema('app')
    .selectFrom('poster_backgrounds')
    .select(['version', 'sha256', 'format'])
    .where('app_id', '=', appId)
    .where('review_result', '=', 'approved')
    .where('disabled_at', 'is', null)
    .executeTakeFirst();
  return row === undefined ? null : { ...row, format: row.format as PosterBackgroundFormat };
}

function writeTx(trx: Kysely<DB>, audit: AuditPort): PosterBackgroundTx {
  const app = trx.withSchema('app');
  return {
    async lock(appId) {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${sql.lit(POSTER_BACKGROUND_LOCK)} || ${appId}::text, 0))`.execute(
        trx,
      );
    },

    async latestVersion(appId) {
      const row = await app
        .selectFrom('poster_backgrounds')
        .select((eb) => eb.fn.max('version').as('latest'))
        .where('app_id', '=', appId)
        .executeTakeFirst();
      return Number(row?.latest ?? 0);
    },

    async insert(input, actor, at) {
      const row = await app
        .insertInto('poster_backgrounds')
        .values({
          ...input,
          app_id: actor.appId,
          uploaded_by: actor.loginName,
          uploaded_by_admin_id: actor.adminId,
          created_at: at,
          updated_at: at,
        })
        .returning(COLUMNS)
        .executeTakeFirstOrThrow();
      return rowOf(row);
    },

    async row(appId, id) {
      const row = await app
        .selectFrom('poster_backgrounds')
        .select(COLUMNS)
        .where('app_id', '=', appId)
        .where('id', '=', id)
        .executeTakeFirst();
      return row === undefined ? undefined : rowOf(row);
    },

    async review(id, { result, note }, actor, at) {
      const row = await app
        .updateTable('poster_backgrounds')
        .set({
          review_result: result,
          reviewed_by: actor.loginName,
          reviewed_by_admin_id: actor.adminId,
          reviewed_at: at,
          review_note: note,
          updated_at: at,
        })
        .where('app_id', '=', actor.appId)
        .where('id', '=', id)
        .where('review_result', 'is', null)
        .returning(COLUMNS)
        .executeTakeFirst();
      return row === undefined ? undefined : rowOf(row);
    },

    async disableActive(actor, at, id) {
      let query = app
        .updateTable('poster_backgrounds')
        .set({
          disabled_by: actor.loginName,
          disabled_by_admin_id: actor.adminId,
          disabled_at: at,
          updated_at: at,
        })
        .where('app_id', '=', actor.appId)
        .where('review_result', '=', 'approved')
        .where('disabled_at', 'is', null);
      if (id !== undefined) query = query.where('id', '=', id);
      const row = await query.returning(COLUMNS).executeTakeFirst();
      return row === undefined ? undefined : rowOf(row);
    },

    audit: (input) => audit.append(input),
  };
}

export function createKyselyPosterBackgroundStore(
  db: Kysely<DB>,
  auditWriter: (trx: Kysely<DB>) => AuditPort,
): PosterBackgroundStore {
  return {
    // Count, page and the one in use must describe the same snapshot during concurrent writes.
    page: (appId, offset, limit) =>
      db
        .transaction()
        .setIsolationLevel('repeatable read')
        .execute(async (trx) => {
          const query = trx
            .withSchema('app')
            .selectFrom('poster_backgrounds')
            .where('app_id', '=', appId);
          const count = await query
            .select((eb) => eb.fn.countAll<string | number | bigint>().as('total'))
            .executeTakeFirstOrThrow();
          const rows = await query
            .select(COLUMNS)
            .orderBy('version', 'desc')
            .offset(offset)
            .limit(limit)
            .execute();
          return {
            total: Number(count.total),
            items: rows.map(rowOf),
            active: await activePosterBackground(trx, appId),
          };
        }),

    transaction: (work) => db.transaction().execute((trx) => work(writeTx(trx, auditWriter(trx)))),
  };
}

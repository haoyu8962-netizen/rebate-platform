// B2-03k: Kysely access of the rule publication service, always inside the caller's transaction.
// Writes only this module's tables: commission_rule_versions (insert drafts; update status,
// publisher_id, published_at, revoked_at — the columns couli_app may update since 0032 — B2-03l,
// deleted_at, the soft delete of a draft, and, B2-03zd, effective_from, written once when a draft
// that takes effect on publishing is published),
// commission_rules / commission_rule_reserves (insert with the draft) and commission_rule_trials
// (insert only, 0043). Reads the snapshot sample from commission_splits /
// commission_split_amounts and the order platform from order_keys. No SQL clock: every timestamp
// comes from the injected Clock.
import type { DB } from '@couli/db';
import type { RuleVersionReserve, RuleVersionRow } from '@couli/domain';
import { sql, type Selectable, type Transaction } from 'kysely';
import type { RuleReserve, RuleRow, RuleVersion } from '../domain/rules.ts';

export type VersionRow = Selectable<DB['commission_rule_versions']>;
export type TrialRow = Selectable<DB['commission_rule_trials']>;
export type SplitRow = Selectable<DB['commission_splits']> & { readonly platform: string };
export type AmountRow = Selectable<DB['commission_split_amounts']>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * B2-03l: the one advisory lock key of an app's rule versions, shared by lockAppVersions and
 * shareAppVersions; a name prefixed by this module (as identity's lockDeviceRegistrations), hashed
 * to 64 bits by the statement.
 */
function versionsLockKey(appId: string): string {
  return `commission.rule_versions:${appId}`;
}

/**
 * BR-CALC-11 / BR-CALC-22: the lock of every use case that writes versions (draft, publish, revoke,
 * delete), held until the caller's transaction ends. Two statements, in this order:
 * 1. the app's advisory lock, exclusive. Row locks alone leave two gaps: an app without any version
 *    has no row to lock (two first drafts would take the same version_no), and a reader that scans
 *    the rows twice could meet a version inserted in between and wait in a cycle (40P01);
 * 2. FOR UPDATE on every version row of the app, ordered by id: conflicts with anyone who locks the
 *    rows directly. A statement of its own, after the wait, so it sees what committed meanwhile.
 * Other apps' key and rows are not touched.
 */
export async function lockAppVersions(trx: Transaction<DB>, appId: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${versionsLockKey(appId)}, 0))`.execute(
    trx,
  );
  await trx
    .withSchema('app')
    .selectFrom('commission_rule_versions')
    .select('rule_version_id')
    .where('app_id', '=', appId)
    .orderBy('rule_version_id')
    .forUpdate()
    .execute();
}

/**
 * B2-03l: the lock of validation, the trial and the order snapshot: the same advisory key as
 * lockAppVersions, shared, then FOR SHARE on every version row of the app in the same order. They
 * wait for a writer until it commits (and a writer waits for them), but not for each other. While
 * the shared lock is held no version can be inserted or changed through lockAppVersions, so locking
 * the rows again in a later statement meets no new row.
 */
export async function shareAppVersions(trx: Transaction<DB>, appId: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${versionsLockKey(appId)}, 0))`.execute(
    trx,
  );
  await trx
    .withSchema('app')
    .selectFrom('commission_rule_versions')
    .select('rule_version_id')
    .where('app_id', '=', appId)
    .orderBy('rule_version_id')
    .forShare()
    .execute();
}

/**
 * All version rows of the app that are not deleted drafts (a fresh statement: sees what committed
 * while the lock waited). B2-03l: a deleted draft is, for every use case, a version that does not
 * exist; only drafts are ever deleted, so the published / revoked set is the same either way.
 */
export async function readAppVersions(trx: Transaction<DB>, appId: string): Promise<VersionRow[]> {
  return trx
    .withSchema('app')
    .selectFrom('commission_rule_versions')
    .selectAll()
    .where('app_id', '=', appId)
    .where('deleted_at', 'is', null)
    .orderBy('rule_version_id')
    .execute();
}

/**
 * One version of the app; a deleted draft is not found (B2-03l), nor is an id that is not a UUID
 * (the route only bounds its length; the uuid column would refuse it with a database error).
 */
export async function findVersion(
  trx: Transaction<DB>,
  appId: string,
  ruleVersionId: string,
): Promise<VersionRow | undefined> {
  if (!UUID.test(ruleVersionId)) return undefined;
  return trx
    .withSchema('app')
    .selectFrom('commission_rule_versions')
    .selectAll()
    .where('app_id', '=', appId)
    .where('rule_version_id', '=', ruleVersionId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}

/**
 * B2-03l: the greatest version_no the app has ever used, deleted drafts included (a number is never
 * reused), or null when none has one yet. Called with the app's versions locked FOR UPDATE.
 */
export async function maxVersionNo(trx: Transaction<DB>, appId: string): Promise<number | null> {
  const row = await trx
    .withSchema('app')
    .selectFrom('commission_rule_versions')
    .select((eb) => eb.fn.max('version_no').as('max_no'))
    .where('app_id', '=', appId)
    .executeTakeFirst();
  const value: unknown = row?.max_no ?? null;
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`commission: app ${appId} has a malformed version_no ${String(value)}`);
  }
  return value;
}

export interface VersionPageQuery {
  readonly appId: string;
  readonly status: string | null;
  /** 1-based page. */
  readonly page: number;
  readonly pageSize: number;
}

/**
 * B2-03l: one page of the app's version rows, deleted drafts left out, newest created_at first
 * (rule_version_id descending breaks ties so pages do not overlap), and the total of the filter.
 */
export async function readVersionPage(
  trx: Transaction<DB>,
  q: VersionPageQuery,
): Promise<{ rows: VersionRow[]; total: number }> {
  const app = trx.withSchema('app');
  let rows = app
    .selectFrom('commission_rule_versions')
    .selectAll()
    .where('app_id', '=', q.appId)
    .where('deleted_at', 'is', null);
  let count = app
    .selectFrom('commission_rule_versions')
    .select((eb) => eb.fn.countAll<string>().as('total'))
    .where('app_id', '=', q.appId)
    .where('deleted_at', 'is', null);
  if (q.status !== null) {
    rows = rows.where('status', '=', q.status);
    count = count.where('status', '=', q.status);
  }
  const page = await rows
    .orderBy('created_at', 'desc')
    .orderBy('rule_version_id', 'desc')
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize)
    .execute();
  const counted = await count.executeTakeFirstOrThrow();
  return { rows: page, total: Number(counted.total) };
}

export interface VersionContent {
  readonly rules: RuleRow[];
  readonly reserves: RuleReserve[];
}

/** The ratio rows and reserves of one version of the app, in a stable order. */
export async function readVersionContent(
  trx: Transaction<DB>,
  appId: string,
  ruleVersionId: string,
): Promise<VersionContent> {
  const app = trx.withSchema('app');
  const rules = await app
    .selectFrom('commission_rules')
    .select(['platform', 'level', 'order_type', 'r_own_bp', 'r_direct_bp', 'r_indirect_bp'])
    .where('app_id', '=', appId)
    .where('rule_version_id', '=', ruleVersionId)
    .orderBy('platform')
    .orderBy('level')
    .orderBy('order_type')
    .execute();
  const reserves = await app
    .selectFrom('commission_rule_reserves')
    .select(['platform', 'reserve_bp'])
    .where('app_id', '=', appId)
    .where('rule_version_id', '=', ruleVersionId)
    .orderBy('platform')
    .execute();
  return {
    // Text columns hold contract codes (CHECK constraints); the domain checks them again.
    rules: rules.map((r) => ({
      platform: r.platform as RuleRow['platform'],
      level: r.level as RuleRow['level'],
      order_type: r.order_type as RuleRow['order_type'],
      r_own_bp: r.r_own_bp,
      r_direct_bp: r.r_direct_bp,
      r_indirect_bp: r.r_indirect_bp,
    })),
    reserves: reserves.map((r) => ({
      platform: r.platform as RuleReserve['platform'],
      reserve_bp: r.reserve_bp,
    })),
  };
}

/** A version row plus its content in the shape planSnapshot reads. */
export function asRuleVersion(
  row: VersionRow,
  content: VersionContent,
  fallbackEffective: Date,
): RuleVersion {
  return {
    rule_version_id: row.rule_version_id,
    effective_from: row.effective_from ?? fallbackEffective,
    indirect_enabled: row.indirect_enabled,
    rules: content.rules,
    reserves: content.reserves,
  };
}

export interface DraftWrite {
  readonly ruleVersionId: string;
  readonly appId: string;
  readonly status: string;
  /** Null: the draft takes effect on publishing (BR-CALC-22). */
  readonly effectiveFrom: Date | null;
  readonly indirectEnabled: boolean;
  readonly baseVersionId: string | null;
  readonly drafterId: string;
  /** B2-03l: the app's next number (greatest so far + 1), assigned under the FOR UPDATE lock. */
  readonly versionNo: number;
  /** B2-03l: at most 40 characters (CHECK commission_rule_versions_note_check), or null. */
  readonly note: string | null;
  readonly rules: readonly RuleVersionRow[];
  readonly reserves: readonly RuleVersionReserve[];
  readonly createdAt: Date;
}

/** Inserts the version head and all its rows (append only; a changed draft is a new draft). */
export async function insertDraft(trx: Transaction<DB>, w: DraftWrite): Promise<VersionRow> {
  const app = trx.withSchema('app');
  const version = await app
    .insertInto('commission_rule_versions')
    .values({
      rule_version_id: w.ruleVersionId,
      app_id: w.appId,
      status: w.status,
      effective_from: w.effectiveFrom,
      indirect_enabled: w.indirectEnabled,
      base_version_id: w.baseVersionId,
      drafter_id: w.drafterId,
      version_no: w.versionNo,
      note: w.note,
      created_at: w.createdAt,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  if (w.rules.length > 0) {
    await app
      .insertInto('commission_rules')
      .values(
        w.rules.map((r) => ({
          rule_version_id: w.ruleVersionId,
          app_id: w.appId,
          platform: r.platform,
          level: r.level,
          order_type: r.order_type,
          // Range-checked (0–8000) by the caller before the insert: Number() is exact here.
          r_own_bp: Number(r.r_own_bp),
          r_direct_bp: Number(r.r_direct_bp),
          r_indirect_bp: Number(r.r_indirect_bp),
          created_at: w.createdAt,
        })),
      )
      .execute();
  }
  if (w.reserves.length > 0) {
    await app
      .insertInto('commission_rule_reserves')
      .values(
        w.reserves.map((r) => ({
          rule_version_id: w.ruleVersionId,
          app_id: w.appId,
          platform: r.platform,
          // Range-checked (0–10000) by the caller before the insert.
          reserve_bp: Number(r.reserve_bp),
          created_at: w.createdAt,
        })),
      )
      .execute();
  }
  return version;
}

/**
 * Snapshots of the app with paid_at ∈ [from, to), with the order platform; by order_id.
 * `appearedBy` (B2-03l, AdminCommissionRuleTrial.sample_to): only snapshots that had appeared by
 * then, judged by the snapshot's own created_at (written from the Clock), that moment included. A
 * snapshot created before it but committed a little after it counts as appeared. Absent: the whole
 * window.
 */
export async function readSampleSplits(
  trx: Transaction<DB>,
  appId: string,
  from: Date,
  to: Date,
  appearedBy?: Date,
): Promise<SplitRow[]> {
  let query = trx
    .withSchema('app')
    .selectFrom('commission_splits as s')
    .innerJoin('order_keys as k', (join) =>
      join.onRef('k.app_id', '=', 's.app_id').onRef('k.order_id', '=', 's.order_id'),
    )
    .selectAll('s')
    .select('k.platform')
    .where('s.app_id', '=', appId)
    .where('s.paid_at', '>=', from)
    .where('s.paid_at', '<', to);
  if (appearedBy !== undefined) query = query.where('s.created_at', '<=', appearedBy);
  return query.orderBy('s.order_id').execute();
}

/**
 * Every amount version of the sample orders (same window), for the sample digest. `appearedBy` as
 * readSampleSplits, on the orders' snapshots and on the amount versions themselves: the same orders
 * as readSampleSplits, with the amounts they had by then.
 */
export async function readSampleAmounts(
  trx: Transaction<DB>,
  appId: string,
  from: Date,
  to: Date,
  appearedBy?: Date,
): Promise<AmountRow[]> {
  let query = trx
    .withSchema('app')
    .selectFrom('commission_split_amounts')
    .selectAll()
    .where('app_id', '=', appId)
    .where('order_id', 'in', (qb) => {
      const orders = qb
        .selectFrom('commission_splits')
        .select('order_id')
        .where('app_id', '=', appId)
        .where('paid_at', '>=', from)
        .where('paid_at', '<', to);
      return appearedBy === undefined ? orders : orders.where('created_at', '<=', appearedBy);
    });
  if (appearedBy !== undefined) query = query.where('created_at', '<=', appearedBy);
  return query
    .orderBy('order_id')
    .orderBy('commission_version')
    .orderBy('role')
    .orderBy('user_id')
    .execute();
}

export interface TrialWrite {
  readonly trialId: string;
  readonly appId: string;
  readonly ruleVersionId: string;
  readonly baseVersionId: string | null;
  readonly sampleFrom: Date;
  readonly sampleTo: Date;
  readonly sampleCount: number;
  readonly sampleHash: string;
  readonly report: unknown;
  readonly createdBy: string;
  readonly createdAt: Date;
}

export async function insertTrial(trx: Transaction<DB>, w: TrialWrite): Promise<TrialRow> {
  return trx
    .withSchema('app')
    .insertInto('commission_rule_trials')
    .values({
      trial_id: w.trialId,
      app_id: w.appId,
      rule_version_id: w.ruleVersionId,
      base_version_id: w.baseVersionId,
      sample_from: w.sampleFrom,
      sample_to: w.sampleTo,
      sample_count: w.sampleCount,
      sample_hash: w.sampleHash,
      // pg would send a JS object as text anyway; jsonb gets its JSON text explicitly.
      report: JSON.stringify(w.report),
      created_by: w.createdBy,
      created_at: w.createdAt,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** One trial of the app; an id that is not a UUID is not found (as findVersion). */
export async function findTrial(
  trx: Transaction<DB>,
  appId: string,
  trialId: string,
): Promise<TrialRow | undefined> {
  if (!UUID.test(trialId)) return undefined;
  return trx
    .withSchema('app')
    .selectFrom('commission_rule_trials')
    .selectAll()
    .where('app_id', '=', appId)
    .where('trial_id', '=', trialId)
    .executeTakeFirst();
}

/**
 * PUBLISH: only status, publisher_id, published_at and, for a draft without one (it takes effect on
 * publishing, BR-CALC-22), effective_from; a time the draft names is never overwritten. Guarded by
 * the status read under lock.
 */
export async function markPublished(
  trx: Transaction<DB>,
  w: {
    readonly appId: string;
    readonly ruleVersionId: string;
    readonly fromStatus: string;
    readonly status: string;
    readonly publisherId: string;
    readonly publishedAt: Date;
    /** Set only for a draft without its own time; absent, the column is not touched. */
    readonly effectiveFrom?: Date;
  },
): Promise<VersionRow | undefined> {
  return trx
    .withSchema('app')
    .updateTable('commission_rule_versions')
    .set({
      status: w.status,
      publisher_id: w.publisherId,
      published_at: w.publishedAt,
      ...(w.effectiveFrom === undefined ? {} : { effective_from: w.effectiveFrom }),
    })
    .where('app_id', '=', w.appId)
    .where('rule_version_id', '=', w.ruleVersionId)
    .where('status', '=', w.fromStatus)
    .where('deleted_at', 'is', null)
    .returningAll()
    .executeTakeFirst();
}

/** REVOKE: only status and revoked_at; content and publisher stay as they are. */
export async function markRevoked(
  trx: Transaction<DB>,
  w: {
    readonly appId: string;
    readonly ruleVersionId: string;
    readonly fromStatus: string;
    readonly status: string;
    readonly revokedAt: Date;
  },
): Promise<VersionRow | undefined> {
  return trx
    .withSchema('app')
    .updateTable('commission_rule_versions')
    .set({ status: w.status, revoked_at: w.revokedAt })
    .where('app_id', '=', w.appId)
    .where('rule_version_id', '=', w.ruleVersionId)
    .where('status', '=', w.fromStatus)
    .returningAll()
    .executeTakeFirst();
}

/**
 * B2-03l: soft delete of a draft — only deleted_at is set (couli_app's UPDATE (deleted_at), 0167);
 * the row, its rule and reserve rows and its version_no stay. Guarded by status = 'draft' and not yet
 * deleted; undefined when no row matched.
 */
export async function markDeleted(
  trx: Transaction<DB>,
  w: { readonly appId: string; readonly ruleVersionId: string; readonly deletedAt: Date },
): Promise<VersionRow | undefined> {
  return trx
    .withSchema('app')
    .updateTable('commission_rule_versions')
    .set({ deleted_at: w.deletedAt })
    .where('app_id', '=', w.appId)
    .where('rule_version_id', '=', w.ruleVersionId)
    .where('status', '=', 'draft')
    .where('deleted_at', 'is', null)
    .returningAll()
    .executeTakeFirst();
}

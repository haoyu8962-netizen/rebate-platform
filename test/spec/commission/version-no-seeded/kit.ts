// B2-03zc rule-test kit (claude-independent). BR-CALC-22 / BR-CALC-11: every commission rule version
// carries a number that is unique within its app. A fresh database is numbered by the migrations
// before the seeds insert the placeholder version, so the seed itself has to number it, and the
// migration 0169 numbers the rows older databases already hold without one.
// - runSeeds executes the seed files themselves, in file-name order, each in its own transaction, as
//   packages/db/scripts/seed.ts does.
// - The migration cannot be replayed on a clone: 0169 has already run in the template and the test
//   roles hold no UPDATE on version_no. It runs, text unchanged, in a scratch database of the run's
//   factory role (scratchDatabase of the recon-diffs-unresolved kit) that holds the three rule tables
//   exactly as db/schema.sql declares them (foreign keys left out).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { DB } from '@couli/db';
import { sql, type Kysely } from 'kysely';
import { expect } from 'vitest';

const ROOT = new URL('../../../../', import.meta.url);
const SEEDS = new URL('db/seeds/', ROOT);
const MIGRATION = 'db/migrations/0169_commission-rule-version-no-seeded.sql';

/** The placeholder version of db/seeds/0002_commission-rules.sql. */
export const PLACEHOLDER = '0192f000-0000-7000-8000-00000000b201';
export const APP = 'couli';
/** Both effective_from and published_at of the placeholder in that seed file, to the microsecond. */
export const PLACEHOLDER_SINCE = '2026-01-01T00:00:00.000000+08:00';

const TABLES = [
  'commission_rule_versions',
  'commission_rules',
  'commission_rule_reserves',
] as const;

export async function runSeeds(db: Kysely<DB>): Promise<void> {
  const files = readdirSync(SEEDS)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  expect(files).toContain('0002_commission-rules.sql');
  for (const name of files) {
    const text = readFileSync(new URL(name, SEEDS), 'utf8');
    await db.transaction().execute(async (trx) => {
      await sql.raw(text).execute(trx);
    });
  }
}

/** The Up section of 0169; a missing file is a failed assertion, not a read error. */
export function upMigration(): string {
  const file = new URL(MIGRATION, ROOT);
  expect(existsSync(file), `${MIGRATION} 存在`).toBe(true);
  const text = readFileSync(file, 'utf8');
  const up = /^\s*--\s*Up Migration\b/im.exec(text);
  expect(up, `${MIGRATION} 有 Up 段`).not.toBeNull();
  const rest = text.slice(up!.index);
  const down = /^\s*--\s*Down Migration\b/im.exec(rest);
  return down === null ? rest : rest.slice(0, down.index);
}

/** Runs the Up section in one transaction, as the migration runner does. */
export async function runUp(db: Kysely<DB>, up: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await sql.raw(up).execute(trx);
  });
}

/**
 * Creates the three rule tables of db/schema.sql (columns, CHECKs, keys, indexes) in an empty
 * database. version_no is left nullable whatever the snapshot says: that is the state before 0169.
 */
export async function createRuleTables(db: Kysely<DB>): Promise<void> {
  const schema = readFileSync(new URL('db/schema.sql', ROOT), 'utf8');
  const statements = ['CREATE SCHEMA app;'];
  for (const table of TABLES) {
    const create = new RegExp(`^CREATE TABLE app\\.${table} \\([\\s\\S]*?^\\);`, 'mu').exec(schema);
    expect(create, `db/schema.sql 声明 app.${table}`).not.toBeNull();
    const keys = schema.matchAll(
      new RegExp(
        `^ALTER TABLE ONLY app\\.${table}\\s+ADD CONSTRAINT \\w+ (?:PRIMARY KEY|UNIQUE) [^;]*;`,
        'gmu',
      ),
    );
    const indexes = schema.matchAll(
      new RegExp(`^CREATE (?:UNIQUE )?INDEX \\w+ ON app\\.${table} [^;]*;`, 'gmu'),
    );
    statements.push(create![0], ...[...keys, ...indexes].map((match) => match[0]));
  }
  statements.push(
    'ALTER TABLE app.commission_rule_versions ALTER COLUMN version_no DROP NOT NULL;',
  );
  expect(statements.join('\n')).toContain('commission_rule_versions_app_id_version_no_key');
  for (const statement of statements) await sql.raw(statement).execute(db);
}

export interface NumberedRow {
  readonly app_id: string;
  readonly rule_version_id: string;
  readonly version_no: number | null;
}

/** The number of every version of every app. */
export async function numbers(db: Kysely<DB>): Promise<NumberedRow[]> {
  const { rows } = await sql<NumberedRow>`
    SELECT app_id, rule_version_id, version_no FROM app.commission_rule_versions
    ORDER BY app_id, rule_version_id`.execute(db);
  return rows;
}

/** Every version has a number and no app has the same number twice. */
export function expectNumbered(rows: readonly NumberedRow[]): void {
  expect(rows.length).toBeGreaterThan(0);
  expect(
    rows.filter((row) => row.version_no === null),
    '没有版本号的版本',
  ).toEqual([]);
  const keys = rows.map((row) => `${row.app_id}#${String(row.version_no)}`);
  expect(new Set(keys).size, `App 内版本号唯一：${keys.join(' ')}`).toBe(keys.length);
}

/**
 * Every column of every version, ratio and reserve row as PostgreSQL prints it; version_no is kept
 * only when asked for.
 */
export async function content(db: Kysely<DB>, withVersionNo: boolean) {
  const versions = await sql<{ row: string }>`
    SELECT (CASE WHEN ${withVersionNo}::boolean THEN to_jsonb(v)
                 ELSE to_jsonb(v) - 'version_no' END)::text AS row
    FROM app.commission_rule_versions v ORDER BY v.rule_version_id`.execute(db);
  const rules = await sql<{ row: string }>`
    SELECT to_jsonb(r)::text AS row FROM app.commission_rules r
    ORDER BY r.rule_version_id, r.platform, r.level, r.order_type`.execute(db);
  const reserves = await sql<{ row: string }>`
    SELECT to_jsonb(r)::text AS row FROM app.commission_rule_reserves r
    ORDER BY r.rule_version_id, r.platform`.execute(db);
  return {
    versions: versions.rows.map(({ row }) => row),
    rules: rules.rows.map(({ row }) => row),
    reserves: reserves.rows.map(({ row }) => row),
  };
}

export interface VersionSeed {
  readonly id: string;
  readonly appId: string;
  readonly no: number | null;
  readonly createdAt: string;
  readonly status?: 'draft' | 'published' | 'revoked';
  /** Defaults to created_at; the published rows of one app need distinct instants. */
  readonly effectiveFrom?: string;
  /** Defaults to created_at; a draft has none. */
  readonly publishedAt?: string;
  readonly note?: string;
  readonly deletedAt?: string;
}

/** One version row with two ratio rows and one reserve, so that a rewrite of either would show. */
export async function addVersion(db: Kysely<DB>, v: VersionSeed): Promise<void> {
  const status = v.status ?? 'published';
  const effective = v.effectiveFrom ?? v.createdAt;
  await sql`
    INSERT INTO app.commission_rule_versions
      (rule_version_id, app_id, version_no, status, effective_from, note, created_at, published_at,
       revoked_at, deleted_at)
    VALUES (${v.id}, ${v.appId}, ${v.no}, ${status}, ${effective}, ${v.note ?? null},
      ${v.createdAt}, ${status === 'draft' ? null : (v.publishedAt ?? v.createdAt)},
      ${status === 'revoked' ? v.createdAt : null}, ${v.deletedAt ?? null})`.execute(db);
  await sql`
    INSERT INTO app.commission_rules
      (rule_version_id, app_id, platform, level, order_type, r_own_bp, r_direct_bp, r_indirect_bp)
    VALUES (${v.id}, ${v.appId}, 'jd', 'L1', 'self', 4321, 987, 0),
           (${v.id}, ${v.appId}, 'pdd', 'L3', 'share', 5678, 123, 45)`.execute(db);
  await sql`
    INSERT INTO app.commission_rule_reserves (rule_version_id, app_id, platform, reserve_bp)
    VALUES (${v.id}, ${v.appId}, 'jd', 250)`.execute(db);
}

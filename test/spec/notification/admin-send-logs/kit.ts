// F1-10q rule-test kit (claude-independent): adminListNotifyLogs, GET /admin/v1/notify-logs — the
// read-only list of app.notify_logs of the console's app (permission point notify.channels, no
// step-up, no audit record).
// Real pieces: the admin entry (Fastify inject; login, session, permission and contract checks),
// PostgreSQL as couli_app, Redis (../../admin/auth/kit.ts). Synthetic: the notify_logs rows (written
// directly, columns and constraints as in db/schema.sql), the users rows, the admin accounts.
// A route that is not there yet answers 404, so every test fails on an assertion.
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { sql } from 'kysely';
import { expect } from 'vitest';
import {
  createValidatorCompiler,
  type JsonSchema,
} from '../../../../apps/api/src/modules/platform/validation/index.ts';
import {
  apiRequire,
  fixture,
  type Fixture,
  type Harness,
  type Response,
} from '../../admin/auth/kit.ts';
import { signIn as signInAccount } from '../../union/admin-accounts/kit.ts';

export const PATH = '/admin/v1/notify-logs';
export const OPERATION_ID = 'adminListNotifyLogs';
export const CHANNELS = 'notify.channels';
export const DAY_MS = 86_400_000;
/** Holds the created_at of every row seeded without one (2026-10-09 09:00 +08:00). */
export const WINDOW = {
  from: '2026-10-01T00:00:00+08:00',
  to: '2026-10-10T00:00:00+08:00',
} as const;
const SEEDED_AT = new Date('2026-10-09T01:00:00.000Z');

/** The ten fields of an item, sorted. */
export const ITEM_KEYS = [
  'channel',
  'code',
  'created_at',
  'id',
  'planned_at',
  'sent_at',
  'status',
  'suppress_reason',
  'unconfirmed',
  'user_id',
] as const;

export type Query = Readonly<Record<string, string>>;
export type Channel = 'inbox' | 'push' | 'sms';
export type Status = 'queued' | 'success' | 'failed' | 'suppressed';

// ---- the admin entry ---------------------------------------------------------------------------

export interface AdminOptions {
  /** Permission points; notify.channels alone by default. */
  readonly grants?: readonly string[];
  readonly isSuper?: boolean;
}

function urlOf(query: Query): string {
  const text = new URLSearchParams(query).toString();
  return text === '' ? PATH : `${PATH}?${text}`;
}

/** GET /admin/v1/notify-logs without a token. */
export function anonymous(f: Fixture, query: Query = WINDOW): Promise<Response> {
  return f.app.inject({ method: 'GET', url: urlOf(query), remoteAddress: '127.0.0.1' });
}

/** One signed-in console account of `appId`. */
export async function signIn(h: Harness, f: Fixture, appId: string, options: AdminOptions = {}) {
  const admin = await signInAccount(h, f, appId, {
    grants: options.grants ?? [CHANNELS],
    isSuper: options.isSuper ?? false,
  });
  return {
    /** GET with exactly this query (the default window when none is given). */
    list: (query: Query = WINDOW, headers: Record<string, string> = {}) =>
      f.app.inject({
        method: 'GET',
        url: urlOf(query),
        headers: { ...admin.auth, ...headers },
        remoteAddress: '127.0.0.1',
      }),
  };
}
export type Admin = Awaited<ReturnType<typeof signIn>>;

/** A fresh app with one console account on the admin entry. */
export async function setup(h: Harness, options: AdminOptions = {}) {
  const appId = `admin_notify_logs_${randomUUID().replaceAll('-', '')}`;
  const f = await fixture(h);
  const admin = await signIn(h, f, appId, options);
  return { h, f, appId, ...admin };
}
export type Scenario = Awaited<ReturnType<typeof setup>>;
export type Where = Pick<Scenario, 'h' | 'appId'>;

// ---- rows --------------------------------------------------------------------------------------

export interface Member {
  readonly id: string;
  readonly phone: string;
  readonly phoneHmac: string;
  readonly nickname: string;
}

/** A synthetic users row (notify_logs.user_id references it) with a phone and a nickname. */
export async function seedMember(s: Where): Promise<Member> {
  const id = randomUUID();
  const digits = String(randomBytes(4).readUInt32BE(0) % 10_000).padStart(4, '0');
  const member: Member = {
    id,
    phone: `1990000${digits}`,
    phoneHmac: randomBytes(32).toString('hex'),
    nickname: `nlog-nick-${randomBytes(4).toString('hex')}`,
  };
  const at = new Date('2026-09-01T00:00:00.000Z');
  await sql`INSERT INTO app.users
    (id, app_id, phone_cipher, phone_hmac, nickname, avatar, invite_code, attr_code, level,
     register_method, status, created_at, updated_at)
    VALUES (${id}::uuid, ${s.appId}, ${Buffer.from(`synthetic-cipher:${member.phone}`)},
      ${member.phoneHmac}, ${member.nickname}, 'synthetic', ${randomUUID()}, ${randomUUID()}, 'L1',
      'sms', 'normal', ${at}, ${at})`.execute(s.h.db);
  return member;
}

export interface LogSeed {
  readonly userId?: string | null;
  readonly code?: string;
  readonly channel?: Channel;
  readonly status?: Status;
  readonly rowVersion?: number;
  readonly createdAt?: Date;
  /** Defaults to one second after created_at for `success`, else empty. */
  readonly sentAt?: Date | null;
  readonly smsBizId?: string | null;
}

/** An app.notify_logs row as written. */
export interface LogRow {
  readonly id: string;
  readonly app_id: string;
  readonly user_id: string | null;
  readonly code: string;
  readonly channel: Channel;
  readonly dedupe_key: string;
  readonly planned_at: Date;
  readonly sent_at: Date | null;
  readonly status: Status;
  readonly row_version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly suppress_reason: string | null;
  readonly sms_biz_id: string | null;
}

function build(appId: string, seed: LogSeed): LogRow {
  const createdAt = seed.createdAt ?? SEEDED_AT;
  const status = seed.status ?? 'success';
  const sentByDefault = status === 'success' ? new Date(createdAt.getTime() + 1000) : null;
  return {
    id: randomUUID(),
    app_id: appId,
    user_id: seed.userId ?? null,
    code: seed.code ?? 'WD_SUCCESS',
    channel: seed.channel ?? 'inbox',
    dedupe_key: `nlog-dedupe:${randomUUID()}`,
    planned_at: new Date(createdAt.getTime() + 250),
    sent_at: seed.sentAt === undefined ? sentByDefault : seed.sentAt,
    status,
    row_version: seed.rowVersion ?? 0,
    created_at: createdAt,
    updated_at: createdAt,
    // notify_logs_suppressed_check: a reason exactly on suppressed rows.
    suppress_reason: status === 'suppressed' ? 'push_disabled' : null,
    sms_biz_id: seed.smsBizId ?? null,
  };
}

/** Every notify_logs row of the app, by id. */
export function storedLogs(s: Where) {
  return s.h.db
    .selectFrom('notify_logs')
    .selectAll()
    .where('app_id', '=', s.appId)
    .orderBy('id')
    .execute();
}

/** Writes the rows in one INSERT and checks they are all there; returned in the order given. */
export async function seedLogs(s: Where, seeds: readonly LogSeed[]): Promise<LogRow[]> {
  const before = (await storedLogs(s)).length;
  const rows = seeds.map((seed) => build(s.appId, seed));
  await s.h.db.insertInto('notify_logs').values(rows).execute();
  expect(await storedLogs(s), 'precondition: every seeded row is stored').toHaveLength(
    before + rows.length,
  );
  return rows;
}

/** What a list must leave alone: the app's notify_logs rows and its audit records. */
export async function footprint(s: Where) {
  const audits = await s.h.db
    .selectFrom('audit_logs')
    .select('id')
    .where('app_id', '=', s.appId)
    .orderBy('id')
    .execute();
  return { logs: await storedLogs(s), audits: audits.map((row) => String(row.id)) };
}

// ---- expected shapes ---------------------------------------------------------------------------

/** The item a row must be shown as (instants in epoch milliseconds). */
export function view(row: LogRow, unconfirmed = false): Record<string, unknown> {
  return {
    id: row.id,
    user_id: row.user_id,
    code: row.code,
    channel: row.channel,
    status: row.status,
    unconfirmed,
    suppress_reason: row.suppress_reason,
    planned_at: row.planned_at.getTime(),
    sent_at: row.sent_at === null ? null : row.sent_at.getTime(),
    created_at: row.created_at.getTime(),
  };
}

/** A response item with its times turned into epoch milliseconds. */
export function normalize(item: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...item };
  for (const key of ['planned_at', 'sent_at', 'created_at']) {
    const value = out[key];
    if (typeof value === 'string') out[key] = Date.parse(value);
  }
  return out;
}

/** created_at descending, then id descending (a uuid orders as its lower-case text). */
export function newestFirst(rows: readonly LogRow[]): LogRow[] {
  return [...rows].sort((a, b) => {
    const byTime = b.created_at.getTime() - a.created_at.getTime();
    if (byTime !== 0) return byTime;
    return a.id < b.id ? 1 : -1;
  });
}

// ---- responses ---------------------------------------------------------------------------------

interface OperationDoc {
  readonly operationId?: string;
  readonly responses: Record<
    string,
    { readonly content?: Record<string, { readonly schema: JsonSchema }> }
  >;
}
type Paths = Record<string, Record<string, OperationDoc>>;
let contract: Promise<Paths> | undefined;

/** The operation in contracts/openapi.yaml. */
export async function operation(): Promise<OperationDoc> {
  const parser = apiRequire('@readme/openapi-parser') as {
    dereference(path: string, options: object): Promise<{ paths: Paths }>;
  };
  const file = fileURLToPath(new URL('../../../../contracts/openapi.yaml', import.meta.url));
  contract ??= parser
    .dereference(file, { resolve: { external: false } })
    .then((document) => document.paths);
  const found = (await contract)[PATH]?.['get'];
  expect(found, `GET ${PATH} in contracts/openapi.yaml`).toBeDefined();
  return found!;
}

async function conforms(response: Response): Promise<void> {
  const status = response.statusCode < 400 ? '200' : response.statusCode < 500 ? '4XX' : '5XX';
  const schema = (await operation()).responses[status]?.content?.['application/json']?.schema;
  expect(schema, `${OPERATION_ID} documents ${status}`).toBeDefined();
  const check = createValidatorCompiler()({ schema: schema!, httpPart: 'body' });
  expect(check(response.json()), JSON.stringify(check.errors)).toBe(true);
}

export interface Page {
  readonly items: Record<string, unknown>[];
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
}

/** The page of a successful list. */
export async function page(response: Response): Promise<Page> {
  const text = JSON.stringify(response.json());
  expect(response.statusCode, text).toBe(200);
  const body = response.json<{ code: number; data: Page }>();
  expect(body.code, text).toBe(0);
  expect(Object.keys(body.data).sort(), text).toEqual(['items', 'page', 'page_size', 'total']);
  await conforms(response);
  return body.data;
}

/** The whole list for `query` is exactly `expected`, newest first, and `total` counts it. */
export async function expectList(
  admin: Pick<Admin, 'list'>,
  query: Query,
  expected: readonly LogRow[],
): Promise<void> {
  const label = JSON.stringify(query);
  const got = await page(await admin.list(query));
  expect(got.items.map(normalize), label).toEqual(newestFirst(expected).map((row) => view(row)));
  expect(got.total, label).toBe(expected.length);
}

async function refused(response: Response, http: number, code: number): Promise<unknown> {
  const text = JSON.stringify(response.json());
  expect(response.statusCode, text).toBe(http);
  const body = response.json<{ code: number; data?: unknown }>();
  expect(body.code, text).toBe(code);
  await conforms(response);
  return body.data;
}

/** data.fields of a 20001. */
export async function invalidFields(response: Response): Promise<string[]> {
  const data = (await refused(response, 400, 20001)) as { fields?: string[] } | undefined;
  expect(Array.isArray(data?.fields), JSON.stringify(data)).toBe(true);
  return [...data!.fields!].sort();
}

/** 20001 naming exactly these parameters. */
export async function invalid(response: Response, fields: readonly string[]): Promise<void> {
  expect(await invalidFields(response)).toEqual([...fields].sort());
}

/** 10403 of an account without the permission point. */
export async function denied(response: Response): Promise<void> {
  expect(await refused(response, 403, 10403)).toEqual({ reason: 'admin_permission_denied' });
}

/** 10001 without a session. */
export async function unauthenticated(response: Response): Promise<void> {
  await refused(response, 401, 10001);
}

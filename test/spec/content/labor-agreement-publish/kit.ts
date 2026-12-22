// F1-08czf: one database behind two real entries. The console (admin) entry and its fixtures come
// from agreements-admin/kit.ts, the member (api) entry and its fixtures from
// identity/labor-agreement/kit.ts. Expected values are written here from the specification; nothing
// of the implementation is imported to compute them. All agreement texts are sample words.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sql, type KyselyPlugin, type RootOperationNode } from 'kysely';
import { afterAll, beforeAll, expect } from 'vitest';
import { loadConfig } from '../../../../apps/api/src/modules/platform/config/index.ts';
import {
  createWrappedKeyring,
  LocalKeyProvider,
} from '../../../../apps/api/src/modules/platform/crypto/index.ts';
import * as identity from '../../identity/labor-agreement/kit.ts';
import {
  factory,
  input,
  publishOk,
  snapshot,
  useHarness,
  type Harness,
  type HttpApp,
  type Overrides,
  type Publish,
  type Setup,
  type TestingEntry,
} from '../agreements-admin/kit.ts';

export const KEYS = {
  version: 'legal.labor_agreement.version',
  url: 'legal.labor_agreement.text_url',
  sha256: 'legal.labor_agreement.text_sha256',
  resign: 'legal.labor_agreement.resign_from_version',
} as const;
/** The address used in the test environment when API_PUBLIC_BASE_URL is not set. */
export const DEFAULT_BASE = 'https://api.local.invalid';
export const FILE_PATH = '/legal/labor-agreement/';

export const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
export const fileUrl = (digest: string, base = DEFAULT_BASE) => `${base}${FILE_PATH}${digest}.txt`;

type Node = Record<string, unknown>;
export const text = (value: string, marks?: Node[]): Node => ({
  type: 'text',
  text: value,
  ...(marks === undefined ? {} : { marks }),
});
export const block = (type: string, content?: Node[], attrs?: Node): Node => ({
  type,
  ...(attrs === undefined ? {} : { attrs }),
  ...(content === undefined ? {} : { content }),
});
export const doc = (...content: Node[]) => JSON.stringify({ type: 'doc', content });

/** A request that publishes the given version with one sample paragraph; signing again by default. */
export function labor(version: number, patch: Partial<Publish> = {}): Publish {
  const minimum = patch.min_version ?? version;
  return input({
    title: `样例标题 ${version}`,
    body: doc(block('paragraph', [text(`样例文字 ${version}`)])),
    min_version: minimum,
    requires_resign: minimum === version,
    expected_version: version - 1,
    ...patch,
  });
}
/** The exact file of labor(version): title, blank line, the paragraph, one final newline. */
export const laborFile = (version: number) =>
  Buffer.from(`样例标题 ${version}\n\n样例文字 ${version}\n`, 'utf8');

export const publishLabor = (f: Setup, version: number, patch: Partial<Publish> = {}) =>
  publishOk(f, 'labor_agreement', labor(version, patch));

export interface Stack {
  h: Harness;
  api: identity.Kit;
}
/** The console harness, plus the api entry on the same database and Redis. */
export function useStack(load: () => Promise<TestingEntry>): Stack {
  const stack = {} as Stack;
  let database: Awaited<ReturnType<TestingEntry['createTestDatabase']>> | undefined;
  let redis: Awaited<ReturnType<TestingEntry['acquireTestRedis']>> | undefined;
  stack.h = useHarness(async () => {
    const testing = await load();
    return {
      createTestDatabase: async () => (database = await testing.createTestDatabase()),
      acquireTestRedis: async () => (redis = await testing.acquireTestRedis()),
    };
  });
  // Registered after the harness hooks: opened after them and (reverse order) closed before them.
  beforeAll(async () => {
    if (database === undefined || redis === undefined) throw new Error('no test database');
    stack.api = await identity.open(database, redis);
  }, 180_000);
  afterAll(async () => identity.close(stack.api));
  return stack;
}

/** A member with a verified identity in the console's app, able to call the signed api routes. */
export async function member(stack: Stack, appId: string): Promise<identity.Fixture> {
  await sql`INSERT INTO app.app_versions (id, app_id, platform, channel, latest_version, min_supported_version, update_title, update_notes, store_url, default_store, store_listings)
    VALUES (${randomUUID()}, ${appId}, 'ios', 'appstore', '2.0.0', '2.0.0', 'fixture', 'fixture', 'https://example.test/app', 'appstore', '[]'::jsonb)`.execute(
    stack.api.db,
  );
  await identity.config(stack.api, appId, {
    'legal.operator_entity.name': identity.CONFIG['legal.operator_entity.name'],
    'legal.operator_entity.credit_code': identity.CONFIG['legal.operator_entity.credit_code'],
  });
  return identity.fixture(stack.api, { appId });
}

export interface LaborAgreement {
  version: number;
  text_url: string;
  text_sha256: string;
  need_sign: boolean;
  signed_version: number | null;
}
/** GET /v1/me/labor-agreement, checked against the contract. */
export async function current(stack: Stack, user: identity.Fixture): Promise<LaborAgreement> {
  return identity.envelope(stack.api, await user.get(), 0).data as unknown as LaborAgreement;
}
/** Signs exactly what the api returned. */
export async function sign(stack: Stack, user: identity.Fixture, shown: LaborAgreement) {
  const body = { version: shown.version, text_sha256: shown.text_sha256, agreed: true };
  identity.signed(stack.api, await user.sign(body));
}

export interface RawResponse {
  statusCode: number;
  headers: Record<string, unknown>;
  rawPayload: Buffer;
}
/** The path of an address (or a path as it is) on the api entry, with no request header at all. */
export async function download(stack: Stack, address: string): Promise<RawResponse> {
  const app = stack.api.app as unknown as {
    inject(input: {
      method: 'GET';
      url: string;
      headers: Record<string, string>;
    }): Promise<RawResponse>;
  };
  const url = address.startsWith('https://') ? new URL(address).pathname : address;
  return app.inject({ method: 'GET', url, headers: {} });
}
export function expectFile(response: RawResponse, bytes: Buffer) {
  expect(response.statusCode).toBe(200);
  expect(response.headers['location']).toBeUndefined();
  expect(String(response.headers['content-type']).toLowerCase()).toBe('text/plain; charset=utf-8');
  expect(response.headers['x-content-type-options']).toBe('nosniff');
  expect(String(response.headers['cache-control'])).toContain('immutable');
  expect(response.rawPayload.length).toBe(bytes.length);
  expect(sha256(response.rawPayload)).toBe(sha256(bytes));
}

/** Everything a publication may write for the app. */
export async function state(h: Harness, appId: string) {
  return {
    ...(await snapshot(h, appId)),
    texts: await h.db
      .selectFrom('agreement_texts')
      .selectAll()
      .where('app_id', '=', appId)
      .orderBy('type')
      .orderBy('version')
      .execute(),
  };
}
export type State = Awaited<ReturnType<typeof state>>;
const isLabor = (row: { key: string }) => row.key.startsWith('legal.labor_agreement.');
export const laborItems = (s: State) => s.items.filter(isLabor);
export const laborHistory = (s: State) => s.versions.filter(isLabor);
/** key → value of the labor agreement configuration. */
export const laborValues = (s: State): Record<string, unknown> =>
  Object.fromEntries(laborItems(s).map((row) => [row.key, row.value]));
export const expectedValues = (version: number, minimum: number, file: Buffer) => ({
  [KEYS.version]: version,
  [KEYS.url]: fileUrl(sha256(file)),
  [KEYS.sha256]: sha256(file),
  [KEYS.resign]: minimum,
});

/** A second console entry over the same data; the harness closes it after the test. */
export async function adminApp(
  h: Harness,
  f: Setup,
  patch: Partial<Overrides>,
): Promise<{ app: HttpApp; token: string }> {
  const app = await (await factory())('admin', { ...f.overrides, ...patch });
  h.apps.push(app);
  await app.init();
  return { app, token: f.token };
}
/** What loadConfig gives a staging node; only synthetic keys generated for this run. */
export async function stagingConfig(h: Harness, extra: Record<string, string> = {}) {
  const directory = dirname(h.env['FIELD_KEYRING_FILE']!);
  const master = randomBytes(32);
  const masterFile = join(directory, 'synthetic-prior-master.hex');
  const keyringFile = join(directory, 'synthetic-prior-keyring.json');
  const wrapped = await createWrappedKeyring(new LocalKeyProvider(master));
  writeFileSync(masterFile, master.toString('hex'), { mode: 0o600 });
  writeFileSync(keyringFile, JSON.stringify(wrapped), { mode: 0o600 });
  return loadConfig({
    ...h.env,
    APP_ENV: 'staging',
    PRIOR_IDENTITY_KEY_PROVIDER: 'local',
    PRIOR_IDENTITY_MASTER_KEY_FILE: masterFile,
    PRIOR_IDENTITY_KEYRING_FILE: keyringFile,
    ...extra,
  });
}

function insertedTable(node: RootOperationNode): string | undefined {
  if (node.kind === 'InsertQueryNode') return node.into?.table.identifier.name;
  if (node.kind !== 'RawNode') return undefined;
  return /insert\s+into\s+(?:"?app"?\.)?"?(\w+)/i.exec(node.sqlFragments.join(' '))?.[1];
}
/** Handles whose completed INSERTs call `hook` before the application sees their result. */
export function afterInserts(
  h: Harness,
  hook: (table: string) => Promise<void>,
): Overrides['dbHandles'] {
  const tables = new WeakMap<object, string>();
  const plugin: KyselyPlugin = {
    transformQuery({ node, queryId }) {
      const table = insertedTable(node);
      if (table !== undefined) tables.set(queryId, table);
      return node;
    },
    async transformResult({ result, queryId }) {
      const table = tables.get(queryId);
      if (table !== undefined) await hook(table);
      return result;
    },
  };
  // The pool stays: a write outside the transaction must not join it by accident.
  return { db: h.db.withPlugin(plugin), dbRead: null, close: async () => undefined };
}

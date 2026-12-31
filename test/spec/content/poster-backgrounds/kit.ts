// B1-15zg: poster backgrounds through the real admin entry, database role and memory media store.
// The generated DB types do not have the table yet, so it is read with plain SQL.
import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { expect, vi } from 'vitest';
import {
  MEDIA_STORE,
  type MemoryMediaStore,
} from '../../../../apps/api/src/modules/platform/media/index.ts';
import { createValidatorCompiler } from '../../../../apps/api/src/modules/platform/validation/index.ts';
import { grant, seed, type Seed } from '../../admin/accounts/kit.ts';
import {
  fixture,
  signedIn,
  type Harness,
  type HttpApp,
  type Response,
} from '../../admin/auth/kit.ts';
import { CONTENT_TYPE } from '../../platform/multipart/http-kit.ts';
import { filePart, multipart } from '../image-assets/kit.ts';
import { contract } from '../pages-admin/kit.ts';
import { PNG } from './fixtures.ts';

export { contract };
export const PREFIX = '/admin/v1/poster-backgrounds';
export const MEDIA_BASE = 'https://media.poster.test/media/';
export const ROUTES = {
  upload: { method: 'POST', path: PREFIX, id: 'adminUploadPosterBackground' },
  list: { method: 'GET', path: PREFIX, id: 'adminListPosterBackgrounds' },
  review: { method: 'POST', path: `${PREFIX}/{id}/review`, id: 'adminReviewPosterBackground' },
  disable: { method: 'POST', path: `${PREFIX}/{id}/disable`, id: 'adminDisablePosterBackground' },
} as const;
export type Operation = keyof typeof ROUTES;
export type Status = 'pending' | 'active' | 'rejected' | 'disabled';

/** One poster background as the task's specification words it. */
export interface Poster {
  id: string;
  version: number;
  url: string;
  width: number;
  height: number;
  bytes: number;
  status: Status;
  uploaded_by: string;
  uploaded_at: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  disabled_by: string | null;
  disabled_at: string | null;
}
export interface PosterList {
  items: Poster[];
  page: number;
  page_size: number;
  total: number;
  active_version: number | null;
}
const KEYS = [
  'id',
  'version',
  'url',
  'width',
  'height',
  'bytes',
  'status',
  'uploaded_by',
  'uploaded_at',
  'reviewed_by',
  'reviewed_at',
  'review_note',
  'disabled_by',
  'disabled_at',
];
export const APPROVE = { result: 'approved' };
export const REJECT = { result: 'rejected', note: '画面文字太小' };
export const CONFLICT = { resource: 'poster_background' };

export const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const newAppId = () => `b1_15zg_${randomUUID().replaceAll('-', '').slice(0, 20)}`;

/** The default caller holds content.poster only; `owner` is the app's super admin. */
export async function setup(h: Harness, appId = newAppId()) {
  // Without the migration every case stops at this assertion, never at a database error.
  const { rows } = await sql<{ present: boolean }>`
    SELECT to_regclass('app.poster_backgrounds') IS NOT NULL AS present
  `.execute(h.db);
  expect(rows, 'app.poster_backgrounds exists').toEqual([{ present: true }]);
  const f = await fixture(h, { env: { MEDIA_PUBLIC_BASE_URL: MEDIA_BASE } });
  const owner = await seed(h, appId, { isSuper: true });
  const actor = await seed(h, appId);
  await grant(h, actor, owner, ['content.poster']);
  const session = await signedIn(f, actor);
  const media = f.app.get<MemoryMediaStore>(MEDIA_STORE);
  // The memory store cannot list its files: keep the digest of everything it really stored.
  const digests = new Set<string>();
  const store = media.put.bind(media);
  media.put = async (input) => {
    const result = await store(input);
    digests.add(input.sha256);
    return result;
  };
  const files = () => [...digests].sort();
  return { ...f, appId, owner, actor, token: session.admin_token, media, files };
}
export type Setup = Awaited<ReturnType<typeof setup>>;

/** The same site used by another account of the same app. */
export async function signIn(f: Setup, account: Seed): Promise<Setup> {
  const session = await signedIn(f, account);
  return { ...f, actor: account, token: session.admin_token };
}
export async function member(h: Harness, f: Setup, permissions: readonly string[]) {
  const account = await seed(h, f.appId);
  await grant(h, account, f.owner, permissions);
  return signIn(f, account);
}
/** The same site used by the super admin of a second app. */
export async function otherApp(h: Harness, f: Setup): Promise<Setup> {
  const appId = newAppId();
  const owner = await seed(h, appId, { isSuper: true });
  return signIn({ ...f, appId, owner }, owner);
}

/** Moves the test clock, so that two steps never share an instant, and returns the new time. */
export function tick(f: Pick<Setup, 'clock'>): Date {
  f.clock.advanceMs(5000);
  return f.clock.now();
}

export interface Caller {
  app: HttpApp;
  token: string | null;
}
export interface Sent {
  op: Operation;
  response: Response;
}
interface InjectApp {
  inject(input: {
    method: 'GET' | 'POST';
    url: string;
    headers: Record<string, string>;
    payload?: Buffer | string;
    remoteAddress: string;
  }): Promise<Response>;
}
async function send(
  f: Caller,
  op: Operation,
  url: string,
  body?: { type: string; payload: Buffer | string },
): Promise<Sent> {
  const response = await (f.app as unknown as InjectApp).inject({
    method: ROUTES[op].method,
    url,
    headers: {
      ...(f.token === null ? {} : { authorization: `Bearer ${f.token}` }),
      ...(body === undefined ? {} : { 'content-type': body.type }),
    },
    ...(body === undefined ? {} : { payload: body.payload }),
    remoteAddress: '127.0.0.1',
  });
  return { op, response };
}
export function upload(
  f: Caller,
  bytes: Buffer = PNG,
  declared: { filename?: string; mimetype?: string } = {},
) {
  const payload = multipart([{ ...filePart(bytes), ...declared }]);
  return send(f, 'upload', PREFIX, { type: CONTENT_TYPE, payload });
}
export const list = (f: Caller, query = '') => send(f, 'list', `${PREFIX}${query}`);
export const review = (f: Caller, id: string, body: object) =>
  send(f, 'review', `${PREFIX}/${encodeURIComponent(id)}/review`, {
    type: 'application/json',
    payload: JSON.stringify(body),
  });
export const disable = (f: Caller, id: string) =>
  send(f, 'disable', `${PREFIX}/${encodeURIComponent(id)}/disable`);

type Validator = ReturnType<ReturnType<typeof createValidatorCompiler>>;
let validators: Promise<Map<string, Validator>> | undefined;
/** The response matches the contract's schema for its exact status, or else for its class. */
async function validate({ op, response }: Sent, label: string) {
  validators ??= (async () => {
    const { paths } = await contract();
    const compile = createValidatorCompiler();
    const checks = new Map<string, Validator>();
    for (const [name, route] of Object.entries(ROUTES)) {
      const operation = paths[route.path]?.[route.method.toLowerCase()];
      for (const [status, value] of Object.entries(operation?.responses ?? {})) {
        const schema = value.content['application/json']?.schema;
        if (schema === undefined) continue;
        checks.set(`${name}:${status}`, compile({ schema, httpPart: 'body' }));
      }
    }
    return checks;
  })();
  const checks = await validators;
  const status = String(response.statusCode);
  const check = checks.get(`${op}:${status}`) ?? checks.get(`${op}:${status.charAt(0)}XX`);
  expect(check, `${label} contract response ${status} of ${op}`).toBeDefined();
  expect(check!(response.json()), `${label} ${JSON.stringify(check!.errors)}`).toBe(true);
}

async function success<T>(sent: Sent, label: string): Promise<T> {
  expect(sent.response.statusCode, label).toBe(200);
  expect(sent.response.json(), label).toMatchObject({ code: 0 });
  await validate(sent, label);
  return sent.response.json<{ data: T }>().data;
}
const iso = (value: string) => new Date(value).toISOString();
/** Every key is there; times are returned in one spelling, so whole objects can be compared. */
function normal(value: Poster, label: string): Poster {
  expect(Object.keys(value), label).toEqual(expect.arrayContaining(KEYS));
  return {
    ...value,
    uploaded_at: iso(value.uploaded_at),
    reviewed_at: value.reviewed_at === null ? null : iso(value.reviewed_at),
    disabled_at: value.disabled_at === null ? null : iso(value.disabled_at),
  };
}
/** 200 of an upload, a review or a disabling: `data` is the poster background itself. */
export async function poster(sent: Sent, label = ''): Promise<Poster> {
  return normal(await success<Poster>(sent, label), label);
}
export async function listed(sent: Sent, label = ''): Promise<PosterList> {
  const data = await success<PosterList>(sent, label);
  expect(Object.keys(data), label).toEqual(
    expect.arrayContaining(['items', 'page', 'page_size', 'total', 'active_version']),
  );
  return { ...data, items: data.items.map((item) => normal(item, label)) };
}

const STATUS: Readonly<Record<number, number>> = {
  10001: 401,
  10403: 403,
  20001: 400,
  20902: 409,
  30701: 404,
  50001: 500,
};
export async function rejected(sent: Sent, code: number, data?: object, label = '') {
  expect(sent.response.statusCode, label).toBe(STATUS[code]);
  const body = sent.response.json();
  expect(body, label).toMatchObject({ code });
  if (data !== undefined) expect(body, label).toMatchObject({ data });
  await validate(sent, label);
}

/** A poster background brought to `status` through the interfaces (`active` replaces the old). */
export async function make(f: Setup, status: Status, bytes: Buffer = PNG): Promise<Poster> {
  tick(f);
  let made = await poster(await upload(f, bytes), 'upload');
  if (status !== 'pending') {
    tick(f);
    made = await poster(await review(f, made.id, status === 'rejected' ? REJECT : APPROVE));
  }
  if (status === 'disabled') {
    tick(f);
    made = await poster(await disable(f, made.id));
  }
  expect(made.status).toBe(status);
  return made;
}

export async function rows(h: Harness, appId: string) {
  const result = await sql<Record<string, unknown>>`
    SELECT * FROM app.poster_backgrounds WHERE app_id = ${appId} ORDER BY version
  `.execute(h.db);
  return result.rows;
}
export function audits(h: Harness, appId: string) {
  return h.db
    .selectFrom('audit_logs')
    .selectAll()
    .where('app_id', '=', appId)
    .orderBy('id')
    .execute();
}
/** Runs `run` and returns the audit rows of any action that it added to this app. */
export async function logged<T>(h: Harness, f: Setup, run: () => Promise<T>) {
  const before = new Set((await audits(h, f.appId)).map((row) => row.id));
  const result = await run();
  const logs = (await audits(h, f.appId)).filter((row) => !before.has(row.id));
  return { result, logs };
}

/** All poster backgrounds and audit rows of all apps, so a write under another app is seen. */
export async function tables(h: Harness) {
  const posters = await sql<Record<string, unknown>>`
    SELECT * FROM app.poster_backgrounds ORDER BY app_id, version, id
  `.execute(h.db);
  const logs = await h.db
    .selectFrom('audit_logs')
    .select(['id', 'app_id', 'action'])
    .orderBy('id')
    .execute();
  return { posters: posters.rows, logs };
}
/** Runs `check` and proves that it stored no file and wrote no poster background or audit row. */
export async function writesNothing(h: Harness, f: Setup, check: () => Promise<void>) {
  const before = { ...(await tables(h)), files: f.files() };
  const put = vi.spyOn(f.media, 'put');
  try {
    await check();
    expect(put).not.toHaveBeenCalled();
    expect({ ...(await tables(h)), files: f.files() }).toEqual(before);
  } finally {
    put.mockRestore();
  }
}

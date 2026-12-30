import { createHash, randomUUID } from 'node:crypto';
import { expect, vi } from 'vitest';
import {
  MEDIA_STORE,
  type MemoryMediaStore,
} from '../../../../apps/api/src/modules/platform/media/index.ts';
import { createValidatorCompiler } from '../../../../apps/api/src/modules/platform/validation/index.ts';
import { grant, seed } from '../../admin/accounts/kit.ts';
import { page } from '../../admin/audit-query/kit.ts';
import { windowAt } from '../../admin/audit-view-funds-auth/kit.ts';
import { fixture, signedIn, type Harness, type Response } from '../../admin/auth/kit.ts';
import {
  CONTENT_TYPE,
  filePart as sharedFilePart,
  multipart,
} from '../../platform/multipart/http-kit.ts';
import { contract, snapshot } from '../pages-admin/kit.ts';

export { contract, multipart, snapshot };
/** The shared helper's parameter type is inferred from its default; the copy accepts any Buffer. */
export function filePart(bytes: Buffer, name = 'file') {
  return sharedFilePart(Buffer.from(bytes), name);
}
export const PREFIX = '/admin/v1/image-assets';
export const ROUTE = `${PREFIX}/{purpose}`;
export const ACTION = 'image_asset_upload';
export const MEDIA_BASE = 'https://media.image.test/media/';
export type Purpose = 'page_image' | 'page_icon';
export type Reason = 'format' | 'too_large' | 'dimensions' | 'svg_unconvertible';

/** Response data as the task's specification words it (the contract has no such schema yet). */
export interface Asset {
  url: string;
  sha256: string;
  bytes: number;
  width?: number;
  height?: number;
}

export const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export async function setup(h: Harness) {
  const f = await fixture(h, { env: { MEDIA_PUBLIC_BASE_URL: MEDIA_BASE } });
  const appId = `b1_36b_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
  const owner = await seed(h, appId, { isSuper: true });
  const actor = await seed(h, appId);
  await grant(h, actor, owner, ['content.page']);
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

interface UploadApp {
  inject(input: {
    method: 'POST';
    url: string;
    headers: Record<string, string>;
    payload: Buffer;
    remoteAddress: string;
  }): Promise<Response>;
}
export function upload(
  f: Pick<Setup, 'app' | 'token'>,
  purpose: string,
  bytes: Buffer,
  options: {
    token?: string | null;
    filename?: string;
    mimetype?: string;
    /** Replaces the whole multipart body. */
    body?: Buffer;
  } = {},
): Promise<Response> {
  const token = options.token === undefined ? f.token : options.token;
  const file = {
    ...filePart(bytes),
    filename: options.filename ?? 'upload.bin',
    mimetype: options.mimetype ?? 'application/octet-stream',
  };
  return (f.app as unknown as UploadApp).inject({
    method: 'POST',
    url: `${PREFIX}/${purpose}`,
    headers: {
      'content-type': CONTENT_TYPE,
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    payload: options.body ?? multipart([file]),
    remoteAddress: '127.0.0.1',
  });
}

type Validator = ReturnType<ReturnType<typeof createValidatorCompiler>>;
let validators: Promise<Map<string, Validator>> | undefined;
/** The response matches the contract's schema for its exact status, or else for its class. */
async function validate(response: Response) {
  validators ??= (async () => {
    const operation = (await contract()).paths[ROUTE]?.['post'];
    const compile = createValidatorCompiler();
    return new Map(
      Object.entries(operation?.responses ?? {}).flatMap(([status, value]) => {
        const schema = value.content['application/json']?.schema;
        return schema === undefined
          ? []
          : [[status, compile({ schema, httpPart: 'body' })] as const];
      }),
    );
  })();
  const checks = await validators;
  const status = String(response.statusCode);
  const check = checks.get(status) ?? checks.get(`${status.charAt(0)}XX`);
  expect(check, `contract response ${status} of ${ROUTE}`).toBeDefined();
  expect(check!(response.json()), JSON.stringify(check!.errors)).toBe(true);
}

/** 200 whose data agrees with the file that is really in the media store. */
export async function success(
  f: Pick<Setup, 'media'>,
  response: Response,
  extension: 'png' | 'jpg' | 'svg',
  label = '',
): Promise<{ asset: Asset; stored: Buffer }> {
  expect(response.statusCode, label).toBe(200);
  expect(response.json(), label).toMatchObject({ code: 0 });
  await validate(response);
  const asset = response.json<{ data: Asset }>().data;
  expect(asset.sha256, label).toMatch(/^[0-9a-f]{64}$/);
  expect(asset.url, label).toBe(`${MEDIA_BASE}${asset.sha256}.${extension}`);
  const file = f.media.get(asset.sha256);
  expect(file, `${label} stored under its digest`).toBeDefined();
  const stored = Buffer.from(file!);
  expect(digest(stored), label).toBe(asset.sha256);
  expect(stored.length, label).toBe(asset.bytes);
  return { asset, stored };
}

const STATUS: Readonly<Record<number, number>> = {
  10001: 401,
  10403: 403,
  20001: 400,
  50001: 500,
};
export async function rejected(response: Response, code: number, data?: object, label = '') {
  expect(response.statusCode, label).toBe(STATUS[code]);
  expect(response.json(), label).toMatchObject({ code });
  if (data !== undefined) expect(response.json().data, label).toEqual(data);
  await validate(response);
}
export const refusedFile = (response: Response, reason: Reason, label = '') =>
  rejected(response, 20001, { fields: ['file'], reason }, label);

/** Everything a refused upload must leave alone: all stored files, all audit rows, the pages. */
export async function state(h: Harness, f: Setup) {
  return {
    ...(await snapshot(h, f.appId)),
    files: f.files(),
    // Any action of any app, so a row written under another name or app is seen as well.
    allAudits: await h.db
      .selectFrom('audit_logs')
      .select(['id', 'app_id', 'action'])
      .orderBy('id')
      .execute(),
  };
}

/** Runs `check` and proves it stored no file and wrote no audit row, page or page version. */
export async function writesNothing(h: Harness, f: Setup, check: () => Promise<void>) {
  const before = await state(h, f);
  const put = vi.spyOn(f.media, 'put');
  try {
    await check();
    expect(put).not.toHaveBeenCalled();
    expect(await state(h, f)).toEqual(before);
  } finally {
    put.mockRestore();
  }
}

/** Audit rows of this case's upload action. */
export async function uploadAudits(h: Harness, f: Setup) {
  return (await snapshot(h, f.appId)).audits.filter((row) => row.action === ACTION);
}

/** One record per successful upload by the default uploader, repeated content included. */
export async function expectUploadLogs(
  h: Harness,
  f: Setup,
  digests: readonly string[],
  label = '',
) {
  const uploaders = (await uploadAudits(h, f)).map((row) => row.admin_id);
  expect(uploaders, label).toEqual(digests.map(() => f.actor.id));
  const { items } = await page(f, { ...windowAt(f.clock.now()), page_size: 200 });
  const uploads = items.filter((item) => item.action === ACTION);
  for (const item of uploads) expect(item.target_type, label).toBe('image_asset');
  expect(uploads.map((item) => item.target_id).sort(), label).toEqual([...digests].sort());
}

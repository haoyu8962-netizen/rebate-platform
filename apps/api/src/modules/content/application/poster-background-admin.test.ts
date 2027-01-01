import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { pino } from 'pino';
import { expect, it, vi } from 'vitest';
import {
  FixedClock,
  MediaStoreUnavailableError,
  type AuditInput,
  type MediaStore,
} from '../../platform/index.ts';
import {
  PosterBackgroundAdmin,
  PosterBackgroundConflictError,
  PosterBackgroundFieldsError,
  PosterBackgroundNotFoundError,
  PosterBackgroundRejectedError,
  type PosterBackgroundAdminOptions,
  type PosterBackgroundRow,
  type PosterBackgroundTx,
} from './poster-background-admin.ts';

const NOW = '2026-12-30T02:00:00.000Z';
const BASE = 'https://media.example.invalid';
const ACTOR = { appId: 'app', adminId: 'admin-1', loginName: 'ops', ip: '127.0.0.1' };
const idOf = (n: number) => `0199a3b4-5c6d-7000-8a0b-${String(n).padStart(12, '0')}`;

function chunk(type: string, data: Uint8Array = Buffer.alloc(0)): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const ends = Buffer.alloc(8);
  ends.writeUInt32BE(data.length);
  ends.writeUInt32BE(crc32(body), 4);
  return Buffer.concat([ends.subarray(0, 4), body, ends.subarray(4)]);
}

/** A black 8-bit RGB PNG. */
function png(width = 1080, height = 1920): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(height * (1 + width * 3)))),
    chunk('IEND'),
  ]);
}
const PNG = png();
const SHA = createHash('sha256').update(PNG).digest('hex');
const read = (bytes: Uint8Array) => () => Promise.resolve({ bytes });

/** One app's rows in memory; a transaction that throws leaves rows and audits as they were. */
function fixture(
  options: { base?: string | undefined; put?: MediaStore['put']; reviewFails?: unknown } = {},
) {
  let rows: PosterBackgroundRow[] = [];
  let audits: AuditInput[] = [];
  const steps: string[] = [];
  const update = (id: string, patch: Partial<PosterBackgroundRow>) => {
    rows = rows.map((row) => (row.id === id ? { ...row, ...patch } : row));
    return rows.find((row) => row.id === id);
  };
  const activeRow = () =>
    rows.find((row) => row.reviewResult === 'approved' && row.disabledAt === null);
  const tx: PosterBackgroundTx = {
    lock: async () => void steps.push('lock'),
    latestVersion: async () => Math.max(0, ...rows.map((row) => row.version)),
    insert: async (input, actor, at) => {
      steps.push('insert');
      const row: PosterBackgroundRow = {
        ...input,
        uploadedBy: actor.loginName,
        createdAt: at,
        reviewResult: null,
        reviewedBy: null,
        reviewedAt: null,
        reviewNote: null,
        disabledBy: null,
        disabledAt: null,
      };
      rows = [...rows, row];
      return row;
    },
    row: async (_appId, id) => rows.find((row) => row.id === id),
    review: async (id, { result, note }, actor, at) => {
      steps.push('review');
      if (options.reviewFails !== undefined) throw options.reviewFails;
      return update(id, {
        reviewResult: result,
        reviewedBy: actor.loginName,
        reviewedAt: at,
        reviewNote: note,
      });
    },
    disableActive: async (actor, at, id) => {
      steps.push('disableActive');
      const row = activeRow();
      if (row === undefined || (id !== undefined && row.id !== id)) return undefined;
      return update(row.id, { disabledBy: actor.loginName, disabledAt: at });
    },
    audit: {
      append: async (input) => {
        audits = [...audits, input];
      },
    },
  };
  let next = 0;
  const put = vi.fn<MediaStore['put']>(options.put ?? (() => Promise.resolve({ url: 'unused' })));
  const lines: string[] = [];
  const adminOptions: PosterBackgroundAdminOptions = {
    store: {
      page: async (_appId, offset, limit) => ({
        total: rows.length,
        items: [...rows].reverse().slice(offset, offset + limit),
        active: activeRow() ?? null,
      }),
      transaction: async (work) => {
        const before = { rows, audits };
        try {
          return await work(tx);
        } catch (error) {
          ({ rows, audits } = before);
          throw error;
        }
      },
    },
    media: { put },
    clock: new FixedClock(new Date(NOW)),
    mediaPublicBaseUrl: 'base' in options ? options.base : BASE,
    logger: pino({ level: 'info' }, { write: (line: string) => void lines.push(line) }),
    newId: () => idOf(++next),
  };
  const admin = new PosterBackgroundAdmin(adminOptions);
  /** The same rows, served without MEDIA_PUBLIC_BASE_URL. */
  const noMedia = new PosterBackgroundAdmin({ ...adminOptions, mediaPublicBaseUrl: undefined });
  return { admin, noMedia, put, steps, lines, audits: () => audits, rows: () => rows };
}

const versions = async (admin: PosterBackgroundAdmin) => {
  const { items, active_version } = await admin.list('app', {});
  return { active_version, statuses: items.map((item) => [item.version, item.status]) };
};

it('[AC-B1-15zg] an upload is a pending version with one audit row; again is the next version', async () => {
  const f = fixture();
  const first = await f.admin.upload(ACTOR, read(PNG));
  expect(first).toEqual({
    id: idOf(1),
    version: 1,
    url: `${BASE}/${SHA}.png`,
    width: 1080,
    height: 1920,
    bytes: PNG.length,
    status: 'pending',
    uploaded_by: 'ops',
    uploaded_at: NOW,
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
    disabled_by: null,
    disabled_at: null,
  });
  expect(f.put.mock.calls[0]![0]).toMatchObject({ sha256: SHA, contentType: 'image/png' });
  expect(f.audits()).toEqual([
    {
      appId: 'app',
      actor: 'admin-1',
      action: 'poster_background_upload',
      target: `poster_background:${idOf(1)}`,
      before: null,
      after: {
        version: 1,
        sha256: SHA,
        format: 'png',
        bytes: PNG.length,
        width: 1080,
        height: 1920,
      },
      ip: '127.0.0.1',
    },
  ]);
  expect(await f.admin.upload(ACTOR, read(PNG))).toMatchObject({ version: 2, url: first.url });
  expect(f.steps).toEqual(['lock', 'insert', 'lock', 'insert']);
  expect(await versions(f.admin)).toEqual({
    active_version: null,
    statuses: [
      [2, 'pending'],
      [1, 'pending'],
    ],
  });
  expect(f.lines.join('')).toContain(SHA);
});

it('[AC-B1-15zg] a refused file or a failing store leaves no row and no audit', async () => {
  const wrong = fixture();
  const refused = wrong.admin.upload(ACTOR, read(png(1080, 1919)));
  await expect(refused).rejects.toBeInstanceOf(PosterBackgroundRejectedError);
  await expect(refused).rejects.toMatchObject({ reason: 'dimensions' });
  expect(wrong.put).not.toHaveBeenCalled();

  const noBase = fixture({ base: undefined });
  await expect(noBase.admin.upload(ACTOR, read(PNG))).rejects.toBeInstanceOf(
    MediaStoreUnavailableError,
  );
  expect(noBase.put).not.toHaveBeenCalled();

  const down = fixture({ put: () => Promise.reject(new Error('down')) });
  await expect(down.admin.upload(ACTOR, read(PNG))).rejects.toThrow('down');
  for (const f of [wrong, noBase, down]) {
    expect(f.rows()).toEqual([]);
    expect(f.audits()).toEqual([]);
  }
});

it('[AC-B1-15zg] the uploader may approve; approving the next one replaces it', async () => {
  const f = fixture();
  await f.admin.upload(ACTOR, read(PNG));
  await f.admin.upload(ACTOR, read(PNG));
  expect(await f.admin.review(ACTOR, idOf(1), { result: 'approved' })).toMatchObject({
    status: 'active',
    reviewed_by: 'ops',
    reviewed_at: NOW,
    review_note: null,
  });
  const second = { ...ACTOR, adminId: 'admin-2', loginName: 'ops2' };
  f.steps.length = 0;
  await f.admin.review(second, idOf(2), { result: 'approved', note: ' 新年版 ' });
  expect(f.steps).toEqual(['lock', 'disableActive', 'review']);
  expect(await versions(f.admin)).toEqual({
    active_version: 2,
    statuses: [
      [2, 'active'],
      [1, 'disabled'],
    ],
  });
  expect(f.rows()[0]).toMatchObject({ disabledBy: 'ops2', disabledAt: new Date(NOW) });
  expect(f.audits().slice(2)).toMatchObject([
    {
      action: 'poster_background_review',
      target: `poster_background:${idOf(1)}`,
      before: { status: 'pending' },
      after: { status: 'active', version: 1, note: null, replaced_version: null },
    },
    {
      action: 'poster_background_review',
      target: `poster_background:${idOf(2)}`,
      after: { status: 'active', version: 2, note: '新年版', replaced_version: 1 },
    },
  ]);
});

it('[AC-B1-15zg] a rejection needs a note, keeps the one in use, and is final', async () => {
  const f = fixture();
  await f.admin.upload(ACTOR, read(PNG));
  await f.admin.upload(ACTOR, read(PNG));
  await f.admin.review(ACTOR, idOf(1), { result: 'approved' });
  await expect(f.admin.review(ACTOR, idOf(2), { result: 'rejected' })).rejects.toBeInstanceOf(
    PosterBackgroundFieldsError,
  );
  expect(
    await f.admin.review(ACTOR, idOf(2), { result: 'rejected', note: '文字太多' }),
  ).toMatchObject({ status: 'rejected', review_note: '文字太多' });
  expect((await versions(f.admin)).active_version).toBe(1);
  expect(f.audits().at(-1)).toMatchObject({
    after: { status: 'rejected', version: 2, note: '文字太多', replaced_version: null },
  });
  const count = f.audits().length;
  for (const id of [idOf(1), idOf(2)]) {
    await expect(f.admin.review(ACTOR, id, { result: 'approved' })).rejects.toBeInstanceOf(
      PosterBackgroundConflictError,
    );
  }
  expect(f.audits()).toHaveLength(count);
});

it('[AC-B1-15zg] only the one in use is disabled, once; then none is in use', async () => {
  const f = fixture();
  await f.admin.upload(ACTOR, read(PNG));
  await expect(f.admin.disable(ACTOR, idOf(1))).rejects.toBeInstanceOf(
    PosterBackgroundConflictError,
  );
  await f.admin.review(ACTOR, idOf(1), { result: 'approved' });
  expect(await f.admin.disable(ACTOR, idOf(1))).toMatchObject({
    status: 'disabled',
    disabled_by: 'ops',
    disabled_at: NOW,
  });
  expect((await versions(f.admin)).active_version).toBeNull();
  expect(f.audits().at(-1)).toMatchObject({
    action: 'poster_background_disable',
    before: { status: 'active' },
    after: { status: 'disabled', version: 1 },
  });
  await expect(f.admin.disable(ACTOR, idOf(1))).rejects.toBeInstanceOf(
    PosterBackgroundConflictError,
  );
});

it('[AC-B1-15zg] an id that is unknown or not a lowercase UUID is not found', async () => {
  const f = fixture();
  for (const id of [idOf(9), idOf(9).toUpperCase(), 'x', 'a'.repeat(65)]) {
    await expect(f.admin.review(ACTOR, id, { result: 'approved' })).rejects.toBeInstanceOf(
      PosterBackgroundNotFoundError,
    );
    await expect(f.admin.disable(ACTOR, id)).rejects.toBeInstanceOf(PosterBackgroundNotFoundError);
  }
});

it('[AC-B1-15zg] a violation of the one-in-use index is a conflict; another error stays', async () => {
  const violation = (constraint: string) =>
    Object.assign(new Error('duplicate key'), { code: '23505', constraint });
  const taken = fixture({ reviewFails: violation('poster_backgrounds_active_key') });
  await taken.admin.upload(ACTOR, read(PNG));
  await expect(taken.admin.review(ACTOR, idOf(1), { result: 'approved' })).rejects.toBeInstanceOf(
    PosterBackgroundConflictError,
  );
  const other = fixture({ reviewFails: violation('other_key') });
  await other.admin.upload(ACTOR, read(PNG));
  await expect(other.admin.review(ACTOR, idOf(1), { result: 'approved' })).rejects.toThrow(
    'duplicate key',
  );
});

it('[AC-B1-15zg] without a media URL a review or a disable fails and changes nothing', async () => {
  const f = fixture();
  await f.admin.upload(ACTOR, read(PNG));
  await f.admin.upload(ACTOR, read(PNG));
  await f.admin.review(ACTOR, idOf(1), { result: 'approved' });
  const [rows, audits] = [f.rows(), f.audits()];
  f.steps.length = 0;
  for (const work of [
    () => f.noMedia.review(ACTOR, idOf(2), { result: 'approved' }),
    () => f.noMedia.review(ACTOR, idOf(2), { result: 'rejected', note: '文字太多' }),
    () => f.noMedia.disable(ACTOR, idOf(1)),
  ]) {
    await expect(work()).rejects.toBeInstanceOf(MediaStoreUnavailableError);
    expect(f.rows()).toEqual(rows);
    expect(f.audits()).toEqual(audits);
  }
  // Each one had reached its writes.
  expect(f.steps.filter((step) => step !== 'lock')).toEqual([
    'disableActive',
    'review',
    'review',
    'disableActive',
  ]);
});

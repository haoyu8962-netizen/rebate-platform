import { createHash } from 'node:crypto';
import { pino } from 'pino';
import { expect, it, vi } from 'vitest';
import {
  MediaStoreUnavailableError,
  type AuditInput,
  type MediaStore,
} from '../../platform/index.ts';
import {
  ImageAssetPurposeError,
  ImageAssetRejectedError,
  ImageAssetUploader,
} from './image-asset-uploader.ts';

const ACTOR = { appId: 'app', adminId: 'admin-1', ip: '127.0.0.1' };
const BASE = 'https://media.example.invalid/m/';
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** A 120 × 120 PNG header. */
const PNG = new Uint8Array(33);
PNG.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
PNG.set([0, 0, 0, 120, 0, 0, 0, 120], 16);
const SVG = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>secret</script><path d="M0 0h1"/></svg>',
);

function fake(
  options: { base?: string | undefined; put?: MediaStore['put']; monotonicMs?: () => number } = {},
) {
  const events: string[] = [];
  const audits: AuditInput[] = [];
  const lines: string[] = [];
  const put = vi.fn<MediaStore['put']>(
    options.put ??
      (() => {
        events.push('put');
        return Promise.resolve({ url: 'unused' });
      }),
  );
  const uploader = new ImageAssetUploader({
    media: { put },
    audit: {
      append: (input) => {
        events.push('audit');
        audits.push(input);
        return Promise.resolve();
      },
    },
    mediaPublicBaseUrl: 'base' in options ? options.base : BASE,
    logger: pino({ level: 'info' }, { write: (line: string) => void lines.push(line) }),
    monotonicMs: options.monotonicMs ?? (() => 0),
  });
  return { uploader, put, events, audits, lines };
}

const read = (bytes: Uint8Array) => () => Promise.resolve({ bytes });

it('[AC-B1-36b] a picture is stored under its digest, then audited; again gives the same url', async () => {
  const { uploader, put, events, audits } = fake();
  const sha256 = sha(PNG);
  const expected = {
    url: `${BASE}${sha256}.png`,
    sha256,
    bytes: PNG.length,
    width: 120,
    height: 120,
  };
  expect(await uploader.upload(ACTOR, 'page_image', read(PNG))).toEqual(expected);
  expect(put.mock.calls[0]![0]).toMatchObject({ sha256, contentType: 'image/png' });
  expect(audits).toEqual([
    {
      appId: 'app',
      actor: 'admin-1',
      action: 'image_asset_upload',
      target: sha256,
      before: null,
      after: { purpose: 'page_image', sha256, bytes: PNG.length },
      ip: '127.0.0.1',
    },
  ]);
  expect(await uploader.upload(ACTOR, 'page_icon', read(PNG))).toEqual(expected);
  expect(events).toEqual(['put', 'audit', 'put', 'audit']);
});

it('[AC-B1-36b] an SVG icon is stored cleaned and answers no size', async () => {
  const { uploader, put, lines } = fake();
  const result = await uploader.upload(ACTOR, 'page_icon', read(SVG));
  const stored = put.mock.calls[0]![0];
  expect(stored.contentType).toBe('image/svg+xml');
  expect(new TextDecoder().decode(stored.bytes)).not.toContain('secret');
  const sha256 = sha(stored.bytes);
  expect(result).toEqual({
    url: `${BASE}${sha256}.svg`,
    sha256,
    bytes: stored.bytes.byteLength,
  });
  expect(lines.join('')).toContain(sha256);
  expect(lines.join('')).not.toContain('secret');
});

it('[AC-B1-36b] an unknown purpose is refused before the body is read', async () => {
  const { uploader, events } = fake();
  const body = vi.fn(read(PNG));
  await expect(uploader.upload(ACTOR, 'avatar', body)).rejects.toBeInstanceOf(
    ImageAssetPurposeError,
  );
  expect(body).not.toHaveBeenCalled();
  expect(events).toEqual([]);
});

it('[AC-B1-36b] a rejected file writes nothing; SVG conversion has 2 seconds', async () => {
  const wrong = fake();
  const rejected = wrong.uploader.upload(ACTOR, 'page_image', read(SVG));
  await expect(rejected).rejects.toBeInstanceOf(ImageAssetRejectedError);
  await expect(rejected).rejects.toMatchObject({ reason: 'format' });
  expect(wrong.events).toEqual([]);
  let now = -2_000;
  const slow = fake({ monotonicMs: () => (now += 2_000) });
  await expect(slow.uploader.upload(ACTOR, 'page_icon', read(SVG))).rejects.toMatchObject({
    reason: 'svg_unconvertible',
  });
  expect(slow.events).toEqual([]);
});

it('[AC-B1-36b] no media base or a failing put is a server error without an audit row', async () => {
  const none = fake({ base: undefined });
  await expect(none.uploader.upload(ACTOR, 'page_image', read(PNG))).rejects.toBeInstanceOf(
    MediaStoreUnavailableError,
  );
  expect(none.events).toEqual([]);
  const failing = fake({ put: () => Promise.reject(new Error('down')) });
  await expect(failing.uploader.upload(ACTOR, 'page_image', read(PNG))).rejects.toThrow('down');
  expect(failing.audits).toEqual([]);
});

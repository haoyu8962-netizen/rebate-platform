import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { inspectImageAsset, type ImageAssetPurpose } from './image-asset.ts';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const u16 = (value: number): number[] => [value >> 8, value & 0xff];
const u32 = (value: number): number[] => [...u16(value >>> 16), ...u16(value & 0xffff)];
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** Signature and IHDR only (the CRC is not checked), padded to `total` bytes. */
function png(width: number, height: number, total = 33): Uint8Array {
  const bytes = new Uint8Array(total);
  bytes.set([...PNG_SIGNATURE, ...u32(13), 0x49, 0x48, 0x44, 0x52, ...u32(width), ...u32(height)]);
  return bytes;
}

const APP0 = [0xff, 0xe0, ...u16(4), 0xff, 0xc0];
const sof = (width: number, height: number, marker = 0xc0): number[] => [
  0xff,
  marker,
  ...u16(11),
  8,
  ...u16(height),
  ...u16(width),
  1,
  1,
  0x11,
  0,
];
const jpeg = (...segments: number[][]): Uint8Array =>
  Uint8Array.from([0xff, 0xd8, ...segments.flat()]);
const svg = (body: string): Uint8Array =>
  new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`);

const inspect = (purpose: ImageAssetPurpose, input: Uint8Array, remainingMs = 2000) =>
  inspectImageAsset(purpose, input, { remainingMs: () => remainingMs });

it('[AC-B1-36b] page_image accepts PNG and JPEG with their size and own digest', () => {
  const picture = png(1, 4096);
  expect(inspect('page_image', picture)).toEqual({
    ok: true,
    format: 'png',
    sha256: sha(picture),
    bytes: picture,
    size: { width: 1, height: 4096 },
  });
  // Marker-like bytes inside APP0 are skipped with the segment; fill bytes and DHT are passed over.
  const photo = jpeg(APP0, [0xff], [0xff, 0xc4, ...u16(3), 0], sof(750, 320, 0xc2));
  expect(inspect('page_image', photo)).toMatchObject({
    ok: true,
    format: 'jpg',
    sha256: sha(photo),
    size: { width: 750, height: 320 },
  });
});

it('[AC-B1-36b] the view of a larger buffer is read and digested on its own range', () => {
  const picture = png(120, 120);
  const backing = new Uint8Array(picture.length + 20).fill(7);
  backing.set(picture, 9);
  const view = backing.subarray(9, 9 + picture.length);
  expect(inspect('page_icon', view)).toMatchObject({
    ok: true,
    sha256: sha(picture),
    size: { width: 120, height: 120 },
  });
});

it.each<[string, ImageAssetPurpose, Uint8Array, string]>([
  ['image 0 wide', 'page_image', png(0, 10), 'dimensions'],
  ['image 4097 high', 'page_image', png(10, 4097), 'dimensions'],
  ['jpeg 4097 wide', 'page_image', jpeg(sof(4097, 10)), 'dimensions'],
  ['jpeg height 0', 'page_image', jpeg(sof(10, 0)), 'dimensions'],
  ['icon 119', 'page_icon', png(119, 120), 'dimensions'],
  ['icon 121', 'page_icon', png(120, 121), 'dimensions'],
  ['cut IHDR', 'page_image', png(10, 10).slice(0, 32), 'format'],
  ['jpeg scan before a frame', 'page_image', jpeg([0xff, 0xda, ...u16(2)], sof(9, 9)), 'format'],
  ['jpeg cut segment', 'page_image', jpeg([0xff, 0xe0, ...u16(900), 0]), 'format'],
  ['jpeg without a frame', 'page_image', jpeg([0xff, 0xff, 0xff]), 'format'],
  ['svg as image', 'page_image', svg('<path d="M0 0h1"/>'), 'format'],
  ['jpeg as icon', 'page_icon', jpeg(sof(120, 120)), 'format'],
  ['gif', 'page_image', new TextEncoder().encode('GIF89a'), 'format'],
  ['empty icon', 'page_icon', new Uint8Array(), 'format'],
])('[AC-B1-36b] rejects %s', (_name, purpose, input, reason) => {
  expect(inspect(purpose, input)).toEqual({ ok: false, reason });
});

it.each<[ImageAssetPurpose, number]>([
  ['page_image', 1_000_000],
  ['page_icon', 102_400],
])('[AC-B1-36b] %s: the byte limit is inclusive and checked first', (purpose, limit) => {
  expect(inspect(purpose, png(120, 120, limit)).ok).toBe(true);
  expect(inspect(purpose, new Uint8Array(limit + 1))).toEqual({ ok: false, reason: 'too_large' });
});

it('[AC-B1-36b] an SVG icon is cleaned; digest and bytes are the cleaned ones, without a size', () => {
  const source = svg('<script>alert(1)</script><path d="M0 0h1"/>');
  const result = inspect('page_icon', source);
  if (!result.ok) throw new Error(result.reason);
  const text = new TextDecoder().decode(result.bytes);
  expect(text).toContain('path');
  expect(text).not.toContain('script');
  expect(result.format).toBe('svg');
  expect(result.sha256).toBe(sha(result.bytes));
  expect(result.sha256).not.toBe(sha(source));
  expect(result).not.toHaveProperty('size');
});

it('[AC-B1-36b] an SVG that cannot be converted, or not in time, is svg_unconvertible', () => {
  const styled = svg('<style>@import "x.css";</style><path d="M0 0h1"/>');
  const refused = { ok: false, reason: 'svg_unconvertible' };
  expect(inspect('page_icon', styled)).toEqual(refused);
  expect(inspect('page_icon', svg('<path d="M0 0h1"/>'), 0)).toEqual(refused);
});

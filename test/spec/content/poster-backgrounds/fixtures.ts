import { deflateSync } from 'node:zlib';
import { jpeg, padPng } from '../image-assets/fixtures.ts';
import { chunk } from '../platform-icons/sanitize/png-fixtures.ts';

const SAMPLES = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as const;
/** 8-bit PNG of one colour. colorType: 0 grey, 2 RGB, 3 palette, 4 grey + alpha, 6 RGBA. */
export function posterPng(
  colorType: keyof typeof SAMPLES = 2,
  {
    width = 1080,
    height = 1920,
    alpha = 0,
    trns,
  }: {
    width?: number;
    height?: number;
    /** Alpha of every pixel, types 4 and 6 only. */
    alpha?: number;
    /** Data of a tRNS chunk, types 0, 2 and 3 only. */
    trns?: Buffer;
  } = {},
): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = colorType;
  const samples = SAMPLES[colorType];
  const row = Buffer.alloc(1 + width * samples); // filter byte 0, then the pixels
  if (colorType === 4 || colorType === 6) {
    for (let x = 1; x <= width; x++) row[x * samples] = alpha;
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    ...(colorType === 3 ? [chunk('PLTE', Buffer.from([255, 102, 0]))] : []),
    ...(trns === undefined ? [] : [chunk('tRNS', trns)]),
    chunk('IDAT', deflateSync(Buffer.concat(Array<Buffer>(height).fill(row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export const LIMIT = 1_000_000;
/** Accepted files: exactly 1080 × 1920, no alpha channel, complete to the end marker. */
export const PNG = posterPng();
export const JPG = jpeg(1080, 1920);
/** Accepted PNGs whose content differs for every `n` (0, 1, 2 …). */
export const picture = (n: number) => padPng(PNG, 20_000 + n);

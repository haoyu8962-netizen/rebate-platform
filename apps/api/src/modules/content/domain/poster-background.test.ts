import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import {
  inspectPosterBackground,
  posterBackgroundStatus,
  reviewNoteOf,
} from './poster-background.ts';

function chunk(type: string, data: Uint8Array = Buffer.alloc(0)): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

const SAMPLES: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
interface PngOptions {
  readonly width?: number;
  readonly height?: number;
  readonly depth?: number;
  readonly colorType?: number;
  readonly interlaced?: boolean;
  /** Value of every sample byte. */
  readonly fill?: number;
  /** Chunks between PLTE and IDAT. */
  readonly extra?: readonly Buffer[];
}

/** A PNG of one colour whose pixel data really has the declared depth, type and interlacing. */
function png(options: PngOptions = {}): Buffer {
  const { width = 1080, height = 1920, depth = 8, colorType = 2, interlaced = false } = options;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([depth, colorType, 0, 0, interlaced ? 1 : 0], 8);
  // First column, first row, column step and row step of each pass.
  const passes = interlaced
    ? [
        [0, 0, 8, 8],
        [4, 0, 8, 8],
        [0, 4, 4, 8],
        [2, 0, 4, 4],
        [0, 2, 2, 4],
        [1, 0, 2, 2],
        [0, 1, 1, 2],
      ]
    : [[0, 0, 1, 1]];
  const pixels = passes.map(([x, y, dx, dy]) => {
    const columns = Math.ceil((width - x!) / dx!);
    const row = Buffer.alloc(
      1 + Math.ceil((columns * SAMPLES[colorType]! * depth) / 8),
      options.fill ?? 0,
    );
    row[0] = 0; // filter type
    return Buffer.concat(Array<Buffer>(Math.ceil((height - y!) / dy!)).fill(row));
  });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    ...(colorType === 3 ? [chunk('PLTE', Buffer.from([255, 102, 0]))] : []),
    ...(options.extra ?? []),
    chunk('IDAT', deflateSync(Buffer.concat(pixels))),
    chunk('IEND'),
  ]);
}

function segment(marker: number, data: Uint8Array): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
}

/** Markers of a JPEG with one frame header and a scan; the scan data is not a real picture. */
function jpeg(width = 1080, height = 1920, before: readonly Buffer[] = []): Buffer {
  const frame = Buffer.from([8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  frame.writeUInt16BE(height, 1);
  frame.writeUInt16BE(width, 3);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...before,
    segment(0xc0, frame),
    segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56]),
    Buffer.from([0xff, 0xd9]),
  ]);
}

/** An Exif segment whose IFD0 has another entry before the orientation. */
function exif(orientation: number, littleEndian: boolean, type = 3): Buffer {
  const tiff = Buffer.alloc(8 + 2 + 2 * 12 + 4);
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  tiff.write(littleEndian ? 'II' : 'MM', 'latin1');
  view.setUint16(2, 42, littleEndian);
  view.setUint32(4, 8, littleEndian);
  view.setUint16(8, 2, littleEndian);
  [
    [0x0100, 1080],
    [0x0112, orientation],
  ].forEach(([tag, value], i) => {
    view.setUint16(10 + i * 12, tag!, littleEndian);
    view.setUint16(12 + i * 12, type, littleEndian);
    view.setUint32(14 + i * 12, 1, littleEndian);
    view.setUint16(18 + i * 12, value!, littleEndian);
  });
  return segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]));
}

const PNG = png();
const JPG = jpeg();
const inspect = (input: Uint8Array) => {
  const result = inspectPosterBackground(input);
  return result.ok ? 'ok' : result.reason;
};

it('[AC-B1-15zg] accepts a PNG or JPEG of exactly 1080 × 1920 with its digest', () => {
  for (const [format, bytes] of [
    ['png', PNG],
    ['jpg', JPG],
  ] as const) {
    const result = inspectPosterBackground(bytes);
    expect(result).toMatchObject({
      ok: true,
      format,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    expect(result.ok && Buffer.from(result.bytes).equals(bytes)).toBe(true);
  }
});

it('[AC-B1-15zg] a view of a larger buffer is inspected on its own range', () => {
  for (const bytes of [PNG, jpeg(1080, 1920, [exif(3, true)])]) {
    const larger = Buffer.concat([Buffer.from([1, 2, 3]), bytes, Buffer.from([4])]);
    expect(inspect(larger.subarray(3, 3 + bytes.length))).toBe('ok');
  }
});

it.each([
  [1079, 1920],
  [1080, 1919],
  [1081, 1920],
  [1920, 1080],
])('[AC-B1-15zg] rejects %i × %i as dimensions', (width, height) => {
  expect(inspect(png({ width, height }))).toBe('dimensions');
  expect(inspect(jpeg(width, height))).toBe('dimensions');
});

it('[AC-B1-15zg] the size limit is 1000000 bytes; other types are refused by content', () => {
  const padded = (total: number) =>
    png({ extra: [chunk('tEXt', Buffer.alloc(total - PNG.length - 12, 0x20))] });
  expect(padded(1_000_000)).toHaveLength(1_000_000);
  expect(inspect(padded(1_000_000))).toBe('ok');
  expect(inspect(padded(1_000_001))).toBe('too_large');
  expect(inspect(Buffer.from('GIF89a'))).toBe('format');
  expect(inspect(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('format');
  expect(inspect(Buffer.alloc(0))).toBe('format');
});

it('[AC-B1-15zg] a PNG with an alpha channel is refused, fully opaque or not, at any depth', () => {
  for (const colorType of [4, 6]) {
    for (const options of [{ fill: 0 }, { fill: 255 }, { depth: 16 }, { interlaced: true }]) {
      expect(inspect(png({ colorType, ...options })), JSON.stringify(options)).toBe('format');
    }
  }
});

it.each([
  [0, 2],
  [2, 6],
  [3, 1],
])('[AC-B1-15zg] color type %i is accepted, and refused with a tRNS chunk', (colorType, size) => {
  expect(inspect(png({ colorType }))).toBe('ok');
  expect(inspect(png({ colorType, extra: [chunk('tRNS', Buffer.alloc(size))] }))).toBe('format');
});

it('[AC-B1-15zg] the letters tRNS inside a text chunk are not a tRNS chunk', () => {
  const text = Buffer.concat([Buffer.from('Comment\0'), chunk('tRNS', Buffer.alloc(6))]);
  expect(inspect(png({ extra: [chunk('tEXt', text)] }))).toBe('ok');
});

it.each<[string, PngOptions]>([
  ['16-bit RGB', { depth: 16 }],
  ['16-bit grey', { depth: 16, colorType: 0 }],
  ['1-bit grey', { depth: 1, colorType: 0 }],
  ['2-bit palette', { depth: 2, colorType: 3 }],
  ['4-bit palette', { depth: 4, colorType: 3 }],
  ['interlaced RGB', { interlaced: true }],
])('[AC-B1-15zg] bit depth and interlacing are not restricted: %s', (_name, options) => {
  expect(inspect(png(options))).toBe('ok');
});

it('[AC-B1-15zg] a PNG cut short anywhere is refused; bytes after IEND do not matter', () => {
  // The signature alone, inside IHDR, after IHDR, inside IDAT, before IEND, inside IEND.
  for (const length of [8, 20, 32, 33, 40, 60, PNG.length - 12, PNG.length - 4, PNG.length - 1]) {
    expect(inspect(PNG.subarray(0, length)), String(length)).toBe('format');
  }
  expect(inspect(Buffer.concat([PNG, Buffer.from([1, 2, 3])]))).toBe('ok');
  expect(inspect(Buffer.concat([PNG, chunk('tRNS', Buffer.alloc(6))]))).toBe('ok');
});

it('[AC-B1-15zg] a PNG whose chunks do not lead to a whole IEND is refused', () => {
  const beyond = Buffer.from(PNG);
  beyond.writeUInt32BE(0xffffffff, 33); // length of IDAT
  expect(inspect(beyond)).toBe('format');
  const onlyInText = png({ extra: [chunk('tEXt', chunk('IEND'))] }).subarray(0, -12);
  expect(inspect(onlyInText)).toBe('format');
  const wrongCrc = Buffer.from(PNG);
  wrongCrc[wrongCrc.length - 1]! ^= 1;
  expect(inspect(wrongCrc)).toBe('format');
});

it('[AC-B1-15zg] a JPEG cut short is refused; bytes after the end marker do not matter', () => {
  for (const length of [3, 8, JPG.length - 7, JPG.length - 2, JPG.length - 1]) {
    expect(inspect(JPG.subarray(0, length)), String(length)).toBe('format');
  }
  expect(inspect(Buffer.concat([JPG, Buffer.from([1, 2, 3])]))).toBe('ok');
});

it.each([1, 2, 3, 4, 5, 6, 7, 8])(
  '[AC-B1-15zg] EXIF orientation %i, both byte orders: 5–8 swap the sides and are refused',
  (orientation) => {
    const expected = orientation >= 5 ? 'dimensions' : 'ok';
    for (const littleEndian of [true, false]) {
      const app1 = exif(orientation, littleEndian);
      expect(inspect(jpeg(1080, 1920, [app1]))).toBe(expected);
      // After another segment, an APP1 that is not Exif, and a fill byte.
      const later = [
        segment(0xe0, Buffer.from('JFIF\0')),
        segment(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0')),
        Buffer.from([0xff]),
        app1,
      ];
      expect(inspect(jpeg(1080, 1920, later))).toBe(expected);
      // Shown as 1080 × 1920 or not: a swapped frame of 1920 × 1080 is refused as well.
      expect(inspect(jpeg(1920, 1080, [app1]))).toBe('dimensions');
    }
  },
);

it('[AC-B1-15zg] EXIF data that cannot be read counts as not swapped', () => {
  const whole = exif(6, true).subarray(4);
  const badOffset = Buffer.from(whole);
  badOffset.writeUInt32LE(0xfffffff0, 6 + 4);
  const badOrder = Buffer.from(whole);
  badOrder.write('XX', 6, 'latin1');
  for (const data of [
    whole.subarray(0, 6),
    whole.subarray(0, 14),
    whole.subarray(0, 6 + 10 + 12 + 6), // ends inside the orientation entry
    badOffset,
    badOrder,
  ]) {
    expect(inspect(jpeg(1080, 1920, [segment(0xe1, data)]))).toBe('ok');
  }
  // Not a SHORT, and values outside 1–8.
  for (const app1 of [exif(6, true, 4), exif(0, true), exif(9, false)]) {
    expect(inspect(jpeg(1080, 1920, [app1]))).toBe('ok');
  }
});

it('[AC-B1-15zg] derives the four statuses from the review and disable columns', () => {
  const at = new Date('2026-12-30T00:00:00Z');
  expect(posterBackgroundStatus({ reviewResult: null, disabledAt: null })).toBe('pending');
  expect(posterBackgroundStatus({ reviewResult: 'rejected', disabledAt: null })).toBe('rejected');
  expect(posterBackgroundStatus({ reviewResult: 'approved', disabledAt: null })).toBe('active');
  expect(posterBackgroundStatus({ reviewResult: 'approved', disabledAt: at })).toBe('disabled');
});

it('[AC-B1-15zg] a note is needed for a rejection, never blank, at most 200 characters', () => {
  expect(reviewNoteOf('approved', undefined)).toBeNull();
  expect(reviewNoteOf('rejected', undefined)).toBeUndefined();
  for (const result of ['approved', 'rejected'] as const) {
    expect(reviewNoteOf(result, '  文字太多 \n')).toBe('文字太多');
    expect(reviewNoteOf(result, '图'.repeat(200))).toBe('图'.repeat(200));
    expect(reviewNoteOf(result, '图'.repeat(201))).toBeUndefined();
    expect(reviewNoteOf(result, ' \n\u3000')).toBeUndefined();
    expect(reviewNoteOf(result, '')).toBeUndefined();
    expect(reviewNoteOf(result, null)).toBeUndefined();
    expect(reviewNoteOf(result, '文字\u0000太多')).toBeUndefined();
  }
});

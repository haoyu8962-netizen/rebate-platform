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
  /** IHDR bytes from the bit depth on, when they differ from what the pixel data has. */
  readonly declared?: readonly number[];
  /** Data of the IDAT chunks, made from the right zlib stream or its content. */
  readonly idat?: (stream: Buffer, pixels: Buffer) => readonly Buffer[];
  /** false: no PLTE for color type 3. */
  readonly palette?: boolean;
}

/** A PNG of one colour whose pixel data really has the declared depth, type and interlacing. */
function png(options: PngOptions = {}): Buffer {
  const { width = 1080, height = 1920, depth = 8, colorType = 2, interlaced = false } = options;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set(options.declared ?? [depth, colorType, 0, 0, interlaced ? 1 : 0], 8);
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
  const data = Buffer.concat(pixels);
  const stream = deflateSync(data);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    ...(colorType === 3 && options.palette !== false
      ? [chunk('PLTE', Buffer.from([255, 102, 0]))]
      : []),
    ...(options.extra ?? []),
    ...(options.idat?.(stream, data) ?? [stream]).map((part) => chunk('IDAT', part)),
    chunk('IEND'),
  ]);
}

function segment(marker: number, data: Uint8Array): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
}

/** One quantization table, one Huffman table with two symbols. */
const quantization = (head = 0, size = 64) =>
  Buffer.concat([Buffer.from([head]), Buffer.alloc(size, 1)]);
const huffman = (head = 0, symbols = 2) =>
  Buffer.concat([Buffer.from([head, 0, 2]), Buffer.alloc(14), Buffer.alloc(symbols)]);
/** A Huffman table of 255 to 510 symbols. */
const huffmanOf = (symbols: number) =>
  Buffer.concat([Buffer.from([0, 255, symbols - 255]), Buffer.alloc(14 + symbols)]);
const DQT = segment(0xdb, quantization());
const DHT = segment(0xc4, huffman());

/** Data of a frame header and of a scan header; declared: the number of components they state. */
function frameOf(components: number, precision = 8, declared = components): Buffer {
  const ids = Array.from({ length: components }, (_, i) => [i + 1, 0x11, 0]).flat();
  return Buffer.from([precision, 1920 >> 8, 1920 & 255, 1080 >> 8, 1080 & 255, declared, ...ids]);
}
function scanOf(components: number, declared = components): Buffer {
  const ids = Array.from({ length: components }, (_, i) => [i + 1, 0]).flat();
  return Buffer.from([declared, ...ids, 0, 63, 0]);
}
/** A JPEG of the given segments, the scan header last. */
const jpegOf = (...segments: readonly Buffer[]) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...segments,
    Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56]),
    Buffer.from([0xff, 0xd9]),
  ]);

/** Markers of a JPEG with one frame header and a scan; the scan data is not a real picture. */
function jpeg(
  width = 1080,
  height = 1920,
  before: readonly Buffer[] = [],
  frameMarker = 0xc0,
): Buffer {
  const frame = Buffer.from([8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  frame.writeUInt16BE(height, 1);
  frame.writeUInt16BE(width, 3);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...before,
    DQT,
    segment(frameMarker, frame),
    DHT,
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
  ['interlaced 16-bit RGB', { interlaced: true, depth: 16 }],
  ['interlaced 1-bit grey', { interlaced: true, depth: 1, colorType: 0 }],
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

it.each<[string, PngOptions]>([
  ['color type 1', { declared: [8, 1, 0, 0, 0] }],
  ['color type 5', { declared: [8, 5, 0, 0, 0] }],
  ['color type 7', { declared: [8, 7, 0, 0, 0] }],
  ['compression method 1', { declared: [8, 2, 1, 0, 0] }],
  ['filter method 1', { declared: [8, 2, 0, 1, 0] }],
  ['interlace method 2', { declared: [8, 2, 0, 0, 2] }],
  ['4-bit RGB', { depth: 4 }],
  ['16-bit palette', { depth: 16, colorType: 3 }],
  ['3-bit grey', { depth: 3, colorType: 0 }],
  ['palette type without PLTE', { colorType: 3, palette: false }],
])('[AC-B1-15zg] a PNG with an illegal declaration is refused: %s', (_name, options) => {
  expect(inspect(png(options))).toBe('format');
});

it('[AC-B1-15zg] a PLTE after the image data does not count', () => {
  const plte = chunk('PLTE', Buffer.from([255, 102, 0]));
  const bytes = png({ colorType: 3, palette: false });
  const late = Buffer.concat([bytes.subarray(0, -12), plte, bytes.subarray(-12)]);
  expect(inspect(late)).toBe('format');
});

it('[AC-B1-15zg] a wrong CRC in any chunk refuses a PNG', () => {
  const bytes = png({ colorType: 3, extra: [chunk('tEXt', Buffer.from('Comment\0x'))] });
  expect(inspect(bytes)).toBe('ok');
  let chunks = 0;
  for (let offset = 8; offset < bytes.length; chunks++) {
    const crcAt = offset + 8 + bytes.readUInt32BE(offset);
    const wrong = Buffer.from(bytes);
    wrong[crcAt]! ^= 1;
    expect(inspect(wrong), String(offset)).toBe('format');
    offset = crcAt + 4;
  }
  expect(chunks).toBe(5);
});

const damaged = (stream: Buffer) => {
  const bytes = Buffer.from(stream);
  bytes[bytes.length - 1]! ^= 1; // the checksum of the zlib stream
  return [bytes];
};

it.each<[string, NonNullable<PngOptions['idat']>]>([
  ['a wrong zlib checksum', damaged],
  ['no zlib stream', () => [Buffer.from('not compressed')]],
  ['a stream cut short', (stream) => [stream.subarray(0, -10)]],
  ['one byte too few', (_stream, pixels) => [deflateSync(pixels.subarray(1))]],
  [
    'one byte too many',
    (_stream, pixels) => [deflateSync(Buffer.concat([pixels, pixels.subarray(0, 1)]))],
  ],
  ['an empty IDAT', () => [Buffer.alloc(0)]],
  ['no IDAT', () => []],
])('[AC-B1-15zg] PNG image data that is not whole is refused, CRCs right: %s', (_name, idat) => {
  expect(inspect(png({ idat }))).toBe('format');
  expect(inspect(png({ idat, interlaced: true }))).toBe('format');
});

it('[AC-B1-15zg] PNG image data may be split over several IDAT chunks', () => {
  const idat = (stream: Buffer) => [
    stream.subarray(0, 1),
    Buffer.alloc(0),
    stream.subarray(1, 50),
    stream.subarray(50),
  ];
  expect(inspect(png({ idat }))).toBe('ok');
});

it('[AC-B1-15zg] the size is judged before the image data is inflated', () => {
  expect(inspect(png({ width: 1079, idat: damaged }))).toBe('dimensions');
});

it.each([0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf])(
  '[AC-B1-15zg] a JPEG whose frame marker is %i is refused, whatever its size',
  (marker) => {
    expect(inspect(jpeg(1080, 1920, [], marker))).toBe('format');
    expect(inspect(jpeg(1079, 1920, [exif(6, true)], marker))).toBe('format');
  },
);

it('[AC-B1-15zg] extended sequential and progressive JPEGs are accepted', () => {
  for (const marker of [0xc1, 0xc2]) expect(inspect(jpeg(1080, 1920, [], marker))).toBe('ok');
});

it('[AC-B1-15zg] a JPEG without a scan is refused', () => {
  // The scan header (10 bytes), its data (5) and the end marker (2) are the tail of the file.
  const head = JPG.subarray(0, -17);
  const end = Buffer.from([0xff, 0xd9]);
  expect(inspect(Buffer.concat([head, end]))).toBe('format');
  expect(inspect(Buffer.concat([head, end, end]))).toBe('format');
  // The letters of a scan marker inside a comment are not a scan.
  const comment = segment(0xfe, Buffer.from([0xff, 0xda, 0, 2]));
  expect(inspect(Buffer.concat([head, comment, end, end]))).toBe('format');
});

it('[AC-B1-15zg] a JPEG cut short is refused; bytes after the end marker do not matter', () => {
  for (const length of [3, 8, JPG.length - 7, JPG.length - 2, JPG.length - 1]) {
    expect(inspect(JPG.subarray(0, length)), String(length)).toBe('format');
  }
  expect(inspect(Buffer.concat([JPG, Buffer.from([1, 2, 3])]))).toBe('ok');
});

const SOF = segment(0xc0, frameOf(3));
const SOS = segment(0xda, scanOf(3));
const beyondFile = Buffer.from([0xff, 0xda, 0xff, 0xff, 3]);

it('[AC-B1-15zg] a scan header whose length lost one bit (0x000C to 0x0004) is refused', () => {
  const whole = jpegOf(DQT, SOF, DHT, SOS);
  expect(inspect(whole)).toBe('ok');
  const at = whole.indexOf(Buffer.from([0xff, 0xda, 0x00, 0x0c]));
  whole[at + 3] = 0x04;
  expect(inspect(whole)).toBe('format');
});

it.each<[string, readonly Buffer[]]>([
  ['scan of 0 components', [DQT, SOF, DHT, segment(0xda, scanOf(0))]],
  ['scan of 5 components', [DQT, SOF, DHT, segment(0xda, scanOf(5))]],
  ['scan of 4 components, frame of 3', [DQT, SOF, DHT, segment(0xda, scanOf(4))]],
  ['scan header longer than its components', [DQT, SOF, DHT, segment(0xda, scanOf(3, 2))]],
  ['empty scan header', [DQT, SOF, DHT, segment(0xda, Buffer.alloc(0))]],
  ['scan header beyond the file', [DQT, SOF, DHT, beyondFile]],
  ['scan before the frame', [DQT, DHT, SOS, SOF]],
  ['frame of 0 components', [DQT, segment(0xc0, frameOf(0)), DHT, SOS]],
  ['frame of 5 components', [DQT, segment(0xc0, frameOf(5)), DHT, SOS]],
  ['frame shorter than its components', [DQT, segment(0xc0, frameOf(2, 8, 3)), DHT, SOS]],
  ['frame longer than its components', [DQT, segment(0xc0, frameOf(4, 8, 3)), DHT, SOS]],
  ['12-bit baseline', [DQT, segment(0xc0, frameOf(3, 12)), DHT, SOS]],
  ['10-bit progressive', [DQT, segment(0xc2, frameOf(3, 10)), DHT, SOS]],
  ['no quantization table', [SOF, DHT, SOS]],
  ['no Huffman table', [DQT, SOF, SOS]],
  ['empty table segments', [segment(0xdb, Buffer.alloc(0)), SOF, DHT, SOS]],
  ['quantization table cut short', [segment(0xdb, quantization(0, 63)), SOF, DHT, SOS]],
  ['one byte after a quantization table', [segment(0xdb, quantization(0, 65)), SOF, DHT, SOS]],
  ['8-bit table declared as 16-bit', [segment(0xdb, quantization(0x10)), SOF, DHT, SOS]],
  ['quantization precision 2', [segment(0xdb, quantization(0x20, 128)), SOF, DHT, SOS]],
  ['quantization table number 4', [segment(0xdb, quantization(4)), SOF, DHT, SOS]],
  ['one Huffman symbol too few', [DQT, SOF, segment(0xc4, huffman(0, 1)), SOS]],
  ['one Huffman symbol too many', [DQT, SOF, segment(0xc4, huffman(0, 3)), SOS]],
  ['Huffman counts cut short', [DQT, SOF, segment(0xc4, Buffer.alloc(16)), SOS]],
  ['257 Huffman symbols', [DQT, SOF, segment(0xc4, huffmanOf(257)), SOS]],
  ['Huffman class 2', [DQT, SOF, segment(0xc4, huffman(0x20)), SOS]],
  ['Huffman table number 4', [DQT, SOF, segment(0xc4, huffman(4)), SOS]],
  ['restart interval of 3 bytes', [DQT, SOF, DHT, segment(0xdd, Buffer.alloc(3)), SOS]],
  ['empty restart interval', [DQT, SOF, DHT, segment(0xdd, Buffer.alloc(0)), SOS]],
])('[AC-B1-15zg] a JPEG header that cannot be parsed is refused: %s', (_name, segments) => {
  expect(inspect(jpegOf(...segments))).toBe('format');
});

it.each<[string, readonly Buffer[]]>([
  ['grey', [DQT, segment(0xc0, frameOf(1)), DHT, segment(0xda, scanOf(1))]],
  ['CMYK', [DQT, segment(0xc0, frameOf(4)), DHT, segment(0xda, scanOf(4))]],
  ['progressive', [DQT, segment(0xc2, frameOf(3)), DHT, SOS]],
  ['12-bit extended', [DQT, segment(0xc1, frameOf(3, 12)), DHT, SOS]],
  ['12-bit progressive', [DQT, segment(0xc2, frameOf(3, 12)), DHT, SOS]],
  ['first scan of one component', [DQT, SOF, DHT, segment(0xda, scanOf(1))]],
  ['restart interval', [DQT, SOF, DHT, segment(0xdd, Buffer.from([0, 8])), SOS]],
  ['256 Huffman symbols', [DQT, SOF, segment(0xc4, huffmanOf(256)), SOS]],
  [
    'tables in several segments',
    [DQT, segment(0xdb, quantization(0x11, 128)), SOF, DHT, segment(0xc4, huffman(0x11)), SOS],
  ],
  [
    'several tables in one segment',
    [
      segment(0xdb, Buffer.concat([quantization(), quantization(0x13, 128), quantization(2)])),
      SOF,
      segment(0xc4, Buffer.concat([huffman(), huffman(0x10), huffman(1), huffman(0x13)])),
      SOS,
    ],
  ],
])('[AC-B1-15zg] a legal JPEG header is accepted: %s', (_name, segments) => {
  expect(inspect(jpegOf(...segments))).toBe('ok');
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
    expect(reviewNoteOf(result, '文字\ud800太多')).toBeUndefined();
    expect(reviewNoteOf(result, '\udc00')).toBeUndefined();
    // A surrogate pair is one character.
    expect(reviewNoteOf(result, '😀'.repeat(200))).toBe('😀'.repeat(200));
    expect(reviewNoteOf(result, '😀'.repeat(201))).toBeUndefined();
  }
});

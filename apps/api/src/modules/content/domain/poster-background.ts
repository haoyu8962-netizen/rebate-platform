// B1-15zg / BR-INV-18: rules of one background picture of the invite poster (contract
// AdminPosterBackground). Pure: no I/O, no clock, pixels are never decoded: the image data of a
// PNG is only inflated to see that it is whole, a JPEG is read up to its first scan header.
import { crc32, inflateSync } from 'node:zlib';
import { inspectImageAsset, type ImageAssetRejectReason } from './image-asset.ts';
import { inflatedSize } from './platform-icon/png.ts';

export const POSTER_BACKGROUND_WIDTH = 1080;
export const POSTER_BACKGROUND_HEIGHT = 1920;
export const POSTER_BACKGROUND_NOTE_MAX = 200;

export type PosterBackgroundFormat = 'png' | 'jpg';
export type PosterBackgroundStatus = 'pending' | 'active' | 'rejected' | 'disabled';
export type PosterBackgroundResult = 'approved' | 'rejected';

export type PosterBackgroundFile =
  | { readonly ok: false; readonly reason: ImageAssetRejectReason }
  | {
      readonly ok: true;
      readonly format: PosterBackgroundFormat;
      readonly sha256: string;
      readonly bytes: Uint8Array;
    };

/** IHDR follows the 8 bytes of the signature; its fields have fixed offsets in the file. */
const PNG_FIRST_CHUNK = 8;
const PNG_BIT_DEPTH = 24;
const PNG_COLOR_TYPE = 25;
const PNG_COMPRESSION = 26;
const PNG_FILTER = 27;
const PNG_INTERLACE = 28;
/** Color types without an alpha channel: samples per pixel and the legal bit depths. */
const PNG_OPAQUE_TYPES = new Map([
  [0, { samples: 1, depths: [1, 2, 4, 8, 16] }],
  [2, { samples: 3, depths: [8, 16] }],
  [3, { samples: 1, depths: [1, 2, 4, 8] }],
]);
const PNG_PALETTE = 3;
const TYPE_PLTE = 0x504c5445;
const TYPE_IDAT = 0x49444154;
const TYPE_IEND = 0x49454e44;
const TYPE_TRNS = 0x74524e53;

/** Baseline, extended sequential and progressive (Huffman): the frames the renderer decodes. */
const JPEG_FRAMES = [0xc0, 0xc1, 0xc2];

/** `Exif` and two zero bytes, the start of the APP1 segment that carries EXIF data. */
const EXIF_SIGNATURE = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00] as const;
const TAG_ORIENTATION = 0x0112;
const TIFF_SHORT = 3;

function matchesAt(input: Uint8Array, offset: number, expected: readonly number[]): boolean {
  return expected.every((byte, i) => input[offset + i] === byte);
}

function viewOf(input: Uint8Array): DataView {
  return new DataView(input.buffer, input.byteOffset, input.byteLength);
}

interface PngData {
  /** The zlib stream: the data of every IDAT chunk. */
  readonly stream: Uint8Array;
  /** Exact length of the stream once inflated, by IHDR. */
  readonly inflatedLength: number;
}

/**
 * The image data of a PNG, not inflated yet. undefined: refused, for transparency (color type 4 or
 * 6, or a tRNS chunk: the poster would show it black), an illegal IHDR, a bad CRC, no palette where
 * one is needed, no image data, or no whole IEND; bytes after IEND are not looked at. Chunks are
 * walked by their length, because compressed data or text may contain the letters `tRNS`.
 * inspectImageAsset has checked the signature and that a whole IHDR comes first.
 */
function pngData(input: Uint8Array): PngData | undefined {
  const view = viewOf(input);
  const colorType = view.getUint8(PNG_COLOR_TYPE);
  const depth = view.getUint8(PNG_BIT_DEPTH);
  const interlace = view.getUint8(PNG_INTERLACE);
  const type = PNG_OPAQUE_TYPES.get(colorType);
  if (type === undefined || !type.depths.includes(depth)) return undefined;
  if (input[PNG_COMPRESSION] !== 0 || input[PNG_FILTER] !== 0 || interlace > 1) return undefined;
  const parts: Uint8Array[] = [];
  let palette = false;
  let offset = PNG_FIRST_CHUNK;
  // Each chunk is length (4), type (4), data and CRC (4) of type and data.
  while (offset + 12 <= input.length) {
    const end = offset + 8 + view.getUint32(offset);
    if (end + 4 > input.length) return undefined;
    if (crc32(input.subarray(offset + 4, end)) !== view.getUint32(end)) return undefined;
    const data = input.subarray(offset + 8, end);
    switch (view.getUint32(offset + 4)) {
      case TYPE_TRNS:
        return undefined;
      case TYPE_PLTE:
        palette = true;
        break;
      case TYPE_IDAT:
        if (colorType === PNG_PALETTE && !palette) return undefined;
        parts.push(data);
        break;
      case TYPE_IEND: {
        if (data.length !== 0 || parts.length === 0) return undefined;
        const width = view.getUint32(16);
        const height = view.getUint32(20);
        return {
          stream: Buffer.concat(parts),
          inflatedLength: inflatedSize(width, height, type.samples * depth, interlace === 1),
        };
      }
    }
    offset = end + 4;
  }
  return undefined;
}

/** The image data inflates without an error to exactly the length IHDR asks for. */
function pngInflates({ stream, inflatedLength }: PngData): boolean {
  try {
    return inflateSync(stream, { maxOutputLength: inflatedLength }).length === inflatedLength;
  } catch {
    return false;
  }
}

/** An end-of-image marker anywhere, as the poster renderer asks for. */
function jpegHasEnd(input: Uint8Array): boolean {
  for (let at = input.indexOf(0xff); at !== -1; at = input.indexOf(0xff, at + 1)) {
    if (input[at + 1] === 0xd9) return true;
  }
  return false;
}

/** Orientation (0x0112) in IFD0 of a TIFF block; undefined when absent or unreadable. */
function tiffOrientation(tiff: Uint8Array): number | undefined {
  if (tiff.length < 8) return undefined;
  const littleEndian = matchesAt(tiff, 0, [0x49, 0x49, 0x2a, 0x00]);
  if (!littleEndian && !matchesAt(tiff, 0, [0x4d, 0x4d, 0x00, 0x2a])) return undefined;
  const view = viewOf(tiff);
  const ifd = view.getUint32(4, littleEndian);
  if (ifd + 2 > tiff.length) return undefined;
  const count = view.getUint16(ifd, littleEndian);
  for (let i = 0; i < count; i++) {
    // Each entry is tag (2), type (2), count (4) and the value (4).
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > tiff.length) return undefined;
    if (view.getUint16(entry, littleEndian) !== TAG_ORIENTATION) continue;
    const isOneShort =
      view.getUint16(entry + 2, littleEndian) === TIFF_SHORT &&
      view.getUint32(entry + 4, littleEndian) === 1;
    return isOneShort ? view.getUint16(entry + 8, littleEndian) : undefined;
  }
  return undefined;
}

/** Whether whole tables fill the segment; sizeAt gives Infinity for a table that is not legal. */
function tablesFill(data: Uint8Array, sizeAt: (at: number) => number): boolean {
  let at = 0;
  while (at < data.length) at += sizeAt(at);
  return at === data.length;
}

/** DQT: precision and table number (4 bits each), then 64 values of 1 or 2 bytes. */
function quantizationTablesFill(data: Uint8Array): boolean {
  return tablesFill(data, (at) => {
    const head = data[at]!;
    return head >> 4 <= 1 && (head & 15) <= 3 ? 1 + 64 * ((head >> 4) + 1) : Infinity;
  });
}

/** DHT: class and table number (4 bits each), 16 counts, then as many symbols as they add up to. */
function huffmanTablesFill(data: Uint8Array): boolean {
  return tablesFill(data, (at) => {
    const head = data[at]!;
    const symbols = data.subarray(at + 1, at + 17).reduce((sum, count) => sum + count, 0);
    return head >> 4 <= 1 && (head & 15) <= 3 && symbols <= 256 ? 17 + symbols : Infinity;
  });
}

/** Number of components of a frame the renderer decodes; undefined when its header is not legal. */
function frameComponents(marker: number, data: Uint8Array): number | undefined {
  // Precision (1), height (2), width (2), number of components (1), 3 bytes for each of them.
  const precision = data[0];
  const count = data[5];
  if (!JPEG_FRAMES.includes(marker) || count === undefined || count < 1 || count > 4) {
    return undefined;
  }
  if (precision !== 8 && !(precision === 12 && marker !== 0xc0)) return undefined;
  return data.length === 6 + 3 * count ? count : undefined;
}

/**
 * The structure of a JPEG up to and including its first scan header. undefined: refused, for a
 * segment that does not fit, a first frame header the renderer cannot decode, or no quantization
 * table, Huffman table or scan header. Table values, the scan data and later scans are not checked:
 * that takes decoding, and the review looks at the picture itself. swapsSides: shown with width and
 * height swapped (orientation 5–8 in the first Exif segment).
 */
function readJpeg(input: Uint8Array): { readonly swapsSides: boolean } | undefined {
  const view = viewOf(input);
  let components: number | undefined;
  let quantization = false;
  let huffman = false;
  let exif: Uint8Array | undefined;
  let offset = 2;
  while (offset + 4 <= input.length && input[offset] === 0xff) {
    const marker = view.getUint8(offset + 1);
    // A fill byte before a marker.
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    // TEM and RSTn stand alone, without a length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    // End of image.
    if (marker === 0xd9) return undefined;
    const end = offset + 2 + view.getUint16(offset + 2);
    if (end < offset + 4 || end > input.length) return undefined;
    const data = input.subarray(offset + 4, end);
    if (marker === 0xda) {
      // Number of components (1), 2 bytes for each of them, then 3 bytes.
      const count = data[0] ?? 0;
      const whole = count >= 1 && count <= (components ?? 0) && data.length === 4 + 2 * count;
      if (!whole || !quantization || !huffman) return undefined;
      const orientation = exif && tiffOrientation(exif);
      return { swapsSides: orientation !== undefined && orientation >= 5 && orientation <= 8 };
    }
    if (marker === 0xdb) {
      if (!quantizationTablesFill(data)) return undefined;
      quantization ||= data.length > 0;
    } else if (marker === 0xc4) {
      if (!huffmanTablesFill(data)) return undefined;
      huffman ||= data.length > 0;
    } else if (marker === 0xdd) {
      // The restart interval.
      if (data.length !== 2) return undefined;
    } else if (marker === 0xe1 && matchesAt(data, 0, EXIF_SIGNATURE)) {
      exif ??= data.subarray(EXIF_SIGNATURE.length);
    } else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc8 && marker !== 0xcc) {
      // C0–CF are frame headers, except DHT (C4), JPG (C8) and DAC (CC).
      components ??= frameComponents(marker, data);
      if (components === undefined) return undefined;
    }
    offset = end;
  }
  return undefined;
}

/**
 * The page_image checks (size limit, PNG / JPEG by signature), then what the poster renderer needs:
 * no transparency and a complete file it can decode (`format`), exactly 1080 × 1920 px as shown
 * (`dimensions`). Any legal bit depth is accepted, interlaced or not. PNG image data is inflated
 * last, so its length is bounded by the one accepted size (about 12.4 MB at 16-bit RGB).
 */
export function inspectPosterBackground(input: Uint8Array): PosterBackgroundFile {
  // The deadline only bounds an SVG conversion, which page_image never runs.
  const result = inspectImageAsset('page_image', input, { remainingMs: () => 0 });
  if (!result.ok) return result;
  const { format, sha256, bytes, size } = result;
  if (format === 'svg') return { ok: false, reason: 'format' };
  const png = format === 'png' ? pngData(bytes) : undefined;
  const jpeg = format === 'jpg' ? readJpeg(bytes) : undefined;
  if (png === undefined && !(jpeg && jpegHasEnd(bytes))) {
    return { ok: false, reason: 'format' };
  }
  if (
    size?.width !== POSTER_BACKGROUND_WIDTH ||
    size.height !== POSTER_BACKGROUND_HEIGHT ||
    jpeg?.swapsSides
  ) {
    return { ok: false, reason: 'dimensions' };
  }
  if (png !== undefined && !pngInflates(png)) return { ok: false, reason: 'format' };
  return { ok: true, format, sha256, bytes };
}

/** There is no status column: the status follows from the review and disable columns. */
export function posterBackgroundStatus(row: {
  readonly reviewResult: PosterBackgroundResult | null;
  readonly disabledAt: Date | null;
}): PosterBackgroundStatus {
  if (row.reviewResult === null) return 'pending';
  if (row.reviewResult === 'rejected') return 'rejected';
  return row.disabledAt === null ? 'active' : 'disabled';
}

/**
 * The review note to store, trimmed; null when none was given with an approval. undefined: refused
 * (missing on a rejection, blank, above 200 characters, not a string, or holding a NUL character
 * or an unpaired surrogate, which PostgreSQL text and jsonb columns cannot store).
 */
export function reviewNoteOf(
  result: PosterBackgroundResult,
  note: unknown,
): string | null | undefined {
  if (note === undefined) return result === 'approved' ? null : undefined;
  if (typeof note !== 'string') return undefined;
  if (note.includes('\u0000') || !note.isWellFormed()) return undefined;
  const trimmed = note.trim();
  const length = [...trimmed].length;
  return length >= 1 && length <= POSTER_BACKGROUND_NOTE_MAX ? trimmed : undefined;
}

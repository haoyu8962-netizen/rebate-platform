// B1-15zg / BR-INV-18: rules of one background picture of the invite poster (contract
// AdminPosterBackground). Pure: no I/O, no clock, pixels are never decoded.
import { inspectImageAsset, type ImageAssetRejectReason } from './image-asset.ts';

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

/** The whole IEND chunk: length 0, type and CRC. */
const PNG_END = [0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82] as const;
/** Offset of the first chunk after the signature (8 bytes) and IHDR (25 bytes). */
const PNG_AFTER_IHDR = 33;
const PNG_COLOR_TYPE = 25;
const TYPE_IEND = 0x49454e44;
const TYPE_TRNS = 0x74524e53;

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

/**
 * No declared transparency (color type 4 or 6, or a tRNS chunk: the poster would show it black) and
 * every chunk present up to a whole IEND; bytes after IEND are not looked at. Chunks are walked by
 * their length, because compressed data or text may contain the letters `tRNS`. inspectImageAsset
 * has checked the signature and IHDR.
 */
function pngIsOpaqueAndComplete(input: Uint8Array): boolean {
  const colorType = input[PNG_COLOR_TYPE];
  if (colorType === 4 || colorType === 6) return false;
  const view = viewOf(input);
  let offset = PNG_AFTER_IHDR;
  // Each chunk is length (4), type (4), data and CRC (4).
  while (offset + 12 <= input.length) {
    const type = view.getUint32(offset + 4);
    if (type === TYPE_IEND) return matchesAt(input, offset, PNG_END);
    if (type === TYPE_TRNS) return false;
    offset += 12 + view.getUint32(offset);
  }
  return false;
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

/** The EXIF orientation of a JPEG, read from the first Exif segment before the scan data. */
function jpegOrientation(input: Uint8Array): number | undefined {
  const view = viewOf(input);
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
    // Start of scan or end of image.
    if (marker === 0xda || marker === 0xd9) return undefined;
    const data = offset + 4;
    const end = offset + 2 + view.getUint16(offset + 2);
    if (end < data || end > input.length) return undefined;
    if (marker === 0xe1 && matchesAt(input.subarray(data, end), 0, EXIF_SIGNATURE)) {
      return tiffOrientation(input.subarray(data + EXIF_SIGNATURE.length, end));
    }
    offset = end;
  }
  return undefined;
}

/** Orientations 5–8 show the picture with width and height swapped. */
function jpegSwapsSides(input: Uint8Array): boolean {
  const orientation = jpegOrientation(input);
  return orientation !== undefined && orientation >= 5 && orientation <= 8;
}

/**
 * The page_image checks (size limit, PNG / JPEG by signature), then what the poster renderer needs:
 * no transparency and a complete file (`format`), exactly 1080 × 1920 px as shown (`dimensions`).
 * Bit depth and interlacing are not restricted.
 */
export function inspectPosterBackground(input: Uint8Array): PosterBackgroundFile {
  // The deadline only bounds an SVG conversion, which page_image never runs.
  const result = inspectImageAsset('page_image', input, { remainingMs: () => 0 });
  if (!result.ok) return result;
  const { format, sha256, bytes, size } = result;
  if (format === 'svg') return { ok: false, reason: 'format' };
  const complete = format === 'png' ? pngIsOpaqueAndComplete(bytes) : jpegHasEnd(bytes);
  if (!complete) return { ok: false, reason: 'format' };
  if (
    size?.width !== POSTER_BACKGROUND_WIDTH ||
    size.height !== POSTER_BACKGROUND_HEIGHT ||
    (format === 'jpg' && jpegSwapsSides(bytes))
  ) {
    return { ok: false, reason: 'dimensions' };
  }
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
 * (missing on a rejection, blank, above 200 characters, not a string, or holding a NUL character,
 * which a PostgreSQL text column cannot store).
 */
export function reviewNoteOf(
  result: PosterBackgroundResult,
  note: unknown,
): string | null | undefined {
  if (note === undefined) return result === 'approved' ? null : undefined;
  if (typeof note !== 'string') return undefined;
  if (note.includes('\u0000')) return undefined;
  const trimmed = note.trim();
  const length = [...trimmed].length;
  return length >= 1 && length <= POSTER_BACKGROUND_NOTE_MAX ? trimmed : undefined;
}

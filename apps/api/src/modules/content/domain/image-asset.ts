// B1-36b / BR-TEXT-30 细则「图标」: checks one operations picture before it is stored (contract
// adminUploadImageAsset).
//   - page_image: PNG or JPEG, at most 1 000 000 bytes, both sides 1–4096 px;
//   - page_icon: at most 102 400 bytes; a PNG of exactly 120 × 120 px, or an SVG (no size rule),
//     which is cleaned by inspectPlatformIcon — the digest and bytes are those of the cleaned file.
// First failing check wins: too_large → format → dimensions. The type is judged by the file
// signature only (never the filename or the part's declared type). Sizes are read from the PNG IHDR
// or the JPEG frame header; pixels are never decoded.
// Pure: no I/O, no clock (the SVG deadline is passed in).
import { createHash } from 'node:crypto';
import {
  inspectPlatformIcon,
  type PlatformIconOptions,
  type PlatformIconRejectReason,
} from './platform-icon/index.ts';
import { PNG_SIGNATURE } from './platform-icon/png.ts';

export type ImageAssetPurpose = 'page_image' | 'page_icon';
export type ImageAssetRejectReason = 'format' | 'too_large' | 'dimensions' | 'svg_unconvertible';

export type ImageAssetResult =
  | { readonly ok: false; readonly reason: ImageAssetRejectReason }
  | {
      readonly ok: true;
      readonly format: 'png' | 'jpg' | 'svg';
      readonly sha256: string;
      readonly bytes: Uint8Array;
      /** Absent for an SVG. */
      readonly size?: ImageSize;
    };

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

export const PAGE_IMAGE_MAX_BYTES = 1_000_000;
export const PAGE_IMAGE_MAX_EDGE = 4096;
export const PAGE_ICON_MAX_BYTES = 102_400;
/** Side of a PNG icon (design/icons `grid/`). */
export const PAGE_ICON_EDGE = 120;

const JPEG_SIGNATURE = [0xff, 0xd8, 0xff] as const;

const SVG_REASON: Readonly<Record<PlatformIconRejectReason, ImageAssetRejectReason>> =
  Object.freeze({
    icon_format_invalid: 'format',
    icon_too_large: 'too_large',
    icon_svg_unconvertible: 'svg_unconvertible',
  });

const reject = (reason: ImageAssetRejectReason): ImageAssetResult => ({ ok: false, reason });

function startsWith(input: Uint8Array, signature: readonly number[]): boolean {
  return input.length >= signature.length && signature.every((byte, i) => input[i] === byte);
}

function viewOf(input: Uint8Array): DataView {
  return new DataView(input.buffer, input.byteOffset, input.byteLength);
}

/** Width and height of the leading IHDR chunk; undefined when it is missing or cut short. */
function pngSize(input: Uint8Array): ImageSize | undefined {
  // Signature (8), then length (4), type (4), 13 bytes of data and the CRC (4).
  if (input.length < 33) return undefined;
  const view = viewOf(input);
  // 0x49484452 is `IHDR`.
  if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return undefined;
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** Width and height of the first frame header (SOF); undefined when there is none. */
function jpegSize(input: Uint8Array): ImageSize | undefined {
  const view = viewOf(input);
  let offset = 2;
  while (offset < input.length) {
    if (input[offset] !== 0xff) return undefined;
    // A marker may be preceded by any number of 0xff fill bytes.
    while (input[offset] === 0xff) offset++;
    const marker = input[offset];
    offset++;
    // End of image or start of scan before any frame header, or a stuffed byte: no size.
    if (marker === undefined || marker === 0x00 || marker === 0xd9 || marker === 0xda) {
      return undefined;
    }
    // TEM and RSTn stand alone, without a length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > input.length) return undefined;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > input.length) return undefined;
    // C0–CF are frame headers, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      // Length (2), precision (1), height (2), width (2).
      if (length < 7) return undefined;
      return { width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) };
    }
    offset += length;
  }
  return undefined;
}

function sizeAllowed(purpose: ImageAssetPurpose, { width, height }: ImageSize): boolean {
  return purpose === 'page_icon'
    ? width === PAGE_ICON_EDGE && height === PAGE_ICON_EDGE
    : [width, height].every((edge) => edge >= 1 && edge <= PAGE_IMAGE_MAX_EDGE);
}

/** Checks one uploaded picture; the accepted result carries a copy of the bytes to store. */
export function inspectImageAsset(
  purpose: ImageAssetPurpose,
  input: Uint8Array,
  deadline: PlatformIconOptions['deadline'],
): ImageAssetResult {
  const maxBytes = purpose === 'page_icon' ? PAGE_ICON_MAX_BYTES : PAGE_IMAGE_MAX_BYTES;
  if (input.byteLength > maxBytes) return reject('too_large');
  const png = startsWith(input, PNG_SIGNATURE);
  if (purpose === 'page_icon' && !png) {
    // Anything that is not an SVG either is icon_format_invalid.
    const svg = inspectPlatformIcon(input, { maxBytes, deadline });
    if (!svg.ok) return reject(SVG_REASON[svg.reason]);
    return { ok: true, format: 'svg', sha256: svg.sha256, bytes: svg.bytes };
  }
  if (!png && !startsWith(input, JPEG_SIGNATURE)) return reject('format');
  const size = png ? pngSize(input) : jpegSize(input);
  if (size === undefined) return reject('format');
  if (!sizeAllowed(purpose, size)) return reject('dimensions');
  return {
    ok: true,
    format: png ? 'png' : 'jpg',
    sha256: createHash('sha256').update(input).digest('hex'),
    bytes: input.slice(),
    size,
  };
}

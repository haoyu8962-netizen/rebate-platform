// Page pictures (BR-TEXT-28, BR-TEXT-30): the checks made before an upload; the server decides.
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { readFile, type RefusalTexts } from '../popup-asset.ts';

const t = homeConfigTexts.image;

/** `page_image`: banners and the popup's still picture. `page_icon`: icons of an icon grid. */
export type ImagePurpose = 'page_image' | 'page_icon';

/**
 * The answer of POST /admin/v1/image-assets/{purpose}.
 * TODO(规划/11 §7): use the generated types — blocked on B1-36b, which adds the operation to the contract.
 */
export interface UploadedImage {
  readonly url: string;
  /** Of the stored file: an SVG is cleaned by the server, so it is never computed here. */
  readonly sha256: string;
  readonly bytes: number;
  readonly width?: number;
  readonly height?: number;
}

export function imageAssetsUrl(purpose: ImagePurpose): string {
  return `/admin/v1/image-assets/${purpose}`;
}

export const IMAGE_ACCEPT = {
  page_image: '.png,.jpg,.jpeg,image/png,image/jpeg',
  page_icon: '.png,.svg,image/png,image/svg+xml',
} as const satisfies Record<ImagePurpose, string>;

const MAX_BYTES = { page_image: 1_000_000, page_icon: 102_400 } as const;
const ICON_SIDE = 120;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG = [0xff, 0xd8, 0xff] as const;
/** A PNG starts with its IHDR: width and height are the big-endian words at 16 and 20. */
const PNG_HEAD = 24;

/** Why a file is not sent, or undefined when it may be. */
export async function imageError(purpose: ImagePurpose, file: File): Promise<string | undefined> {
  const e = t.errors[purpose];
  if (file.size > MAX_BYTES[purpose]) return e.too_large;
  try {
    const head = new Uint8Array((await readFile(file.slice(0, PNG_HEAD), 'bytes')) as ArrayBuffer);
    const starts = (signature: readonly number[]) =>
      signature.every((byte, index) => head[index] === byte);
    if (purpose === 'page_image') return starts(PNG) || starts(JPEG) ? undefined : e.format;
    if (!starts(PNG))
      return /<svg[\s>]/i.test(String(await readFile(file, 'text'))) ? undefined : e.format;
    const side = (at: number) =>
      head.slice(at, at + 4).reduce((value, byte) => value * 256 + byte, 0);
    return head.length === PNG_HEAD && side(16) === ICON_SIDE && side(20) === ICON_SIDE
      ? undefined
      : e.dimensions;
  } catch {
    return e.format;
  }
}

export function imageRefusals(purpose: ImagePurpose): RefusalTexts {
  const e = t.errors[purpose];
  return { refused: homeConfigTexts.errors.forbidden, tooLarge: e.too_large, reasons: e };
}

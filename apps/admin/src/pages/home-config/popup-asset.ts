// Popup pictures and animations (BR-TEXT-26 「素材与校验」; contract adminUploadPopupAsset): the checks
// made before an upload (the server decides), what a refusal means, and writing the uploaded
// files into the popup section of the page text.
import type { Schema } from '@couli/contracts-ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { homeConfigTexts } from '../../texts/home-config.ts';
import {
  fieldsOf,
  parseSections,
  sectionsText,
  writeOutcomeUnknown,
  type Section,
} from './model.ts';

const t = homeConfigTexts.popupAsset;

export type AssetKind = Schema<'AdminPopupAssetUploadRequest'>['kind'];
/** The fields of both kinds; the animation's size and duration only for `lottie`. */
export type UploadedAsset = Schema<'AdminPopupAssetImage'> &
  Partial<Schema<'AdminPopupAssetLottie'>>;

export const POPUP_ASSETS_URL = '/admin/v1/pages/popup-assets';
export const ASSET_KINDS: readonly AssetKind[] = ['lottie', 'image'];
export const ACCEPT = {
  lottie: '.json,application/json',
  image: '.png,.jpg,.jpeg,image/png,image/jpeg',
} as const satisfies Record<AssetKind, string>;

const MAX_BYTES = { lottie: 300 * 1024, image: 1_000_000 } as const;
const MAX_SECONDS = 3;
const RATIO_TOLERANCE = 0.02;

type Problem = keyof typeof t.errors;

function read(file: Blob, how: 'text' | 'bytes'): Promise<string | ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result ?? '');
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read'));
    if (how === 'text') reader.readAsText(file);
    else reader.readAsArrayBuffer(file);
  });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What is wrong with an animation file's text. */
export function lottieProblem(text: string): Problem | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return 'lottieFormat';
  }
  if (!isRecord(value) || !Array.isArray(value['layers']) || typeof value['v'] !== 'string')
    return 'lottieFormat';
  const [fr, ip, op, w, h] = ['fr', 'ip', 'op', 'w', 'h'].map((key) => value[key]);
  if (
    typeof fr !== 'number' ||
    typeof ip !== 'number' ||
    typeof op !== 'number' ||
    typeof w !== 'number' ||
    typeof h !== 'number' ||
    fr <= 0 ||
    w <= 0 ||
    h <= 0
  )
    return 'lottieFormat';
  const seconds = (op - ip) / fr;
  if (seconds <= 0 || seconds > MAX_SECONDS) return 'lottieTooLong';
  const assets: unknown = value['assets'];
  const external =
    Array.isArray(assets) &&
    assets.some(
      (asset) =>
        isRecord(asset) &&
        typeof asset['p'] === 'string' &&
        asset['p'] !== '' &&
        !asset['p'].startsWith('data:'),
    );
  return external ? 'lottieExternal' : undefined;
}

const SIGNATURES = [
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  [0xff, 0xd8, 0xff],
] as const;

/** Why a file is not sent, or undefined when it may be. */
export async function assetError(kind: AssetKind, file: File): Promise<string | undefined> {
  const problem = await problemOf(kind, file);
  return problem === undefined ? undefined : t.errors[problem];
}

async function problemOf(kind: AssetKind, file: File): Promise<Problem | undefined> {
  if (file.size > MAX_BYTES[kind]) return kind === 'lottie' ? 'lottieTooLarge' : 'imageTooLarge';
  try {
    if (kind === 'lottie') return lottieProblem(String(await read(file, 'text')));
    const head = new Uint8Array((await read(file.slice(0, 8), 'bytes')) as ArrayBuffer);
    return SIGNATURES.some((signature) => signature.every((byte, index) => head[index] === byte))
      ? undefined
      : 'imageFormat';
  } catch {
    return kind === 'lottie' ? 'lottieFormat' : 'imageFormat';
  }
}

export function uploadError(kind: AssetKind, cause: unknown): string {
  const e = t.errors;
  if (writeOutcomeUnknown(cause)) return e.unknown;
  if (!(cause instanceof AdminApiError)) return e.failed;
  if (cause.code === 10403) return e.forbidden;
  if (cause.code === 42901) return e.rateLimited;
  if (cause.code !== 20001) return e.failed;
  const tooLarge = kind === 'lottie' ? e.lottieTooLarge : e.imageTooLarge;
  if (fieldsOf(cause).includes('body')) return tooLarge;
  const data: unknown = cause.data;
  switch (isRecord(data) ? data['reason'] : undefined) {
    case 'format':
      return kind === 'lottie' ? e.lottieFormat : e.imageFormat;
    case 'too_large':
      return tooLarge;
    case 'too_long':
      return e.lottieTooLong;
    case 'external_ref':
      return e.lottieExternal;
    default:
      return e.failed;
  }
}

/** Whether the two pictures differ in shape by more than the console lets pass unsaid. */
export function ratioDiffers(
  animation: { readonly width: number; readonly height: number },
  picture: { readonly width: number; readonly height: number },
): boolean {
  const wanted = picture.width / picture.height;
  return Math.abs(animation.width / animation.height - wanted) / wanted > RATIO_TOLERANCE;
}

export type Uploads = Readonly<Partial<Record<AssetKind, UploadedAsset>>>;

/** The page text with the uploaded files in its popup section, or why they cannot go there. */
export function insertAssets(
  text: string,
  uploads: Uploads,
): { readonly text: string } | { readonly error: string } {
  const parsed = parseSections(text);
  if (!parsed.ok) return { error: t.notReadable };
  const index = parsed.sections.findIndex(
    (section) => isRecord(section) && section['type'] === 'popup',
  );
  const section: unknown = parsed.sections[index];
  if (!isRecord(section)) return { error: t.noPopup };
  const props = isRecord(section['props']) ? section['props'] : {};
  const { lottie, image } = uploads;
  const next = {
    ...props,
    ...(image === undefined ? {} : { image: image.url }),
    ...(lottie === undefined ? {} : { lottie: { url: lottie.url, sha256: lottie.sha256 } }),
  };
  if (lottie !== undefined && !('image' in next)) return { error: t.needImage };
  return {
    text: sectionsText(
      parsed.sections.map((one, at): Section =>
        at === index ? ({ ...section, props: next } as Section) : one,
      ),
    ),
  };
}

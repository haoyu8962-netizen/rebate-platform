// The popup's animation (BR-TEXT-26 「素材与校验」; contract adminUploadPopupAsset): the checks made
// before an upload (the server decides) and what a refused upload means. The page pictures of
// slots/image.ts share the reading of files and the refusals.
import type { Schema } from '@couli/contracts-ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { homeConfigTexts } from '../../texts/home-config.ts';
import { fieldsOf, writeOutcomeUnknown } from './model.ts';
import { isRecord } from './slots/convert.ts';

const t = homeConfigTexts.popupAsset;

export type LottieAsset = Schema<'AdminPopupAssetLottie'>;

export const POPUP_ASSETS_URL = '/admin/v1/pages/popup-assets';
export const LOTTIE_ACCEPT = '.json,application/json';

const MAX_BYTES = 300 * 1024;
const MAX_SECONDS = 3;
const RATIO_TOLERANCE = 0.02;

type Problem = keyof typeof t.errors;

export function readFile(file: Blob, how: 'text' | 'bytes'): Promise<string | ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result ?? '');
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read'));
    if (how === 'text') reader.readAsText(file);
    else reader.readAsArrayBuffer(file);
  });
}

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

/** Why an animation file is not sent, or undefined when it may be. */
export async function lottieError(file: File): Promise<string | undefined> {
  if (file.size > MAX_BYTES) return t.errors.lottieTooLarge;
  try {
    const problem = lottieProblem(String(await readFile(file, 'text')));
    return problem === undefined ? undefined : t.errors[problem];
  } catch {
    return t.errors.lottieFormat;
  }
}

/** What the server's reasons mean for one kind of file. */
export interface RefusalTexts {
  readonly refused: string;
  readonly tooLarge: string;
  /** By `data.reason` of a 20001. */
  readonly reasons: Readonly<Record<string, string>>;
}

export function uploadError(cause: unknown, texts: RefusalTexts): string {
  const e = t.errors;
  if (cause instanceof AdminApiError && cause.httpStatus === 413) return texts.tooLarge;
  if (writeOutcomeUnknown(cause)) return e.unknown;
  if (!(cause instanceof AdminApiError)) return e.failed;
  if (cause.code === 10403) return texts.refused;
  if (cause.code === 42901) return e.rateLimited;
  if (cause.code !== 20001) return e.failed;
  if (fieldsOf(cause).includes('body')) return texts.tooLarge;
  const data: unknown = cause.data;
  const reason = isRecord(data) ? data['reason'] : undefined;
  return typeof reason === 'string' && Object.hasOwn(texts.reasons, reason)
    ? (texts.reasons[reason] ?? e.failed)
    : e.failed;
}

export const LOTTIE_REFUSALS: RefusalTexts = {
  refused: t.errors.forbidden,
  tooLarge: t.errors.lottieTooLarge,
  reasons: {
    format: t.errors.lottieFormat,
    too_large: t.errors.lottieTooLarge,
    too_long: t.errors.lottieTooLong,
    external_ref: t.errors.lottieExternal,
  },
};

/** Whether the two pictures differ in shape by more than the console lets pass unsaid. */
export function ratioDiffers(
  animation: { readonly width: number; readonly height: number },
  picture: { readonly width: number; readonly height: number },
): boolean {
  const wanted = picture.width / picture.height;
  return Math.abs(animation.width / animation.height - wanted) / wanted > RATIO_TOLERANCE;
}

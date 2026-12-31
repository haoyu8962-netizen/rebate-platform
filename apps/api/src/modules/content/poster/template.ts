// B1-15zgb (BR-INV-18, BR-INV-20, BR-TEXT-14 table C, BR-TEXT-17): the fixed invite poster
// template — its version, its layout numbers and line rules, and the types of the renderer.
// The API process reads the version from here, so this file never imports the drawing library,
// not even its types (render.ts does).

/**
 * Part of the poster cache key (B1-15zgc): without a bump, posters already rendered stay in use.
 *
 * Add 1 for any change that alters the pixels: layout numbers, colours, font sizes, line breaking,
 * layers, the badge text, QR options, JPEG quality, font files.
 * Upgrading canvaskit-wasm always needs the same bump, without having to show that pixels moved.
 * No bump for the five texts, the background, the share domain or the invite code (they are in the
 * content hash already), nor for a refactor that leaves the pixels alone.
 */
export const INVITE_POSTER_TEMPLATE_VERSION = 1;

/** The five dictionary texts `invite.poster.<name>`, resolved by the caller (BR-TEXT-12). */
export type InvitePosterTextName = 'headline' | 'slogan' | 'code_label' | 'scan_hint' | 'bind_note';

export type InvitePosterTexts = Readonly<Record<InvitePosterTextName, string>>;

export type InvitePosterElement = InvitePosterTextName | 'invite_code';

export interface InvitePosterInput {
  /** PNG or JPEG bytes, exactly 1080 × 1920. */
  readonly background: Uint8Array;
  /** The QR code's content, encoded as given. */
  readonly landing_url: string;
  readonly invite_code: string;
  readonly texts: InvitePosterTexts;
}

/** One text of the poster as it was drawn: a dictionary text, the invite code or the badge. */
export interface DrawnPosterText {
  readonly element: InvitePosterElement | 'ad_label';
  readonly lines: readonly string[];
}

export interface InvitePosterImage {
  readonly ok: true;
  /** A JPEG. */
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly qr: { readonly x: number; readonly y: number; readonly size: number };
  /** Every text on the picture, in drawing order; recorded while drawing, not from the template. */
  readonly drawn_texts: readonly DrawnPosterText[];
}

/** A failure the same input always ends in. Anything else is thrown and may be retried. */
export type InvitePosterFailure =
  | {
      readonly ok: false;
      readonly reason: 'font_invalid' | 'background_invalid' | 'qr_failed';
    }
  | {
      readonly ok: false;
      readonly reason: 'missing_glyph' | 'text_overflow' | 'text_empty';
      readonly element: InvitePosterElement;
    };

export type InvitePosterResult = InvitePosterImage | InvitePosterFailure;

export const POSTER_WIDTH = 1080;
export const POSTER_HEIGHT = 1920;
export const POSTER_JPEG_QUALITY = 90;

/** Light values of contracts/design-tokens.json; the token name is on each line. */
export const POSTER_COLORS = {
  card: '#FFFFFF', // color.background.surface
  textPrimary: '#28251F', // color.text.primary
  textSecondary: '#655E57', // color.text.secondary
  brand: '#C44820', // color.brand.primary
} as const;

export const POSTER_CARD = {
  x: 80,
  y: 560,
  width: 920,
  height: 1280,
  radius: 48,
  opacity: 0.92,
} as const;

/** Centre line and usable width of every text on the card (72 px kept free on each side). */
export const POSTER_TEXT_CENTER_X = 540;
export const POSTER_TEXT_WIDTH = 776;
export const POSTER_FONT_STEP = 2;

export const POSTER_QR = { x: 360, y: 1216, size: 360, errorCorrection: 'M', margin: 4 } as const;

/** BR-TEXT-17's current default for share posters; part of the template, not a dictionary text. */
export const POSTER_BADGE = {
  text: '推广',
  right: 48,
  top: 48,
  width: 104,
  height: 52,
  fontSize: 28,
  baseline: 37, // from the top of the capsule
  background: { color: '#000000', opacity: 0.55 }, // color.overlay.on-image
  color: '#FFFFFF', // color.text.inverse
} as const;

export interface PosterTextStyle {
  readonly element: InvitePosterElement;
  /** Top of the first line, in pixels from the top of the poster. */
  readonly top: number;
  readonly weight: 'regular' | 'bold';
  readonly maxSize: number;
  readonly minSize: number;
  /** Line height as a multiple of the font size. */
  readonly lineHeight: number;
  /** single: one line; halves: always two lines; wrap: up to `maxLines` lines. */
  readonly flow: 'single' | 'halves' | 'wrap';
  readonly maxLines: number;
  readonly color: string;
}

/** Top to bottom; also the order in which failures are reported. */
export const POSTER_TEXTS: readonly PosterTextStyle[] = [
  {
    element: 'headline',
    top: 624,
    weight: 'bold',
    maxSize: 96,
    minSize: 64,
    lineHeight: 1.25,
    flow: 'halves',
    maxLines: 2,
    color: POSTER_COLORS.textPrimary,
  },
  {
    element: 'slogan',
    top: 912,
    weight: 'regular',
    maxSize: 44,
    minSize: 32,
    lineHeight: 1,
    flow: 'single',
    maxLines: 1,
    color: POSTER_COLORS.textSecondary,
  },
  {
    element: 'code_label',
    top: 1016,
    weight: 'regular',
    maxSize: 36,
    minSize: 28,
    lineHeight: 1,
    flow: 'single',
    maxLines: 1,
    color: POSTER_COLORS.textSecondary,
  },
  {
    element: 'invite_code',
    top: 1060,
    weight: 'bold',
    maxSize: 88,
    minSize: 88,
    lineHeight: 1,
    flow: 'single',
    maxLines: 1,
    color: POSTER_COLORS.brand,
  },
  {
    element: 'scan_hint',
    top: 1598,
    weight: 'regular',
    maxSize: 34,
    minSize: 26,
    lineHeight: 1,
    flow: 'single',
    maxLines: 1,
    color: POSTER_COLORS.textSecondary,
  },
  {
    element: 'bind_note',
    top: 1664,
    weight: 'regular',
    maxSize: 26,
    minSize: 22,
    lineHeight: 1.5,
    flow: 'wrap',
    maxLines: 3,
    color: POSTER_COLORS.textSecondary,
  },
];

/** Runs of white space (line breaks included) become one space; none at either end. */
export function normalizePosterText(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** Two lines by character count, the first one taking the odd character. */
export function splitInHalves(text: string): string[] {
  const characters = [...text];
  const middle = Math.ceil(characters.length / 2);
  return [characters.slice(0, middle).join('').trim(), characters.slice(middle).join('').trim()];
}

const NOT_AT_LINE_START = new Set('，。、；：！？）」』》');
const NOT_AT_LINE_END = new Set('（「『《');

/**
 * Greedy line breaking of a normalized text. Runs of Latin letters and digits stay whole, closing
 * punctuation never starts a line and opening punctuation never ends one. A piece that cannot be
 * broken and is wider than `width` gets a line of its own; the caller checks line widths.
 */
export function wrapPosterText(
  text: string,
  width: number,
  measure: (text: string) => number,
): string[] {
  const pieces: string[] = [];
  for (const token of text.match(/[A-Za-z0-9]+|./gu) ?? []) {
    const last = pieces.at(-1);
    // A space next to such punctuation does not open a break either.
    const glued =
      last !== undefined &&
      (NOT_AT_LINE_START.has(token) || NOT_AT_LINE_END.has(last.trimEnd().slice(-1)));
    if (glued) {
      pieces[pieces.length - 1] = last + token;
      // "word" + " " + "，": the space already stands alone, so the word has to join as well.
      if (last === ' ' && pieces.length > 1) {
        const joined = pieces.pop() ?? '';
        pieces[pieces.length - 1] += joined;
      }
    } else {
      pieces.push(token);
    }
  }
  const lines: string[] = [];
  let line = '';
  for (const piece of pieces) {
    if (line !== '' && measure((line + piece).trimEnd()) > width) {
      lines.push(line.trimEnd());
      line = piece.trimStart();
    } else {
      line += piece;
    }
  }
  if (line !== '') lines.push(line.trimEnd());
  return lines;
}

/** The lines of a text at one font size, or null when they do not fit the element. */
export function layOutPosterText(
  text: string,
  style: Pick<PosterTextStyle, 'flow' | 'maxLines'>,
  measure: (text: string) => number,
): string[] | null {
  let lines = [text];
  if (style.flow === 'halves') lines = splitInHalves(text);
  if (style.flow === 'wrap') lines = wrapPosterText(text, POSTER_TEXT_WIDTH, measure);
  const fits =
    lines.length <= style.maxLines && lines.every((line) => measure(line) <= POSTER_TEXT_WIDTH);
  return fits ? lines : null;
}

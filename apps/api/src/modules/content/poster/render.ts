// B1-15zgb: renders the invite poster (template.ts) to a JPEG. The only source file that loads
// canvaskit-wasm, and deliberately not exported from content/index.ts: the library takes well over
// 100 MB of memory, so only a process that really draws posters may load it (on the first render).
// No clock, logging, configuration or environment. Erasable syntax and `import type` for platform
// only, because the sample script runs this file with plain `node`.
import { readFile } from 'node:fs/promises';
import type { CanvasKit, Font, Image, Surface, Typeface } from 'canvaskit-wasm/full';
import type { QrCodeOptions } from '../../platform/index.ts';
import {
  POSTER_BADGE,
  POSTER_CARD,
  POSTER_COLORS,
  POSTER_FONT_STEP,
  POSTER_HEIGHT,
  POSTER_JPEG_QUALITY,
  POSTER_QR,
  POSTER_TEXTS,
  POSTER_TEXT_CENTER_X,
  POSTER_WIDTH,
  layOutPosterText,
  normalizePosterText,
  type DrawnPosterText,
  type InvitePosterInput,
  type InvitePosterResult,
  type PosterTextStyle,
} from './template.ts';

type FontWeight = PosterTextStyle['weight'];
type Typefaces = Readonly<Record<FontWeight, Typeface>>;

export interface InvitePosterDeps {
  /** platform's renderQrCodePng; passed in because importing platform by value loads Nest. */
  readonly qrPng: (text: string, options: QrCodeOptions) => Promise<Uint8Array>;
}

/** Where the library and the fonts come from; tests replace them to reach the failure paths. */
export interface InvitePosterSources {
  readonly loadCanvasKit: () => Promise<CanvasKit>;
  readonly readFont: (weight: FontWeight) => Promise<Uint8Array>;
}

export type InvitePosterRenderer = (
  input: InvitePosterInput,
  deps: InvitePosterDeps,
) => Promise<InvitePosterResult>;

/** Resolves to apps/api/assets/fonts from both src/ and dist/ (same depth). */
export const POSTER_FONT_FILES: Readonly<Record<FontWeight, URL>> = {
  regular: new URL('../../../../assets/fonts/NotoSansSC-Regular.otf', import.meta.url),
  bold: new URL('../../../../assets/fonts/NotoSansSC-Bold.otf', import.meta.url),
};

export const packagedPosterSources: InvitePosterSources = {
  loadCanvasKit: async () => {
    // The `full` build is the one that can encode JPEG; `.default()` is what its types allow here.
    const { default: CanvasKitInit } = await import('canvaskit-wasm/full');
    return CanvasKitInit.default();
  },
  readFont: (weight) => readFile(POSTER_FONT_FILES[weight]),
};

/** Runs `load` once and shares the result; a rejection is forgotten, so a retry loads again. */
function once<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    pending ??= load().catch((error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
}

/** A renderer with its own copy of the library and the fonts, both kept for the process's life. */
export function createInvitePosterRenderer(
  sources: InvitePosterSources = packagedPosterSources,
): InvitePosterRenderer {
  const canvasKit = once(sources.loadCanvasKit);
  const typefaces = once(async (): Promise<Typefaces | null> => {
    const [CK, regularFile, boldFile] = await Promise.all([
      canvasKit(),
      sources.readFont('regular'),
      sources.readFont('bold'),
    ]);
    const regular = makeTypeface(CK, regularFile);
    const bold = makeTypeface(CK, boldFile);
    if (regular !== null && bold !== null) return { regular, bold };
    regular?.delete();
    bold?.delete();
    return null;
  });
  return async (input, deps) => {
    const CK = await canvasKit();
    const faces = await typefaces();
    if (faces === null) return { ok: false, reason: 'font_invalid' };
    return draw(CK, faces, input, deps);
  };
}

/** The process-wide renderer. */
export const renderInvitePoster: InvitePosterRenderer = createInvitePosterRenderer();

function makeTypeface(CK: CanvasKit, file: Uint8Array): Typeface | null {
  return CK.Typeface.MakeTypefaceFromData(new Uint8Array(file).buffer);
}

interface LaidOutText {
  readonly style: PosterTextStyle;
  readonly font: Font;
  readonly text: string;
  readonly lines: readonly string[] | null;
}

async function draw(
  CK: CanvasKit,
  faces: Typefaces,
  input: InvitePosterInput,
  deps: InvitePosterDeps,
): Promise<InvitePosterResult> {
  // Objects of the library live outside the garbage collector: every one created below goes
  // through own() (the surface apart) and is deleted on every path out.
  const owned: { delete(): void }[] = [];
  const own = <T extends { delete(): void }>(object: T): T => {
    owned.push(object);
    return object;
  };
  const makeFont = (weight: FontWeight, size: number): Font => {
    const font = own(new CK.Font(faces[weight], size));
    font.setSubpixel(true);
    font.setHinting(CK.FontHinting.None);
    font.setEdging(CK.FontEdging.AntiAlias);
    return font;
  };
  let surface: Surface | null = null;
  try {
    const background = hasEndMarker(input.background)
      ? CK.MakeImageFromEncoded(input.background)
      : null;
    if (background === null) return { ok: false, reason: 'background_invalid' };
    own(background);
    if (background.width() !== POSTER_WIDTH || background.height() !== POSTER_HEIGHT) {
      return { ok: false, reason: 'background_invalid' };
    }

    const texts = POSTER_TEXTS.map((style): LaidOutText => {
      const { element } = style;
      const text = normalizePosterText(
        element === 'invite_code' ? input.invite_code : input.texts[element],
      );
      const font = makeFont(style.weight, style.maxSize);
      return { style, font, text, lines: fitText(font, text, style) };
    });
    // One reason at a time over all texts: the reasons rank before the order of the texts.
    for (const { style, font, text } of texts) {
      if (hasMissingGlyph(font, text)) {
        return { ok: false, reason: 'missing_glyph', element: style.element };
      }
    }
    for (const { style, lines } of texts) {
      if (lines === null) return { ok: false, reason: 'text_overflow', element: style.element };
    }
    for (const { style, text } of texts) {
      if (text === '') return { ok: false, reason: 'text_empty', element: style.element };
    }

    let qrPng: Uint8Array;
    try {
      qrPng = await deps.qrPng(input.landing_url, {
        errorCorrection: POSTER_QR.errorCorrection,
        size: POSTER_QR.size,
        margin: POSTER_QR.margin,
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'QrCodeError') {
        return { ok: false, reason: 'qr_failed' };
      }
      throw error;
    }
    const qr: Image = own(required(CK.MakeImageFromEncoded(qrPng), 'decoding the QR code'));

    surface = required(CK.MakeSurface(POSTER_WIDTH, POSTER_HEIGHT), 'creating the surface');
    const canvas = surface.getCanvas();
    const paint = own(new CK.Paint());
    paint.setAntiAlias(true);
    const fill = (color: string, opacity = 1): void =>
      paint.setColor(CK.multiplyByAlpha(CK.parseColorString(color), opacity));

    // The only call that puts text on the picture, so the list holds exactly what was drawn.
    const drawnTexts: { element: DrawnPosterText['element']; lines: string[] }[] = [];
    const drawText = (
      element: DrawnPosterText['element'],
      line: string,
      x: number,
      baseline: number,
      font: Font,
    ): void => {
      if (line === '') return; // the second line of a one-character headline
      canvas.drawText(line, x, baseline, paint, font);
      const last = drawnTexts.at(-1);
      if (last?.element === element) last.lines.push(line);
      else drawnTexts.push({ element, lines: [line] });
    };

    canvas.drawImage(background, 0, 0);

    fill(POSTER_COLORS.card, POSTER_CARD.opacity);
    const card = CK.XYWHRect(POSTER_CARD.x, POSTER_CARD.y, POSTER_CARD.width, POSTER_CARD.height);
    canvas.drawRRect(CK.RRectXY(card, POSTER_CARD.radius, POSTER_CARD.radius), paint);

    for (const { style, font, lines } of texts) {
      fill(style.color);
      const firstBaseline = style.top - font.getMetrics().ascent; // the ascent is negative
      (lines ?? []).forEach((line, index) => {
        const baseline = Math.round(firstBaseline + index * font.getSize() * style.lineHeight);
        const x = POSTER_TEXT_CENTER_X - textWidth(font, line) / 2;
        drawText(style.element, line, x, baseline, font);
      });
    }

    canvas.drawImage(qr, POSTER_QR.x, POSTER_QR.y);

    const badgeX = POSTER_WIDTH - POSTER_BADGE.right - POSTER_BADGE.width;
    const badge = CK.XYWHRect(badgeX, POSTER_BADGE.top, POSTER_BADGE.width, POSTER_BADGE.height);
    fill(POSTER_BADGE.background.color, POSTER_BADGE.background.opacity);
    canvas.drawRRect(CK.RRectXY(badge, POSTER_BADGE.height / 2, POSTER_BADGE.height / 2), paint);
    const badgeFont = makeFont('regular', POSTER_BADGE.fontSize);
    fill(POSTER_BADGE.color);
    drawText(
      'ad_label',
      POSTER_BADGE.text,
      badgeX + (POSTER_BADGE.width - textWidth(badgeFont, POSTER_BADGE.text)) / 2,
      POSTER_BADGE.top + POSTER_BADGE.baseline,
      badgeFont,
    );

    surface.flush();
    const snapshot = own(required(surface.makeImageSnapshot(), 'taking the snapshot'));
    const bytes = required(
      snapshot.encodeToBytes(CK.ImageFormat.JPEG, POSTER_JPEG_QUALITY),
      'encoding the JPEG',
    );
    return {
      ok: true,
      bytes,
      width: POSTER_WIDTH,
      height: POSTER_HEIGHT,
      qr: { x: POSTER_QR.x, y: POSTER_QR.y, size: POSTER_QR.size },
      drawn_texts: drawnTexts,
    };
  } finally {
    for (const object of owned.reverse()) object.delete();
    // dispose(), although the types call it deprecated: in 0.42.0 delete() alone leaks the pixels
    // of the surface (8 MB a poster) until encoding starts to return null.
    surface?.dispose();
  }
}

/** The library reports these failures as null (mostly out of memory); a later try may succeed. */
function required<T>(value: T | null, step: string): T {
  if (value === null) throw new Error(`invite poster: ${step} failed`);
  return value;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** A whole IEND chunk: length 0, type, CRC. */
const PNG_END = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const JPEG_START = Buffer.from([0xff, 0xd8, 0xff]);
const JPEG_END = Buffer.from([0xff, 0xd9]);

/**
 * PNG or JPEG that has its end marker. The library decodes a truncated file without complaint and
 * leaves the missing part transparent, so a file cut short has to be refused before decoding.
 */
function hasEndMarker(file: Uint8Array): boolean {
  const bytes = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  if (bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return bytes.includes(PNG_END);
  if (bytes.subarray(0, JPEG_START.length).equals(JPEG_START)) return bytes.includes(JPEG_END);
  return false;
}

function glyphIds(font: Font, text: string): Uint16Array | null {
  return font.getGlyphIDs(text);
}

/** Glyph 0 is the crossed box drawn for a character the font does not have. */
function hasMissingGlyph(font: Font, text: string): boolean {
  if (text === '') return false;
  const ids = glyphIds(font, text);
  return ids === null || ids.includes(0);
}

function textWidth(font: Font, text: string): number {
  if (text === '') return 0;
  const ids = glyphIds(font, text);
  if (ids === null) return 0;
  return font.getGlyphWidths(ids).reduce((sum, width) => sum + width, 0);
}

/** Leaves `font` at the largest size at which the text fits; null when even the smallest is too big. */
function fitText(font: Font, text: string, style: PosterTextStyle): string[] | null {
  for (let size = style.maxSize; size >= style.minSize; size -= POSTER_FONT_STEP) {
    font.setSize(size);
    const lines = layOutPosterText(text, style, (part) => textWidth(font, part));
    if (lines !== null) return lines;
  }
  return null;
}

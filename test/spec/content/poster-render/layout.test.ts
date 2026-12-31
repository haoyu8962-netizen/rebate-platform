// B1-15zgb §13 / BR-INV-18, BR-TEXT-14 table C, BR-TEXT-17: the gaps found by the first review. The
// default QR code follows the invite code, every sentence is drawn to its last character, the
// headline breaks after its fifth character, and the badge is more than an empty plate.
//
// Not covered here, on purpose: that the picture carries no additional fixed text (rewards,
// amounts), and that the two characters of the badge really read 「推广」. The repository has no text
// recognition and this task may not add one; positions, sizes and colours may not be written down,
// so no reference glyphs can be drawn either. The unit tests next to the source, the code review of
// the template and a person looking at the sample picture cover both.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { renderQrCodePng } from '../../../../apps/api/src/modules/platform/qrcode/index.ts';
import {
  BLUE,
  DEFAULT_URL,
  HEIGHT,
  JPEG_TOLERANCE,
  REPO_ROOT,
  WIDTH,
  cleanUp,
  countDifferent,
  decode,
  inputFile,
  qrMatch,
  readPng,
  render,
  solidPng,
  textsFile,
  type Raster,
  type Rgb,
  type TextKey,
} from './kit.ts';

// Far above JPEG error; the same limit as in content.test.ts.
const CLEARLY_DIFFERENT = 40;
// Estimated, not measured: a character about 30 pixels high has some hundred stroke pixels. A
// character that is not drawn gives none, so a small limit is enough.
const ONE_CHARACTER_PIXELS = 30;
// The strokes of two characters of a badge; an empty plate has none inside its edge.
const BADGE_STROKE_PIXELS = 50;
// Smoothing and JPEG colour bleeding at the edge of the plate stay within this distance.
const EDGE = 4;

afterEach(cleanUp);

function background(): string[] {
  return ['--background', inputFile('background.png', solidPng(BLUE))];
}

let baseline: Promise<Raster> | undefined;

/** Plain background, default parameters. */
function basePicture(): Promise<Raster> {
  baseline ??= decode(render(background()).jpeg);
  return baseline;
}

function pictureWith(key: TextKey, text: string): Promise<Raster> {
  return decode(render([...background(), '--texts', textsFile({ [key]: text })]).jpeg);
}

// ---- the QR code follows the invite code -------------------------------------------------------

async function reference(url: string, size: number): Promise<Raster> {
  return readPng(await renderQrCodePng(url, { errorCorrection: 'M', size, margin: 4 }));
}

it('[AC-B1-15zgb#25][BR-INV-18] 只换邀请码、不给落地地址，二维码跟着换成新码的默认地址', async () => {
  const { report, jpeg } = render(['--code', 'R4T9WB']);
  const picture = await decode(jpeg);
  const own = await reference('https://share.example.test/i/R4T9WB', report.qr.size);
  expect(qrMatch(picture, report.qr, own)).toBeGreaterThanOrEqual(0.99);
  const stale = await reference(DEFAULT_URL, report.qr.size);
  expect(qrMatch(picture, report.qr, stale)).toBeLessThan(0.99);
}, 60_000);

// ---- every sentence is drawn to its last character ---------------------------------------------

function packageDefault(key: TextKey): string {
  const source = readFileSync(join(REPO_ROOT, 'contracts/texts.default.json'), 'utf8');
  const dictionary = JSON.parse(source) as { texts: Record<string, string> };
  const text = dictionary.texts[`invite.poster.${key}`];
  expect(typeof text, `the package default of ${key} must exist`).toBe('string');
  return text ?? '';
}

/** Same length and width; punctuation after the last Chinese character stays. */
function replaceLastHan(text: string): string {
  const changed = text.replace(/\p{Script=Han}(?=\P{Script=Han}*$)/u, '一');
  expect(changed, 'the replacement must change the sentence').not.toBe(text);
  expect(changed).toHaveLength(text.length);
  return changed;
}

const KEYS: TextKey[] = ['headline', 'slogan', 'code_label', 'scan_hint', 'bind_note'];

it.each(KEYS)(
  '[AC-B1-15zgb#26][BR-INV-18] %s 只改最后一个汉字，成图也随之变化：整句画到最后一个字',
  async (key) => {
    const changed = await pictureWith(key, replaceLastHan(packageDefault(key)));
    const difference = countDifferent(await basePicture(), changed, CLEARLY_DIFFERENT);
    expect(difference).toBeGreaterThanOrEqual(ONE_CHARACTER_PIXELS);
  },
  60_000,
);

// ---- the headline has two lines ----------------------------------------------------------------

function pixel(raster: Raster, x: number, y: number): Rgb {
  const at = (y * raster.width + x) * 4;
  return [raster.data[at] ?? 0, raster.data[at + 1] ?? 0, raster.data[at + 2] ?? 0];
}

function differs(a: Rgb, b: Rgb, tolerance: number): boolean {
  return a.some((value, c) => Math.abs(value - (b[c] ?? 0)) > tolerance);
}

/** The rows, top to bottom, that hold at least one clearly different pixel. */
function changedRows(a: Raster, b: Raster): number[] {
  expect([b.width, b.height]).toEqual([a.width, a.height]);
  const rows: number[] = [];
  for (let y = 0; y < a.height; y += 1) {
    for (let x = 0; x < a.width; x += 1) {
      if (differs(pixel(a, x, y), pixel(b, x, y), CLEARLY_DIFFERENT)) {
        rows.push(y);
        break;
      }
    }
  }
  return rows;
}

it('[AC-B1-15zgb#27][BR-TEXT-14] 标题在第 5 个字后换行：第 5 个字整个在第 6 个字的上方', async () => {
  // The default headline is 好友邀请你注册凑狸; one character is replaced at a time.
  const fifth = await pictureWith('headline', '好友邀请一注册凑狸');
  const sixth = await pictureWith('headline', '好友邀请你一册凑狸');
  const upper = changedRows(await basePicture(), fifth);
  const lower = changedRows(await basePicture(), sixth);
  expect(upper.length, 'the fifth character must be visible').toBeGreaterThan(0);
  expect(lower.length, 'the sixth character must be visible').toBeGreaterThan(0);
  expect(Math.max(...upper)).toBeLessThan(Math.min(...lower));
}, 60_000);

// ---- the badge has strokes on its plate --------------------------------------------------------

const CORNER = { x0: 720, x1: WIDTH, y0: 0, y1: 161 };

/** Pixels of the top right corner that are not background, and not next to background either. */
function insideBadge(picture: Raster): Rgb[] {
  const isBackground = (x: number, y: number): boolean =>
    !differs(pixel(picture, x, y), BLUE, JPEG_TOLERANCE);
  const touchesBackground = (x: number, y: number): boolean => {
    for (let j = Math.max(0, y - EDGE); j <= y + EDGE; j += 1) {
      for (let i = x - EDGE; i <= Math.min(WIDTH - 1, x + EDGE); i += 1) {
        if (isBackground(i, j)) return true;
      }
    }
    return false;
  };
  const inside: Rgb[] = [];
  for (let y = CORNER.y0; y < CORNER.y1; y += 1) {
    for (let x = CORNER.x0; x < CORNER.x1; x += 1) {
      if (!touchesBackground(x, y)) inside.push(pixel(picture, x, y));
    }
  }
  return inside;
}

/** The most frequent colour, JPEG noise levelled out: the plate. */
function mostFrequent(colors: readonly Rgb[]): Rgb {
  const groups = new Map<string, { color: Rgb; count: number }>();
  let best: { color: Rgb; count: number } = { color: BLUE, count: 0 };
  for (const color of colors) {
    const key = color.map((value) => value >> 3).join();
    const group = groups.get(key) ?? { color, count: 0 };
    group.count += 1;
    groups.set(key, group);
    if (group.count > best.count) best = group;
  }
  return best.color;
}

it('[AC-B1-15zgb#28][BR-TEXT-17] 右上角的角标不是空框：底框之内另有一批颜色明显不同的笔画像素', async () => {
  const picture = await decode(render(background()).jpeg);
  expect([picture.width, picture.height]).toEqual([WIDTH, HEIGHT]);
  // The smoothed edge of an empty plate has mixed colours too, so only its inside is counted.
  const inside = insideBadge(picture);
  expect(inside.length, 'the badge must have a plate').toBeGreaterThan(0);
  const plate = mostFrequent(inside);
  const strokes = inside.filter((color) => differs(color, plate, CLEARLY_DIFFERENT));
  expect(strokes.length).toBeGreaterThanOrEqual(BADGE_STROKE_PIXELS);
}, 60_000);

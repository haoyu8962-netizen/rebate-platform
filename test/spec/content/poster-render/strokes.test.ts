// B1-15zgb §14 / BR-TEXT-14 table C, BR-INV-18, BR-TEXT-17: the gaps found by the second review. The
// headline has exactly two lines (tightens #27), the middle of the binding note is drawn (adds to
// #26), and the strokes of the badge lie on its plate (tightens #28). The earlier files are frozen,
// so the few pixel helpers they keep to themselves are repeated here.
//
// Still not covered, on purpose (see layout.test.ts): that the picture carries no additional fixed
// text, and that the two characters of the badge really read 「推广」.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  BLUE,
  HEIGHT,
  JPEG_TOLERANCE,
  REPO_ROOT,
  WIDTH,
  cleanUp,
  countDifferent,
  decode,
  inputFile,
  render,
  solidPng,
  textsFile,
  type Raster,
  type Rgb,
  type TextKey,
} from './kit.ts';

// The same limits as in layout.test.ts.
const CLEARLY_DIFFERENT = 40;
const ONE_CHARACTER_PIXELS = 30;
const BADGE_STROKE_PIXELS = 50;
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

/** Replaces one Chinese character by one of the same width with far fewer strokes. */
function replaceAt(text: string, index: number): string {
  expect(text.charAt(index), 'must be a Chinese character').toMatch(/^\p{Script=Han}$/u);
  const changed = `${text.slice(0, index)}一${text.slice(index + 1)}`;
  expect(changed, 'the replacement must change the sentence').not.toBe(text);
  return changed;
}

function pixel(raster: Raster, x: number, y: number): Rgb {
  const at = (y * raster.width + x) * 4;
  return [raster.data[at] ?? 0, raster.data[at + 1] ?? 0, raster.data[at + 2] ?? 0];
}

function differs(a: Rgb, b: Rgb, tolerance: number): boolean {
  return a.some((value, c) => Math.abs(value - (b[c] ?? 0)) > tolerance);
}

// ---- the headline has exactly two lines --------------------------------------------------------

const HEADLINE = '好友邀请你注册凑狸';
const FIRST_LINE_LENGTH = 5;

interface Rows {
  top: number;
  bottom: number;
}

/** The range of rows that hold a clearly different pixel; there must be one. */
function changedRows(a: Raster, b: Raster): Rows {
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
  expect(rows.length, 'the replaced character must be visible').toBeGreaterThan(0);
  return { top: Math.min(...rows), bottom: Math.max(...rows) };
}

/** Ranges overlap pairwise exactly when the lowest top is not below the highest bottom. */
function expectOneLine(line: readonly Rows[], name: string): void {
  const lowestTop = Math.max(...line.map((rows) => rows.top));
  const highestBottom = Math.min(...line.map((rows) => rows.bottom));
  expect(lowestTop, `shared rows of the ${name} line`).toBeLessThanOrEqual(highestBottom);
}

// Ten pictures in one test, hence the longer limit.
it('[AC-B1-15zgb#29][BR-TEXT-14] 标题恰好两行：前五个字在同一行，后四个字在同一行，第一行整行在第二行上方', async () => {
  const base = await basePicture();
  const characters: Rows[] = [];
  for (let index = 0; index < HEADLINE.length; index += 1) {
    const changed = await pictureWith('headline', replaceAt(HEADLINE, index));
    characters.push(changedRows(base, changed));
  }
  expect(characters).toHaveLength(9);
  const first = characters.slice(0, FIRST_LINE_LENGTH);
  const second = characters.slice(FIRST_LINE_LENGTH);
  expectOneLine(first, 'first');
  expectOneLine(second, 'second');
  const firstBottom = Math.max(...first.map((rows) => rows.bottom));
  const secondTop = Math.min(...second.map((rows) => rows.top));
  expect(firstBottom).toBeLessThan(secondTop);
}, 180_000);

// ---- the middle of the binding note is drawn ---------------------------------------------------

const LAST_CLAUSE = '绑定后不能自行更改';

function bindNote(): string {
  const source = readFileSync(join(REPO_ROOT, 'contracts/texts.default.json'), 'utf8');
  const dictionary = JSON.parse(source) as { texts: Record<string, string> };
  const text = dictionary.texts['invite.poster.bind_note'] ?? '';
  expect(text, 'the package default must hold the clause').toContain(LAST_CLAUSE);
  return text;
}

const MIDDLES: { where: string; indexIn: (text: string) => number }[] = [
  {
    where: '「绑定后不能自行更改」中间',
    indexIn: (text) => text.indexOf(LAST_CLAUSE) + Math.floor(LAST_CLAUSE.length / 2),
  },
  { where: '整句正中间', indexIn: (text) => Math.floor(text.length / 2) },
];

it.each(MIDDLES)(
  '[AC-B1-15zgb#30][BR-INV-18] 绑定说明只改$where的一个汉字，成图也随之变化：中段的字没有漏画',
  async ({ indexIn }) => {
    const text = bindNote();
    const changed = await pictureWith('bind_note', replaceAt(text, indexIn(text)));
    const difference = countDifferent(await basePicture(), changed, CLEARLY_DIFFERENT);
    expect(difference).toBeGreaterThanOrEqual(ONE_CHARACTER_PIXELS);
  },
  60_000,
);

// ---- the strokes of the badge lie on its plate -------------------------------------------------

const CORNER = { x0: 720, x1: WIDTH, y0: 0, y1: 161 };

interface Point {
  x: number;
  y: number;
  color: Rgb;
}

function cornerPoints(picture: Raster): Point[] {
  const points: Point[] = [];
  for (let y = CORNER.y0; y < CORNER.y1; y += 1) {
    for (let x = CORNER.x0; x < CORNER.x1; x += 1) {
      points.push({ x, y, color: pixel(picture, x, y) });
    }
  }
  return points;
}

/** Background within EDGE pixels: the smoothed rim of the plate has mixed colours of its own. */
function isNearBackground(picture: Raster, { x, y }: Point): boolean {
  for (let j = Math.max(0, y - EDGE); j <= y + EDGE; j += 1) {
    for (let i = x - EDGE; i <= Math.min(WIDTH - 1, x + EDGE); i += 1) {
      if (!differs(pixel(picture, i, j), BLUE, JPEG_TOLERANCE)) return true;
    }
  }
  return false;
}

/** The most frequent colour, JPEG noise levelled out. */
function mostFrequent(points: readonly Point[]): Rgb {
  const groups = new Map<string, { color: Rgb; count: number }>();
  let best: { color: Rgb; count: number } = { color: BLUE, count: 0 };
  for (const { color } of points) {
    const key = color.map((value) => value >> 3).join();
    const group = groups.get(key) ?? { color, count: 0 };
    group.count += 1;
    groups.set(key, group);
    if (group.count > best.count) best = group;
  }
  return best.color;
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** The smallest rectangle around the points, its limits included. */
function boxAround(points: readonly Point[]): Box {
  const box: Box = { left: WIDTH, right: -1, top: HEIGHT, bottom: -1 };
  for (const { x, y } of points) {
    box.left = Math.min(box.left, x);
    box.right = Math.max(box.right, x);
    box.top = Math.min(box.top, y);
    box.bottom = Math.max(box.bottom, y);
  }
  return box;
}

it('[AC-B1-15zgb#31][BR-TEXT-17] 角标的笔画四面都被底框包住，而且不是一整块实心色块', async () => {
  const picture = await decode(render(background()).jpeg);
  expect([picture.width, picture.height]).toEqual([WIDTH, HEIGHT]);
  const corner = cornerPoints(picture);
  const inside = corner.filter((point) => !isNearBackground(picture, point));
  expect(inside.length, 'the badge must have a plate').toBeGreaterThan(0);

  const plateColor = mostFrequent(inside);
  const others = inside.filter(({ color }) => differs(color, plateColor, CLEARLY_DIFFERENT));
  expect(others.length, 'the badge must have strokes').toBeGreaterThanOrEqual(BADGE_STROKE_PIXELS);
  // Only the second colour itself: the mixed colours around it say nothing about its position.
  const strokeColor = mostFrequent(others);
  const strokes = others.filter(({ color }) => !differs(color, strokeColor, CLEARLY_DIFFERENT));

  const filled = corner.filter(({ color }) => !differs(color, plateColor, JPEG_TOLERANCE));
  const plate = boxAround(filled);
  const lettering = boxAround(strokes);
  expect(lettering.left).toBeGreaterThan(plate.left);
  expect(lettering.right).toBeLessThan(plate.right);
  expect(lettering.top).toBeGreaterThan(plate.top);
  expect(lettering.bottom).toBeLessThan(plate.bottom);

  const area = (lettering.right - lettering.left + 1) * (lettering.bottom - lettering.top + 1);
  expect(strokes.length / area, 'strokes leave gaps, a solid block does not').toBeLessThan(0.8);
}, 60_000);

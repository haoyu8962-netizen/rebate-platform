// B1-15zgb §9A / BR-INV-18, BR-TEXT-17: every input reaches the picture, the QR code encodes the
// landing URL as given, and the promotion badge is in the top right corner. Positions, font sizes
// and colours are not specified, so none is asserted.
import { afterEach, expect, it } from 'vitest';
import { renderQrCodePng } from '../../../../apps/api/src/modules/platform/qrcode/index.ts';
import {
  BLUE,
  DEFAULT_URL,
  HEIGHT,
  ORANGE,
  WIDTH,
  cleanUp,
  countDifferent,
  countOffColor,
  decode,
  inputFile,
  qrMatch,
  readPng,
  render,
  solidPng,
  textsFile,
  type Raster,
  type Report,
  type Rgb,
  type TextKey,
} from './kit.ts';

// Far above JPEG error, and more pixels than a stray block could give.
const CLEARLY_DIFFERENT = 40;
const ENOUGH_PIXELS = 100;

afterEach(cleanUp);

function background(color: Rgb): string[] {
  return ['--background', inputFile('background.png', solidPng(color))];
}

let baseline: Promise<Raster> | undefined;

/** The picture every variation is compared with: plain background, default parameters. */
function basePicture(): Promise<Raster> {
  baseline ??= decode(render(background(BLUE)).jpeg);
  return baseline;
}

async function expectChanged(args: readonly string[]): Promise<void> {
  const changed = render(args);
  const difference = countDifferent(
    await basePicture(),
    await decode(changed.jpeg),
    CLEARLY_DIFFERENT,
  );
  expect(difference).toBeGreaterThanOrEqual(ENOUGH_PIXELS);
}

const REPLACEMENTS: { key: TextKey; text: string }[] = [
  { key: 'headline', text: '朋友喊你加入凑狸' },
  { key: 'slogan', text: '下单前看一看有没有券' },
  { key: 'code_label', text: '专属码' },
  { key: 'scan_hint', text: '扫码加入，或在应用里填写' },
  { key: 'bind_note', text: '通过链接注册后即可绑定，之后不能自行更改。' },
];

it.each(REPLACEMENTS)(
  '[AC-B1-15zgb#7][BR-INV-18] 只改一句文案 $key，成图随之明显变化',
  async ({ key, text }) => {
    await expectChanged([...background(BLUE), '--texts', textsFile({ [key]: text })]);
  },
  60_000,
);

it('[AC-B1-15zgb#8][BR-INV-18] 落地地址不变、只改邀请码，印出来的码随之变化', async () => {
  await expectChanged([...background(BLUE), '--code', 'R4T9WB', '--landing-url', DEFAULT_URL]);
}, 60_000);

it('[AC-B1-15zgb#9] 只换背景图，成图随之明显变化', async () => {
  await expectChanged(background(ORANGE));
}, 60_000);

function expectInside(qr: Report['qr']): void {
  for (const value of [qr.x, qr.y, qr.size]) expect(Number.isInteger(value)).toBe(true);
  expect(qr.x).toBeGreaterThanOrEqual(0);
  expect(qr.y).toBeGreaterThanOrEqual(0);
  expect(qr.size).toBeGreaterThan(0);
  expect(qr.x + qr.size).toBeLessThanOrEqual(WIDTH);
  expect(qr.y + qr.size).toBeLessThanOrEqual(HEIGHT);
}

async function reference(url: string, size: number): Promise<Raster> {
  return readPng(await renderQrCodePng(url, { errorCorrection: 'M', size, margin: 4 }));
}

it('[AC-B1-15zgb#10][BR-INV-18] 二维码区域完整在图内，内容是原样的落地地址；换地址后跟着换，与旧地址的码对不上', async () => {
  const first = render([]);
  expectInside(first.report.qr);
  const firstPicture = await decode(first.jpeg);
  const firstCode = await reference(DEFAULT_URL, first.report.qr.size);
  expect(qrMatch(firstPicture, first.report.qr, firstCode)).toBeGreaterThanOrEqual(0.99);

  // A query of its own: an added channel code or a normalised address would change the symbol.
  const url = 'https://go.example.test/i/R4T9WB?k=1';
  const second = render(['--landing-url', url]);
  const { qr } = second.report;
  expectInside(qr);
  const secondPicture = await decode(second.jpeg);
  expect(qrMatch(secondPicture, qr, await reference(url, qr.size))).toBeGreaterThanOrEqual(0.99);
  const stale = await reference(DEFAULT_URL, qr.size);
  expect(qrMatch(secondPicture, qr, stale)).toBeLessThan(0.99);
}, 60_000);

it('[AC-B1-15zgb#11][BR-TEXT-17] 「推广」角标在右上角，同样大小的左上角仍全是背景色', async () => {
  const picture = await decode(render(background(BLUE)).jpeg);
  expect([picture.width, picture.height]).toEqual([WIDTH, HEIGHT]);
  // Both limits are inclusive in the specification for y: rows 0 to 160.
  const right = countOffColor(picture, BLUE, { x0: 720, x1: WIDTH, y0: 0, y1: 161 });
  expect(right).toBeGreaterThanOrEqual(ENOUGH_PIXELS);
  const left = countOffColor(picture, BLUE, { x0: 0, x1: 360, y0: 0, y1: 161 });
  expect(left).toBe(0);
}, 60_000);

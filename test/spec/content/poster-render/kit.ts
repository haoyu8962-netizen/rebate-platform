// B1-15zgb §9A / BR-INV-18, BR-TEXT-17: helpers of the invite poster rule tests. The only surface
// under test is the sample command: every test runs it as a child process and imports none of its
// sources. The exit code is asserted before standard output is parsed or a file is read, and
// CanvasKit is loaded only when a finished picture has to be decoded.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

export const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SCRIPT = 'apps/api/scripts/render-invite-poster-sample.ts';
const RUN_TIMEOUT_MS = 50_000;

export const WIDTH = 1080;
export const HEIGHT = 1920;
export const POSTER = 'invite-poster.jpg';
export const DEFAULT_CODE = 'K7M2QX';
export const DEFAULT_URL = `https://share.example.test/i/${DEFAULT_CODE}`;

/** Channel difference still counted as the same colour (JPEG error). */
export const JPEG_TOLERANCE = 12;

export type Rgb = readonly [number, number, number];
export const BLUE: Rgb = [40, 120, 200];
export const ORANGE: Rgb = [220, 120, 40];

export type TextKey = 'headline' | 'slogan' | 'code_label' | 'scan_hint' | 'bind_note';

export interface Report {
  ok: boolean;
  file: string;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
  template_version: number;
  qr: { x: number; y: number; size: number };
  render_ms: number[];
  rss_bytes: number;
  identical: boolean;
}

export interface Raster {
  width: number;
  height: number;
  /** RGBA, four bytes per pixel. */
  data: Uint8Array;
}

// ---- directories and input files ---------------------------------------------------------------

const dirs: string[] = [];

/** A fresh directory under <repo>/.tmp (git-ignored); cleanUp removes it. */
export function makeDir(): string {
  const base = join(REPO_ROOT, '.tmp');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, 'spec-b1-15zgb-'));
  dirs.push(dir);
  return dir;
}

export function cleanUp(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/** Writes an input file into its own directory, never into the output directory. */
export function inputFile(name: string, content: string | Uint8Array): string {
  const file = join(makeDir(), name);
  writeFileSync(file, content);
  return file;
}

export function textsFile(texts: Readonly<Record<string, unknown>>): string {
  return inputFile('texts.json', JSON.stringify(texts));
}

// ---- running the command -----------------------------------------------------------------------

/** Runs the command from the repository root, with no configuration in its environment. */
export function run(args: readonly string[], timeout = RUN_TIMEOUT_MS) {
  const child = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: REPO_ROOT,
    env: { NODE_NO_WARNINGS: '1' },
    encoding: 'utf8',
    timeout,
    maxBuffer: 1024 * 1024,
  });
  expect(child.error === undefined, 'the command must start and finish in time').toBe(true);
  expect(child.signal, 'the command must not be killed').toBeNull();
  return { status: child.status, stdout: child.stdout };
}

function onlyJsonLine(stdout: string): unknown {
  expect(stdout.trim(), 'standard output must not be empty').not.toBe('');
  expect(stdout.trimEnd().split('\n'), 'standard output must be one line').toHaveLength(1);
  return JSON.parse(stdout);
}

/** A run that must succeed: exit code 0, one JSON line, and the picture in the output directory. */
export function render(args: readonly string[], out = makeDir(), timeout = RUN_TIMEOUT_MS) {
  const result = run(['--out', out, ...args], timeout);
  expect(result.status, `exit code of a valid run; stdout: ${result.stdout}`).toBe(0);
  const report = onlyJsonLine(result.stdout) as Report;
  expect(report.ok).toBe(true);
  expect(existsSync(join(out, POSTER)), 'a successful run must write the picture').toBe(true);
  return { report, jpeg: readFileSync(join(out, POSTER)), out };
}

/** A run that must fail deterministically: exit code 2, one JSON line, and no picture left. */
export function refuse(args: readonly string[], out: string): Record<string, unknown> {
  const result = run(['--out', out, ...args]);
  expect(result.status, `exit code of a refused input; stdout: ${result.stdout}`).toBe(2);
  const report = onlyJsonLine(result.stdout) as Record<string, unknown>;
  expect(report['ok']).toBe(false);
  expect(existsSync(join(out, POSTER)), 'a refused input must leave no picture').toBe(false);
  return report;
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

// ---- pixels ------------------------------------------------------------------------------------

// Resolve the API's own pinned dependencies; the spec package needs no new one.
const requireApi = createRequire(new URL('../../../../apps/api/package.json', import.meta.url));

interface PngLibrary {
  PNG: {
    sync: {
      write(
        image: { width: number; height: number; data: Buffer },
        options: { colorType: number; inputColorType: number },
      ): Buffer;
      read(png: Buffer): { width: number; height: number; data: Buffer };
    };
  };
}
const { PNG } = requireApi('pngjs') as PngLibrary;

/** An opaque single-colour RGB PNG. */
export function solidPng(color: Rgb, width = WIDTH, height = HEIGHT): Buffer {
  const data = Buffer.alloc(width * height * 4, Buffer.from([...color, 255]));
  return PNG.sync.write({ width, height, data }, { colorType: 2, inputColorType: 6 });
}

export function readPng(png: Buffer): Raster {
  return PNG.sync.read(png);
}

interface CanvasKitImage {
  width(): number;
  height(): number;
  readPixels(x: number, y: number, info: object): Uint8Array | null;
  delete(): void;
}
interface CanvasKit {
  MakeImageFromEncoded(bytes: Uint8Array): CanvasKitImage | null;
  ColorType: { RGBA_8888: unknown };
  AlphaType: { Unpremul: unknown };
  ColorSpace: { SRGB: unknown };
}
interface CanvasKitModule {
  default(): Promise<CanvasKit>;
}
let canvasKit: Promise<CanvasKit> | undefined;

/** One initialisation per test file. */
function loadCanvasKit(): Promise<CanvasKit> {
  if (canvasKit === undefined) {
    const library = requireApi('canvaskit-wasm/full') as CanvasKitModule;
    canvasKit = library.default();
  }
  return canvasKit;
}

/** Decodes a finished picture; call it only after the exit code has been asserted. */
export async function decode(bytes: Uint8Array): Promise<Raster> {
  const CK = await loadCanvasKit();
  const image = CK.MakeImageFromEncoded(bytes);
  expect(image === null, 'the picture must decode').toBe(false);
  if (image === null) throw new Error('unreachable: asserted above');
  try {
    const width = image.width();
    const height = image.height();
    const data = image.readPixels(0, 0, {
      width,
      height,
      colorType: CK.ColorType.RGBA_8888,
      alphaType: CK.AlphaType.Unpremul,
      colorSpace: CK.ColorSpace.SRGB,
    });
    expect(data === null, 'the decoded pixels must be readable').toBe(false);
    if (data === null) throw new Error('unreachable: asserted above');
    expect(data.length).toBe(width * height * 4);
    return { width, height, data };
  } finally {
    image.delete();
  }
}

function channel(raster: Raster, x: number, y: number, offset: number): number {
  return raster.data[(y * raster.width + x) * 4 + offset] ?? 0;
}

/** Pixels of two equally large pictures that differ by more than `tolerance` in some channel. */
export function countDifferent(a: Raster, b: Raster, tolerance: number): number {
  expect([b.width, b.height]).toEqual([a.width, a.height]);
  let count = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    for (let c = 0; c < 3; c += 1) {
      if (Math.abs((a.data[i + c] ?? 0) - (b.data[i + c] ?? 0)) > tolerance) {
        count += 1;
        break;
      }
    }
  }
  return count;
}

function isOffColor(raster: Raster, x: number, y: number, color: Rgb): boolean {
  return color.some((value, c) => Math.abs(channel(raster, x, y, c) - value) > JPEG_TOLERANCE);
}

/** Pixels in [x0, x1) × [y0, y1) that are not `color`, JPEG error allowed. */
export function countOffColor(
  raster: Raster,
  color: Rgb,
  area: { x0: number; x1: number; y0: number; y1: number },
): number {
  let count = 0;
  for (let y = area.y0; y < area.y1; y += 1) {
    for (let x = area.x0; x < area.x1; x += 1) {
      if (isOffColor(raster, x, y, color)) count += 1;
    }
  }
  return count;
}

function isDark(raster: Raster, x: number, y: number): boolean {
  const sum = channel(raster, x, y, 0) + channel(raster, x, y, 1) + channel(raster, x, y, 2);
  return sum < 3 * 128;
}

/** Share of equal pixels, both sides in black and white, between a square of the poster and a QR. */
export function qrMatch(poster: Raster, at: Report['qr'], reference: Raster): number {
  expect([reference.width, reference.height]).toEqual([at.size, at.size]);
  let equal = 0;
  for (let y = 0; y < at.size; y += 1) {
    for (let x = 0; x < at.size; x += 1) {
      if (isDark(poster, at.x + x, at.y + y) === isDark(reference, x, y)) equal += 1;
    }
  }
  return equal / (at.size * at.size);
}

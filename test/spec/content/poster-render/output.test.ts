// B1-15zgb §9A / BR-INV-18: what a successful run writes and reports, the same bytes for the same
// input, and no memory growth over many pictures. No digest, duration or absolute memory value is
// written down here: only relations inside one environment are asserted.
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  DEFAULT_CODE,
  DEFAULT_URL,
  HEIGHT,
  REPO_ROOT,
  WIDTH,
  cleanUp,
  decode,
  render,
  sha256,
  textsFile,
  type TextKey,
} from './kit.ts';

const MIB = 1024 * 1024;

afterEach(cleanUp);

function expectDurations(values: unknown, count: number): void {
  expect(Array.isArray(values)).toBe(true);
  expect(values).toHaveLength(count);
  for (const value of values as unknown[]) {
    expect(Number.isFinite(value), 'every duration must be a number').toBe(true);
    expect(value as number).toBeGreaterThanOrEqual(0);
  }
}

it('[AC-B1-15zgb#1][BR-INV-18] 默认参数出一张 1080×1920、小于 8 MiB 的 JPEG，报告的摘要、字节数、宽高与文件一致', async () => {
  const { report, jpeg } = render([]);
  expect(jpeg.subarray(0, 3).toString('hex')).toBe('ffd8ff');
  expect(jpeg.length).toBeLessThan(8 * MIB);
  const picture = await decode(jpeg);
  expect([picture.width, picture.height]).toEqual([WIDTH, HEIGHT]);
  expect([report.width, report.height]).toEqual([WIDTH, HEIGHT]);
  expect(report.bytes).toBe(jpeg.length);
  expect(report.sha256).toBe(sha256(jpeg));
  expect(basename(report.file)).toBe('invite-poster.jpg');
  expect(Number.isInteger(report.template_version)).toBe(true);
  expect(report.template_version).toBeGreaterThan(0);
  expectDurations(report.render_ms, 1);
  expect(Number.isFinite(report.rss_bytes)).toBe(true);
  expect(report.rss_bytes).toBeGreaterThan(0);
  expect(typeof report.identical).toBe('boolean');
}, 60_000);

it('[AC-B1-15zgb#2] 不给背景图时，输出目录另存 1080×1920 的 PNG 底图 background.png', async () => {
  const { out } = render([]);
  const file = join(out, 'background.png');
  expect(existsSync(file), 'the plain background must be saved').toBe(true);
  const png = readFileSync(file);
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  const background = await decode(png);
  expect([background.width, background.height]).toEqual([WIDTH, HEIGHT]);
}, 60_000);

it('[AC-B1-15zgb#3] 重复 3 次时耗时有 3 个非负数，三次成图字节一致', () => {
  const { report, jpeg } = render(['--repeat', '3']);
  expectDurations(report.render_ms, 3);
  expect(report.identical).toBe(true);
  expect(report.sha256).toBe(sha256(jpeg));
}, 60_000);

it('[AC-B1-15zgb#4] 同样参数用两个进程各跑一次摘要相同，只改邀请码摘要就不同', () => {
  const args = ['--code', 'R4T9WB'];
  const first = render(args);
  const second = render(args);
  expect(second.report.sha256).toBe(first.report.sha256);
  expect(second.jpeg.equals(first.jpeg)).toBe(true);
  const other = render(['--code', 'R4T9WC']);
  expect(other.report.sha256).not.toBe(first.report.sha256);
}, 60_000);

it('[AC-B1-15zgb#5][BR-INV-18] 不带参数等于写明默认邀请码、默认地址与包内默认的五句文案', () => {
  const implicit = render([]);
  const source = readFileSync(join(REPO_ROOT, 'contracts/texts.default.json'), 'utf8');
  const dictionary = JSON.parse(source) as { texts: Record<string, string> };
  const keys: TextKey[] = ['headline', 'slogan', 'code_label', 'scan_hint', 'bind_note'];
  const texts: Record<string, unknown> = {};
  for (const key of keys) {
    texts[key] = dictionary.texts[`invite.poster.${key}`];
    expect(typeof texts[key], `the package default of ${key} must exist`).toBe('string');
  }
  const explicit = render([
    '--code',
    DEFAULT_CODE,
    '--landing-url',
    DEFAULT_URL,
    '--texts',
    textsFile(texts),
  ]);
  expect(explicit.report.sha256).toBe(implicit.report.sha256);
}, 60_000);

it('[AC-B1-15zgb#6] 连续出 60 张不泄漏：成图可解码、逐张一致，内存比连续 10 张多出不到 150 MiB', async () => {
  const few = render(['--repeat', '10']);
  const many = render(['--repeat', '60'], undefined, 120_000);
  expectDurations(many.report.render_ms, 60);
  expect(many.report.identical).toBe(true);
  const picture = await decode(many.jpeg);
  expect([picture.width, picture.height]).toEqual([WIDTH, HEIGHT]);
  expect(Number.isFinite(few.report.rss_bytes)).toBe(true);
  expect(Number.isFinite(many.report.rss_bytes)).toBe(true);
  expect(many.report.rss_bytes - few.report.rss_bytes).toBeLessThan(150 * MIB);
}, 180_000);

// B1-15zgb §9A: deterministic failures (exit code 2) and usage errors (exit code 1). Every refused
// input stands next to a valid neighbour in the same test, which runs first: a command that always
// fails, or does not exist, cannot pass.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  BLUE,
  DEFAULT_CODE,
  DEFAULT_URL,
  HEIGHT,
  POSTER,
  WIDTH,
  cleanUp,
  inputFile,
  makeDir,
  refuse,
  render,
  run,
  solidPng,
  textsFile,
  type TextKey,
} from './kit.ts';

afterEach(cleanUp);

const EMOJI = '\u{1F600}';
const THAI = '\u{0E01}';
const EXTENSION_B = '\u{20BB7}';

/**
 * The valid neighbour succeeds; the refused input then leaves no picture, neither in the directory
 * that already holds the neighbour's picture nor in an empty one.
 */
function expectRefused(
  good: readonly string[],
  bad: readonly string[],
  expected: { reason: string; element?: string },
): void {
  const { out } = render(good);
  expect(refuse(bad, out)).toMatchObject(expected);
  expect(refuse(bad, makeDir())).toMatchObject(expected);
}

function backgroundArgs(content: string | Uint8Array): string[] {
  return ['--background', inputFile('background.png', content)];
}

it.each([
  { width: WIDTH, height: HEIGHT - 1 },
  { width: WIDTH - 1, height: HEIGHT },
])(
  '[AC-B1-15zgb#12] 背景图 $width×$height 差一个像素即拒绝，1080×1920 可用',
  ({ width, height }) => {
    const good = backgroundArgs(solidPng(BLUE));
    const bad = backgroundArgs(solidPng(BLUE, width, height));
    expectRefused(good, bad, { reason: 'background_invalid' });
  },
  60_000,
);

it('[AC-B1-15zgb#13] 背景文件是普通文本时拒绝', () => {
  const expected = { reason: 'background_invalid' };
  expectRefused(backgroundArgs(solidPng(BLUE)), backgroundArgs('这不是图片\n'), expected);
}, 60_000);

it('[AC-B1-15zgb#14] 尺寸正确但只剩前一半字节的 PNG 背景拒绝，不能拿残缺的图出海报', () => {
  const whole = solidPng(BLUE);
  const half = whole.subarray(0, Math.floor(whole.length / 2));
  const expected = { reason: 'background_invalid' };
  expectRefused(backgroundArgs(whole), backgroundArgs(half), expected);
}, 60_000);

interface TextCase {
  title: string;
  element: TextKey;
  reason: string;
  good: string;
  bad: string;
}

const TEXT_CASES: TextCase[] = [
  {
    title: '宣传句含表情符号',
    element: 'slogan',
    reason: 'missing_glyph',
    good: '购物前查一查',
    bad: `购物前查一查${EMOJI}`,
  },
  {
    title: '绑定说明含泰文字符',
    element: 'bind_note',
    reason: 'missing_glyph',
    good: '绑定后不能自行更改',
    bad: `绑定后不能自行更改${THAI}`,
  },
  {
    title: '标题正常文字中间夹一个扩展 B 区汉字',
    element: 'headline',
    reason: 'missing_glyph',
    good: '好友吉邀请你',
    bad: `好友${EXTENSION_B}邀请你`,
  },
  {
    title: '标题过长',
    element: 'headline',
    reason: 'text_overflow',
    good: '好'.repeat(6),
    bad: '好'.repeat(200),
  },
  {
    title: '绑定说明过长',
    element: 'bind_note',
    reason: 'text_overflow',
    good: '好'.repeat(20),
    bad: '好'.repeat(400),
  },
  {
    title: '扫码提示是空串',
    element: 'scan_hint',
    reason: 'text_empty',
    good: '扫码注册',
    bad: '',
  },
  {
    title: '扫码提示只有空格',
    element: 'scan_hint',
    reason: 'text_empty',
    good: '扫码注册',
    bad: '   ',
  },
];

it.each(TEXT_CASES)(
  '[AC-B1-15zgb#15][BR-INV-18] $title：报 $reason 并指明 $element，不出图',
  ({ element, reason, good, bad }) => {
    const goodArgs = ['--texts', textsFile({ [element]: good })];
    const badArgs = ['--texts', textsFile({ [element]: bad })];
    expectRefused(goodArgs, badArgs, { reason, element });
  },
  60_000,
);

it('[AC-B1-15zgb#16] 邀请码含字体没有的字符时报 missing_glyph 并指明 invite_code，不出画着方块的图', () => {
  const fixedUrl = ['--landing-url', DEFAULT_URL];
  const good = ['--code', DEFAULT_CODE, ...fixedUrl];
  const bad = ['--code', `${DEFAULT_CODE.slice(0, 5)}${THAI}`, ...fixedUrl];
  expectRefused(good, bad, { reason: 'missing_glyph', element: 'invite_code' });
}, 60_000);

it('[AC-B1-15zgb#17] 落地地址超过 1024 字节时报 qr_failed，不出没有二维码的图', () => {
  const tooLong = DEFAULT_URL.padEnd(1025, 'a');
  expect(Buffer.byteLength(tooLong)).toBe(1025);
  const good = ['--landing-url', DEFAULT_URL.padEnd(100, 'a')];
  expectRefused(good, ['--landing-url', tooLong], { reason: 'qr_failed' });
}, 60_000);

// ---- usage errors ------------------------------------------------------------------------------

/** Exit code 1, nothing on standard output, no picture. */
function expectUsageError(args: readonly string[]): void {
  const out = makeDir();
  const result = run(['--out', out, ...args]);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  expect(existsSync(join(out, POSTER))).toBe(false);
}

it('[AC-B1-15zgb#18] 缺 --out 是用法错误：退出码 1，标准输出为空', () => {
  render(['--repeat', '1']);
  const result = run(['--repeat', '1']);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
}, 60_000);

it('[AC-B1-15zgb#19][BR-INV-18] 文案文件只认五个键：昵称 nickname 传不进海报', () => {
  const headline = '朋友喊你加入凑狸';
  render(['--texts', textsFile({ headline })]);
  expectUsageError(['--texts', textsFile({ headline, nickname: '小明' })]);
  expectUsageError(['--texts', textsFile({ nickname: '小明' })]);
}, 60_000);

it('[AC-B1-15zgb#20] 文案的值不是字符串是用法错误', () => {
  render(['--texts', textsFile({ code_label: '123' })]);
  for (const value of [123, null, ['123']]) {
    expectUsageError(['--texts', textsFile({ code_label: value })]);
  }
}, 60_000);

it('[AC-B1-15zgb#21] 重复次数只接受 1 到 300：1 可用，0 与 301 是用法错误', () => {
  const { report } = render(['--repeat', '1']);
  expect(report.render_ms).toHaveLength(1);
  expectUsageError(['--repeat', '0']);
  expectUsageError(['--repeat', '301']);
}, 60_000);

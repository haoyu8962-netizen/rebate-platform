// B1-15zgb §15 / BR-INV-18, BR-INV-20, BR-TEXT-14 table C, BR-TEXT-17: the list of texts the command
// reports as drawn. It replaces the "not covered" notes of layout.test.ts and strokes.test.ts: no
// additional fixed text, and a badge that reads 「推广」. The list is the command's own statement;
// that the characters really are in the picture is what the pixel tests (#7, #26 to #31) check.
// Where the lines break is specified for the headline only, so no other break is asserted.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  DEFAULT_CODE,
  REPO_ROOT,
  cleanUp,
  render,
  textsFile,
  type Report,
  type TextKey,
} from './kit.ts';

interface DrawnText {
  element: string;
  lines: string[];
}

const ELEMENTS = [
  'ad_label',
  'headline',
  'slogan',
  'code_label',
  'invite_code',
  'scan_hint',
  'bind_note',
];

afterEach(cleanUp);

/** The reported list of a successful run, its shape checked. */
function drawnTexts(args: readonly string[]): DrawnText[] {
  const report = render(args).report as Report & { drawn_texts?: unknown };
  const list = report.drawn_texts;
  expect(Array.isArray(list), 'drawn_texts must be an array').toBe(true);
  const drawn = list as DrawnText[];
  for (const item of drawn) {
    expect(typeof item.element).toBe('string');
    expect(Array.isArray(item.lines), `lines of ${item.element} must be an array`).toBe(true);
    for (const line of item.lines) expect(typeof line).toBe('string');
  }
  return drawn;
}

/** Exactly the seven elements, each once; their order is not checked. */
function expectSevenElements(drawn: readonly DrawnText[]): void {
  expect(drawn.map(({ element }) => element).sort()).toEqual([...ELEMENTS].sort());
}

function linesOf(drawn: readonly DrawnText[], element: string): string[] {
  const found = drawn.filter((item) => item.element === element);
  expect(found, `${element} must be drawn exactly once`).toHaveLength(1);
  return found.flatMap(({ lines }) => lines);
}

function withoutSpaces(text: string): string {
  return text.replace(/\s+/gu, '');
}

function packageDefault(key: TextKey): string {
  const source = readFileSync(join(REPO_ROOT, 'contracts/texts.default.json'), 'utf8');
  const dictionary = JSON.parse(source) as { texts: Record<string, string> };
  const text = dictionary.texts[`invite.poster.${key}`] ?? '';
  expect(text, `the package default of ${key} must exist`).not.toBe('');
  return text;
}

it('[AC-B1-15zgb#32][BR-INV-18] 默认参数画出的文字恰好七项，没有多出来的固定文字，也没有重复', () => {
  expectSevenElements(drawnTexts([]));
}, 60_000);

it('[AC-B1-15zgb#33][BR-TEXT-17] 角标的字恰好是「推广」', () => {
  expect(linesOf(drawnTexts([]), 'ad_label')).toEqual(['推广']);
}, 60_000);

it('[AC-B1-15zgb#34][BR-TEXT-14] 标题恰好排成「好友邀请你」「注册凑狸」两行', () => {
  expect(linesOf(drawnTexts([]), 'headline')).toEqual(['好友邀请你', '注册凑狸']);
}, 60_000);

it('[AC-B1-15zgb#35][BR-INV-18] 邀请码一行原样画出，换码后跟着换', () => {
  expect(linesOf(drawnTexts([]), 'invite_code')).toEqual([DEFAULT_CODE]);
  expect(linesOf(drawnTexts(['--code', 'R4T9WB']), 'invite_code')).toEqual(['R4T9WB']);
}, 60_000);

const OTHER_SENTENCES: TextKey[] = ['slogan', 'code_label', 'scan_hint', 'bind_note'];

it.each(OTHER_SENTENCES)(
  '[AC-B1-15zgb#36][BR-INV-18] %s 各行连起来就是包内默认文案，不多字也不少字',
  (key) => {
    const lines = linesOf(drawnTexts([]), key);
    expect(withoutSpaces(lines.join(''))).toBe(withoutSpaces(packageDefault(key)));
  },
  60_000,
);

it('[AC-B1-15zgb#37][BR-INV-18] 五句文案全部换掉后仍恰好七项：五句都是新句子，角标与邀请码不变', () => {
  // The same sentences as in #7.
  const texts: Record<TextKey, string> = {
    headline: '朋友喊你加入凑狸',
    slogan: '下单前看一看有没有券',
    code_label: '专属码',
    scan_hint: '扫码加入，或在应用里填写',
    bind_note: '通过链接注册后即可绑定，之后不能自行更改。',
  };
  const drawn = drawnTexts(['--texts', textsFile(texts)]);
  expectSevenElements(drawn);
  for (const [key, text] of Object.entries(texts)) {
    expect(withoutSpaces(linesOf(drawn, key).join('')), `text of ${key}`).toBe(text);
  }
  expect(linesOf(drawn, 'ad_label')).toEqual(['推广']);
  expect(linesOf(drawn, 'invite_code')).toEqual([DEFAULT_CODE]);
}, 60_000);

it('[AC-B1-15zgb#38][BR-INV-18][BR-INV-20] 默认海报的全部文字不含金额、奖励与团队计酬字样', () => {
  const lines = drawnTexts([]).flatMap((item) => item.lines);
  const all = lines.join('');
  // The list must hold the poster's texts before the absence of a word means anything.
  expect(all).toContain('推广');
  for (const word of ['元', '奖', '团队', '分红', '下线']) {
    expect(all.includes(word), `the poster must not say ${word}`).toBe(false);
  }
}, 60_000);

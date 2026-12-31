// B1-15zgb §9A: the two font files shipped with the API, their licence and their recorded digests.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { REPO_ROOT, sha256 } from './kit.ts';

const DIR = join(REPO_ROOT, 'apps/api/assets/fonts');
const FONTS = ['NotoSansSC-Bold.otf', 'NotoSansSC-Regular.otf'] as const;

/** Asserts the exact file list first, so a missing file is an assertion, not a read error. */
function expectFiles(): void {
  expect(existsSync(DIR), 'the font directory must exist').toBe(true);
  expect(readdirSync(DIR).sort()).toEqual([...FONTS, 'OFL.txt', 'README.md']);
}

it('[AC-B1-15zgb#22] 字体目录恰好四个文件，常规与粗体都是 OTF 且内容不同', () => {
  expectFiles();
  const [bold, regular] = FONTS.map((name) => readFileSync(join(DIR, name)));
  expect(bold?.toString('latin1', 0, 4)).toBe('OTTO');
  expect(regular?.toString('latin1', 0, 4)).toBe('OTTO');
  expect(sha256(bold ?? Buffer.alloc(0))).not.toBe(sha256(regular ?? Buffer.alloc(0)));
});

it('[AC-B1-15zgb#23] 说明文件记着两个字体文件各自实际的 SHA-256', () => {
  expectFiles();
  const readme = readFileSync(join(DIR, 'README.md'), 'utf8').toLowerCase();
  for (const name of FONTS) {
    const recorded = readme.includes(sha256(readFileSync(join(DIR, name))));
    expect(recorded, `README.md must record the digest of ${name}`).toBe(true);
  }
});

it('[AC-B1-15zgb#24] 随包附 SIL OFL 1.1 许可证全文文件', () => {
  expectFiles();
  const licence = readFileSync(join(DIR, 'OFL.txt'), 'utf8').toLowerCase();
  expect(licence.replace(/\s+/g, ' ')).toContain('sil open font license version 1.1');
});

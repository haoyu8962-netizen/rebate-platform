// B1-15zgb §16 / BR-INV-18, BR-TEXT-17: the default poster against the approved sample picture. The
// drawn_texts list (#32 to #38) is the command's own statement; this comparison does not rely on it.
// An additional line of text or other characters in the badge make the picture leave the baseline.
// When the layout changes on purpose, the baseline is replaced together with the template.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { HEIGHT, REPO_ROOT, WIDTH, cleanUp, countDifferent, decode, render } from './kit.ts';

const BASELINE = join(
  REPO_ROOT,
  'test/spec/content/poster-render/baseline/invite-poster-default.jpg',
);

// The same limits as in layout.test.ts. #26 demands that replacing one character changes at least
// this many clearly different pixels, so the distance to the baseline must stay below what a single
// other character would cause.
const CLEARLY_DIFFERENT = 40;
const ONE_CHARACTER_PIXELS = 30;

afterEach(cleanUp);

// Pixels with a tolerance, not bytes: equal bytes across platforms have not been verified.
it('[AC-B1-15zgb#39][BR-INV-18][BR-TEXT-17] 默认参数的成图与看过的基准图相同：差别小于改一个字', async () => {
  expect(existsSync(BASELINE), 'the baseline picture must exist').toBe(true);
  const approved = readFileSync(BASELINE);
  expect(approved.subarray(0, 3).toString('hex')).toBe('ffd8ff');
  const expected = await decode(approved);
  expect([expected.width, expected.height]).toEqual([WIDTH, HEIGHT]);

  const picture = await decode(render([]).jpeg);
  const difference = countDifferent(expected, picture, CLEARLY_DIFFERENT);
  expect(difference, 'pixels unlike the baseline').toBeLessThan(ONE_CHARACTER_PIXELS);
}, 60_000);

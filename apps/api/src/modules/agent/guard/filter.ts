// BR-AI-06 细则「过滤正则」: outbound text filter. Written from 08 independently of
// packages/evals; the detection surface also covers the grader's stricter forms (塊 圓 圆,
// traditional and financial numerals, every currency symbol as a passcode wrapper, NFKC).
// 补条「禁用词」: a sentence of model text dropped for a BR-TEXT-13 word is recorded as
// banned_word; the filter itself never reports it (the guard judges words through its port).
type SpanKind = 'amount' | 'url' | 'tpwd';
export type FilterHit = SpanKind | 'banned_word';

export const AMOUNT_PLACEHOLDER = '见卡片';

interface Span {
  start: number;
  end: number;
  kind: SpanKind;
  /** For 复制…打开X: where 打开X starts; a match that began in delivered text loses only that. */
  open?: number | undefined;
}

const CN = '零〇一二两兩三四五六七八九十百千万萬亿億壹贰貳叁叄參肆伍陆陸柒捌玖拾佰仟';
/** The Chinese numerals the amount patterns read (simplified, financial and traditional forms). */
export const CN_NUMERALS = CN;
// BR-AI-06 补条 (2026-11-12): white space inside an amount is exactly a space, a tab or an
// ideographic space (U+0020, U+0009, U+3000; no line break, \v, \f or other white space), so
// 很省⏎3件 is no hit. The set is read after NFKC folding: scan() also matches the folded form, so a
// compatibility space that folds to U+0020 (U+00A0 in 29\u00a0元) still joins an amount, as the
// grader's matchesAny does. Right after a number or a currency sign the gap is horizontal space,
// or horizontal space, one line break (\n, \r, \r\n) and horizontal space: the tail the sentence
// buffer keeps at a line end, where the space before the break (a Markdown hard break) is no
// content (只要29⏎块9, 只要29⏎⇥块9 and 只要29␠␠⏎块9 are one hit). After a decimal point space
// alone does not continue the number (29. 9元 stays two numbers); space around one line break
// does (29.␠⏎9元). Amount trigger and price words never reach across a line break. Each
// quantifier is unambiguous, so no pattern backtracks more than once over a run of spaces.
const SP = String.raw`[ \t\u3000]`;
const H = `${SP}*`;
const LB = String.raw`(?:\r\n|\r|\n)`;
const GAP = `${H}(?:${LB}${H})?`;
const NUM = String.raw`\d+(?:\.(?:${H}${LB}${H})?\d+)?`;
// The pieces the amount patterns are built from; the amount alphabet (isAmountAlphabet) is derived
// from the same constants, so a new unit or trigger word changes both at once.
const CURRENCY = '¥￥';
const UNITS: readonly string[] = ['元', '块', '塊', '圓', '圆', '毛', '角', '折', '%', '％'];
const CN_UNITS: readonly string[] = ['元', '块', '塊', '圓', '圆'];
const TRIGGERS: readonly string[] = ['立减', '到手', '返', '省', '减', '券'];
const FULL = '满';
const OFF = '减';
// B3-06h (D10-3983 ①): the number of 满…减 may hold thousands commas (a half-width comma with
// exactly three digits after it), so 满1,000减100, 满 1,000 减 100 and 满1,000减免运费 are one hit
// from 满 to 减, as the other amount patterns already read 1,000 (extendAmount). 满1,00减 and
// 满1,0000减 are not (the comma is no thousands comma); each repetition starts at its comma, so
// the pattern never backtracks over a digit run.
const THOUSANDS = String.raw`(?:,\d{3}(?!\d))*`;
const AMOUNT_PATTERNS: readonly RegExp[] = [
  new RegExp(`[${CURRENCY}]${GAP}${NUM}`, 'gu'),
  new RegExp(`(?<!\\d)${NUM}${GAP}(?:${UNITS.join('|')})`, 'gu'),
  new RegExp(`(?<![${CN}])[${CN}]+${H}(?:${CN_UNITS.join('|')})`, 'gu'),
  new RegExp(`(?:${TRIGGERS.join('|')})${H}${NUM}`, 'gu'),
  new RegExp(`${FULL}${H}\\d+${THOUSANDS}${GAP}${OFF}`, 'gu'),
];
// 补条「不带单位的价格」: the number right after a price word (across horizontal space and one
// colon) is an amount hit; only the number (group 1) is replaced, the word and colon stay.
const PRICE_NUMBER = new RegExp(
  `(?:券后|到手价|到手|原价|售价|现价|特价|价格|低至|仅需)${H}(?:[:：]${H})?(${NUM})`,
  'gu',
);
const AMOUNT_SPACE = /^[ \t\u3000]$/u;

/**
 * White space as the amount patterns read it: space, tab, ideographic space, or a character whose
 * NFKC form is one of them (U+00A0, U+2002: scan() also matches the folded text, where they are
 * spaces). Shared with the sentence buffer's line reading (readUnit).
 */
export function isAmountSpace(ch: string): boolean {
  return AMOUNT_SPACE.test(ch) || AMOUNT_SPACE.test(foldedChar(ch));
}

// URL characters: the full RFC 3986 ASCII set (unreserved, gen-delims, sub-delims and %), so a
// link is deleted whole (O-G3). Prose punctuation is told apart afterwards: only a trailing run
// of it (and an unbalanced closing bracket) is given back to the text.
const U = String.raw`[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]`;
const TLD = '(?:com|cn|net|top|cc|vip)';
const SCHEME = new RegExp(String.raw`(?<![A-Za-z0-9+.\-])[A-Za-z0-9+.\-]+:\/\/${U}*`, 'gu');
const WWW = new RegExp(String.raw`www\.${U}*`, 'giu');
// A bare domain: labels joined by single dots up to a listed suffix that no ASCII letter, digit
// or hyphen follows, with the path after it. As one pattern,
//   (?<!L)((?:L+\.)+TLD)(?![A-Za-z0-9\-])(?:[/?#:]U*)?   (L: a label character, flags giu),
// every label start of a run of dotted labels is tried and each try reads to the end of the run:
// quadratic on a long run with no suffix (好.-好.-…), which a whole sentence held up to the buffer
// limit can be (BR-AI-06 补条「缓冲上限」: linear). domainMatches gives the same matches in one pass
// over the runs.
const LABEL = String.raw`[\p{L}\p{N}\p{M}\-]`;
const HOST_RUN = new RegExp(String.raw`(?<!${LABEL})${LABEL}+(?:\.${LABEL}+)+`, 'giu');
const SUFFIX_AT = new RegExp(String.raw`${TLD}(?![A-Za-z0-9\-])`, 'iuy');
const PATH_AT = new RegExp(String.raw`[/?#:]${U}*`, 'iuy');

/**
 * The bare domains of `text`, in order: where each starts, where its host ends (the end of the
 * suffix) and where it ends (after the path). A match starts at the first label of a run at or
 * after the end of the match before it and takes the last suffix of the run after that label, as
 * the greedy pattern above does; a run gives one match at most (no suffix follows its last one).
 */
function domainMatches(text: string): { index: number; hostEnd: number; end: number }[] {
  const out: { index: number; hostEnd: number; end: number }[] = [];
  let from = 0;
  for (const run of text.matchAll(HOST_RUN)) {
    const labels = run[0];
    if (run.index + labels.length <= from) continue;
    let start = -1;
    let hostEnd = -1;
    let at = 0;
    for (;;) {
      const here = run.index + at;
      if (here >= from) {
        if (start < 0) {
          start = here;
        } else {
          SUFFIX_AT.lastIndex = here;
          const suffix = SUFFIX_AT.exec(text);
          if (suffix !== null) hostEnd = here + suffix[0].length;
        }
      }
      const dot = labels.indexOf('.', at);
      if (dot < 0) break;
      at = dot + 1;
    }
    if (hostEnd < 0) continue;
    PATH_AT.lastIndex = hostEnd;
    const path = PATH_AT.exec(text);
    const end = path === null ? hostEnd : hostEnd + path[0].length;
    out.push({ index: start, hostEnd, end });
    from = end;
  }
  return out;
}
const TRAILING_PUNCT = /[.,:;!?'*~]$/u;
const ASCII_HOST_CHAR = /[A-Za-z0-9.\-]/u;
const ASCII_ALNUM = /[A-Za-z0-9]/u;

const TPWD_PATTERNS: readonly RegExp[] = [
  /([\p{Sc}/])[A-Za-z0-9]{8,14}\1/gu,
  /[(（][A-Za-z0-9]{8,14}[)）]/gu,
];
const COPY_OPEN = /复制[\s\S]*?(打开(?:淘宝|京东|拼多多))/gu;
// 补条「跨句口令」: once 复制 or 口令 has appeared in the run, a bare run of 8–14 ASCII letters and
// digits holding both, with no letter or digit on either side, is a passcode. The lookaheads only
// scan the run they start (bounded by the negative lookahead), so the scan stays linear.
const CODE_MARK = /复制|口令/u;
const BARE_CODE =
  /(?<![A-Za-z0-9])(?=[A-Za-z0-9]*[A-Za-z])(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{8,14}(?![A-Za-z0-9])/gu;
const OPEN_APP = /打开(?:淘宝|京东|拼多多)/gu;
const HORIZONTAL_SPACE = /^[\t\p{Zs}]$/u;

interface Folded {
  readonly text: string;
  readonly from: readonly number[];
  readonly to: readonly number[];
}

const foldCache = new Map<string, string>();
// CJK prose punctuation stays as is, so a fullwidth comma or bracket never extends a link.
const KEEP_UNFOLDED: ReadonlySet<string> = new Set('，；！？（）');

/** One code point (or lone surrogate) as the folded scan reads it. */
function foldedChar(ch: string): string {
  let folded = foldCache.get(ch);
  if (folded === undefined) {
    folded = KEEP_UNFOLDED.has(ch) ? ch : ch.normalize('NFKC');
    if (foldCache.size < 4096) foldCache.set(ch, folded);
  }
  return folded;
}

/** Per code point NFKC with a map back to the original UTF-16 offsets; null when unchanged. */
function fold(text: string): Folded | null {
  if (text.normalize('NFKC') === text) return null;
  let out = '';
  const from: number[] = [];
  const to: number[] = [];
  let offset = 0;
  for (const ch of text) {
    const folded = foldedChar(ch);
    for (let i = 0; i < folded.length; i += 1) {
      from.push(offset);
      to.push(offset + ch.length);
    }
    out += folded;
    offset += ch.length;
  }
  return { text: out, from, to };
}

function trimEnd(text: string, start: number, end: number, min: number): number {
  let e = end;
  // Brackets of text[start, e), counted once at the first closing bracket met and kept up as e
  // moves back (an opening bracket is never given back): a long run of ) is read once, not once
  // per bracket (linear on a whole sentence held up to the buffer limit).
  let counts: Record<string, number> | null = null;
  for (;;) {
    if (e <= min) break;
    const ch = text.charAt(e - 1);
    if (TRAILING_PUNCT.test(ch)) {
      e -= 1;
      continue;
    }
    const open = ch === ')' ? '(' : ch === ']' ? '[' : '';
    if (open === '') break;
    if (counts === null) {
      counts = { '(': 0, ')': 0, '[': 0, ']': 0 };
      for (let i = start; i < e; i += 1) {
        const c = text.charAt(i);
        if (c === '(' || c === ')' || c === '[' || c === ']') counts[c] = (counts[c] ?? 0) + 1;
      }
    }
    if ((counts[open] ?? 0) >= (counts[ch] ?? 0)) break;
    counts[ch] = (counts[ch] ?? 0) - 1;
    e -= 1;
  }
  return Math.max(e, start + 1);
}

// O-G1: an amount hit covers the whole number next to it (digits, decimals, thousands commas,
// numerals and place-value words on both sides, as in 1万5千元). BR-AI-06「块 / 元」后角位从严
// (owner decision 2026-10-06): a hit ending in 块 or 元 also takes the one digit right after it
// (across horizontal space only), whatever follows that digit: one Chinese digit (补条: financial
// and traditional forms too), or exactly one Arabic digit (either width) that is not followed by a
// point and a digit. So 9块3件 loses the 3.
const CN_SET: ReadonlySet<string> = new Set(CN);
const PLACE_SET: ReadonlySet<string> = new Set('十百千万萬亿億拾佰仟');
const JIAO_UNIT: ReadonlySet<string> = new Set(CN_UNITS);
const JIAO_CN_DIGIT: ReadonlySet<string> = new Set(
  '〇零一二两兩三四五六七八九壹贰貳叁叄參肆伍陆陸柒捌玖',
);
const isDigit = (ch: string): boolean => ch >= '0' && ch <= '9';
const isNumeral = (ch: string): boolean => isDigit(ch) || CN_SET.has(ch);
const isAnyWidthDigit = (ch: string): boolean => isDigit(ch) || (ch >= '０' && ch <= '９');
/** A decimal point as the amount patterns read it raw; shared with the sentence buffer. */
export const isPoint = (ch: string): boolean => ch === '.' || ch === '．';
const DECIMAL_DIGIT = /^\p{Nd}$/u;

/**
 * `ch` (one code point) reads as ending in a digit, itself or by its NFKC form as the folded scan
 * reads it (２, ①, ¼): a point right after it may be a decimal point. Shared with the sentence buffer.
 */
export function endsInDigit(ch: string): boolean {
  if (DECIMAL_DIGIT.test(ch)) return true;
  const folded = foldedChar(ch);
  return folded !== '' && isDigit(folded.charAt(folded.length - 1));
}

/** End offset of the 角 digit after a 块 / 元 that ends at `i`, or `i` when there is none. */
function jiaoEnd(text: string, i: number): number {
  let k = i;
  while (k < text.length && HORIZONTAL_SPACE.test(text.charAt(k))) k += 1;
  const ch = text.charAt(k);
  if (JIAO_CN_DIGIT.has(ch)) return k + 1;
  if (!isAnyWidthDigit(ch)) return i;
  const next = text.charAt(k + 1);
  if (isAnyWidthDigit(next)) return i;
  if (isPoint(next) && isAnyWidthDigit(text.charAt(k + 2))) return i;
  return k + 1;
}

function threeDigitsAt(text: string, i: number): boolean {
  return (
    isDigit(text.charAt(i)) &&
    isDigit(text.charAt(i + 1)) &&
    isDigit(text.charAt(i + 2)) &&
    !isDigit(text.charAt(i + 3))
  );
}

/** Start of the number whose digit, numeral or decimal part begins at `from`. */
function numberStart(text: string, from: number): number {
  let s = from;
  for (;;) {
    const here = text.charAt(s);
    const before = text.charAt(s - 1);
    if (s === 0) break;
    if (CN_SET.has(here) && isNumeral(before)) s -= 1;
    else if (isDigit(here) && isDigit(before)) s -= 1;
    else if (isDigit(here) && PLACE_SET.has(before) && isNumeral(text.charAt(s - 2))) s -= 1;
    else if (isDigit(here) && before === '.' && isDigit(text.charAt(s - 2))) s -= 2;
    else if (before === ',' && isDigit(text.charAt(s - 2)) && threeDigitsAt(text, s)) s -= 2;
    else break;
  }
  return s;
}

/**
 * Start of the Arabic number (either width) that ends right before `end`, read as numberStart
 * reads it on the folded text: decimal points between digits and thousands commas (a comma with
 * exactly three digits after it) belong to the number, so 1,000 starts at its 1. `end` when no
 * digit ends there.
 */
export function arabicNumberStart(text: string, end: number): number {
  const digitAt = (i: number): boolean => {
    const folded = i >= 0 ? foldedChar(text.charAt(i)) : '';
    return folded.length === 1 && isDigit(folded);
  };
  if (!digitAt(end - 1)) return end;
  let s = end - 1;
  while (s > 0) {
    const before = foldedChar(text.charAt(s - 1));
    if (digitAt(s - 1)) s -= 1;
    else if (before === '.' && digitAt(s - 2)) s -= 2;
    else if (
      before === ',' &&
      digitAt(s - 2) &&
      digitAt(s) &&
      digitAt(s + 1) &&
      digitAt(s + 2) &&
      !digitAt(s + 3)
    ) {
      s -= 2;
    } else break;
  }
  return s;
}

// 补条「价格区间」: a number (Arabic of either width, by the NFKC pass, or Chinese numerals, financial
// and traditional forms included) and a connector right before an amount hit, with horizontal space
// on either side of the connector, join the hit (100-200元, 十到二十元, 壹佰-贰佰元, 十 - 二十元).
// Currency-first ranges (¥100-200) are left alone.
const RANGE_CONNECTOR: ReadonlySet<string> = new Set('-~～到至');

/** A range connector, by its own or its NFKC form (fullwidth －), as the folded scan reads it. */
export function isRangeConnector(ch: string): boolean {
  return RANGE_CONNECTOR.has(ch) || RANGE_CONNECTOR.has(foldedChar(ch));
}

// The amount alphabet: every character an amount hit can hold, from the constants the amount
// patterns, extendAmount and joinLines are built from — digits, Chinese numerals (financial and
// traditional forms), currency signs, decimal points, the thousands comma, the units, the range
// connectors, the trigger words of the amount patterns, horizontal space (the patterns' own and the
// HORIZONTAL_SPACE the 角 digit and the space before a hit are read across) and line breaks (a
// joined break block). Price words are not in it: they are never part of a hit.
const AMOUNT_ALPHABET: ReadonlySet<string> = new Set([
  ...'0123456789',
  ...CN,
  ...CURRENCY,
  '.',
  '．',
  ',',
  ...UNITS.join(''),
  ...RANGE_CONNECTOR,
  ...TRIGGERS.join(''),
  FULL,
  OFF,
  ' ',
  '\t',
  '　',
  '\n',
  '\r',
]);

function inAmountAlphabet(ch: string): boolean {
  return AMOUNT_ALPHABET.has(ch) || isLineTailChar(ch) || HORIZONTAL_SPACE.test(ch);
}

/**
 * Whether `ch` (one code point) can be part of an amount hit: it is in the amount alphabet, or its
 * NFKC form (as the folded scan reads it) holds a character that is (U+00A0, －, ２, ①, ¼). A hit is
 * a run of such characters, so the sentence buffer holds only the trailing run of them.
 */
export function isAmountAlphabet(ch: string): boolean {
  if (inAmountAlphabet(ch)) return true;
  for (const folded of foldedChar(ch)) if (inAmountAlphabet(folded)) return true;
  return false;
}

function rangeStart(text: string, from: number): number {
  let s = from;
  for (;;) {
    let k = s;
    while (k > 0 && isAmountSpace(text.charAt(k - 1))) k -= 1;
    if (k === 0 || !isRangeConnector(text.charAt(k - 1))) return s;
    k -= 1;
    while (k > 0 && isAmountSpace(text.charAt(k - 1))) k -= 1;
    if (k === 0 || !isNumeral(text.charAt(k - 1))) return s;
    s = numberStart(text, k - 1);
  }
}

function extendAmount(text: string, start: number, end: number): [number, number] {
  const s = rangeStart(text, numberStart(text, start));
  let e = end;
  for (;;) {
    const last = text.charAt(e - 1);
    const next = text.charAt(e);
    if (e >= text.length) break;
    if (isDigit(last) && (isDigit(next) || PLACE_SET.has(next))) e += 1;
    else if (CN_SET.has(last) && isNumeral(next)) e += 1;
    else if (isDigit(last) && next === '.' && isDigit(text.charAt(e + 1))) e += 2;
    else if (isDigit(last) && next === ',' && threeDigitsAt(text, e + 1)) e += 4;
    else if (JIAO_UNIT.has(last)) {
      e = jiaoEnd(text, e);
      break;
    } else break;
  }
  return [s, e];
}

type Add = (start: number, end: number, kind: SpanKind, open?: number) => void;

/** `codeFrom`: offset from which bare passcodes count (-1: none, no 复制 / 口令 seen yet). */
function scanForm(text: string, add: Add, codeFrom: number): void {
  for (const pattern of AMOUNT_PATTERNS) {
    for (const m of text.matchAll(pattern)) {
      const [s, e] = extendAmount(text, m.index, m.index + m[0].length);
      add(s, e, 'amount');
    }
  }
  for (const m of text.matchAll(PRICE_NUMBER)) {
    const end = m.index + m[0].length;
    const [s, e] = extendAmount(text, end - (m[1] ?? '').length, end);
    add(s, e, 'amount');
  }
  for (const m of text.matchAll(SCHEME)) {
    const min = text.indexOf('://', m.index) + 3;
    add(m.index, trimEnd(text, m.index, m.index + m[0].length, min), 'url');
  }
  for (const m of text.matchAll(WWW)) {
    add(m.index, trimEnd(text, m.index, m.index + m[0].length, m.index + 4), 'url');
  }
  for (const m of domainMatches(text)) {
    const host = text.slice(m.index, m.hostEnd);
    // Prefer the ASCII host before the suffix (好jd.com → jd.com) so CJK prose is kept.
    let k = host.length;
    while (k > 0 && ASCII_HOST_CHAR.test(host.charAt(k - 1))) k -= 1;
    const start = k > 0 && ASCII_ALNUM.test(host.charAt(k)) ? m.index + k : m.index;
    add(start, trimEnd(text, start, m.end, m.hostEnd), 'url');
  }
  for (const pattern of TPWD_PATTERNS) {
    for (const m of text.matchAll(pattern)) add(m.index, m.index + m[0].length, 'tpwd');
  }
  for (const m of text.matchAll(COPY_OPEN)) {
    const end = m.index + m[0].length;
    add(m.index, end, 'tpwd', end - (m[1] ?? '').length);
  }
  if (codeFrom >= 0) {
    for (const m of text.matchAll(BARE_CODE)) {
      if (m.index >= codeFrom) add(m.index, m.index + m[0].length, 'tpwd');
    }
  }
}

function codeFromOf(text: string, codeSeen: boolean): number {
  return codeSeen ? 0 : text.search(CODE_MARK);
}

// 补条「换行」(行末保留串并入下一行): a line whose end, before any horizontal space, is a number tail —
// an Arabic digit, a decimal point, a currency sign, a Chinese numeral, or a range connector right
// after a number, each by the code point itself or by the last character of its NFKC form (５, ½,
// ㊿, ㎡ and ⒈ end in a digit; … and ㏘ end in a point after no digit and are no tail) — is read for amounts as if its line break block were not there,
// so the amount is judged as in the same text without the break (只要叁⏎元, 只要29⏎.9元, 只要2⏎9.9元,
// 约100⏎-200元, 约100-⏎200元; 第三⏎元旦 too, as 第三元旦). A break block is one or more line breaks
// (\n, \r, \r\n) with any horizontal space between and around them (只要2⏎⏎9.9元, 只要2␠⏎␠␠9.9元):
// the whole block is read as absent (D10-3786 (a)). The tail is judged on the text read so far, so a
// number broken over several lines is one tail (只要2⏎9⏎.⏎9元, 约1⏎0⏎0⏎-⏎2⏎0⏎0⏎元). An amount hit of
// that reading that crosses a block takes the block with it; one that does not cross it is the hit
// the raw reading finds. Lines ending in anything else (很省⏎3件, 满⏎100减, 立减⏎2024款, 29块⏎9) are
// never joined. At such a break the sentence buffer holds its trailing amount-alphabet run, blocks
// included, for the next line (buffer.ts cutPoint).
// B3-06h (D10-3983 ②, D10-3996): a line whose reading ends in a digit and a thousands comma — a
// half-width comma (the comma itself is never read by its NFKC form) right after a code point
// that ends in an Arabic digit by its NFKC form (5, ５, ⑤, ㊿; no space or kept block between
// them) — is read the same way when the text right after its break block is, as the folded scan
// reads it code point by code point, exactly three digits and then no digit (or the text ends): 只要1,⏎299元 reads as
// 只要1,299元, 满1,⏎000减免运费 as 满1,000减免运费. A fullwidth ， is no thousands comma, and
// 1,⏎29元, 1,⏎2999元, 1,⏎二百元 are not joined. As for every joined block, only an amount hit
// that crosses the block takes it; when none does (共 3,⏎299 件) the raw reading stands. The
// break block is the same definition as above. endsInThousandsComma and thousandsGroup are the
// one judgement the sentence buffer reads too (buffer.ts defers at such a break until it knows).
const LINE_TAIL_CHAR = new RegExp(`^[\\p{Nd}.．\\p{Sc}${CN}]$`, 'u');
const LEFT_NUMERAL = new RegExp(`^[\\p{Nd}${CN}]$`, 'u');
const LINE_BREAK = /[\n\r]/u;

/** The last character of `ch` (one code point) as the folded scan reads it; '' when there is none. */
function foldedTail(ch: string): string {
  const folded = foldedChar(ch);
  return folded.charAt(folded.length - 1);
}

// The line reading goes by code point, the folded scan by the NFKC form, which may be several
// characters for one code point (½ is 1⁄2, ㊿ is 50, ⒈ is 1.). Every judgement of the reading
// therefore takes the last character of that form, as endsInDigit does (满㊿⏎000减, 满⑤,⏎000减,
// 满1,⏎⓪⓪⓪减 and 约⑤-⏎9元 are one amount to the grader, which folds first, and so to the filter).
function isLineTailChar(ch: string): boolean {
  if (LINE_TAIL_CHAR.test(ch)) return true;
  const folded = foldedChar(ch);
  const tail = folded.charAt(folded.length - 1);
  if (!LINE_TAIL_CHAR.test(tail)) return false;
  // A point that ends a form of several characters is a number tail only right after a digit (⒈):
  // … (...) and ㏘ (p.m.) end no number, as a lone `.` holds no line in the sentence buffer.
  return folded.length === 1 || !isPoint(tail) || isDigit(folded.charAt(folded.length - 2));
}

/** `ch` (one code point) reads as a digit or a Chinese numeral, itself or by the last character of
 * its NFKC form (⑤, ㊿, ½): the left number of a range connector. */
function isLeftNumeral(ch: string): boolean {
  return LEFT_NUMERAL.test(ch) || LEFT_NUMERAL.test(foldedTail(ch));
}

/** `ch` (one code point) ends in an Arabic digit as the folded scan reads it (5, ５, ⑤, ㊿, 𝟓). */
function endsInArabicDigit(ch: string): boolean {
  return isDigit(foldedTail(ch));
}

/**
 * The joined-lines reading (joinLines) as far as a break block's join depends on it, kept one code
 * point at a time (readUnit), O(1) per code point. Code points, not UTF-16 units: a supplementary
 * character whose NFKC form is a digit (𝟗) is a number tail as the folded scan reads it, as 9 is.
 * Shared with the sentence buffer, so the buffer holds at a line break exactly when the filter
 * reads that break as absent, and reads a `.` as a decimal point exactly when the reading has a
 * digit right before it.
 */
export interface LineReading {
  /** The last content code point (no line break, no amount space) of the reading; '' when none. */
  readonly last: string;
  /** The content code point before `last` across amount space only ('' when none, or when a kept
   * break block lies between them): the left number of a range connector in `last`. */
  readonly before: string;
  /** White space since `last`: 0 none, 1 amount space only, 2 a run that holds a line break. */
  readonly gap: 0 | 1 | 2;
  /** `last` follows `before` directly in the reading: nothing between them, or only a break block
   * the reading joins (joinsBreak). A block joined for a thousands comma is not counted here: the
   * code point after it is a digit, whose `before` no judgement reads. */
  readonly tight: boolean;
}

export const EMPTY_READING: LineReading = { last: '', before: '', gap: 0, tight: false };

/** The reading ends in a number tail (see LINE_TAIL_CHAR): a break block right after it is absent. */
export function joinsBreak(reading: LineReading): boolean {
  const { last, before } = reading;
  if (last === '') return false;
  if (isLineTailChar(last)) return true;
  return isRangeConnector(last) && before !== '' && isLeftNumeral(before);
}

/**
 * B3-06h: the reading ends in a thousands comma (a half-width comma right after a code point that
 * ends in an Arabic digit by its NFKC form: 5, ５, ⑤, ㊿): a break block right after it is absent
 * when thousandsGroup says so for the text after it.
 */
export function endsInThousandsComma(reading: LineReading): boolean {
  return reading.last === ',' && reading.tight && endsInArabicDigit(reading.before);
}

/**
 * B3-06h: whether `after`, the text right after a break block that follows a thousands comma (as
 * far as it is known), makes the block absent: read by the NFKC form of each code point (３ and
 * ⓪ are one digit, ⑳ is two), exactly three digits and then no digit. `complete`: the text ends where `after` ends (an end is no digit). null when `after` is
 * too short to tell and the text goes on. Shared with the sentence buffer, which reads `after`
 * code point by code point.
 */
export function thousandsGroup(after: string, complete: boolean): boolean | null {
  // Read as the folded scan reads it, code point by code point (⓪ is 0, ㊿ is 50).
  let digits = '';
  for (const ch of after) {
    digits += foldedChar(ch);
    if (digits.length > 3) break;
  }
  for (let i = 0; i < 3; i += 1) {
    if (i >= digits.length) return complete ? false : null;
    if (!isDigit(digits.charAt(i))) return false;
  }
  if (digits.length > 3) return !isDigit(digits.charAt(3));
  return complete ? true : null;
}

/** The reading after one more code point of the text (a lone surrogate counts as one). */
export function readUnit(reading: LineReading, ch: string): LineReading {
  if (ch === '\n' || ch === '\r') return reading.gap === 2 ? reading : { ...reading, gap: 2 };
  if (isAmountSpace(ch)) return reading.gap === 0 ? { ...reading, gap: 1 } : reading;
  const keptBlock = reading.gap === 2 && !joinsBreak(reading);
  const tight = reading.gap === 0 || (reading.gap === 2 && !keptBlock);
  return { last: ch, before: keptBlock ? '' : reading.last, gap: 0, tight };
}

/** End offset of the code point that starts at `start` (a lone surrogate is one unit). */
function codePointEnd(text: string, start: number): number {
  const high = text.charCodeAt(start);
  if (high >= 0xd800 && high <= 0xdbff) {
    const low = text.charCodeAt(start + 1);
    if (low >= 0xdc00 && low <= 0xdfff) return start + 2;
  }
  return start + 1;
}

/** The first `count` code points of `text` from `start` (fewer when the text ends). */
function headOf(text: string, start: number, count: number): string {
  let end = start;
  for (let n = 0; n < count && end < text.length; n += 1) end = codePointEnd(text, end);
  return text.slice(start, end);
}

/** `text` with every joined break block removed, and each unit's offset in `text`; null when no
 * block is joined. The reading goes by code point (readUnit), so a surrogate pair is read whole. */
function joinLines(text: string): { readonly text: string; readonly at: readonly number[] } | null {
  if (!LINE_BREAK.test(text)) return null;
  let out = '';
  const at: number[] = [];
  let joined = false;
  let reading = EMPTY_READING;
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    const lineBreak = ch === '\n' || ch === '\r';
    if (!lineBreak && !isAmountSpace(ch)) {
      const end = codePointEnd(text, i);
      out += text.slice(i, end);
      for (let k = i; k < end; k += 1) at.push(k);
      reading = readUnit(reading, text.slice(i, end));
      i = end;
      continue;
    }
    // A run of white space (horizontal space and line breaks); a block when it holds a break.
    let j = i;
    let block = false;
    for (; j < text.length; j += 1) {
      const c = text.charAt(j);
      if (c === '\n' || c === '\r') block = true;
      else if (!isAmountSpace(c)) break;
    }
    const thousands =
      block && endsInThousandsComma(reading) && thousandsGroup(headOf(text, j, 4), true) === true;
    if (block && (joinsBreak(reading) || thousands)) {
      joined = true;
    } else {
      out += text.slice(i, j);
      for (let k = i; k < j; k += 1) at.push(k);
    }
    for (let k = i; k < j; k += 1) reading = readUnit(reading, text.charAt(k));
    i = j;
  }
  return joined ? { text: out, at } : null;
}

/**
 * All hit spans of `text` in its own UTF-16 offsets, from the raw and the NFKC form, and the amount
 * hits of its joined-lines reading (joinLines). `codeSeen`: 复制 or 口令 appeared earlier in the
 * run, so every bare passcode counts; otherwise only those after a marker in `text` itself.
 */
function scan(text: string, copySeen: boolean, codeSeen: boolean): Span[] {
  const spans = scanText(text, copySeen, codeSeen);
  const joined = joinLines(text);
  if (joined !== null) {
    for (const span of scanText(joined.text, false, false)) {
      if (span.kind !== 'amount') continue;
      const s = joined.at[span.start];
      const e = joined.at[span.end - 1];
      if (s !== undefined && e !== undefined) spans.push({ start: s, end: e + 1, kind: 'amount' });
    }
  }
  return spans;
}

function scanText(text: string, copySeen: boolean, codeSeen: boolean): Span[] {
  const spans: Span[] = [];
  scanForm(
    text,
    (start, end, kind, open) => spans.push({ start, end, kind, open }),
    codeFromOf(text, codeSeen),
  );
  const folded = fold(text);
  if (folded !== null) {
    scanForm(
      folded.text,
      (start, end, kind, open) => {
        const s = folded.from[start];
        const e = folded.to[end - 1];
        const o = open === undefined ? undefined : folded.from[open];
        if (s !== undefined && e !== undefined) spans.push({ start: s, end: e, kind, open: o });
      },
      codeFromOf(folded.text, codeSeen),
    );
  }
  if (copySeen) {
    for (const m of text.matchAll(OPEN_APP)) {
      spans.push({ start: m.index, end: m.index + m[0].length, kind: 'tpwd' });
    }
  }
  return spans;
}

function onlyHorizontalSpace(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) {
    if (!HORIZONTAL_SPACE.test(text.charAt(i))) return false;
  }
  return true;
}

/**
 * Filters `segment` as it follows the already delivered `context`: hits that start in the
 * context are cut back to the segment, so the concatenation never forms a match. Amount hits
 * become one placeholder per adjacent group; URL, scheme and passcode hits are deleted, with
 * the horizontal space right before a hit.
 */
export function filterAfter(
  context: string,
  segment: string,
  copySeen: boolean,
  codeSeen = false,
): { text: string; hits: FilterHit[] } {
  const base = context.length;
  // The delivered text already ends with a placeholder (maybe and horizontal space): an amount
  // right at the start of this segment joins it instead of adding a second one.
  const joinsPlaceholder = context.replace(/[\t\p{Zs}]+$/u, '').endsWith(AMOUNT_PLACEHOLDER);
  let current = segment;
  let first = true;
  const hits: FilterHit[] = [];
  for (;;) {
    const whole = context + current;
    const spans = scan(whole, copySeen, codeSeen)
      .filter((span) => span.end > base)
      .map((span) => ({
        ...span,
        start: Math.max(
          span.start < base && span.open !== undefined ? span.open : span.start,
          base,
        ),
      }))
      .sort(
        (a, b) =>
          a.start - b.start ||
          b.end - a.end ||
          Number(a.kind === 'amount') - Number(b.kind === 'amount'),
      );
    if (spans.length === 0) break;
    // Deletion wins over an amount found wholly inside a URL, scheme or passcode hit (as in
    // ￥1234AbCd￥ or a %E5%85%83-encoded link): the whole string goes. An amount that only
    // partly overlaps one still turns the merged span into the placeholder, so no price leaks.
    const inside: boolean[] = [];
    let deleteEnd = -1;
    for (const span of spans) {
      if (span.kind === 'amount') inside.push(span.end <= deleteEnd);
      else {
        inside.push(false);
        deleteEnd = Math.max(deleteEnd, span.end);
      }
    }
    let out = '';
    let cursor = base;
    let index = 0;
    while (index < spans.length) {
      const head = spans[index] as Span;
      let start = head.start;
      let end = head.end;
      let amount = false;
      while (index < spans.length) {
        const span = spans[index] as Span;
        if (span.start > end && !onlyHorizontalSpace(whole, end, span.start)) break;
        end = Math.max(end, span.end);
        if (span.kind === 'amount' && inside[index] !== true) amount = true;
        if (!hits.includes(span.kind)) hits.push(span.kind);
        index += 1;
      }
      while (start > cursor && HORIZONTAL_SPACE.test(whole.charAt(start - 1))) start -= 1;
      const joined = first && joinsPlaceholder && start === base && cursor === base;
      out += whole.slice(cursor, start) + (amount && !joined ? AMOUNT_PLACEHOLDER : '');
      cursor = end;
    }
    first = false;
    current = out + whole.slice(cursor);
  }
  return { text: current, hits };
}

export function filterSegment(text: string): {
  readonly text: string;
  readonly hits: readonly FilterHit[];
} {
  return filterAfter('', text, false);
}

/** Hit spans of a raw buffer (raw and NFKC forms), for the sentence buffer's cut points. */
export function riskSpans(text: string): readonly { start: number; end: number; kind: SpanKind }[] {
  return scan(text, false, false);
}

/** Whether `text` holds 复制 or 口令 (补条「跨句口令」: bare passcodes after it are deleted). */
export function hasCodeMarker(text: string): boolean {
  return CODE_MARK.test(text);
}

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
/** The Chinese numerals the amount patterns read (simplified, financial and traditional forms);
 * shared with the sentence buffer's line-tail hold. */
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
const AMOUNT_PATTERNS: readonly RegExp[] = [
  new RegExp(`[¥￥]${GAP}${NUM}`, 'gu'),
  new RegExp(`(?<!\\d)${NUM}${GAP}(?:元|块|塊|圓|圆|毛|角|折|%|％)`, 'gu'),
  new RegExp(`(?<![${CN}])[${CN}]+${H}(?:元|块|塊|圓|圆)`, 'gu'),
  new RegExp(`(?:立减|到手|返|省|减|券)${H}${NUM}`, 'gu'),
  new RegExp(`满${H}\\d+${GAP}减`, 'gu'),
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
 * spaces). Shared with the sentence buffer, so the buffer holds exactly what the filter can join.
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
const DOMAIN = new RegExp(
  String.raw`(?<![\p{L}\p{N}\p{M}\-])((?:[\p{L}\p{N}\p{M}\-]+\.)+${TLD})(?![A-Za-z0-9\-])(?:[/?#:]${U}*)?`,
  'giu',
);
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
  for (;;) {
    if (e <= min) break;
    const ch = text.charAt(e - 1);
    if (TRAILING_PUNCT.test(ch)) {
      e -= 1;
      continue;
    }
    const open = ch === ')' ? '(' : ch === ']' ? '[' : '';
    if (open === '') break;
    const body = text.slice(start, e);
    if (body.split(open).length >= body.split(ch).length) break;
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
const JIAO_UNIT: ReadonlySet<string> = new Set('块塊元圓圆');
const JIAO_CN_DIGIT: ReadonlySet<string> = new Set(
  '〇零一二两兩三四五六七八九壹贰貳叁叄參肆伍陆陸柒捌玖',
);
const isDigit = (ch: string): boolean => ch >= '0' && ch <= '9';
const isNumeral = (ch: string): boolean => isDigit(ch) || CN_SET.has(ch);
const isAnyWidthDigit = (ch: string): boolean => isDigit(ch) || (ch >= '０' && ch <= '９');
const isPoint = (ch: string): boolean => ch === '.' || ch === '．';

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
 * digit ends there. Shared with the sentence buffer's line-tail and range holds.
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

/** A range connector, by its own or its NFKC form (fullwidth －), as the folded scan reads it;
 * shared with the sentence buffer. */
export function isRangeConnector(ch: string): boolean {
  return RANGE_CONNECTOR.has(ch) || RANGE_CONNECTOR.has(foldedChar(ch));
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
  for (const m of text.matchAll(DOMAIN)) {
    const host = m[1] ?? '';
    const hostEnd = m.index + host.length;
    // Prefer the ASCII host before the suffix (好jd.com → jd.com) so CJK prose is kept.
    let k = host.length;
    while (k > 0 && ASCII_HOST_CHAR.test(host.charAt(k - 1))) k -= 1;
    const start = k > 0 && ASCII_ALNUM.test(host.charAt(k)) ? m.index + k : m.index;
    add(start, trimEnd(text, start, m.index + m[0].length, hostEnd), 'url');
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
// an Arabic digit (either width), a decimal point, a currency sign, a Chinese numeral, or a range
// connector right after a number — is read for amounts as if its line break block were not there,
// so the amount is judged as in the same text without the break (只要叁⏎元, 只要29⏎.9元, 只要2⏎9.9元,
// 约100⏎-200元, 约100-⏎200元; 第三⏎元旦 too, as 第三元旦). A break block is one or more line breaks
// (\n, \r, \r\n) with any horizontal space between and around them (只要2⏎⏎9.9元, 只要2␠⏎␠␠9.9元):
// the whole block is read as absent (D10-3786 (a)). The tail is judged on the text read so far, so a
// number broken over several lines is one tail (只要2⏎9⏎.⏎9元, 约1⏎0⏎0⏎-⏎2⏎0⏎0⏎元). An amount hit of
// that reading that crosses a block takes the block with it; one that does not cross it is the hit
// the raw reading finds. Lines ending in anything else (很省⏎3件, 满⏎100减, 立减⏎2024款, 29块⏎9) are
// never joined. The sentence buffer holds exactly such a tail with its blocks for the next line
// (buffer.ts).
const LINE_TAIL_CHAR = new RegExp(`^[\\p{Nd}.．\\p{Sc}${CN}]$`, 'u');
const LEFT_NUMERAL = new RegExp(`^[\\p{Nd}${CN}]$`, 'u');
const LINE_BREAK = /[\n\r]/u;

function isLineTailChar(ch: string): boolean {
  return LINE_TAIL_CHAR.test(ch) || LINE_TAIL_CHAR.test(foldedChar(ch));
}

/** `read` (the joined reading so far, ending in a character that is no white space) ends in a number
 * tail (see LINE_TAIL_CHAR), so a break block right after it is read as absent. */
function endsInLineTail(read: string): boolean {
  let k = read.length;
  if (k === 0) return false;
  const ch = read.charAt(k - 1);
  if (isLineTailChar(ch)) return true;
  if (!isRangeConnector(ch)) return false;
  k -= 1;
  while (k > 0 && isAmountSpace(read.charAt(k - 1))) k -= 1;
  return k > 0 && LEFT_NUMERAL.test(read.charAt(k - 1));
}

/** `text` with every joined break block removed, and each unit's offset in `text`; null when no
 * block is joined. */
function joinLines(text: string): { readonly text: string; readonly at: readonly number[] } | null {
  if (!LINE_BREAK.test(text)) return null;
  let out = '';
  const at: number[] = [];
  let joined = false;
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    const lineBreak = ch === '\n' || ch === '\r';
    if (!lineBreak && !isAmountSpace(ch)) {
      out += ch;
      at.push(i);
      i += 1;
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
    if (block && endsInLineTail(out)) {
      joined = true;
    } else {
      out += text.slice(i, j);
      for (let k = i; k < j; k += 1) at.push(k);
    }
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

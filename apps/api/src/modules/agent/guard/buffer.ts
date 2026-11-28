// BR-AI-06 细则「按句缓冲」: sentence buffer shared with output-side review (BR-AI-18).
// Segments come out as raw text (unfiltered); the guard filters them. Neither a sentence end nor
// a forced cut falls inside a link, passcode or amount: an ASCII ? or ! inside a link is not a
// sentence end, and a forced cut steps back before any hit or open token it would split.
import {
  CN_NUMERALS,
  arabicNumberStart,
  isAmountSpace,
  isRangeConnector,
  riskSpans,
} from './filter.ts';

export interface SentenceBuffer {
  push(delta: string): string[];
  end(): string[];
}

const SENTENCE_ENDS = new Set(['。', '！', '？', '；', '!', '?', '\n', '\r']);
const FORCE_AT = 60;
// BR-AI-06「复制…打开(淘宝|京东|拼多多)」: once 复制 is in the open sentence and its 打开X has not
// arrived, the forced flush at FORCE_AT waits, so a passcode between them is not delivered before
// the whole match can be deleted. 补条「缓冲上限」: that wait, and the hold of a number tail
// (a buffer of amount characters only), are bounded by maxHeld code points
// (agent.guard.buffer_max_chars, default DEFAULT_MAX_HELD); at the limit the buffer goes out as a
// sentence and the usual forced-flush rule applies again. A buffer that ends in an unbroken
// ASCII-like token holding any character other than amount characters (a link or passcode) is
// never cut by the limit: it waits on whole, as before the limit existed, until the token ends, a
// sentence ends or the run ends, since the back half of a split link no longer reads as a link
// and would go out unfiltered. A trailing run of amount characters only (digits, points, currency
// signs: 复制 or 满 + a long digit run) is a number tail and is bounded like any other hold. The
// limit flush is no sentence end: like the forced flush at FORCE_AT it only hands the held text
// to the filter and the review, so it takes no place among the ≤2 sentences.
const DEFAULT_MAX_HELD = 2000;
const COPY_OPEN_ENDS = ['打开淘宝', '打开京东', '打开拼多多'];
const DIGIT = /^\p{Nd}$/u;
const SPACE = /^\s$/u;
// A forced cut keeps a tail that may still grow into a hit (O-G4 and cross-segment links,
// passcodes and 打开…): an ASCII-like token, then amount characters (with 块 / 元, so the 角
// digit after them is never split off) and amount trigger words.
const TOKEN_CHAR = /^[\x21-\x7e！-～\p{Sc}]$/u;
const AMOUNT_CHAR =
  /^[\s\p{Nd}.．%％\p{Sc}零〇一二两兩三四五六七八九十百千万萬亿億壹贰貳叁叄參肆伍陆陸柒捌玖拾佰仟块塊元圓圆]$/u;
const TRIGGERS = ['立减', '到手', '返', '省', '减', '券', '满'];
const PARTIAL_AT_END = ['打开拼多', '打开淘', '打开京', '打开拼', '打开', '打', '复', '立', '到'];
// 补条「换行」: the number tail of a line (Arabic digits of either width, a decimal point, a
// currency sign, Chinese numerals as the filter reads them, financial and traditional forms
// included; or a range connector right after a number), with any horizontal space between it and
// the break, waits for the next line, which may complete the amount (the filter reads the break of
// such a line as absent: filter.ts joinLines).
const LINE_TAIL = new RegExp(`^[\\p{Nd}.．\\p{Sc}${CN_NUMERALS}]$`, 'u');
const LINE_TAIL_CORE = new RegExp(`^[\\p{Nd}\\p{Sc}${CN_NUMERALS}]$`, 'u');
const RANGE_LEFT = new RegExp(`^[\\p{Nd}${CN_NUMERALS}]$`, 'u');

function previousCodePointStart(text: string, end: number): number {
  const low = text.charCodeAt(end - 1);
  if (end >= 2 && low >= 0xdc00 && low <= 0xdfff) {
    const high = text.charCodeAt(end - 2);
    if (high >= 0xd800 && high <= 0xdbff) return end - 2;
  }
  return end - 1;
}

function stripWhile(text: string, end: number, test: RegExp): number {
  let i = end;
  while (i > 0) {
    const start = previousCodePointStart(text, i);
    if (!test.test(text.slice(start, i))) break;
    i = start;
  }
  return i;
}

function nextCodePointEnd(text: string, start: number): number {
  const high = text.charCodeAt(start);
  if (high >= 0xd800 && high <= 0xdbff) {
    const low = text.charCodeAt(start + 1);
    if (low >= 0xdc00 && low <= 0xdfff) return start + 2;
  }
  return start + 1;
}

function isTokenAt(text: string, start: number): boolean {
  if (start < 0 || start >= text.length) return false;
  return TOKEN_CHAR.test(text.slice(start, nextCodePointEnd(text, start)));
}

/**
 * 补条「价格区间」: when `text` before `i` ends with a number (Arabic digits, or Chinese numerals as
 * in 十到), a range connector and only horizontal space after it (100-, 100 至 ), the offset right
 * after that number's last digit; otherwise -1. Space and connector are the filter's own predicates (after NFKC: U+00A0 is a
 * space, a fullwidth － a connector), so the buffer never delivers a left end the filter would
 * still join to the amount after it.
 */
function rangeLeftEnd(text: string, i: number): number {
  let k = i;
  while (k > 0 && isAmountSpace(text.charAt(k - 1))) k -= 1;
  if (k === 0 || !isRangeConnector(text.charAt(k - 1))) return -1;
  k -= 1;
  while (k > 0 && isAmountSpace(text.charAt(k - 1))) k -= 1;
  if (k === 0 || !RANGE_LEFT.test(text.charAt(k - 1))) return -1;
  return k;
}

/**
 * UTF-16 offset where the retained tail of a forced cut starts: the BR-AI-06 run of digits,
 * points, white space and currency signs, widened (O-G4) until it neither splits an ASCII-like
 * token, an amount trigger word, a range's left number and connector, nor a hit span; an amount
 * hit at the cut is kept whole, so a neighbouring amount in the next text still merges into one
 * placeholder. `tokenFrom` is where the trailing token run starts (the buffer tracks it per code
 * point), so a long run is not rescanned on every forced-cut check.
 */
function retainFrom(text: string, tokenFrom: number): number {
  let i = text.length;
  for (const partial of PARTIAL_AT_END) {
    if (text.endsWith(partial)) {
      i -= partial.length;
      break;
    }
  }
  i = i === text.length ? Math.min(tokenFrom, i) : stripWhile(text, i, TOKEN_CHAR);
  let spans: readonly { start: number; end: number; kind: string }[] | null = null;
  for (;;) {
    const before = i;
    i = stripWhile(text, i, AMOUNT_CHAR);
    const trigger = TRIGGERS.find((word) => text.startsWith(word, i - word.length));
    if (trigger !== undefined) i -= trigger.length;
    const rangeLeft = rangeLeftEnd(text, i);
    if (rangeLeft >= 0) i = rangeLeft;
    if (i > 0 && isTokenAt(text, previousCodePointStart(text, i)) && isTokenAt(text, i)) {
      i = stripWhile(text, i, TOKEN_CHAR);
    }
    if (i > 0) {
      spans ??= riskSpans(text);
      for (const span of spans) {
        if (span.start < i && (i < span.end || (i === span.end && span.kind === 'amount'))) {
          i = span.start;
        }
      }
    }
    if (i === before || i === 0) return i;
  }
}

// An ASCII ? or ! continues a link when the URL-character run before it already reads as one
// (scheme, www. or a listed suffix); fullwidth forms count by their NFKC character.
const URL_CHAR = /^[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]$/u;
const LINK_LIKE = /:\/\/|www\.|\.(?:com|cn|net|top|cc|vip)(?![a-z0-9-])/u;
const PROSE_FULLWIDTH = '，；！？（）';

function asciiForm(ch: string): string {
  const code = ch.charCodeAt(0);
  if (ch.length === 1 && code >= 0xff01 && code <= 0xff5e && !PROSE_FULLWIDTH.includes(ch)) {
    return String.fromCharCode(code - 0xfee0);
  }
  return ch;
}

function insideLink(text: string, end: number): boolean {
  let i = end;
  let run = '';
  while (i > 0) {
    const ascii = asciiForm(text.charAt(i - 1));
    if (!URL_CHAR.test(ascii)) break;
    run = ascii + run;
    i -= 1;
  }
  return run !== '' && LINK_LIKE.test(run.toLowerCase());
}

/** `ch`, right after `text` before `end`, is an ASCII ? or ! that continues a link (no sentence end). */
function isLinkMark(text: string, end: number, ch: string): boolean {
  return (ch === '?' || ch === '!') && insideLink(text, end);
}

/**
 * 补条「换行」: where the number tail of the line that `text` just ended (with \n, \r or \r\n)
 * starts, or -1 when the line does not end in a number. Horizontal space right before the break
 * (the amount patterns' own set: a Markdown hard break「29␠␠⏎」) is no content, so the line still
 * ends in that number and the space is held with it; a line of only space is not held. The tail
 * takes the ASCII-like token it ends (a passcode or link is never split), a 满 before it
 * (满100⏎减20), a range's left number and connector with that number whole (thousands commas
 * included: 约1,000 - 2,000⏎元), and the horizontal space before the number (not before a token),
 * so a hit in the next segment still takes that space as it does in one text (到手价 29⏎块9 →
 * 到手价见卡片). A cut that would still fall inside a hit of the line (只要29块9⏎: the 角 digit is
 * part of 29块9; 满100减20⏎; 到手 29⏎) steps back to the start of that hit, as a forced cut
 * does: the first half would go out filtered on its own and the rest of the hit would leak.
 */
function lineTailStart(text: string): number {
  const start = numberTailStart(text);
  if (start <= 0) return start;
  const spans = riskSpans(text);
  let cut = start;
  for (let moved = true; moved;) {
    moved = false;
    for (const span of spans) {
      if (span.start < cut && cut < span.end) {
        cut = span.start;
        moved = true;
      }
    }
  }
  if (cut === start) return start;
  while (cut > 0 && isAmountSpace(text.charAt(cut - 1))) cut -= 1;
  return cut;
}

function numberTailStart(text: string): number {
  let end = text.length - 1;
  if (text.charAt(end) === '\n' && text.charAt(end - 1) === '\r') end -= 1;
  while (end > 0 && isAmountSpace(text.charAt(end - 1))) end -= 1;
  // A range's left number and connector at the line end (约100-⏎200元, 十到⏎二十元): the number
  // whole, with the horizontal space before it.
  if (end > 0 && isRangeConnector(text.charAt(end - 1))) {
    const left = rangeLeftEnd(text, end);
    if (left < 0) return -1;
    let from = stripWhile(text, arabicNumberStart(text, left), LINE_TAIL);
    while (from > 0 && isAmountSpace(text.charAt(from - 1))) from -= 1;
    return from;
  }
  let start = stripWhile(text, end, LINE_TAIL);
  if (start === end) return -1;
  let core = false;
  for (const ch of text.slice(start, end)) if (LINE_TAIL_CORE.test(ch)) core = true;
  if (!core) return -1;
  const token = start > 0 && isTokenAt(text, start - 1);
  if (token) start = stripWhile(text, start, TOKEN_CHAR);
  let k = start;
  while (k > 0 && isAmountSpace(text.charAt(k - 1))) k -= 1;
  if (text.charAt(k - 1) === '满') return k - 1;
  const rangeLeft = rangeLeftEnd(text, start);
  if (rangeLeft < 0) return token ? start : k;
  start = stripWhile(text, arabicNumberStart(text, rangeLeft), LINE_TAIL);
  while (start > 0 && isAmountSpace(text.charAt(start - 1))) start -= 1;
  return start;
}

/** `ch` ends `text` at `end` and is a range connector whose left number rangeLeftEnd finds. */
function rangeLink(text: string, end: number, ch: string): boolean {
  return isRangeConnector(ch) && rangeLeftEnd(text, end) >= 0;
}

function heldLimit(maxHeld: number | undefined): number {
  if (maxHeld === undefined || !Number.isFinite(maxHeld)) return DEFAULT_MAX_HELD;
  // Below FORCE_AT nothing is held yet, so a smaller limit would only shorten every sentence.
  return Math.max(FORCE_AT, Math.floor(maxHeld));
}

function countCodePoints(text: string): number {
  let n = 0;
  for (const ch of text) {
    void ch;
    n += 1;
  }
  return n;
}

export function createSentenceBuffer(options?: { readonly maxHeld?: number }): SentenceBuffer {
  const maxHeld = heldLimit(options?.maxHeld);
  let buffer = '';
  let size = 0;
  let pendingHigh = '';
  let pendingDot = false;
  let previous = '';
  // The whole buffer is one ASCII-like token, or only amount characters: retainFrom is then
  // exactly 0 (nothing can be cut), so a long unbroken run is not rescanned per code point.
  let allToken = true;
  let allAmount = true;
  // 补条「价格区间」: every code point of the buffer is an amount character or a range connector
  // right after a number (rangeLeftEnd finds that number: 1至2至3, 100 - 200 -). From any offset
  // of such a buffer the retainFrom walk keeps stepping left (over the amount characters, then
  // from each connector to its left number) down to 0, so retainFrom is exactly 0 and a long
  // chain is not walked back again on every connector (linear time on「1至」× n).
  let allRange = true;
  // UTF-16 offset where the trailing run of ASCII-like token characters starts.
  let tokenFrom = 0;
  // That trailing run holds amount characters only (true when it is empty); kept per code point,
  // so the limit check never looks back over the run.
  let tokenAmount = true;
  // The last forced-cut check found nothing to cut: the whole buffer is a tail that may still
  // grow into a hit. While it grows only by token or amount characters it is held on (a number
  // tail until maxHeld; a trailing token until it ends), so the check is not repeated per code
  // point (linear time on a long run such as「 1 2 3」+ letters); any other character runs it
  // again.
  let stuck = false;
  // 复制 is in the buffer and no 打开X has followed it yet.
  let copyOpen = false;

  const flush = (out: string[]): void => {
    if (buffer !== '') out.push(buffer);
    buffer = '';
    size = 0;
    allToken = true;
    allAmount = true;
    allRange = true;
    tokenFrom = 0;
    tokenAmount = true;
    stuck = false;
    copyOpen = false;
  };

  const rescan = (): void => {
    // A forced cut may have delivered 复制; only an unmatched one in the retained tail holds it.
    const copyStart = buffer.lastIndexOf('复制');
    copyOpen =
      copyStart >= 0 && !COPY_OPEN_ENDS.some((end) => buffer.indexOf(end, copyStart + 2) >= 0);
    allToken = true;
    allAmount = true;
    allRange = true;
    tokenFrom = 0;
    tokenAmount = true;
    stuck = false;
    let offset = 0;
    for (const ch of buffer) {
      const token = TOKEN_CHAR.test(ch);
      const amount = AMOUNT_CHAR.test(ch);
      if (allToken && !token) allToken = false;
      if (allAmount && !amount) allAmount = false;
      offset += ch.length;
      if (allRange && !amount) allRange = rangeLink(buffer, offset, ch);
      if (!token) {
        tokenFrom = offset;
        tokenAmount = true;
      } else if (!amount) {
        tokenAmount = false;
      }
    }
  };

  /** Delivers buffer[0, keep) and keeps the rest as the open sentence. */
  const cutAt = (keep: number, out: string[]): void => {
    if (keep <= 0) return;
    out.push(buffer.slice(0, keep));
    buffer = buffer.slice(keep);
    size = countCodePoints(buffer);
    rescan();
  };

  const feed = (ch: string, out: string[]): void => {
    if (pendingDot) {
      pendingDot = false;
      if (SPACE.test(ch)) flush(out);
    }
    const linkMark = isLinkMark(buffer, buffer.length, ch);
    buffer += ch;
    size += 1;
    const token = TOKEN_CHAR.test(ch);
    const amount = AMOUNT_CHAR.test(ch);
    if (allToken && !token) allToken = false;
    if (allAmount && !amount) allAmount = false;
    if (allRange && !amount) allRange = rangeLink(buffer, buffer.length, ch);
    if (!token) {
      tokenFrom = buffer.length;
      tokenAmount = true;
    } else if (!amount) {
      tokenAmount = false;
    }
    if (!token && !amount) stuck = false;
    if (SENTENCE_ENDS.has(ch) && !linkMark) {
      const tail = ch === '\n' || ch === '\r' ? lineTailStart(buffer) : -1;
      if (tail < 0) flush(out);
      else cutAt(tail, out);
    } else if (ch === '.' && !DIGIT.test(previous)) {
      pendingDot = true;
    }
    previous = ch;
    if (buffer.endsWith('复制')) copyOpen = true;
    else if (copyOpen && COPY_OPEN_ENDS.some((end) => buffer.endsWith(end))) copyOpen = false;
    if (size >= FORCE_AT && (allAmount || !allToken)) {
      if (!copyOpen && !allAmount && !stuck) {
        const keep = allRange ? 0 : retainFrom(buffer, tokenFrom);
        if (keep > 0) cutAt(keep, out);
        else stuck = true;
      }
      // 补条「缓冲上限」: what the forced cut still holds (复制 waiting for 打开X, a number tail)
      // goes out at maxHeld. A buffer that ends in an unbroken ASCII-like token with a letter or
      // other non-amount character in it waits on whole, so the limit never splits a link or
      // passcode (O(1) per code point while the token grows); a buffer of amount characters only,
      // or one whose trailing run is amount characters only (复制 / 满 + digits), is a number tail
      // and goes out at the limit. This flush ends no sentence (the ≤2 count is untouched).
      if (size >= maxHeld && (allAmount || tokenAmount)) flush(out);
    }
  };

  return {
    push(delta) {
      const out: string[] = [];
      let text = pendingHigh + delta;
      pendingHigh = '';
      const last = text.charCodeAt(text.length - 1);
      if (last >= 0xd800 && last <= 0xdbff) {
        pendingHigh = text.slice(-1);
        text = text.slice(0, -1);
      }
      for (const ch of text) feed(ch, out);
      return out;
    },
    end() {
      const out: string[] = [];
      if (pendingHigh !== '') feed(pendingHigh, out);
      pendingHigh = '';
      pendingDot = false;
      flush(out);
      previous = '';
      return out;
    },
  };
}

/**
 * 补条「禁用词」: the UTF-16 offsets of the characters that end a sentence in one segment of raw
 * text, as the buffer judges them, so a dropped sentence ends where the buffer's sentence ends:
 * 。！？；!? and line breaks, an ASCII ? or ! inside a link excluded (the same isLinkMark as feed),
 * and a `.` before white space when it does not follow a digit. A segment holds a sentence end
 * before its last character only where the buffer kept a line's number tail with the next line
 * (lineTailStart); a line break that the filter reads inside one amount hit (只要29⏎块9, 只要叁⏎元,
 * 券后29⏎.9: one amount across the break) ends no sentence, so that amount goes with one sentence.
 * The hit is read on `before` (the raw text that came before the segment, as the model wrote it,
 * delivered or dropped) followed by the segment, so an amount whose first half (券后) went with an
 * earlier segment still holds its break. A `.` at the end of the segment is left to the next one
 * (the buffer confirms it on white space).
 */
export function sentenceEnds(text: string, before = ''): number[] {
  const ends: number[] = [];
  let amounts: readonly { start: number; end: number }[] | null = null;
  const base = before.length;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (SENTENCE_ENDS.has(ch)) {
      if (isLinkMark(text, i, ch)) continue;
      if ((ch === '\n' || ch === '\r') && i < text.length - 1) {
        amounts ??= riskSpans(before + text).filter((span) => span.kind === 'amount');
        const at = base + i;
        if (amounts.some((span) => span.start <= at && at < span.end)) continue;
      }
      ends.push(i);
    } else if (
      ch === '.' &&
      i > 0 &&
      SPACE.test(text.charAt(i + 1)) &&
      !DIGIT.test(text.slice(previousCodePointStart(text, i), i))
    ) {
      ends.push(i);
    }
  }
  return ends;
}

/**
 * Sentence count of delivered text, by the BR-AI-06 sentence ends: 。！？；!? and line breaks;
 * an ASCII `.` only before white space or the end of text and not after a digit. Pieces that
 * are only white space do not count. Appending text never lowers the count.
 */
export interface SentenceCount {
  readonly count: number;
  readonly open: boolean;
  readonly dot: boolean;
  readonly dotAfterDigit: boolean;
  readonly previous: string;
}

export const EMPTY_COUNT: SentenceCount = {
  count: 0,
  open: false,
  dot: false,
  dotAfterDigit: false,
  previous: '',
};

export function countStep(state: SentenceCount, ch: string): SentenceCount {
  let { count, open } = state;
  const space = SPACE.test(ch);
  if (state.dot) {
    if (space && !state.dotAfterDigit) {
      if (open) count += 1;
      open = false;
    } else {
      open = true;
    }
  }
  if (SENTENCE_ENDS.has(ch)) {
    if (open) count += 1;
    return { count, open: false, dot: false, dotAfterDigit: false, previous: ch };
  }
  if (ch === '.') {
    return { count, open, dot: true, dotAfterDigit: DIGIT.test(state.previous), previous: ch };
  }
  return { count, open: open || !space, dot: false, dotAfterDigit: false, previous: ch };
}

export function finalCount(state: SentenceCount): number {
  if (state.dot && state.dotAfterDigit) return state.count + 1;
  return state.count + (state.open ? 1 : 0);
}

export function hasOpenSentence(state: SentenceCount): boolean {
  return state.open || state.dot;
}

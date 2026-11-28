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

const isLineBreak = (ch: string): boolean => ch === '\n' || ch === '\r';

/** Back from `end` over horizontal space (the filter's set) and line breaks. */
function skipGapBack(text: string, end: number): number {
  let k = end;
  while (k > 0) {
    const ch = text.charAt(k - 1);
    if (!isLineBreak(ch) && !isAmountSpace(ch)) break;
    k -= 1;
  }
  return k;
}

/**
 * Where the run of white space (horizontal space and line breaks) that ends at `end` starts, when it
 * holds a line break (a break block, read by the filter as absent after a number tail); `end`
 * otherwise.
 */
function blockStart(text: string, end: number): number {
  let k = end;
  let lineBreak = false;
  while (k > 0) {
    const ch = text.charAt(k - 1);
    if (isLineBreak(ch)) lineBreak = true;
    else if (!isAmountSpace(ch)) break;
    k -= 1;
  }
  return lineBreak ? k : end;
}

/**
 * 补条「价格区间」: when `text` before `i` ends with a number (Arabic digits, or Chinese numerals as
 * in 十到), a range connector and only white space after it (100-, 100 至 ), the offset right after
 * that number's last digit; otherwise -1. Space and connector are the filter's own predicates
 * (after NFKC: U+00A0 is a space, a fullwidth － a connector), so the buffer never delivers a left
 * end the filter would still join to the amount after it. 补条「换行」: a line break block on either
 * side of the connector is read as absent, as the filter reads it after a number or a connector
 * that follows one (约100⏎-⏎200元); the buffer only ever holds such breaks.
 */
function rangeLeftEnd(text: string, i: number): number {
  let k = skipGapBack(text, i);
  if (k === 0 || !isRangeConnector(text.charAt(k - 1))) return -1;
  k = skipGapBack(text, k - 1);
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
 * starts, or -1 when the line does not end in a number. Horizontal space and further line breaks
 * right before the break (a Markdown hard break「29␠␠⏎」, a blank line「29⏎⏎」) are no content, so
 * the line still ends in that number and the whole break block is held with it; a line of only
 * space is not held. A tail read across earlier blocks is one tail (二⏎十⏎, 2⏎9⏎.⏎): every block
 * right after a tail character is read as absent, as the filter's joinLines reads it, so no line of
 * one number goes out before the line that completes it. The tail takes the ASCII-like token it
 * ends (a passcode or link is never split), a 满 before it (满100⏎减20), a range's left number and
 * connector with that number whole (thousands commas included: 约1,000 - 2,000⏎元; a Chinese
 * numeral left end right before an ASCII connector too: 约十-二⏎十元), and the horizontal space
 * before the number (not before a token), so a hit in the next segment still takes that space as it
 * does in one text (到手价 29⏎块9 → 到手价见卡片). A cut that would still fall inside a hit of the line
 * (只要29块9⏎: the 角 digit is part of 29块9; 满100减20⏎; 到手 29⏎) steps back to the start of that
 * hit, as a forced cut does: the first half would go out filtered on its own and the rest of the hit
 * would leak.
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

/**
 * Start of the run of line-tail characters that ends at `end`, read across every break block right
 * after a line-tail character (the filter reads such a block as absent: 2⏎9⏎.⏎9 is one run).
 */
function stripTail(text: string, end: number): number {
  let i = end;
  for (;;) {
    i = stripWhile(text, i, LINE_TAIL);
    const block = blockStart(text, i);
    if (block === i || block === 0) return i;
    if (!LINE_TAIL.test(text.slice(previousCodePointStart(text, block), block))) return i;
    i = block;
  }
}

/** A range's left number that ends at `left` (rangeLeftEnd), whole, with the space before it. */
function rangeNumberStart(text: string, left: number): number {
  let from = stripTail(text, arabicNumberStart(text, left));
  while (from > 0 && isAmountSpace(text.charAt(from - 1))) from -= 1;
  return from;
}

function numberTailStart(text: string): number {
  const end = blockStart(text, text.length);
  if (end <= 0) return -1;
  // A range's left number and connector at the line end (约100-⏎200元, 十到⏎二十元): the number
  // whole, with the horizontal space before it.
  if (isRangeConnector(text.charAt(end - 1))) {
    const left = rangeLeftEnd(text, end);
    return left < 0 ? -1 : rangeNumberStart(text, left);
  }
  const tail = stripTail(text, end);
  if (tail === end) return -1;
  let core = false;
  for (const ch of text.slice(tail, end)) {
    if (LINE_TAIL_CORE.test(ch)) {
      core = true;
      break;
    }
  }
  if (!core) return -1;
  let start = tail;
  const token = start > 0 && isTokenAt(text, start - 1);
  if (token) start = stripWhile(text, start, TOKEN_CHAR);
  let k = start;
  while (k > 0 && isAmountSpace(text.charAt(k - 1))) k -= 1;
  if (text.charAt(k - 1) === '满') return k - 1;
  const from = token ? start : k;
  // The connector right before the tail may itself be ASCII (约十-二十⏎: the token stops at the
  // Chinese numeral before -), so the range is looked for before the tail and before the token.
  let rangeLeft = rangeLeftEnd(text, tail);
  if (rangeLeft < 0 && start !== tail) rangeLeft = rangeLeftEnd(text, start);
  if (rangeLeft < 0) return from;
  return Math.min(from, rangeNumberStart(text, rangeLeft));
}

/**
 * 补条「换行」: a digit ends `text` before `end`, right there or before a break block (2⏎9⏎. reads
 * as 29.), so a `.` there is a decimal point and no sentence end.
 */
function digitBefore(text: string, end: number): boolean {
  const at = blockStart(text, end);
  if (at <= 0) return false;
  return DIGIT.test(text.slice(previousCodePointStart(text, at), at));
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
  // 补条「换行」: the whole buffer is a held line tail (the last line break kept it all, or cut the
  // buffer down to it), and every code point since is a line-tail character, white space or a range
  // connector right after a number. The next line break then keeps the whole buffer again without
  // walking it back (linear time on「1⏎」× n: the hold stays bounded by maxHeld).
  let heldWhole = false;
  // The last code point fed that is no white space (horizontal space or line break).
  let lastContent = '';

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
    heldWhole = false;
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
    heldWhole = false;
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
    // A `.` right after a digit, or after a held break block after one (2⏎9⏎.), is a decimal point.
    const afterDigit = buffer === '' ? DIGIT.test(previous) : digitBefore(buffer, buffer.length);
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
    const lineBreak = isLineBreak(ch);
    const white = lineBreak || isAmountSpace(ch);
    if (
      heldWhole &&
      !white &&
      !LINE_TAIL.test(ch) &&
      !(isRangeConnector(ch) && RANGE_LEFT.test(lastContent))
    ) {
      heldWhole = false;
    }
    if (!white) lastContent = ch;
    if (SENTENCE_ENDS.has(ch) && !linkMark) {
      const tail = !lineBreak ? -1 : heldWhole ? 0 : lineTailStart(buffer);
      if (tail < 0) {
        flush(out);
      } else {
        cutAt(tail, out);
        heldWhole = true;
      }
    } else if (ch === '.' && !afterDigit) {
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
 * and a `.` before white space when it does not follow a digit (nor a break block after a digit, as
 * feed reads 2⏎9⏎.: digitBefore). A segment holds a sentence end before its last character only
 * where the buffer kept a line's number tail with the next line (lineTailStart); a line break that
 * the filter reads inside one amount hit (只要29⏎块9, 只要叁⏎元, 券后29⏎.9, 只要二⏎十⏎元, 只要2⏎⏎9.9元:
 * one amount across the breaks) ends no sentence, so that amount goes with one sentence. The hit is
 * read on `before` (the raw text that came before the segment, as the model wrote it, delivered or
 * dropped) followed by the segment, so an amount whose first half (券后) went with an earlier segment
 * still holds its break. A `.` at the end of the segment is left to the next one (the buffer
 * confirms it on white space).
 */
export function sentenceEnds(text: string, before = ''): number[] {
  const ends: number[] = [];
  let amounts: readonly { start: number; end: number }[] | null = null;
  const base = before.length;
  const whole = before + text;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (SENTENCE_ENDS.has(ch)) {
      if (isLinkMark(text, i, ch)) continue;
      if ((ch === '\n' || ch === '\r') && i < text.length - 1) {
        amounts ??= riskSpans(whole).filter((span) => span.kind === 'amount');
        const at = base + i;
        if (amounts.some((span) => span.start <= at && at < span.end)) continue;
      }
      ends.push(i);
    } else if (
      ch === '.' &&
      i > 0 &&
      SPACE.test(text.charAt(i + 1)) &&
      !digitBefore(whole, base + i)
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

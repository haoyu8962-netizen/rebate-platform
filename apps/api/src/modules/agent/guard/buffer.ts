// BR-AI-06 细则「按句缓冲」: sentence buffer shared with output-side review (BR-AI-18).
// Segments come out as raw text (unfiltered); the guard filters them. Neither a sentence end nor
// a cut falls inside a link, passcode or amount: an ASCII ? or ! inside a link is not a sentence
// end, and a cut is placed by one rule (cutPoint) that splits no ASCII-like token and no hit.
import {
  EMPTY_READING,
  endsInDigit,
  isAmountAlphabet,
  isAmountSpace,
  isPoint,
  joinsBreak,
  readUnit,
  riskSpans,
} from './filter.ts';
import type { LineReading } from './filter.ts';

export interface SentenceBuffer {
  push(delta: string): string[];
  end(): string[];
}

const SENTENCE_ENDS = new Set(['。', '！', '？', '；', '!', '?', '\n', '\r']);
const FORCE_AT = 60;
// BR-AI-06「复制…打开(淘宝|京东|拼多多)」: once 复制 is in the open sentence and its 打开X has not
// arrived, no cut is made, so a passcode between them is not delivered before the whole match can
// be deleted. 补条「缓冲上限」: that wait, and the hold of a trailing amount-alphabet run (a buffer
// of amount-alphabet characters only), are bounded by maxHeld code points
// (agent.guard.buffer_max_chars, default DEFAULT_MAX_HELD); at the limit the buffer goes out as a
// sentence and the usual forced-flush rule applies again. A buffer that ends in an unbroken
// ASCII-like token holding any character outside the amount alphabet (a link or passcode) is never
// cut by the limit: it waits on whole, as before the limit existed, until the token ends, a
// sentence ends or the run ends, since the back half of a split link no longer reads as a link and
// would go out unfiltered. A trailing token of amount-alphabet characters only (复制 or 满 + a long
// digit run) is bounded like any other hold. The limit flush is no sentence end: like the forced
// flush at FORCE_AT it only hands the held text to the filter and the review, so it takes no place
// among the ≤2 sentences.
const DEFAULT_MAX_HELD = 2000;
const COPY_OPEN_ENDS = ['打开淘宝', '打开京东', '打开拼多多'];
const DIGIT = /^\p{Nd}$/u;
const SPACE = /^\s$/u;
// ASCII-like token characters (links, passcodes): a cut never falls between two of them.
const TOKEN_CHAR = /^[\x21-\x7e！-～\p{Sc}]$/u;
// The start of 打开X or 复制 at the end of the buffer is held, so the whole word reaches the filter.
const PARTIAL_AT_END = ['打开拼多', '打开淘', '打开京', '打开拼', '打开', '打', '复'];

function previousCodePointStart(text: string, end: number): number {
  const low = text.charCodeAt(end - 1);
  if (end >= 2 && low >= 0xdc00 && low <= 0xdfff) {
    const high = text.charCodeAt(end - 2);
    if (high >= 0xd800 && high <= 0xdbff) return end - 2;
  }
  return end - 1;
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

/**
 * Where the run of white space (horizontal space and line breaks) that ends at `end` starts, when it
 * holds a line break; `end` otherwise.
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
 * 补条「换行」: a digit ends `text` before `end`, right there or before a break block (2⏎9⏎. reads
 * as 29.), so a `.` there is a decimal point and no sentence end.
 */
function digitBefore(text: string, end: number): boolean {
  const at = blockStart(text, end);
  if (at <= 0) return false;
  return DIGIT.test(text.slice(previousCodePointStart(text, at), at));
}

/**
 * A cut position of `text`: no ASCII-like token is split there and the character before it cannot
 * be part of an amount hit (an amount hit is a run of amount-alphabet characters, so it never
 * crosses such a position). The start of the text is one.
 */
function isStop(text: string, at: number): boolean {
  if (at <= 0) return true;
  const before = text.slice(previousCodePointStart(text, at), at);
  if (isAmountAlphabet(before)) return false;
  return !TOKEN_CHAR.test(before) || !isTokenAt(text, at);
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

function heldLimit(maxHeld: number | undefined): number {
  if (maxHeld === undefined || !Number.isFinite(maxHeld)) return DEFAULT_MAX_HELD;
  // Below FORCE_AT nothing is held yet, so a smaller limit would only shorten every sentence.
  return Math.max(FORCE_AT, Math.floor(maxHeld));
}

export function createSentenceBuffer(options?: { readonly maxHeld?: number }): SentenceBuffer {
  const maxHeld = heldLimit(options?.maxHeld);
  let buffer = '';
  let size = 0;
  let pendingHigh = '';
  let pendingDot = false;
  // 补条「换行」: the filter's joined-lines reading of the whole run so far (filter.ts readUnit), and
  // the last code point of it that is no white space: whether a line break is read as absent
  // (joinsBreak) and whether a `.` follows a digit come from the filter's own judgement.
  let reading: LineReading = EMPTY_READING;
  let lastContent = '';
  // That code point is a point with no digit right before it in the reading: no decimal point, so
  // in no amount hit (the filter's NUM and numberStart take a point only after a digit), and a break
  // after it is no part of one either (这款是全网最低.⏎可以看看。, 好．⏎).
  let lonePoint = false;
  // The whole buffer is ASCII-like token characters / amount-alphabet characters.
  let allToken = true;
  let allAmount = true;
  // UTF-16 offsets where the trailing run of amount-alphabet characters and the trailing run of
  // token characters start (buffer.length when the last code point is not one).
  let runFrom = 0;
  let tokenFrom = 0;
  // The trailing token run holds amount-alphabet characters only (true when it is empty); kept per
  // code point, so the limit check never looks back over the run.
  let tokenAmount = true;
  // The largest cut position (isStop) below buffer.length, and whether the last code point is an
  // amount-alphabet / token character: kept per code point, so the cut needs no backward scan.
  let lastStop = 0;
  let lastAmount = false;
  let lastToken = false;
  // The last forced-cut check found nothing to cut. Only a code point outside both the alphabet and
  // the token characters can make a later cut possible, so the check waits for one (linear time
  // on a long run such as「 1 2 3」+ letters).
  let stuck = false;
  // 复制 is in the buffer and no 打开X has followed it yet.
  let copyOpen = false;

  const reset = (): void => {
    buffer = '';
    size = 0;
    allToken = true;
    allAmount = true;
    runFrom = 0;
    tokenFrom = 0;
    tokenAmount = true;
    lastStop = 0;
    lastAmount = false;
    lastToken = false;
    stuck = false;
    copyOpen = false;
  };

  /** Appends one code point and keeps the per-code-point state. */
  const append = (ch: string): void => {
    const amount = isAmountAlphabet(ch);
    const token = TOKEN_CHAR.test(ch);
    const at = buffer.length;
    if (at === 0 || (!lastAmount && !(lastToken && token))) lastStop = at;
    buffer += ch;
    size += 1;
    if (allToken && !token) allToken = false;
    if (allAmount && !amount) allAmount = false;
    if (!amount) runFrom = buffer.length;
    if (!token) {
      tokenFrom = buffer.length;
      tokenAmount = true;
    } else if (!amount) {
      tokenAmount = false;
    }
    lastAmount = amount;
    lastToken = token;
  };

  const flush = (out: string[]): void => {
    if (buffer !== '') out.push(buffer);
    reset();
  };

  /** The largest cut position at or before `at` (at < buffer.length). */
  const stopAtOrBefore = (at: number): number => {
    // No cut position lies between lastStop and the end of the buffer.
    if (at >= lastStop) return lastStop;
    let k = at;
    while (k > 0 && !isStop(buffer, k)) k = previousCodePointStart(buffer, k);
    return k;
  };

  /**
   * Where the buffer is cut, at a line break the filter reads as absent and at the forced flush:
   * the start of the trailing amount-alphabet run (with the trailing token, which may still grow,
   * and a trailing start of 打开X / 复制), stepped back to a cut position (isStop: no token split, no
   * amount-alphabet character before it) and back before any hit it would split (an amount hit that
   * ends there too, so a neighbouring amount in the next text still merges into one placeholder).
   * Nothing is cut while 复制 waits for its 打开X. Everything before the cut goes out now.
   */
  const cutPoint = (): number => {
    if (copyOpen) return 0;
    const end = buffer.length;
    let start = Math.min(runFrom, tokenFrom);
    const partial = PARTIAL_AT_END.find((word) => buffer.endsWith(word));
    if (partial !== undefined) start = Math.min(start, end - partial.length);
    if (start >= end) return end;
    let cut = stopAtOrBefore(start);
    let spans: ReturnType<typeof riskSpans> | null = null;
    while (cut > 0) {
      spans ??= riskSpans(buffer);
      let moved = false;
      for (const span of spans) {
        if (span.start < cut && (cut < span.end || (cut === span.end && span.kind === 'amount'))) {
          cut = span.start;
          moved = true;
        }
      }
      if (!moved) break;
      cut = stopAtOrBefore(cut);
    }
    return cut;
  };

  /** Delivers buffer[0, keep) and keeps the rest as the open sentence. */
  const cutAt = (keep: number, out: string[]): void => {
    if (keep <= 0) return;
    out.push(buffer.slice(0, keep));
    const rest = buffer.slice(keep);
    reset();
    for (const ch of rest) append(ch);
    // A cut may have delivered 复制; only an unmatched one in the retained tail holds it.
    const copyStart = buffer.lastIndexOf('复制');
    copyOpen =
      copyStart >= 0 && !COPY_OPEN_ENDS.some((word) => buffer.indexOf(word, copyStart + 2) >= 0);
  };

  const feed = (ch: string, out: string[]): void => {
    if (pendingDot) {
      pendingDot = false;
      if (SPACE.test(ch)) flush(out);
    }
    const linkMark = isLinkMark(buffer, buffer.length, ch);
    const lineBreak = isLineBreak(ch);
    // Read before this code point: the filter reads this break block as absent / the reading has a
    // digit right before this `.` (2⏎9⏎. reads as 29.; 29 . does not; ①. reads as 1.). The reading
    // takes whole code points, as joinLines does (𝟗⏎元 is read as 𝟗元, as 9⏎元 is).
    const joined = lineBreak && joinsBreak(reading) && !lonePoint;
    const afterDigit = reading.gap !== 1 && endsInDigit(lastContent);
    reading = readUnit(reading, ch);
    if (!lineBreak && !isAmountSpace(ch)) {
      lastContent = ch;
      lonePoint = isPoint(ch) && !afterDigit;
    }
    append(ch);
    if (!lastAmount && !lastToken) stuck = false;
    if (SENTENCE_ENDS.has(ch) && !linkMark) {
      // 补条「换行」: a break the filter reads as absent holds the trailing run with it for the next
      // line, which may complete the amount (not after a lone point, which no hit holds); any other
      // sentence end delivers the whole buffer.
      if (joined) cutAt(cutPoint(), out);
      else flush(out);
    } else if (ch === '.' && !afterDigit) {
      pendingDot = true;
    }
    if (buffer.endsWith('复制')) copyOpen = true;
    else if (copyOpen && COPY_OPEN_ENDS.some((word) => buffer.endsWith(word))) copyOpen = false;
    if (size >= FORCE_AT && (allAmount || !allToken)) {
      if (!copyOpen && !allAmount && !stuck) {
        const keep = cutPoint();
        if (keep > 0) cutAt(keep, out);
        else stuck = true;
      }
      // 补条「缓冲上限」: what the forced cut still holds (复制 waiting for 打开X, a trailing
      // amount-alphabet run) goes out at maxHeld. A buffer that ends in an unbroken ASCII-like token
      // with a character outside the amount alphabet waits on whole, so the limit never splits a
      // link or passcode (O(1) per code point while the token grows); a buffer of amount-alphabet
      // characters only, or one whose trailing token is (复制 / 满 + digits), goes out at the limit.
      // This flush ends no sentence (the ≤2 count is untouched).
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
      reading = EMPTY_READING;
      lastContent = '';
      lonePoint = false;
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
 * where the buffer kept a line's tail with the next line (cutPoint); a line break that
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

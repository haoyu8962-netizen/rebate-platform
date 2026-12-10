// OutputGuard (BR-AI-06 filter, sentence buffer and ≤2 sentences; BR-AI-18 output-side review).
// No IO: the review port is injected and timed by its adapter (B3-06b).
import {
  EMPTY_COUNT,
  countStep,
  createSentenceBuffer,
  finalCount,
  hasOpenSentence,
  sentenceEnds,
} from './buffer.ts';
import type { SentenceCount } from './buffer.ts';
import { filterAfter, hasCodeMarker } from './filter.ts';
import type { FilterHit } from './filter.ts';

export const MAX_SENTENCES = 2;

export type ReviewVerdict = 'pass' | 'block' | 'timeout';
export interface SentenceReviewPort {
  review(text: string): Promise<ReviewVerdict>;
}
export type GuardEmit =
  | { readonly kind: 'text'; readonly text: string }
  | {
      readonly kind: 'fixed';
      readonly key: 'agent.refuse.output_blocked' | 'agent.refuse.safety_timeout';
    };
export interface GuardSummary {
  readonly outputFiltered: boolean;
  readonly filterHits: readonly FilterHit[];
  readonly outputTruncated: boolean;
  readonly safety: 'none' | 'blocked' | 'timeout_replaced';
}
export interface OutputGuard {
  push(delta: string): Promise<GuardEmit[]>;
  end(): Promise<GuardEmit[]>;
  readonly stopped: boolean;
  summary(): GuardSummary;
}

const BLOCKED: GuardEmit = { kind: 'fixed', key: 'agent.refuse.output_blocked' };
const TIMED_OUT: GuardEmit = { kind: 'fixed', key: 'agent.refuse.safety_timeout' };
const CONTEXT_UNITS = 96;
const MEANINGLESS = /^[\s\p{P}]*$/u;
// The sentence count's white space (a `.` before it ends the sentence: buffer.ts countStep).
const WHITE_SPACE = /^\s$/u;
// Whole sentences: how often a segment's text is read again after a sentence of only punctuation
// is taken out of it (each round takes at least one out or ends; two is the most a fuzz run needed).
const SETTLE_ROUNDS = 8;

async function reviewSafely(port: SentenceReviewPort, text: string): Promise<ReviewVerdict> {
  try {
    const verdict = await port.review(text);
    return verdict === 'pass' || verdict === 'block' ? verdict : 'timeout';
  } catch {
    // Fail-close (O-G8): a throwing port counts as a timeout.
    return 'timeout';
  }
}

function tailOf(text: string): string {
  if (text.length <= CONTEXT_UNITS) return text;
  let start = text.length - CONTEXT_UNITS;
  const unit = text.charCodeAt(start);
  if (unit >= 0xdc00 && unit <= 0xdfff) start += 1;
  return text.slice(start);
}

/** 补条「禁用词」: the BR-TEXT-13 words found in one piece of model text (none: empty). */
export type BannedWordsPort = (text: string) => readonly string[];

// The characters countStep reads as sentence ends; one the buffer does not end a sentence with
// (sentenceEnds: an ASCII ? or ! in a link, a line break inside one amount) is counted as text.
const COUNTED_ENDS: ReadonlySet<string> = new Set('。！？；!?\n\r');
const NOT_AN_END = 'x';

/**
 * `raw` with every countStep sentence end that the buffer does not judge one read as text. A `.`
 * inside the segment that sentenceEnds does not count (a decimal point after a held break block:
 * 2⏎9⏎. 9元, whose breaks are read as text here) is read as text too, so countStep does not end a
 * sentence on it; the first and the last `.` are left to countStep (its pending dot spans segments).
 */
function asBufferEnds(raw: string, ends: readonly number[]): string {
  const at = new Set(ends);
  let out = '';
  let last = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charAt(i);
    const dot = ch === '.' && i > 0 && i < raw.length - 1;
    if ((!COUNTED_ENDS.has(ch) && !dot) || at.has(i)) continue;
    out += raw.slice(last, i) + NOT_AN_END;
    last = i + 1;
  }
  return out + raw.slice(last);
}

/**
 * Where `segment` splits into sentences before its end: right after each run of sentence ends
 * (sentenceEnds) that more text follows; [] when its only sentence end, if any, is at its end.
 */
function sentenceCuts(segment: string, before: string): number[] {
  const ends = sentenceEnds(segment, before);
  const cuts: number[] = [];
  for (let k = 0; k < ends.length; k += 1) {
    const cut = (ends[k] as number) + 1;
    if (cut < segment.length && ends[k + 1] !== cut) cuts.push(cut);
  }
  return cuts;
}

export function createOutputGuard(deps: {
  readonly review: SentenceReviewPort;
  /**
   * 补条「缓冲上限」(agent.guard.buffer_max_chars): bounds an open sentence, the 复制…打开 wait and
   * the number-tail hold, never splitting a trailing unbroken link or passcode; the buffer's
   * default when absent. The configured floor of 200 is applied where the configuration is read
   * (stream/mount/agent-body.ts bufferMaxChars); a smaller value passed here still takes effect
   * (down to the buffer's own floor of 60). A segment cut at the limit is not a sentence:
   * sentences are counted on the delivered text by its own sentence ends, so it takes none of the
   * ≤2 places.
   */
  readonly bufferMaxChars?: number;
  /**
   * 补条「禁用词」(BR-TEXT-13 through an injected matcher; the guard imports no word list). Absent:
   * nothing is judged and the guard behaves exactly as without it. Present: each segment is judged
   * on its raw text (before the filter) together with the raw tail of its sentence already
   * delivered, so a word cut by a forced flush (at the buffer limit; at 60 with wholeSentences
   * false) is still found, and again on what the user would see: the filtered text this segment would deliver, appended to all the text this run
   * has delivered so far (links and passcodes deleted, amounts replaced: 这款全网 https://… 最低
   * reads as 全网最低; two sentences that only hit joined, 这款全网。最低档…, hit too). So the
   * whole delivered text of a run, judged again, never holds a word. A hit either way drops that
   * segment and every later segment of the same sentence (what went out stays); a throwing
   * matcher counts as a hit. Dropped text is never reviewed and records banned_word together with
   * every hit type the filter finds in it (amount, url, tpwd), a sentence with a word and an amount
   * or link goes whole. A
   * dropped sentence keeps its place among the ≤2 (no third one is sent for it), and a 复制 or
   * 口令 in it still marks the run for later bare passcodes. The run goes on. A dropped sentence
   * ends where the buffer ends a sentence (sentenceEnds: no ? or ! inside a link, no line break
   * inside one amount, read with the raw text before the segment, so a dropped sentence's amount
   * that crosses a line break is dropped whole); what follows that end in the same segment is a
   * new sentence.
   */
  readonly bannedWords?: BannedWordsPort;
  /**
   * BR-AI-06 细则「按句缓冲」(2026-12-04, 一句话到句末才下发). Absent or true: the buffer cuts no
   * sentence before its end or the buffer limit (buffer.ts wholeSentences), so the filter, the
   * banned-word judgement, the ≤2 count and the review each read a whole sentence, and a sentence
   * with a listed word goes unsent whole; a sentence the filter leaves only punctuation of is taken
   * out of its segment (settle). False: the code switch back to the forced flush at 60 code points
   * and the guard as before (no configuration item; for comparison and fallback only).
   */
  readonly wholeSentences?: boolean;
}): OutputGuard {
  const wholeSentences = deps.wholeSentences !== false;
  const buffer = createSentenceBuffer({
    ...(deps.bufferMaxChars === undefined ? {} : { maxHeld: deps.bufferMaxChars }),
    wholeSentences,
  });
  const bannedWords = deps.bannedWords;
  // Raw delivered tail of the open sentence (the last CONTEXT_UNITS code units: room for any
  // listed word with the spaces or punctuation its match normalization removes), and whether that
  // sentence already lost a segment.
  let sentenceRaw = '';
  let dropping = false;
  // 补条「禁用词」: all the text this run has delivered (committed: sent, or held for the review), as
  // the user reads it; the text of each segment is judged appended to it, whole (≤2 sentences).
  let shown = '';
  // 补条「禁用词」: the raw tail (last CONTEXT_UNITS code units) of every segment handled so far,
  // delivered or dropped, so sentenceEnds reads an amount whose first half went earlier.
  let rawBefore = '';
  const hits: FilterHit[] = [];
  let count: SentenceCount = EMPTY_COUNT;
  let context = '';
  let copySeen = false;
  // 补条「跨句口令」: 复制 or 口令 has appeared in this run's text, as the model wrote it (even when
  // the filter deleted it) or as delivered; bare passcodes after it are deleted. rawTail is the
  // last code unit of the previous raw segment, so a marker cut by a forced flush still counts.
  let codeSeen = false;
  let rawTail = '';
  let truncated = false;
  let cutOff = false;
  let stopped = false;
  let ended = false;
  let held: string | null = null;
  let safety: GuardSummary['safety'] = 'none';

  const commit = (text: string, next: SentenceCount): void => {
    count = next;
    const joined = context.slice(-1) + text;
    if (!copySeen && joined.includes('复制')) copySeen = true;
    if (!codeSeen && hasCodeMarker(joined)) codeSeen = true;
    context = tailOf(context + text);
    if (bannedWords !== undefined) shown += text;
  };

  const addHit = (hit: FilterHit): void => {
    if (!hits.includes(hit)) hits.push(hit);
  };

  /** 补条「禁用词」: whether the port finds a word in `text`; a throwing port counts as a hit. */
  const judge = (text: string): boolean => {
    const port = bannedWords;
    if (port === undefined) return false;
    try {
      return port(text).length > 0;
    } catch {
      // Fail-close, as a failing review port (O-G8): an unjudged sentence is not sent.
      return true;
    }
  };

  /**
   * 补条「禁用词」: whether `segment` goes unsent on its raw text: the rest of a dropped sentence, or
   * a word in it together with the raw tail of its sentence already delivered.
   */
  const bannedRaw = (segment: string): boolean => {
    if (bannedWords === undefined) return false;
    if (dropping) return true;
    return judge(sentenceRaw + segment);
  };

  /**
   * 补条「禁用词」: whether `text` (the filtered text `segment` would deliver) holds a word read after
   * all the text delivered so far. Asked after bannedRaw(segment) said no, before sentenceRaw moves
   * on: a text that equals the raw one judged there is not judged again (same verdict).
   */
  const bannedShown = (text: string, segment: string): boolean => {
    if (bannedWords === undefined) return false;
    const seen = shown + text;
    return seen !== sentenceRaw + segment && judge(seen);
  };

  /**
   * 补条「禁用词」: drops a segment of a banned sentence, whatever the filter left of it. 「说明文字
   * ≤2 句」 counts the sentences before the drop, so the dropped text keeps its place: it is counted
   * on its raw text, as the model wrote it (复制这条全网最低的商品口令打开淘宝。 is one sentence even
   * when the filter leaves only 「。」), by the buffer's sentence ends (sentenceEnds: a ? or ! in a
   * link ends nothing). A dropped segment records banned_word and the filter's hit types in the
   * part of it that keeps a place (`hitsOf`: the filter's hit types of a prefix of `raw`). A
   * segment past the ≤2 is cut off unrecorded, as one that is not dropped.
   */
  const dropSegment = (
    raw: string,
    before: string,
    hitsOf: (text: string) => readonly FilterHit[],
  ): null => {
    let state = count;
    let offset = 0;
    for (const ch of asBufferEnds(raw, sentenceEnds(raw, before))) {
      const next = countStep(state, ch);
      if (finalCount(next) > MAX_SENTENCES) {
        truncated = true;
        cutOff = true;
        break;
      }
      state = next;
      offset += ch.length;
    }
    const kept = raw.slice(0, offset);
    if (kept === '' || (MEANINGLESS.test(kept) && !hasOpenSentence(count))) return null;
    for (const hit of hitsOf(kept)) addHit(hit);
    addHit('banned_word');
    count = state;
    dropping = hasOpenSentence(state);
    sentenceRaw = '';
    return null;
  };

  /**
   * 补条「禁用词」: a segment whose first character confirms the pending `.` of the last one as a
   * sentence end (这款是全网最低. 可以看看。) starts a new sentence: the last sentence's drop and its
   * raw tail end there, before this segment is judged. A dropped sentence is closed right there, as
   * one ended by 。 or !, so white space alone after it is not sent (最低.⏎可以看看。). Repeating it
   * on the same segment changes nothing.
   */
  const closePendingDot = (segment: string): void => {
    const first = segment.charAt(0);
    if (count.dot && !count.dotAfterDigit && WHITE_SPACE.test(first)) {
      if (dropping) count = countStep(count, first);
      dropping = false;
      sentenceRaw = '';
    }
  };

  /**
   * Whole sentences: `text`, the filtered text of one segment, without the sentences the
   * filter left only punctuation of. A segment may hold more than one sentence (a line whose number
   * tail was kept with the next line: * https://…/123⏎袖口可调。), and such a sentence is not text:
   * it is not sent and takes none of the ≤2 places, as a segment of only punctuation never did
   * (MEANINGLESS). It goes as such a segment went, with what belongs to no sentence around it: the
   * white space and sentence ends between the sentence before it and itself, and those after it up
   * to the last sentence end (a line break is one) before the next sentence. What follows it then
   * starts as a new segment does, with no line break of the removed line before it: 只要½⏎ and
   * - . ⏎元。 are read as 只要½⏎ and 元。, whose amount the filter finds after the delivered text
   * (the line reading takes ½ as it takes 2: a number tail by its NFKC form). Horizontal space
   * right before the next sentence stays, and a sentence open before this text keeps what closes
   * it. `rest`: the open rest goes too when it is only white space and punctuation (settle asks
   * once the text is settled): everything after the last sentence end that was counted (or after
   * the last sentence taken out) is that rest, so it may hold a `. ` whose white space already
   * closed it without its being counted, and a segment whose raw text ended in a sentence end can
   * end in such a rest once a link is deleted (这款29⏎https://e.com/1. !元。 goes as 这款29⏎见卡片。).
   * The buffer ends a segment in an open sentence after a `.` whose white space starts the next
   * segment, at the buffer's limit, or at the end of the run. After a line that is not held such a
   * rest is a segment of its own and is not sent (MEANINGLESS); after a held line it goes the same
   * way. Left in, it went out before its end was read, was counted when the next segment confirmed
   * it and took the place of the sentence after it (这款很好29⏎...⏎袖口可调。 lost its second
   * sentence; with the line reading by NFKC form a line ending in ½ or ㎡ is held the same way), or
   * was cut off as a third sentence at the end of the run.
   */
  const withoutBareSentences = (text: string, rest = false): string => {
    let state = count;
    let kept = '';
    let from = 0;
    let offset = 0;
    // Where the sentence being read began (its first character that is not white space).
    let openedAt = -1;
    let bare = !hasOpenSentence(count);
    // The last sentence that ended in `text` was taken out.
    let afterBare = false;
    for (const ch of text) {
      const next = countStep(state, ch);
      if (openedAt < 0 && hasOpenSentence(next)) openedAt = offset;
      offset += ch.length;
      if (bare && !MEANINGLESS.test(ch)) bare = false;
      if (next.count === state.count) {
        // A sentence end that ends nothing, right after a sentence that was taken out: goes too.
        if (afterBare && openedAt < 0 && COUNTED_ENDS.has(ch)) from = offset;
        state = next;
        continue;
      }
      // A sentence ended at ch. Bare: taken out with all since the sentence before, not counted.
      afterBare = bare && openedAt >= 0;
      if (afterBare) {
        state = { ...next, count: state.count };
      } else {
        kept += text.slice(from, offset);
        state = next;
      }
      from = offset;
      openedAt = -1;
      bare = true;
    }
    // The open rest is only punctuation: taken out as a bare sentence.
    if (rest && bare && openedAt >= 0) return kept;
    return kept + text.slice(from);
  };

  /**
   * Whole sentences: the filter's result for one segment once no sentence of only
   * punctuation is left in it. Taking such a sentence out puts the text after it right after the
   * text before it (29⏎ and 元包邮。 around a deleted passcode line), so what is left is read by the
   * filter again, as it now follows the delivered text, until nothing changes. An open rest of only
   * punctuation goes last, from the settled text: a unit left behind a sentence taken out is read
   * with the number before it first (29⏎- ⏎%. is 29⏎%. to the filter). Not settled in
   * SETTLE_ROUNDS (never seen): the filter's own result, counted as it stands.
   */
  const settle = (
    filtered: { readonly text: string; readonly hits: readonly FilterHit[] },
    copyIn: boolean,
    codeIn: boolean,
  ): { readonly text: string; readonly hits: readonly FilterHit[] } => {
    let text = filtered.text;
    const found = [...filtered.hits];
    for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
      const without = withoutBareSentences(text);
      if (without === text) return { text: withoutBareSentences(text, true), hits: found };
      const again = filterAfter(context, without, copyIn, codeIn);
      for (const hit of again.hits) if (!found.includes(hit)) found.push(hit);
      text = again.text;
    }
    return filtered;
  };

  /**
   * Filters one raw segment and returns the part that may be delivered, with its count. `rawJudged`:
   * the raw banned-word verdict handle() already took for this segment (asked once). The part that
   * may be delivered is judged once more, appended to the delivered text (bannedShown).
   */
  const prepare = (
    segment: string,
    rawJudged?: boolean,
  ): { text: string; next: SentenceCount } | null => {
    closePendingDot(segment);
    const rawPrev = rawBefore;
    if (bannedWords !== undefined || wholeSentences) rawBefore = tailOf(rawBefore + segment);
    // The filter's reading of this segment, as it follows the delivered text (copySeen and codeSeen
    // as before this segment), for the text, the banned-word judgment and the dropped hit types.
    const copyIn = copySeen;
    const codeIn = codeSeen;
    const filtered = filterAfter(context, segment, copyIn, codeIn);
    const rawDrop = rawJudged ?? bannedRaw(segment);
    // Before any early return: a marker in a segment that is dropped still counts for the run.
    const joinedRaw = rawTail + segment;
    if (!codeSeen && hasCodeMarker(joinedRaw)) codeSeen = true;
    rawTail = segment.slice(-1);
    const drop = (): null => {
      // A 复制 in a banned sentence is delivered nowhere, so commit() never sees it: count it here.
      if (!copySeen && joinedRaw.includes('复制')) copySeen = true;
      // 补条「禁用词」: a dropped segment records the filter's hit types too (its text is sent nowhere),
      // read after the delivered text and after the raw text before it (delivered or dropped), so
      // a hit whose first part went with an earlier dropped segment of the sentence is read whole
      // (券后 | 29.9⏎, cut at the line end by the buffer). Only hits that reach into it count.
      const hitsOf = (text: string): readonly FilterHit[] => {
        const own =
          text === segment ? filtered.hits : filterAfter(context, text, copyIn, codeIn).hits;
        const read = filterAfter(rawPrev, text, copyIn, codeIn).hits;
        return [...own, ...read.filter((hit) => !own.includes(hit))];
      };
      return dropSegment(segment, rawPrev, hitsOf);
    };
    if (rawDrop) return drop();
    const settled = wholeSentences ? settle(filtered, copyIn, codeIn) : filtered;
    const text = settled.text;
    if (MEANINGLESS.test(text) && !hasOpenSentence(count)) {
      for (const hit of settled.hits) addHit(hit);
      if (bannedWords !== undefined) sentenceRaw = '';
      return null;
    }
    let state = count;
    let offset = 0;
    let over = false;
    for (const ch of text) {
      const next = countStep(state, ch);
      if (finalCount(next) > MAX_SENTENCES) {
        over = true;
        break;
      }
      state = next;
      offset += ch.length;
    }
    const kept = text.slice(0, offset);
    const deliverable = kept !== '' && !(MEANINGLESS.test(kept) && !hasOpenSentence(count));
    // 补条「禁用词」: exactly the text that would go, read after all the text delivered before it.
    if (deliverable && bannedShown(kept, segment)) return drop();
    for (const hit of settled.hits) addHit(hit);
    if (over) {
      truncated = true;
      cutOff = true;
    }
    if (!deliverable) return null;
    if (bannedWords !== undefined) {
      const ends = sentenceEnds(segment, rawPrev);
      const last = ends.length === 0 ? -1 : (ends[ends.length - 1] as number);
      const rest = segment.slice(last + 1);
      const before = rest.length < segment.length ? '' : sentenceRaw;
      sentenceRaw = hasOpenSentence(state) ? tailOf(before + rest) : '';
    }
    return { text: kept, next: state };
  };

  const handleOne = async (
    segment: string,
    out: GuardEmit[],
    rawJudged?: boolean,
  ): Promise<void> => {
    const prepared = prepare(segment, rawJudged);
    if (prepared === null) return;
    if (held !== null) {
      held += prepared.text;
      commit(prepared.text, prepared.next);
      return;
    }
    const verdict = await reviewSafely(deps.review, prepared.text);
    if (verdict === 'pass') {
      commit(prepared.text, prepared.next);
      out.push({ kind: 'text', text: prepared.text });
    } else if (verdict === 'block') {
      stopped = true;
      safety = 'blocked';
      out.push(BLOCKED);
    } else {
      held = prepared.text;
      commit(prepared.text, prepared.next);
    }
  };

  /** Everything prepare and commit move: what a dry run (`dryRun`) puts back. */
  const save = () => ({
    count,
    context,
    copySeen,
    codeSeen,
    rawTail,
    rawBefore,
    sentenceRaw,
    dropping,
    shown,
    hits: [...hits],
    truncated,
    cutOff,
  });
  type Saved = ReturnType<typeof save>;
  const load = (saved: Saved): void => {
    count = saved.count;
    context = saved.context;
    copySeen = saved.copySeen;
    codeSeen = saved.codeSeen;
    rawTail = saved.rawTail;
    rawBefore = saved.rawBefore;
    sentenceRaw = saved.sentenceRaw;
    dropping = saved.dropping;
    shown = saved.shown;
    hits.splice(0, hits.length, ...saved.hits);
    truncated = saved.truncated;
    cutOff = saved.cutOff;
  };
  // The hit types as a set: each is recorded once (addHit), in the order the filter met it, and
  // that order differs between one segment and its sentences read one by one (券后(AbCd1234Ef)29⏎
  // 袖口可调 https://e.com/a 。: the whole segment meets the passcode and the link before the amount
  // the passcode hid, its sentences the passcode, the amount, then the link). The other items are
  // values whose order is their content (texts, tails) or single flags and counts.
  const sameHits = (a: readonly FilterHit[], b: readonly FilterHit[]): boolean =>
    a.length === b.length && a.every((hit) => b.includes(hit));
  const sameState = (a: Saved, b: Saved): boolean =>
    a.count.count === b.count.count &&
    a.count.open === b.count.open &&
    a.count.dot === b.count.dot &&
    a.count.dotAfterDigit === b.count.dotAfterDigit &&
    a.count.previous === b.count.previous &&
    a.context === b.context &&
    a.copySeen === b.copySeen &&
    a.codeSeen === b.codeSeen &&
    a.rawTail === b.rawTail &&
    a.rawBefore === b.rawBefore &&
    a.sentenceRaw === b.sentenceRaw &&
    a.dropping === b.dropping &&
    a.shown === b.shown &&
    sameHits(a.hits, b.hits) &&
    a.truncated === b.truncated &&
    a.cutOff === b.cutOff;

  /**
   * The text `pieces` would deliver, handled one after another as handleOne handles them with every
   * review passing, and the state they would leave; the state is put back before it returns.
   */
  const dryRun = (pieces: readonly string[]): { readonly text: string; readonly after: Saved } => {
    const start = save();
    let text = '';
    for (const piece of pieces) {
      if (cutOff) break;
      const prepared = prepare(piece);
      if (prepared === null) continue;
      commit(prepared.text, prepared.next);
      text += prepared.text;
    }
    const after = save();
    load(start);
    return { text, after };
  };

  /**
   * Whole sentences: whether the sentences of `segment` (`pieces`, cut at its sentence ends) stand
   * on their own, so each may be filtered, judged, reviewed and delivered by itself. The buffer
   * keeps a line whose tail may be the first half of an amount with the next line (尺码可选29⏎袖口
   * 可调。); when the filter reads no amount across the break, the two lines are two sentences.
   * They stand on their own when handling them one after another delivers, with every review
   * passing, exactly the text the whole segment delivers and leaves the same state (sentence count,
   * hit types as a set, filter context, the 复制 / 口令 marks, the banned-word tails). An amount
   * read across the break (只要29⏎元包邮。; 只要29⏎￥AbCd1234Ef￥⏎元包邮。 once the passcode line is
   * gone), a punctuation sentence taken out of the whole segment, or anything else that reads
   * differently keeps the segment whole, reviewed once, as before.
   */
  const standAlone = (segment: string, pieces: readonly string[]): boolean => {
    const whole = dryRun([segment]);
    const split = dryRun(pieces);
    return whole.text === split.text && sameState(whole.after, split.after);
  };

  const handlePieces = async (pieces: readonly string[], out: GuardEmit[]): Promise<void> => {
    for (const piece of pieces) {
      await handleOne(piece, out);
      if (stopped || cutOff) return;
    }
  };

  /**
   * A segment that holds a sentence end before its end (the buffer kept a line's number tail with
   * the next line: 券后29.9⏎这款不错。) is handled sentence by sentence, each sentence judged,
   * filtered, reviewed and delivered on its own (a sentence that passes goes out even when the one
   * after it is blocked), when
   * - 补条「禁用词」: it is dropped, as the rest of a banned sentence or for a word of its own: a
   *   banned sentence is dropped only up to its sentence end; or
   * - whole sentences: its sentences stand on their own (standAlone).
   * Otherwise it goes whole, reviewed once.
   */
  const handle = async (segment: string, out: GuardEmit[]): Promise<void> => {
    if (stopped || cutOff) return;
    const cuts =
      bannedWords !== undefined || wholeSentences ? sentenceCuts(segment, rawBefore) : [];
    if (cuts.length === 0) {
      await handleOne(segment, out);
      return;
    }
    const pieces: string[] = [];
    let from = 0;
    for (const cut of [...cuts, segment.length]) {
      pieces.push(segment.slice(from, cut));
      from = cut;
    }
    let rawJudged: boolean | undefined;
    if (bannedWords !== undefined) {
      closePendingDot(segment);
      // The whole segment's filtered text after the delivered text: a word, sentence by sentence
      // (each sentence is judged again on its own text, with its own raw tail); no word, its
      // delivered part is judged again in prepare.
      const whole = filterAfter(context, segment, copySeen, codeSeen).text;
      if (bannedRaw(segment) || bannedShown(whole, segment)) {
        await handlePieces(pieces, out);
        return;
      }
      rawJudged = false;
    }
    if (wholeSentences && standAlone(segment, pieces)) {
      await handlePieces(pieces, out);
      return;
    }
    await handleOne(segment, out, rawJudged);
  };

  const pushNow = async (delta: string): Promise<GuardEmit[]> => {
    const out: GuardEmit[] = [];
    if (ended || stopped) return out;
    for (const segment of buffer.push(delta)) {
      await handle(segment, out);
      if (stopped) break;
    }
    return out;
  };

  const endNow = async (): Promise<GuardEmit[]> => {
    const out: GuardEmit[] = [];
    if (ended || stopped) return out;
    ended = true;
    for (const segment of buffer.end()) {
      await handle(segment, out);
      if (stopped) return out;
    }
    if (held !== null) {
      const text = held;
      held = null;
      const verdict = await reviewSafely(deps.review, text);
      if (verdict === 'pass') {
        out.push({ kind: 'text', text });
      } else if (verdict === 'block') {
        stopped = true;
        safety = 'blocked';
        out.push(BLOCKED);
      } else {
        safety = 'timeout_replaced';
        out.push(TIMED_OUT);
      }
    }
    return out;
  };

  // push / end run one at a time even when the caller does not await (sentence count, context
  // and copySeen always advance in delta order).
  let queue: Promise<unknown> = Promise.resolve();
  const serial = (step: () => Promise<GuardEmit[]>): Promise<GuardEmit[]> => {
    const run = queue.then(step);
    queue = run.catch(() => undefined);
    return run;
  };

  return {
    push(delta) {
      return serial(() => pushNow(delta));
    },
    end() {
      return serial(endNow);
    },
    get stopped() {
      return stopped;
    },
    summary() {
      return {
        outputFiltered: hits.length > 0,
        filterHits: [...hits],
        outputTruncated: truncated,
        safety,
      };
    },
  };
}

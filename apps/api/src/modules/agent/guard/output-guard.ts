// OutputGuard (BR-AI-06 filter, sentence buffer and ≤2 sentences; BR-AI-18 output-side review).
// No IO: the review port is injected and timed by its adapter (B3-06b).
import {
  EMPTY_COUNT,
  countStep,
  createSentenceBuffer,
  finalCount,
  hasOpenSentence,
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
// Counted, never sent: the content of a dropped sentence that the filter deleted (any character
// other than white space, a sentence end, a `.` or a digit opens the sentence and nothing else).
const DROPPED_CONTENT = '\u{FFFC}';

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

const SENTENCE_END_CHARS: ReadonlySet<string> = new Set('。！？；!?\n\r');

/** The part of `text` after its last sentence end (all of it when it has none). */
function afterLastEnd(text: string): string {
  for (let i = text.length - 1; i >= 0; i -= 1) {
    if (SENTENCE_END_CHARS.has(text.charAt(i))) return text.slice(i + 1);
  }
  return text;
}

export function createOutputGuard(deps: {
  readonly review: SentenceReviewPort;
  /**
   * 补条「缓冲上限」(agent.guard.buffer_max_chars): bounds the 复制…打开 wait and the number-tail
   * hold, never splitting a trailing unbroken link or passcode; the buffer's default when absent.
   * A segment cut at the limit is not a sentence: sentences are counted on the delivered text by
   * its own sentence ends, so (like the forced flush at 60) it takes none of the ≤2 places.
   */
  readonly bufferMaxChars?: number;
  /**
   * 补条「禁用词」(BR-TEXT-13 through an injected matcher; the guard imports no word list). Absent:
   * nothing is judged and the guard behaves exactly as without it. Present: each segment is judged
   * on its raw text (before the filter) together with the raw tail of its sentence already
   * delivered, so a word cut by the forced flush at 60 is still found. A hit drops that segment
   * and every later segment of the same sentence (what went out stays); dropped text is never
   * reviewed and records banned_word, a sentence with a word and an amount or link goes whole. A
   * dropped sentence keeps its place among the ≤2 (no third one is sent for it), and a 复制 or
   * 口令 in it still marks the run for later bare passcodes. The run goes on.
   */
  readonly bannedWords?: BannedWordsPort;
}): OutputGuard {
  const buffer = createSentenceBuffer(
    deps.bufferMaxChars === undefined ? undefined : { maxHeld: deps.bufferMaxChars },
  );
  const bannedWords = deps.bannedWords;
  // Raw delivered tail of the open sentence (the last CONTEXT_UNITS code units: room for any
  // listed word with the spaces or punctuation its match normalization removes), and whether that
  // sentence already lost a segment.
  let sentenceRaw = '';
  let dropping = false;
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
  };

  const addHit = (hit: FilterHit): void => {
    if (!hits.includes(hit)) hits.push(hit);
  };

  /** 补条「禁用词」: whether `segment` goes unsent because its sentence holds a banned word. */
  const banned = (segment: string): boolean => {
    if (bannedWords === undefined) return false;
    if (dropping) return true;
    try {
      return bannedWords(sentenceRaw + segment).length > 0;
    } catch {
      // Fail-close, as a failing review port (O-G8): an unjudged sentence is not sent.
      return true;
    }
  };

  /**
   * 补条「禁用词」: drops a segment of a banned sentence, whatever the filter left of it. 「说明文字
   * ≤2 句」 counts the sentences before the drop, so the dropped text keeps its place: it is counted
   * on the filtered text, and when the filter deleted all of its content (复制这条全网最低的商品口令
   * 打开淘宝。→「。」) a stand-in for that content is counted where it stood (before the first
   * character other than white space), so the raw sentence still takes its place. A segment that
   * is only white space or punctuation as written (a line break the forced flush at 60 sent alone)
   * had no content to stand in for: it is counted as it is, so its line break ends the sentence. A
   * segment past the ≤2 is cut off unrecorded, as one that is not dropped.
   */
  const dropSegment = (raw: string, text: string): null => {
    let counted = text;
    if (MEANINGLESS.test(text) && !MEANINGLESS.test(raw)) {
      const at = text.length - text.trimStart().length;
      counted = text.slice(0, at) + DROPPED_CONTENT + text.slice(at);
    }
    let state = count;
    let offset = 0;
    for (const ch of counted) {
      const next = countStep(state, ch);
      if (finalCount(next) > MAX_SENTENCES) {
        truncated = true;
        cutOff = true;
        break;
      }
      state = next;
      offset += ch.length;
    }
    const kept = counted.slice(0, offset);
    if (kept === '' || (MEANINGLESS.test(kept) && !hasOpenSentence(count))) return null;
    addHit('banned_word');
    count = state;
    dropping = hasOpenSentence(state);
    sentenceRaw = '';
    return null;
  };

  /** Filters one raw segment and returns the part that may be delivered, with its count. */
  const prepare = (segment: string): { text: string; next: SentenceCount } | null => {
    // 补条「禁用词」: a segment whose first character confirms the pending `.` of the last one as
    // a sentence end (这款是全网最低. 可以看看。) starts a new sentence: the last sentence's drop and
    // its raw tail end there, before this segment is judged. A dropped sentence is closed right
    // there, as one ended by 。 or !, so white space alone after it is not sent (最低.⏎可以看看。).
    const first = segment.charAt(0);
    if (count.dot && !count.dotAfterDigit && WHITE_SPACE.test(first)) {
      if (dropping) count = countStep(count, first);
      dropping = false;
      sentenceRaw = '';
    }
    const drop = banned(segment);
    const filtered = filterAfter(context, segment, copySeen, codeSeen);
    // Before any early return: a marker in a segment that is dropped still counts for the run.
    const joinedRaw = rawTail + segment;
    if (!codeSeen && hasCodeMarker(joinedRaw)) codeSeen = true;
    // A 复制 in a banned sentence is delivered nowhere, so commit() never sees it: count it here.
    if (drop && !copySeen && joinedRaw.includes('复制')) copySeen = true;
    rawTail = segment.slice(-1);
    // A dropped segment's own filter hits are not recorded: none of its text is sent at all.
    if (!drop) for (const hit of filtered.hits) addHit(hit);
    const text = filtered.text;
    if (drop) return dropSegment(segment, text);
    if (MEANINGLESS.test(text) && !hasOpenSentence(count)) {
      if (bannedWords !== undefined) sentenceRaw = '';
      return null;
    }
    let state = count;
    let offset = 0;
    for (const ch of text) {
      const next = countStep(state, ch);
      if (finalCount(next) > MAX_SENTENCES) {
        truncated = true;
        cutOff = true;
        break;
      }
      state = next;
      offset += ch.length;
    }
    const kept = text.slice(0, offset);
    if (kept === '' || (MEANINGLESS.test(kept) && !hasOpenSentence(count))) return null;
    if (bannedWords !== undefined) {
      const rest = afterLastEnd(segment);
      const before = rest.length < segment.length ? '' : sentenceRaw;
      sentenceRaw = hasOpenSentence(state) ? tailOf(before + rest) : '';
    }
    return { text: kept, next: state };
  };

  const handle = async (segment: string, out: GuardEmit[]): Promise<void> => {
    if (stopped || cutOff) return;
    const prepared = prepare(segment);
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

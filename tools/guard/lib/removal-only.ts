// Whether a frozen test block changed by removing whole statements only (CT-06zzzzzzzt, D10-3873
// / D10-3874, patch 1 D10-3884, patch 2 D10-3899, patch 3 D10-3947): the machine check behind an
// evidence rule_change record's `removal_check` (tools/ci/evidence-check.ts
// modifyRecordProblems). A block whose change only takes whole statements away may prove its
// point by the control "the merge-base block on the head implementation is red" instead of a
// killed mutant; anything else needs mutation killed. No statement parsing: tokens, brackets and one-token look-backs only.
//
// - Tokens (①): test-blocks.ts tokenize (comments are no tokens; a string, template, regular
//   expression or number literal is one token, compared by kind and exact text). A number with a
//   signed exponent, which tokenize cuts in three (`1e`, `-`, `9`), is joined back into one token
//   when the three stand together (no space or comment between them) and the first is a decimal
//   mantissa ending in `e` / `E` (`0x1e-9`, a subtraction, stays three). A side the lexer cannot
//   read, or whose brackets do not balance, is refused (⑦).
// - Pieces: each side is cut after every `;`, `{` and `}`; which `{` is a body and which an
//   object literal is not asked.
// - The head's pieces, the added `void <identifier>;` statements left out (④: exactly those three
//   tokens, in a statement list, the identifier one the merge-base block names; `void` of anything
//   else stays and is compared), must be merge-base pieces, token for token, in their order (②).
//   An alignment pairs each such head piece with a merge-base piece that is equal and starts at
//   the same bracket depth (the brackets open around its first token, counted over all of that
//   side's tokens; removing whole statements leaves a kept piece's depth as it was, so this is a
//   necessary condition, no loosening), keeping the order (patch 3: no reordering, no pairing
//   out of order). The block only removes when some such alignment leaves every run of
//   merge-base pieces it does not pair a run of whole units (below); it is searched piece by
//   piece (the set of merge-base positions reachable after each head piece, the runs' verdicts
//   remembered by their bounds: polynomial, no backtracking). When there is none, the problems
//   named are those of the greedy alignment from the left (each head piece with the first equal
//   merge-base piece at its depth not yet passed): a head piece with no such merge-base piece is
//   named, and so is every run it leaves that is no run of whole units.
// - A run of merge-base pieces left unaligned must split into whole units (③): from the
//   run's first piece on, pieces are taken until the brackets of all the unit's tokens balance
//   (never closing a bracket the unit did not open: a `for (;;)` head cut by its `;` is not
//   whole on its own) at a piece ending in `;` or `}`; a following piece of the run that cannot
//   start a statement (`;`, `)`, `else`, `catch`, `finally`, the `while` of a `do {…}`, …) is
//   taken too (the statement's closing piece); a unit that ends at the `}` of a `do` body is
//   refused (its `while (…);` is not removed with it), and so is one the head keeps a closing
//   piece of right after it: the kept token after the unit must be `}`, or one that can start a
//   statement there (after `;` as below; after the unit's `}` an identifier that is no
//   continuation word, and — only when that `}` closes a `{` whose one token before it is `)`,
//   try, else or finally, a statement's block or a function's body — also a literal, `(`, `[` or
//   a prefix operator; never a `{`, and nothing else after a `}` that closes an object literal, a
//   type, an arrow's body and the like). Each unit must start a statement: the innermost
//   bracket around it is none or a `{` whose one token before it is `)`, `=>`, try, else, do or
//   finally (patch 2: a `{` after `(`, `,`, `:`, `=`, `[`, return, a type `): T`, or with no token
//   before it opens no statement list, so nothing inside it is removed this way; the look-back
//   is that one token, applied to the `{` around every removed unit), and its first token is one
//   a statement can start with after the token before it (after `}` only an identifier that is no
//   continuation word such as else / catch / finally / as / in / instanceof; after `;` or `{`
//   also a literal, `(`, `[`, `{` or a prefix operator; nothing after the `}` of a `do` body). A
//   unit starting with a label (`<identifier> :`) or with case / default is refused, and so is a
//   unit holding anywhere a token `do` whose next token is no `{` (a `do` without braces, as in
//   `if (c) do x(); while (d);`, cannot be told from its `while` by tokens; a property named do
//   counts too: wrong-refusal direction); so is a unit holding a token return / throw / break /
//   continue anywhere, inside a nested function or a template's `${…}` too, as a property name
//   too (⑥, patch 1: wrong-refusal direction).
// - The row of a block located row by row (⑤): compareModifiedBlocks appends to an `.each` /
//   `.for` row's block `\n// .each row <k> of <n>: <the row's raw text>` and to a for…of row's
//   `\n// for…of row <k> of <n>: <the row's raw text>`. That tail — from the first such line whose
//   text before it reads as whole tokens with balanced brackets, to the end — is cut off on both
//   sides; its head (kind, k, n) must be the same character for character and the row's raw text
//   the same token for token (comments left out; nothing added, removed, changed or moved).
//
// Known limits (the backstops are the red control itself, the owner label and the rule-test
// review, which lists every removed statement that is no assertion): removing a whole statement
// that arranges (a setup, an await, a mock, a declaration shadowing an outer name) makes the
// kept assertions run on another arrangement — D10-3874's reason holds for which statements
// run, not for the values they see; `void <identifier>;` may throw (a name not declared at that
// point) or run a getter of the global object; after a merge-base statement written without its
// `;` (prettier writes it here, D10-3939), removing the next statement can join that one to the
// kept one after it — not checked; the `}` of a function expression follows `)` like a block's,
// so removing `x = function () {…}` from `x = function () {…}(args);` (or `[k]`, a tagged
// template, `- y`) keeps the rest as a statement of its own — the kept tokens are evaluated as
// before, the function (no jump in it) is no longer called and x no longer assigned.
//
// Node built-ins and test-blocks.ts only; a pure function.

import { tokenize } from './test-blocks.ts';
import type { Token } from './token.ts';

/** A decimal mantissa that tokenize ended at an exponent's sign (`1e`, `1.5E`, `.5e`). */
const MANTISSA_E = /^(?:[0-9][0-9_]*(?:\.[0-9_]*)?|\.[0-9][0-9_]*)[eE]$/;
const EXPONENT_DIGITS = /^[0-9][0-9_]*$/;
/** The line compareModifiedBlocks appends to a block located row by row (see the header). */
const ROW_TAG = /\n\/\/ (?:\.each|for…of) row [1-9][0-9]* of [1-9][0-9]*: /y;
const JUMPS = new Set(['return', 'throw', 'break', 'continue']);
/** The words whose following `{` opens a block (besides `)` and `=>`; patch 2). */
const BLOCK_WORDS = new Set(['try', 'else', 'do', 'finally']);
const DO = new Set(['do']);
/** Identifiers that continue a statement or a clause rather than start one. */
const NOT_START = new Set([
  'else',
  'catch',
  'finally',
  'case',
  'default',
  'as',
  'satisfies',
  'in',
  'instanceof',
  'of',
  'from',
  'extends',
  'implements',
]);
/** Punctuators a statement may start with after `;` or `{`. */
const START_PUNCT = new Set(['(', '[', '{', '!', '~', '+', '-', '++', '--']);
/** Words that are no plain identifier after `void`. */
const RESERVED = new Set([
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'let',
  'new',
  'null',
  'return',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);
const CLOSERS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

/** A side read: its tokens, bracket matches, the innermost open bracket around each token. */
type Side = {
  tokens: Token[];
  /** Index of the matching bracket of a bracket token, else -1. */
  match: number[];
  /** Index of the innermost open bracket around token i (-1: none). */
  around: number[];
  /** How many brackets are open around token i (a bracket and its match: the same). */
  depth: number[];
  /** The pieces: [first, last] token indexes, cut after every `;`, `{` and `}`. */
  pieces: [number, number][];
};

function punct(t: Token | undefined, ...texts: string[]): boolean {
  return t !== undefined && t.kind === 'punct' && texts.includes(t.text);
}

function word(t: Token | undefined, words: ReadonlySet<string>): boolean {
  return t !== undefined && t.kind === 'id' && words.has(t.text);
}

/** A token's text with its line breaks written `\n`. */
function oneLine(text: string): string {
  return text.replace(/\r\n|[\n\r\u2028\u2029]/g, '\\n');
}

/**
 * The tokens with each number of a signed exponent joined back into one token: `1e`, `+` / `-`,
 * digits, with nothing between them in the source (see the header).
 */
function joinExponents(tokens: readonly Token[]): Token[] {
  const out: Token[] = [];
  for (let k = 0; k < tokens.length; k += 1) {
    const t = tokens[k] as Token;
    const sign = tokens[k + 1];
    const digits = tokens[k + 2];
    if (
      t.kind === 'num' &&
      MANTISSA_E.test(t.text) &&
      sign !== undefined &&
      punct(sign, '+', '-') &&
      sign.gap === '' &&
      digits?.kind === 'num' &&
      EXPONENT_DIGITS.test(digits.text) &&
      digits.gap === ''
    ) {
      out.push({ ...t, text: `${t.text}${sign.text}${digits.text}` });
      k += 2;
      continue;
    }
    out.push(t);
  }
  return out;
}

/** The tokens of a source, signed exponents joined; null when the lexer cannot read it. */
function tokensOf(source: string): Token[] | null {
  try {
    return joinExponents(tokenize(source));
  } catch {
    return null;
  }
}

/** The side read (see Side), or why it cannot be read. */
function readSide(source: string): Side | string {
  let tokens: Token[];
  try {
    tokens = joinExponents(tokenize(source));
  } catch (error) {
    return `cannot be read as tokens (${error instanceof Error ? error.message : String(error)})`;
  }
  const match = new Array<number>(tokens.length).fill(-1);
  const around = new Array<number>(tokens.length).fill(-1);
  const depth = new Array<number>(tokens.length).fill(0);
  const stack: number[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i] as Token;
    const opener = t.kind === 'punct' ? CLOSERS[t.text] : undefined;
    if (opener !== undefined) {
      const open = stack.pop();
      if (open === undefined || tokens[open]?.text !== opener) {
        return `has brackets that do not balance (an unmatched "${t.text}")`;
      }
      match[open] = i;
      match[i] = open;
    }
    around[i] = stack[stack.length - 1] ?? -1;
    depth[i] = stack.length;
    if (punct(t, '(', '[', '{')) stack.push(i);
  }
  if (stack.length > 0) return 'has brackets that do not balance (a bracket is never closed)';
  const pieces: [number, number][] = [];
  let from = 0;
  tokens.forEach((t, i) => {
    if (punct(t, ';', '{', '}')) {
      pieces.push([from, i]);
      from = i + 1;
    }
  });
  if (from < tokens.length) pieces.push([from, tokens.length - 1]);
  return { tokens, match, around, depth, pieces };
}

/** The tokens first..last of a side joined by one space, on one line. */
function textOf(side: Side, first: number, last: number): string {
  return side.tokens
    .slice(first, last + 1)
    .map((t) => oneLine(t.text))
    .join(' ');
}

function samePiece(
  a: Side,
  [af, al]: [number, number],
  b: Side,
  [bf, bl]: [number, number],
): boolean {
  if (al - af !== bl - bf) return false;
  for (let k = 0; k <= al - af; k += 1) {
    const x = a.tokens[af + k];
    const y = b.tokens[bf + k];
    if (x === undefined || y === undefined || x.kind !== y.kind || x.text !== y.text) return false;
  }
  return true;
}

/**
 * Why token i stands in no statement list (null when it does): the innermost bracket around it
 * is none, or a `{` whose one token before it is `)`, `=>`, try, else, do or finally (patch 2).
 */
function listProblem(side: Side, i: number): string | null {
  const open = side.around[i] ?? -1;
  if (open < 0) return null;
  const brace = side.tokens[open];
  if (!punct(brace, '{')) {
    return `it stands inside "${brace?.text ?? ''}…", not in a block's statement list`;
  }
  const before = side.tokens[open - 1];
  if (before === undefined) {
    return 'the "{" around it has no token before it (only a "{" after ")", "=>", try, else, do or finally is taken for a block)';
  }
  if (punct(before, ')', '=>') || word(before, BLOCK_WORDS)) return null;
  return `the "{" around it follows "${oneLine(before.text)}" (only a "{" after ")", "=>", try, else, do or finally is taken for a block)`;
}

/**
 * Token i can start a statement right after token prev (-1: none): see the header. Used for the
 * first token of a removed unit, for the piece after one, and around an added void.
 */
function startsAfter(side: Side, i: number, prev: number): boolean {
  const t = side.tokens[i];
  if (t === undefined) return false;
  const p = prev >= 0 ? side.tokens[prev] : undefined;
  if (punct(p, '}')) {
    // Only `while` follows the `}` of a `do` body.
    if (side.tokens[(side.match[prev] ?? 0) - 1]?.text === 'do') return false;
    return t.kind === 'id' && !NOT_START.has(t.text);
  }
  if (p !== undefined && !punct(p, ';', '{')) return false;
  if (t.kind === 'id') return !NOT_START.has(t.text);
  if (t.kind === 'str' || t.kind === 'num' || t.kind === 'tpl' || t.kind === 're') return true;
  return t.kind === 'punct' && START_PUNCT.has(t.text);
}

/**
 * The kept token after a removed unit ending at token last can start a statement there (see the
 * header): `}`, or what startsAfter takes after the unit's `;`; after the unit's `}` an
 * identifier that is no continuation word, and a literal, `(`, `[` or a prefix operator (never
 * `{`) only when that `}` closes a `{` right after `)`, try, else or finally. A `do` body's `}` is
 * refused before this is asked.
 */
function keptStartsAfter(side: Side, last: number): boolean {
  const t = side.tokens[last + 1];
  if (t === undefined || punct(t, '}')) return true;
  if (!punct(side.tokens[last], '}')) return startsAfter(side, last + 1, last);
  if (t.kind === 'id') return !NOT_START.has(t.text);
  const before = side.tokens[(side.match[last] ?? -1) - 1];
  if (!punct(before, ')') && !word(before, BLOCK_WORDS)) return false;
  if (t.kind === 'str' || t.kind === 'num' || t.kind === 'tpl' || t.kind === 're') return true;
  return t.kind === 'punct' && t.text !== '{' && START_PUNCT.has(t.text);
}

/** The tokens hold return / throw / break / continue, a template's `${…}` included. */
function holdsJump(tokens: readonly Token[]): boolean {
  return tokens.some((t) => word(t, JUMPS) || (t.inner !== undefined && holdsJump(t.inner)));
}

/**
 * The problems of a run of merge-base pieces s..e the head leaves out: it must split into whole
 * units, each a statement (see the header), holding no jump and no label.
 */
function runProblems(side: Side, s: number, e: number): string[] {
  const { tokens, pieces } = side;
  const problems: string[] = [];
  let u = s;
  while (u <= e) {
    const start = (pieces[u] as [number, number])[0];
    let depth = 0;
    let v = u;
    let end = -1;
    let broken = false;
    for (;;) {
      const [from, to] = pieces[v] as [number, number];
      for (let k = from; k <= to && !broken; k += 1) {
        const t = tokens[k];
        if (punct(t, '(', '[', '{')) depth += 1;
        else if (punct(t, ')', ']', '}')) {
          depth -= 1;
          if (depth < 0) broken = true;
        }
      }
      if (broken) break;
      if (depth === 0 && punct(tokens[to], ';', '}')) {
        // The statement's closing pieces: what cannot start a statement goes with it.
        const next = pieces[v + 1];
        if (v < e && next !== undefined && !startsAfter(side, next[0], to)) {
          v += 1;
          continue;
        }
        end = v;
        break;
      }
      if (v === e) break;
      v += 1;
    }
    const last = (pieces[end >= 0 ? end : Math.min(v, e)] as [number, number])[1];
    const text = textOf(side, start, last);
    if (end < 0) {
      problems.push(
        `merge-base tokens the head leaves out are no whole statements (only whole statements, brackets balanced over the statement, may be removed): ${text}`,
      );
      return problems;
    }
    const why: string[] = [];
    const list = listProblem(side, start);
    if (list !== null) why.push(list);
    else if (!startsAfter(side, start, start - 1)) {
      why.push(
        `it does not start a statement after "${oneLine(tokens[start - 1]?.text ?? '')}" (a removal must start at the start of a statement)`,
      );
    }
    const head = tokens[start];
    if (head?.kind === 'id' && punct(tokens[start + 1], ':')) {
      why.push(`it is labelled "${head.text} :"`);
    }
    // A token `do` anywhere in the unit whose next token is no `{` (a do without braces).
    let at = start;
    while (at <= last && !(word(tokens[at], DO) && !punct(tokens[at + 1], '{'))) at += 1;
    if (at <= last) {
      why.push('a do statement is removed whole only with its body in braces');
    }
    // Its closing pieces go with it: a unit ending at the `}` of a do body leaves its
    // `while (…);` behind; a kept piece after the unit that cannot start a statement there
    // (else, catch, finally, a lone `;`, …) closes the removed statement.
    const kept = tokens[last + 1];
    if (punct(tokens[last], '}') && tokens[(side.match[last] ?? -1) - 1]?.text === 'do') {
      why.push('its do body is removed without the while (…); that closes the do statement');
    } else if (kept !== undefined && !keptStartsAfter(side, last)) {
      const tail = pieces.find(([from, to]) => from <= last + 1 && last + 1 <= to) ?? [
        last + 1,
        last + 1,
      ];
      why.push(
        `the kept "${textOf(side, tail[0], tail[1])}" after it cannot start a statement there, so it closes the removed statement (a statement is removed with its closing pieces)`,
      );
    }
    if (holdsJump(tokens.slice(start, last + 1))) {
      why.push(
        'it holds return / throw / break / continue (removing it changes which kept statements run)',
      );
    }
    if (why.length > 0) {
      problems.push(`a removed merge-base statement is refused (${why.join('; ')}): ${text}`);
    }
    u = end + 1;
  }
  return problems;
}

/**
 * The head piece is an added `void <identifier>;` statement (④): those three tokens exactly, the
 * identifier one of `names`, standing in a statement list where a statement can start and the
 * token after it can follow the token before it.
 */
function addedVoid(side: Side, [from, to]: [number, number], names: ReadonlySet<string>): boolean {
  const [v, name, semi] = side.tokens.slice(from, to + 1);
  return (
    to - from === 2 &&
    v?.kind === 'id' &&
    v.text === 'void' &&
    name?.kind === 'id' &&
    !RESERVED.has(name.text) &&
    names.has(name.text) &&
    punct(semi, ';') &&
    listProblem(side, from) === null &&
    startsAfter(side, from, from - 1) &&
    (to + 1 >= side.tokens.length ||
      punct(side.tokens[to + 1], '}') ||
      startsAfter(side, to + 1, from - 1))
  );
}

/**
 * Some order-keeping alignment pairs every head piece but the added voids with an equal merge-base
 * piece at the same depth and leaves only runs of whole units (runProblems empty) unpaired
 * (patch 3). `reach` holds the merge-base pieces from which the next head piece may be paired;
 * a run's verdict is remembered by its bounds, so the search is polynomial.
 */
function someAlignment(b: Side, a: Side, names: ReadonlySet<string>): boolean {
  const n = b.pieces.length;
  const verdicts = new Map<number, boolean>();
  const whole = (s: number, e: number): boolean => {
    if (s > e) return true;
    const key = s * n + e;
    let verdict = verdicts.get(key);
    if (verdict === undefined) {
      verdict = runProblems(b, s, e).length === 0;
      verdicts.set(key, verdict);
    }
    return verdict;
  };
  let reach = new Set<number>([0]);
  for (const piece of a.pieces) {
    if (addedVoid(a, piece, names)) continue;
    const depth = a.depth[piece[0]];
    const equal: number[] = [];
    b.pieces.forEach((other, k) => {
      if (samePiece(b, other, a, piece) && b.depth[other[0]] === depth) equal.push(k);
    });
    const next = new Set<number>();
    for (const j of reach) {
      for (const k of equal) {
        if (k >= j && !next.has(k + 1) && whole(j, k - 1)) next.add(k + 1);
      }
    }
    if (next.size === 0) return false;
    reach = next;
  }
  for (const j of reach) if (whole(j, n - 1)) return true;
  return false;
}

/** The source reads as whole tokens with balanced brackets. */
function readsWhole(source: string): boolean {
  return typeof readSide(source) !== 'string';
}

/**
 * A block's text split into the block itself and the row line compareModifiedBlocks appended
 * (`row` empty when there is none): the first row line whose text before it reads whole.
 */
function splitRow(text: string): { block: string; row: string } {
  const tag = new RegExp(ROW_TAG.source, 'y');
  for (let at = text.indexOf('\n// '); at >= 0; at = text.indexOf('\n// ', at + 1)) {
    tag.lastIndex = at;
    if (!tag.test(text)) continue;
    const block = text.slice(0, at);
    if (readsWhole(block)) return { block, row: text.slice(at) };
  }
  return { block: text, row: '' };
}

/**
 * The row lines (splitRow) of both sides name the same row with the same data: the head of the
 * line character for character, the row's raw text token for token (⑤).
 */
function sameRow(a: string, b: string): boolean {
  if (a === b) return true;
  const head = (row: string): string | undefined => new RegExp(ROW_TAG.source, 'y').exec(row)?.[0];
  const x = head(a);
  if (x === undefined || x !== head(b)) return false;
  const ta = tokensOf(a.slice(x.length));
  const tb = tokensOf(b.slice(x.length));
  return (
    ta !== null &&
    tb !== null &&
    ta.length === tb.length &&
    ta.every((t, k) => t.kind === tb[k]?.kind && t.text === tb[k]?.text)
  );
}

/** The problems of `after` against `before`: empty when after only removes (see the header). */
export function removalOnlyProblems(before: string, after: string): string[] {
  const base = splitRow(before);
  const head = splitRow(after);
  const problems: string[] = [];
  if (!sameRow(base.row, head.row)) {
    const shown = (row: string): string =>
      row === '' ? 'no row line' : JSON.stringify(row.slice(1));
    problems.push(
      `the table row of the block differs from the merge base's (a row's data is compared token for token, comments left out, never judged removal only): at the merge base ${shown(base.row)}, at the head ${shown(head.row)}`,
    );
  }
  const b = readSide(base.block);
  const a = readSide(head.block);
  if (typeof b === 'string') problems.push(`the merge-base block ${b}`);
  if (typeof a === 'string') problems.push(`the head block ${a}`);
  if (typeof b === 'string' || typeof a === 'string') return problems;
  // The names the merge-base block uses (a member name after `.` / `?.` is none).
  const names = new Set(
    b.tokens
      .filter((t, k) => t.kind === 'id' && !punct(b.tokens[k - 1], '.', '?.'))
      .map((t) => t.text),
  );
  // Some alignment explains the change: only the row's problems (patch 3). Else the greedy
  // alignment from the left names what does not fit.
  if (someAlignment(b, a, names)) return problems;
  const kept = new Array<boolean>(b.pieces.length).fill(false);
  let next = 0;
  for (const piece of a.pieces) {
    if (addedVoid(a, piece, names)) continue;
    // The first merge-base piece not yet passed that is the same token for token and stands at
    // the same bracket depth (whole statements removed leave every kept piece's depth as it was).
    const depth = a.depth[piece[0]];
    let j = next;
    while (
      j < b.pieces.length &&
      !(
        samePiece(b, b.pieces[j] as [number, number], a, piece) &&
        b.depth[(b.pieces[j] as [number, number])[0]] === depth
      )
    ) {
      j += 1;
    }
    if (j === b.pieces.length) {
      problems.push(
        `a head piece is no merge-base piece in its order (only whole statements may be removed; the one addition allowed is \`void <identifier>;\`): ${textOf(a, piece[0], piece[1])}`,
      );
      continue;
    }
    kept[j] = true;
    next = j + 1;
  }
  for (let s = 0; s < kept.length; s += 1) {
    if (kept[s]) continue;
    let e = s;
    while (e + 1 < kept.length && !kept[e + 1]) e += 1;
    problems.push(...runProblems(b, s, e));
    s = e;
  }
  return problems;
}

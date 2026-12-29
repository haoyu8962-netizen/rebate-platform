// Sample rows added to an ordinary rule-test list (CT-06samples, owner decision 2026-12-28): the
// one addition a `scope: support`, `reason: rule_change` entry of modify_existing may make inside
// an existing array. withoutAddedSamples gives the head text with the proven rows taken out again;
// evidence-check judges that text by the unchanged rules (compareSupportFile and its allow list),
// so blocks, titles and all other code stay under them. Anything not proven here is left in the
// text and refused there as before.
//
// Proven, on tokens (comments are none), for each list:
// - the file is a data file of the switch-list tests (SWITCH_LIST_FILE) or a .ts rule test that
//   delivery.ts knows as plain (isPlainCompanion), and no money or attribution test, by path or
//   word. Every other path keeps the old rules;
// - the list is a top-level `[export] const NAME[: readonly T] = [ … ][ as const];`, read-only,
//   whose name, type and ending are the base's; no `.each` / `.for` call takes it, and the file
//   uses it only in the ways plainUse knows, none of which reads a row's position (a row in
//   between would rename or shift existing cases);
// - every base row is there, token for token, in order;
// - every other row is a base row of the same list but for its key: the first string of a tuple or
//   of a call, or the first field of an object when that is its one SAMPLE_FIELD; and a second
//   string that is a sample of the first one (`a.<platform>` / `a.jd`). Keys are plain key names
//   and new to the list;
// - no such row names money, attribution or another strict business (delivery.ts hasStrictName).
//   Only added rows are asked: the base's own may, and do not keep an ordinary row out;
// - a row holds names, strings and nested literals only: no number, operator, template, spread,
//   member or call. A row `f(…)` calls a function of the file that only returns an object literal,
//   with no visible side effect (see builds).
// Known limits: a function whose result is spread into that literal (`...unset(pattern)`) is not
// read, nor is what another file, or a variable made from the list, does with the rows.
import { hasStrictName, isPlainCompanion } from '../../lib/delivery.ts';
import { MONEY_TEST_DIR_KEYWORDS, isMoneyOrAttributionTest } from '../../lib/task-file.ts';
import { tokenize } from './test-blocks.ts';
import { isFundsTestFile } from './test-guard.ts';
import type { Token } from './token.ts';

/**
 * The switch lists, which delivery.ts counts as strict by name: the list, registry, kit and fixture
 * files of the rule tests that list or read the configuration switches (content) and show them in
 * the admin (frontend). Matched whole: `h5-account-switch` (identity) or a permission test beside
 * the list is not in it.
 */
const SWITCH_LIST_FILE =
  /^test\/spec\/(?:content\/(?:kill-switches|agent-switch|switch)|frontend\/admin-kill-switches)(?:-(?:read|unset))?\/(?:list|registry|kit|fixtures)(?:\.int)?(?:\.test)?\.ts$/;

/** A switch list, or a plain .ts rule test; no task file is under test/spec, so no task is given. */
function inScope(file: string): boolean {
  if (SWITCH_LIST_FILE.test(file)) return true;
  return /^test\/spec\/.+\.ts$/.test(file) && isPlainCompanion(file, '');
}

/** Money and attribution words beside MONEY_TEST_DIR_KEYWORDS, each from the start of a word. */
const MONEY_WORD =
  /(?:^|[^a-z])(?:pay(?!load)|paid|amount|price|cash|credit|clawback|claim|reward|bonus|earning|income|profit|buyer|(?:fee|fen|pid|attr|relation)s?(?![a-z]))/;
const KEY = /^[a-z][a-z0-9_]*(?:\.(?:[a-z][a-z0-9_]*|<[a-z][a-z0-9_]*>))*$/;
/** The fields that hold the key of an object row; any other first field may be a mere label. */
const SAMPLE_FIELD = /^(?:key|prefix|pattern|sample)$/;
/** Array methods that hand each row to a callback. */
const EACH_ROW = /^(?:every|filter|find|flatMap|forEach|map|some)$/;
/** Calls that take a list as a whole. */
const WHOLE_LIST = /^(?:expect|toEqual|toStrictEqual|toMatchObject)$/;
const TEST_NAME = /^(?:expect|assert)|^(?:it|test|describe|suite|vi)$/;
const WRITE = /^(?:\+\+|--|(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])?=)$/;
const CLOSERS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

type List = {
  /** Name, type and ending, comparable. */
  frame: string;
  /** Source offsets of what stands between the brackets. */
  from: number;
  to: number;
  rows: Token[][];
};

/** A row's tokens without trailing commas, and the indexes of its key strings. */
type Row = { tokens: Token[]; keys: number[] };

function punct(t: Token | undefined, ...texts: string[]): boolean {
  return t !== undefined && t.kind === 'punct' && texts.includes(t.text);
}

function sensitive(text: string): boolean {
  const lower = text.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  return MONEY_TEST_DIR_KEYWORDS.some((k) => lower.includes(k)) || MONEY_WORD.test(lower);
}

function same(a: Token | undefined, b: Token | undefined): boolean {
  return a !== undefined && a.kind === b?.kind && a.text === b.text;
}

function sameAll(a: readonly Token[], b: readonly Token[]): boolean {
  return a.length === b.length && a.every((t, k) => same(t, b[k]));
}

/** Index of the matching bracket of every bracket token, else -1; throws when unbalanced. */
function brackets(tokens: readonly Token[]): number[] {
  const match = tokens.map(() => -1);
  const stack: number[] = [];
  tokens.forEach((t, i) => {
    if (punct(t, '(', '[', '{')) stack.push(i);
    if (!punct(t, ')', ']', '}')) return;
    const open = stack.pop();
    if (open === undefined || tokens[open]?.text !== CLOSERS[t.text]) throw new Error('unbalanced');
    match[open] = i;
    match[i] = open;
  });
  if (stack.length > 0) throw new Error('unbalanced');
  return match;
}

/** The index after token i, or after its closing bracket. */
function past(match: readonly number[], i: number): number {
  return Math.max(match[i] ?? -1, i) + 1;
}

/** A statement may start after `t`, `export` aside. */
function atStatement(tokens: readonly Token[], i: number): boolean {
  const lead = tokens[i - 1]?.text === 'export' ? tokens[i - 2] : tokens[i - 1];
  return lead === undefined || punct(lead, ';', '}');
}

/** The rows between the brackets open / close, or null when one is empty (a hole). */
function rowsOf(
  tokens: readonly Token[],
  match: readonly number[],
  open: number,
): Token[][] | null {
  const close = match[open] as number;
  const rows: Token[][] = [];
  let from = open + 1;
  for (let i = from; i < close; i = past(match, i)) {
    if (!punct(tokens[i], ',')) continue;
    if (i === from) return null;
    rows.push(tokens.slice(from, i));
    from = i + 1;
  }
  if (from < close) rows.push(tokens.slice(from, close));
  return rows;
}

/** The first argument of the call opened at `open` is an arrow function of one parameter. */
function takesRowOnly(tokens: readonly Token[], match: readonly number[], open: number): boolean {
  const at = open + 1;
  if (tokens[at]?.kind === 'id') return punct(tokens[at + 1], '=>');
  if (!punct(tokens[at], '(') || !punct(tokens[past(match, at)], '=>', ':')) return false;
  const params = rowsOf(tokens, match, at);
  return params?.length === 1 && !punct(params[0]?.[0], '...');
}

/** The `=` at eq assigns to an array pattern (`const [a] =`), not to a name (`const a: T[] =`). */
function toArrayPattern(tokens: readonly Token[], match: readonly number[], eq: number): boolean {
  let at = eq;
  while (at > 0) {
    const lead = tokens[at - 1];
    if (['const', 'let', 'var'].includes(lead?.text ?? '')) break;
    if (punct(lead, ';', ',', '(', '[', '{')) break;
    const open = match[at - 1] as number;
    at = open === -1 ? at - 1 : open;
  }
  return punct(tokens[at], '[');
}

/**
 * The list at tokens[from..to] is used without its rows' positions: by callbacks that take the row
 * alone, in a `for … of`, a type or a `return`, compared as a whole, or spread into an array that
 * is itself used so. Any other use (`.at`, `.entries`, an index, an alias, a mapped or filtered
 * list taken apart by an array pattern) is not known to be.
 */
function plainUse(
  tokens: readonly Token[],
  match: readonly number[],
  from: number,
  to: number,
): boolean {
  const lead = tokens[from - 1];
  let end = to;
  while (punct(tokens[end + 1], '.', '?.')) {
    const open = end + 3;
    if (!EACH_ROW.test(tokens[end + 2]?.text ?? '') || !punct(tokens[open], '(')) return false;
    if (!takesRowOnly(tokens, match, open)) return false;
    end = match[open] as number;
  }
  if (punct(tokens[end + 1], '[')) {
    return lead?.text === 'typeof' && tokens[end + 2]?.text === 'number';
  }
  const last = tokens[(match[end] as number) - 1]?.text ?? '';
  if (punct(lead, '=') && /^(?:filter|flatMap|map)$/.test(last)) {
    return !toArrayPattern(tokens, match, from - 1);
  }
  if (end > to || ['typeof', 'of', 'return'].includes(lead?.text ?? '')) return true;
  // The bracket around the list.
  let open = from - 1;
  while (open >= 0 && (match[open] as number) < open) {
    open = (match[open] === -1 ? open : (match[open] as number)) - 1;
  }
  if (punct(lead, '...')) {
    return punct(tokens[open], '[') && plainUse(tokens, match, open, match[open] as number);
  }
  if (!punct(lead, '(', ',') || !punct(tokens[end + 1], ')', ',')) return false;
  return punct(tokens[open], '(') && WHOLE_LIST.test(tokens[open - 1]?.text ?? '');
}

/** The list has a use that is not plain, or stands in the arguments of a `.each` / `.for` call. */
function positional(tokens: readonly Token[], match: readonly number[], name: string): boolean {
  const named = (t: Token | undefined): boolean => t?.kind === 'id' && t.text === name;
  return tokens.some((t, k) => {
    if (t.inner !== undefined) return positional(t.inner, brackets(t.inner), name);
    if (named(t)) {
      const other = tokens[k - 1]?.text === 'const' || punct(tokens[k - 1], '.', '?.');
      return !other && !plainUse(tokens, match, k, k);
    }
    if (!punct(tokens[k - 1], '.', '?.') || !['each', 'for'].includes(t.text)) return false;
    let open = k + 1;
    while (open < tokens.length && !punct(tokens[open], '(')) open += 1;
    return tokens.slice(open, past(match, open)).some(named);
  });
}

/** The read-only top-level lists by name; none when a name is declared twice. */
function listsOf(tokens: readonly Token[], match: readonly number[]): Map<string, List> {
  const lists = new Map<string, List>();
  for (let i = 0; i < tokens.length; i = past(match, i)) {
    const name = tokens[i + 1];
    if (tokens[i]?.text !== 'const' || name?.kind !== 'id' || !atStatement(tokens, i)) continue;
    let eq = i + 2;
    if (punct(tokens[eq], ':')) {
      while (eq < tokens.length && !punct(tokens[eq], '=', ';', '=>')) eq = past(match, eq);
    }
    const open = eq + 1;
    if (!punct(tokens[eq], '=') || !punct(tokens[open], '[')) continue;
    const close = match[open] as number;
    const asConst = tokens[close + 1]?.text === 'as' && tokens[close + 2]?.text === 'const';
    const end = close + (asConst ? 3 : 1);
    if (!punct(tokens[end], ';') || !(asConst || tokens[i + 3]?.text === 'readonly')) continue;
    const frame = [...tokens.slice(i, open), ...tokens.slice(close, end)];
    const rows = rowsOf(tokens, match, open);
    if (rows === null || positional(tokens, match, name.text)) continue;
    if (frame.some((t) => sensitive(t.text))) continue;
    if (lists.has(name.text)) return new Map();
    lists.set(name.text, {
      frame: JSON.stringify(frame.map((t) => t.text)),
      from: (tokens[open]?.start as number) + 1,
      to: tokens[close]?.start as number,
      rows,
    });
  }
  return lists;
}

/** `sample` is `pattern` with each `<placeholder>` segment filled in. */
function samples(pattern: string, sample: string): boolean {
  const a = pattern.split('.');
  const b = sample.split('.');
  return (
    a.length === b.length &&
    a.every((s, k) => s === b[k] || (/^<.+>$/.test(s) && /^[a-z0-9_]+$/.test(b[k] as string)))
  );
}

/** The row read (see Row), or null when its key is not known for certain. */
function readRow(raw: readonly Token[]): Row | null {
  const tokens = raw.filter((t, k) => !(punct(t, ',') && punct(raw[k + 1], ')', ']', '}')));
  const object = punct(tokens[0], '{');
  const call = tokens[0]?.kind === 'id' && punct(tokens[1], '(');
  if (!object && !call && !punct(tokens[0], '[')) return null;
  if (object) {
    // One key field, the first: a second one could repeat a key behind a new first value.
    const fields = tokens.flatMap((t, k) =>
      punct(tokens[k + 1], ':') && SAMPLE_FIELD.test(t.value ?? t.text) ? [k] : [],
    );
    if (fields.join() !== '1') return null;
  }
  if (brackets(tokens)[call ? 1 : 0] !== tokens.length - 1) return null;
  const text = (k: number): string | null => {
    const t = tokens[k];
    const whole = punct(tokens[k + 1], ',') || k + 2 === tokens.length;
    return t?.kind === 'str' && whole ? (t.value ?? null) : null;
  };
  const at = object ? 3 : call ? 2 : 1;
  const first = text(at);
  if (first === null) return null;
  const second = object ? null : text(at + 2);
  return { tokens, keys: second !== null && samples(first, second) ? [at, at + 2] : [at] };
}

/** The index after the data at i (a name, a string, an array or object of data), or -1. */
function dataEnd(ts: readonly Token[], i: number): number {
  const t = ts[i];
  if (t?.kind === 'str' || t?.kind === 'id') return i + 1;
  return punct(t, '[') ? itemsEnd(ts, i + 1, ']') : punct(t, '{') ? itemsEnd(ts, i + 1, '}') : -1;
}

function itemsEnd(ts: readonly Token[], from: number, close: string): number {
  if (punct(ts[from], close)) return from + 1;
  for (let i = from; ; i += 1) {
    if (close === '}') {
      if (!['id', 'str'].includes(ts[i]?.kind ?? '') || !punct(ts[i + 1], ':')) return -1;
      i += 2;
    }
    i = dataEnd(ts, i);
    if (i < 0) return -1;
    if (punct(ts[i], close)) return i + 1;
    if (!punct(ts[i], ',')) return -1;
  }
}

/**
 * `name` is one top-level `function name(…)[: Type] { return { … }; }` holding no test call, no
 * template and no write (`=`, `+=`, `++`, delete, …) but the parameter default `= {}`; the only
 * parenthesis in the object is that of a spread call `...f(…)`.
 */
function builds(tokens: readonly Token[], match: readonly number[], name: string): boolean {
  let found = 0;
  for (let i = 0; i < tokens.length; i = past(match, i)) {
    if (tokens[i]?.text !== 'function' || tokens[i + 1]?.text !== name) continue;
    if (!atStatement(tokens, i) || !punct(tokens[i + 2], '(')) return false;
    let body = past(match, i + 2);
    if (punct(tokens[body], ':')) body += 2;
    const last = match[body + 2] ?? -1;
    const params = match[i + 2] as number;
    const unsafe = (t: Token, k: number): boolean => {
      if (t.kind === 'id') return TEST_NAME.test(t.text) || ['delete', 'new'].includes(t.text);
      if (punct(t, '(')) return k > body && !punct(tokens[k - 2], '...');
      if (t.kind !== 'punct' || !WRITE.test(t.text)) return t.kind === 'tpl';
      const emptyDefault =
        k < params &&
        t.text === '=' &&
        punct(tokens[k + 1], '{') &&
        punct(tokens[k + 2], '}') &&
        punct(tokens[k + 3], ',', ')');
      return !emptyDefault;
    };
    if (
      !punct(tokens[body], '{') ||
      tokens[body + 1]?.text !== 'return' ||
      !punct(tokens[body + 2], '{') ||
      !punct(tokens[last + 1], ';') ||
      match[body] !== last + 2 ||
      tokens.some((t, k) => k > i && k < last && unsafe(t, k))
    ) {
      return false;
    }
    found += 1;
  }
  return found === 1;
}

/** Every head row that is no base row is a proven sample row (see the header). */
function onlySamplesAdded(base: List, head: List, isBuilder: (name: string) => boolean): boolean {
  if (base.frame !== head.frame) return false;
  const known: Row[] = [];
  const seen = new Set<string>();
  const keysOf = (row: Row): string[] => row.keys.map((k) => row.tokens[k]?.value as string);
  for (const raw of base.rows) {
    const row = readRow(raw);
    if (row === null) return false;
    known.push(row);
    for (const key of keysOf(row)) seen.add(key);
  }
  let next = 0;
  for (const raw of head.rows) {
    const old = base.rows[next];
    if (old !== undefined && sameAll(old, raw)) {
      next += 1;
      continue;
    }
    const row = readRow(raw);
    if (row === null) return false;
    const { tokens, keys } = row;
    const call = tokens[0]?.kind === 'id';
    if ((call ? itemsEnd(tokens, 2, ')') : dataEnd(tokens, 0)) !== tokens.length) return false;
    if (call && !isBuilder(tokens[0]?.text as string)) return false;
    if (tokens.some((t) => sensitive(t.text) || hasStrictName(t.text))) return false;
    // The key as written: no escape, and not a key the list already has.
    if (!keys.every((k) => KEY.test(tokens[k]?.text.slice(1, -1) as string))) return false;
    if (keysOf(row).some((key) => seen.has(key))) return false;
    const like = known.some(
      (k) =>
        k.tokens.length === tokens.length &&
        k.keys.join() === keys.join() &&
        k.tokens.every((t, i) => keys.includes(i) || same(t, tokens[i])),
    );
    if (!like) return false;
    for (const key of keysOf(row)) seen.add(key);
  }
  return next === base.rows.length;
}

/**
 * `after` with the content of each list that only gained proven sample rows put back to the
 * base's (line numbers kept); `after` itself when nothing is proven. The caller has checked the
 * ledger entry (scope: support, reason: rule_change).
 */
export function withoutAddedSamples(file: string, before: string, after: string): string {
  if (!inScope(file)) return after;
  if (isMoneyOrAttributionTest(file) || isFundsTestFile(file) || sensitive(file)) return after;
  try {
    const tokens = tokenize(before);
    const match = brackets(tokens);
    const headTokens = tokenize(after);
    const base = listsOf(tokens, match);
    const lines = (text: string): number => text.split('\n').length;
    let out = after;
    // From the end, so that the offsets of the lists before stay right.
    for (const [name, head] of [...listsOf(headTokens, brackets(headTokens))].reverse()) {
      const old = base.get(name);
      if (old === undefined || old.rows.length >= head.rows.length) continue;
      if (!onlySamplesAdded(old, head, (fn) => builds(tokens, match, fn))) continue;
      const kept = before.slice(old.from, old.to);
      const gone = lines(after.slice(head.from, head.to)) - lines(kept);
      out = out.slice(0, head.from) + kept + '\n'.repeat(Math.max(0, gone)) + out.slice(head.to);
    }
    return out;
  } catch {
    // A side that cannot be read is judged, and named, by the unchanged rules.
    return after;
  }
}

// What a change of plain paths really does (CT-06flow): the lines it adds and removes, searched for
// high-confidence signs of sensitive behaviour. Shared by delivery-plan.ts, evidence-check.ts and
// frontend-only.ts. It can only make a change strict: no finding is no proof that the behaviour is
// harmless, which stays for the review.
//
// A file that also holds funds or orders (isMixedPath) is judged the other way round: it is a
// finding unless both sides are the same but for display values (displayCode).
//
// Reads through git (no external diff, no text conversion) between fixed commits, or between a
// commit and the work tree; untracked files are read directly, never through a symbolic link.
// Nothing of the change is executed. Whatever cannot be read as a plain regular file is a finding.
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { hasStrictName, isMixedPath, isPlainSource } from './delivery.ts';
import { tryGit } from './git.ts';

/** `head: null` is the work tree. */
export type DiffRange = { repo: string; base: string; head: string | null };
export type DiffFile = { path: string; untracked?: boolean };

/** A line of both sides (' '), of the old one only ('-') or of the new one only ('+'). */
type Line = { side: string; text: string };

const COMMIT = /^[0-9a-f]{7,64}$/;
/** A regular file, or absent on that side. */
const MODES = new Set(['100644', '000000']);
/**
 * The whole file as context: a style-sheet line is judged with its selector, a code line with the
 * permission variables declared elsewhere in the file.
 */
const WHOLE_FILE = '-U1000000';

/** Names that are a permission only where they decide something: not `readOnly={…}`, `allowed[0]`. */
const DECIDER = '(?:allowed|denied|forbidden|granted|readOnly)';
/** Code that asks for a permission. A variable that keeps the answer is one too (permissionNames). */
const PERMISSION_CHECKS: readonly RegExp[] = [
  /\bcan\(|\.can\b/,
  /\bcan(?:Access|Approve|Delete|Edit|Execute|Fund|Manage|Pay|Read|Refund|Settle|Transfer|Update|View|Withdraw|Write)(?![a-z])/,
  /\b(?:check|has|require)[A-Za-z]*Permission|\bisSuper\b/,
  /\b(?:accessDenied|accessGranted|authori[sz]ed|hasAccess|isAdmin|isAllowed|isAuthori[sz]ed|isForbidden)\b/,
  new RegExp(
    `!${DECIDER}\\b(?![.(\\[])|` +
      `(?:&&|\\|\\||\\()\\s*${DECIDER}\\b(?!\\s*(?:[.,:(\\[]|=(?!=)))|` +
      `(?<![\\w$.'"])${DECIDER}\\s*(?:\\?(?![.:])|&&|\\|\\|)`,
  ),
];

/**
 * Names of behaviour and words of a promise, not topics: `order`, `user`, `role` or a theme `token`
 * alone say nothing.
 */
const SIGNALS: readonly (readonly [string, readonly RegExp[]])[] = [
  [
    '权限判断',
    [
      /permission|\bUseGuards\b|(?:Operation|Auth)Guard\b/i,
      ...PERMISSION_CHECKS,
      /权限/,
      // A permission point (contracts admin_permission) as a literal.
      /(['"`])(?:agent|audit|config|content|dashboard|feedback|fund|notify|order|pay|payout|pii|risk|settle|switch|tax|union|user|withdraw)\.[a-z_.]+\1/,
    ],
  ],
  [
    '身份校验',
    [
      /step[_-]?up|\btotp\b|\botp\b|captcha|real_?name|id_?card|principal/i,
      /(?:verify|check)_?identity|identity_?(?:verif|check)|\b(?:login|logout|sign_?in|sign_?out)\b/i,
      /(?:access|admin|csrf|refresh|session)_?token|\bgetToken\b|\bAuthorization\b/i,
      /实名|身份(?:证|校验|验证)|验证码|动态码|登录|免登(?!记)/,
    ],
  ],
  [
    '隐私与授权',
    [
      /consent|privacy|(?:accept|agree)(?:d|ed)?_?(?:to_?)?(?:agreement|policy|terms)/i,
      /隐私|授权|个人信息|用户协议|同意/,
    ],
  ],
  [
    '收款与提现',
    [
      /withdraw(?!n(?![a-z]))|payout|payment|refund|pay_?order|bank_?(?:account|card)|wallet/i,
      /提现|打款|收款|付款|退款|到账|入账|钱包|(?<!往)返还/,
    ],
  ],
  [
    '佣金与比例',
    [
      /commission|rebate|cash_?back|settlement|(?:profit|share|split)_?(?:rate|ratio)|_bp\b/i,
      /[a-z]Bp\b|返利|返现|佣金|费率|结算/,
    ],
  ],
  [
    '金额',
    [
      /amount|money|yuan|(?:^|[^a-z])fen(?![a-z])/i,
      /[a-z]Fen\b|balance_|_balance|[a-z]Balance(?![a-z])/,
      // Not 安全额度 or 完全额外.
      /金额|余额|(?<![安完])全额|[¥￥]|\d\s*元/,
    ],
  ],
  [
    '计费与收费',
    [
      /billing|(?:^|[^a-z])(?:fees?|charge(?:s|d|able)?)(?![a-z])/i,
      /[a-z]Fees?(?![a-z])/,
      /计费|收费|扣费|付费|资费|话费|费用|手续费|免费|按[条次][计收扣付]/,
    ],
  ],
  ['敏感确认', [/二次(?:确认|验证)/]],
  ['订单归属', [/attribution/i, /归属|归因/]],
  ['合规承诺', [/compliance/i, /承诺|保证|担保|合规|未成年|注销/]],
];

/** The line without its comments; an unclear comment stays and is searched. */
function codeOf(text: string): string {
  return text
    .replace(/(^|[\s{(,])\/\*.*?(?:\*\/|$)/g, '$1 ')
    .replace(/^\s*\*(?!\/)(?:\s.*?)?(?:\*\/|$)/, ' ')
    .replace(/^\s*\/\/.*$/, ' ')
    .replace(/\s\/\/[^'"`]*$/, ' ');
}

function trackedLines(range: DiffRange, path: string): Line[] {
  const revisions = range.head === null ? [range.base] : [range.base, range.head];
  if (!revisions.every((r) => COMMIT.test(r))) throw new Error('不是固定的提交号');
  const res = tryGit(
    [
      '--literal-pathspecs',
      '-c',
      'core.fsmonitor=false',
      'diff',
      '--raw',
      '--patch',
      // As text whatever .gitattributes says, so that no source can pass as binary.
      '--text',
      WHOLE_FILE,
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--no-relative',
      ...revisions,
      '--',
      path,
    ],
    { cwd: range.repo },
  );
  if (res.status !== 0) throw new Error('git diff 失败');
  const modes = /^:(\d{6}) (\d{6}) /.exec(res.stdout);
  if (modes === null) throw new Error('读不到差异');
  if (!MODES.has(modes[1] ?? '') || !MODES.has(modes[2] ?? '')) throw new Error('不是普通文件');
  const lines: Line[] = [];
  let inHunk = false;
  for (const line of res.stdout.split('\n')) {
    if (line.startsWith('@@ ')) inHunk = true;
    else if (inHunk && /^[-+ ]/.test(line)) {
      lines.push({ side: line.charAt(0), text: line.slice(1) });
    }
  }
  return lines;
}

function untrackedLines(repo: string, path: string): Line[] {
  const file = join(repo, path);
  const stat = lstatSync(file);
  if (!stat.isFile() || (stat.mode & 0o111) !== 0) throw new Error('不是普通文件');
  if (realpathSync(file) !== join(realpathSync(repo), path)) throw new Error('经过符号链接');
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((text) => ({ side: '+', text }));
}

function linesOf(range: DiffRange, { path, untracked }: DiffFile): Line[] {
  return untracked === true && range.head === null
    ? untrackedLines(range.repo, path)
    : trackedLines(range, path);
}

/** Finds a use of one of these variables, not a property of the same name; null without names. */
function useOf(names: ReadonlySet<string>): RegExp | null {
  if (names.size === 0) return null;
  const any = [...names].map((n) => n.replaceAll('$', '\\$')).join('|');
  return new RegExp(`(?<![\\w$]|(?<!\\.)\\.)(?:${any})(?![\\w$])`);
}

/**
 * The variables of a file, either side, that keep the answer of a permission check, directly or
 * through another one: `const allowed = access.can('x')`, `const locked = !allowed || busy`. A value
 * is read up to its first block, so that a function which only checks inside is none.
 */
function permissionNames(code: string): Set<string> {
  const values: [string, string][] = [];
  for (const m of code.matchAll(
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)(?:\s*:[^=;]+)?\s*=(?![=>])\s*/g,
  )) {
    const rest = code.slice(m.index + m[0].length);
    const end = rest.search(/;|(?<!^)\{(?!\s*return\b)/);
    values.push([m[1] ?? '', end === -1 ? rest : rest.slice(0, end)]);
  }
  for (const m of code.matchAll(/^[ \t]*([A-Za-z_$][\w$]*) = ([^;\n]*);/gm)) {
    values.push([m[1] ?? '', m[2] ?? '']);
  }
  const names = new Set<string>();
  for (let before = -1; before !== names.size;) {
    before = names.size;
    const use = useOf(names);
    for (const [name, value] of values) {
      if (use?.test(value) === true || PERMISSION_CHECKS.some((s) => s.test(value))) {
        names.add(name);
      }
    }
  }
  return names;
}

/** Whether a changed line uses a variable that keeps a permission, or the state it leads to. */
function changesPermissionUse(lines: readonly Line[], changed: readonly string[]): boolean {
  const use = useOf(permissionNames(lines.map((l) => codeOf(l.text)).join('\n')));
  return use !== null && changed.some((c) => use.test(c) || /(['"])forbidden\1/.test(c));
}

/** The selector line `i` stands in: the nearest line above that opens a block, comma lines included. */
function selectorOf(lines: readonly Line[], i: number): string {
  const ends = (k: number, mark: string): boolean =>
    lines[k]?.text.trimEnd().endsWith(mark) === true;
  let k = i;
  while (k >= 0 && !ends(k, '{')) k -= 1;
  if (k < 0) return '';
  let text = lines[k]?.text ?? '';
  while (ends(k - 1, ',')) {
    k -= 1;
    text = `${lines[k]?.text ?? ''} ${text}`;
  }
  return text;
}

function assertText(lines: readonly Line[]): void {
  if (lines.some((l) => l.text.includes('\0') || l.text.includes('\uFFFD'))) {
    throw new Error('不是文本');
  }
}

function signalsOf(path: string, lines: readonly Line[]): string[] {
  if (path.endsWith('.png')) return [];
  assertText(lines);
  if (path.endsWith('.css')) {
    const sensitive = lines.some((line, i) => {
      if (line.side === ' ') return false;
      const names = codeOf(`${selectorOf(lines, i)} ${line.text}`).match(/[.#][A-Za-z_][\w-]*/g);
      return names !== null && hasStrictName(names.join(' '));
    });
    return sensitive ? ['敏感页面的样式'] : [];
  }
  const code = lines.filter((l) => l.side !== ' ').map((l) => codeOf(l.text));
  const found = SIGNALS.filter(([, signs]) => code.some((c) => signs.some((s) => s.test(c)))).map(
    ([label]) => label,
  );
  if (!found.includes('权限判断') && changesPermissionUse(lines, code)) found.unshift('权限判断');
  return found;
}

const CODE_TOKEN =
  /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^'\\\n]|\\[\s\S])*'|"(?:[^"\\\n]|\\[\s\S])*"|[A-Za-z_$][\w$]*|-?\d+(?:\.\d+)?(?![\w.])|\\[\s\S]|[\s\S]/y;
/** The text of a template up to its end or its next `${`. */
const TEMPLATE_TEXT = /((?:[^`\\$]|\\[\s\S]|\$(?!\{))*)(`|\$\{)/y;
/** Text that loads or opens something is no plain wording. */
const LINK = /(?:https?|javascript|vbscript|data):|^['"]?\/\/|url\(/i;
const CSS_LOAD = /@import|url\(|image-set\(|expression\(/i;

/** A string shapeOf kept as it is. */
const KEPT = String.raw`"(?:[^"\\]|\\.)*"`;
/** `key: ['…', '…']`: a list of strings only that is the whole value of an entry. */
const TEXT_LIST = new RegExp(
  `(?<=[{,][\\w$]+:)\\[(?:${KEPT},)*${KEPT},?\\](?=(?:as const)?[,}])`,
  'g',
);
/**
 * `key: (n: number): string => …`: an entry made of names, strings, `+`, `?:`, comparisons and
 * brackets only. A call, an index, a member of a string, a list or an object does not match, and
 * neither does a bracket that is compared.
 */
const TEXT_ENTRY = new RegExp(
  '(?<=[{,][\\w$]+:)(\\([^()]*\\)(?::string)?=>)' +
    `(\\(?(?:${KEPT}(?!\\.)|#|[\\w$.](?!\\()|[?:+<>=!&|]|(?<![\\w$.)=<>!&|])\\(|\\)(?![.(=<>!&|]))+)(?=[,}])`,
  'g',
);
const COMPARED = /[=<>!&|]/;

/** `#` for Chinese wording that is no link; any other kept string, a key for one, stays. */
const wording = (kept: string): string =>
  /\p{Script=Han}/u.test(kept) && !LINK.test(kept.replace(/^"\\?/, '')) ? '#' : kept;

/**
 * The Chinese wording in the lists and the joined sentences of a dictionary as `#`. The number of
 * list items stays (a page takes them by index), and so does a string that is compared. An entry
 * that joins and compares in one operand is left alone.
 */
function withoutWording(shape: string): string {
  const kept = new RegExp(KEPT, 'g');
  return shape
    .replace(TEXT_LIST, (list) => list.replace(kept, (s) => wording(s)).replace(/,\]$/, ']'))
    .replace(TEXT_ENTRY, (entry: string, head: string, body: string) => {
      const operands = body.replace(kept, '#').split(/[?:]/);
      if (operands.some((o) => o.includes('+') && COMPARED.test(o))) return entry;
      const words = body.replace(kept, (s: string, at: number) =>
        COMPARED.test(body.charAt(at - 1) + body.charAt(at + s.length)) ? s : wording(s),
      );
      return head + words;
    });
}

/**
 * The code of a dictionary or a theme without its looks: every string, number and template text
 * that is a value (after `:`, `?` or `=>`) becomes `#`, and so does the Chinese wording of lists and
 * joined sentences (withoutWording); entries that are only such a value, comments and spacing are
 * dropped; everything else stays, the `${…}` of a template included. Two texts of the same shape
 * differ in wording, colours and sizes only. null when it cannot be read.
 */
function shapeOf(text: string): string | null {
  let out = '';
  let at = 0;
  /** The open `${` of templates: the braces open inside, and whether the template is a value. */
  const holes: { depth: number; value: boolean }[] = [];
  const isValue = (): boolean => /(?:[:?]|=>) ?$/.test(out.slice(-3));
  const keep = (raw: string): string => JSON.stringify(raw).replaceAll(' ', '\\x20');
  /** Reads template text from `at`; false when the template never ends. */
  const template = (value: boolean): boolean => {
    TEMPLATE_TEXT.lastIndex = at;
    const m = TEMPLATE_TEXT.exec(text);
    if (m === null) return false;
    const words = m[1] ?? '';
    out += (value && !LINK.test(words) ? '#' : keep(words)) + (m[2] ?? '');
    at = TEMPLATE_TEXT.lastIndex;
    if (m[2] === '${') holes.push({ depth: 0, value });
    return true;
  };
  while (at < text.length) {
    CODE_TOKEN.lastIndex = at;
    const token = CODE_TOKEN.exec(text)?.[0] ?? '';
    if (token === '' || token === "'" || token === '"') return null;
    at += token.length;
    const hole = holes.at(-1);
    if (/^(?:\s|\/\/|\/\*)/.test(token)) {
      if (!out.endsWith(' ')) out += ' ';
    } else if (token === '`') {
      const value = isValue();
      out += token;
      if (!template(value)) return null;
    } else if (token === '}' && hole?.depth === 0) {
      holes.pop();
      out += token;
      if (!template(hole.value)) return null;
    } else if (/^['"]/.test(token)) {
      out += isValue() && !LINK.test(token) ? '#' : keep(token);
    } else if (/^-?\d/.test(token)) {
      out += isValue() ? '#' : token;
    } else {
      if (hole !== undefined && token === '{') hole.depth += 1;
      if (hole !== undefined && token === '}') hole.depth -= 1;
      out += token;
    }
  }
  if (holes.length > 0) return null;
  return withoutWording(out.replace(/ ?([^\w$ ]) ?/g, '$1')).replace(/(?<=[{,])[\w$]+:#,/g, '');
}

/**
 * Whether the application code among these files changes in looks and wording only: a style sheet
 * that loads nothing new, a .ts file with the same shape on both sides (shapeOf). Anything else, and
 * whatever cannot be read, is code for a reviewer.
 */
export function isLooksOnly(range: DiffRange, files: readonly DiffFile[]): boolean {
  return files.every((file) => {
    if (!isPlainSource(file.path)) return true;
    try {
      const lines = linesOf(range, file);
      if (file.path.endsWith('.css')) {
        return !lines.some((l) => l.side === '+' && CSS_LOAD.test(l.text));
      }
      const sideOf = (other: string): string =>
        lines.flatMap((l) => (l.side === other ? [] : [l.text])).join('\n');
      const before = shapeOf(sideOf('+'));
      return before !== null && before === shapeOf(sideOf('-'));
    } catch {
      return false;
    }
  });
}

/**
 * A display target read directly from one upstream field, the whole line. The field name is made of
 * the words of its own kind only, so no user, owner, price or id field fits.
 */
const DISPLAY_READS: readonly RegExp[] = [
  /^(\s+main_image_url: field\(\w+, ')(?:(?:goods|item|product|main|white|small)_)*(?:image|img|pict|pic|thumbnail|thumb)_url('\),)$/,
  /^(\s+image_urls: field\(\w+, ')(?:(?:goods|item|product|main|white|small)_)*(?:image|img|pict|pic|thumbnail|thumb|gallery)_urls('\),)$/,
  /^(\s+\.\.\.shopNameField\(field\((?:\w+|recordField\(\w+, '\w+'\)), ')(?:shop|mall|store)_?(?:[Nn]ame|[Tt]itle)('\)\),)$/,
];
/**
 * The display places of a dictionary, the whole line: its main title, its column settings and its
 * product column. The place decides, not the words: any text of Chinese characters only fits, so
 * no digit, sign, space, link or expression does.
 */
const TITLE_LINE = /^( {2}(?:title|columnSettings): '| {4}product: ')\p{Script=Han}+(',)$/u;
const DICTIONARY = /^export const \w+ = \{$/;
/** What SIGNALS leaves out because it is ordinary elsewhere: here it may state a fact of an order. */
const ORDER_CLAIM = /状态|[已未待]|用户|确认|支付|转账|百分|[佣元价钱赚]/;

/** The line that opens the block of line `i`: the nearest one above with less indentation. */
function ownerOf(side: readonly string[], i: number): number {
  const indent = (k: number): number => (side[k] ?? '').search(/\S/);
  let k = i - 1;
  while (k >= 0 && (indent(k) === -1 || indent(k) >= indent(i))) k -= 1;
  return k;
}

/** Whether a TITLE_LINE stands directly in a dictionary, or a column directly in its `columns`. */
function isDisplayPlace(side: readonly string[], i: number): boolean {
  let owner = ownerOf(side, i);
  if (side[i]?.startsWith('    ') === true) {
    if (side[owner] !== '  columns: {') return false;
    owner = ownerOf(side, owner);
  }
  return DICTIONARY.test(side[owner] ?? '');
}

/** Line `i` of one side with its replaceable display value as `#`; any other line as it is. */
function displayCode(path: string, side: readonly string[], i: number): string {
  const line = side[i] ?? '';
  if (path.startsWith('apps/api/')) {
    return DISPLAY_READS.reduce((text, read) => text.replace(read, '$1#$2'), line);
  }
  if (!TITLE_LINE.test(line) || !isDisplayPlace(side, i)) return line;
  const sensitive =
    ORDER_CLAIM.test(line) || SIGNALS.some(([, signs]) => signs.some((s) => s.test(line)));
  return sensitive ? line : line.replace(TITLE_LINE, '$1#$2');
}

/**
 * Why a mixed file (isMixedPath) is not proven plain. A test must be new. In a source at least one
 * display value is replaced and every other line, comments and spacing included, stays as it is.
 * A line with an unpaired backtick, on either side, may put the lines below it inside a template.
 */
function unprovenOf(path: string, lines: readonly Line[]): string[] {
  if (!isPlainSource(path)) {
    return lines.some((l) => l.side !== '+') ? ['改动了已有测试'] : [];
  }
  assertText(lines);
  const sideOf = (other: string): string[] =>
    lines.flatMap((l) => (l.side === other ? [] : [l.text]));
  const [before, after] = [sideOf('+'), sideOf('-')];
  const codeOfSide = (side: string[]): string =>
    side.map((_, i) => displayCode(path, side, i)).join('\n');
  const proven =
    before.join('\n') !== after.join('\n') &&
    codeOfSide(before) === codeOfSide(after) &&
    lines.every((l) => l.text.split('`').length % 2 === 1);
  return proven ? [] : ['不能确认只改了展示内容'];
}

/**
 * Why the content of these changed files is not plain, one entry per file; [] when nothing was
 * found. Every file must be a readable regular file; only application code (isPlainSource) is
 * searched for signs, a test may name what it likes. A mixed file needs proof (unprovenOf).
 */
export function sensitiveDiff(range: DiffRange, files: readonly DiffFile[]): string[] {
  return files.flatMap((file) => {
    const { path } = file;
    let found: string[];
    try {
      const lines = linesOf(range, file);
      if (isMixedPath(path)) found = unprovenOf(path, lines);
      else found = isPlainSource(path) ? signalsOf(path, lines) : [];
    } catch (err) {
      found = [`无法核对：${err instanceof Error ? err.message : String(err)}`];
    }
    return found.length === 0 ? [] : [`${path}（${found.join('、')}）`];
  });
}

// What a change of plain paths really does (CT-06flow): the lines it adds and removes, searched for
// high-confidence signs of sensitive behaviour. Shared by delivery-plan.ts, evidence-check.ts and
// frontend-only.ts. It can only make a change strict: no finding is no proof that the behaviour is
// harmless, which stays for the review.
//
// Reads through git (no external diff, no text conversion) between fixed commits, or between a
// commit and the work tree; untracked files are read directly, never through a symbolic link.
// Nothing of the change is executed. Whatever cannot be read as a plain regular file is a finding.
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { hasStrictName, isPlainSource } from './delivery.ts';
import { tryGit } from './git.ts';

/** `head: null` is the work tree. */
export type DiffRange = { repo: string; base: string; head: string | null };
export type DiffFile = { path: string; untracked?: boolean };

type Line = { changed: boolean; text: string };

const COMMIT = /^[0-9a-f]{7,64}$/;
/** A regular file, or absent on that side. */
const MODES = new Set(['100644', '000000']);
/** The whole file as context: a style-sheet line is judged with its selector. */
const WHOLE_FILE = '-U1000000';

/**
 * Names of behaviour and words of a promise, not topics: `order`, `user`, `role` or a theme `token`
 * alone say nothing.
 */
const SIGNALS: readonly (readonly [string, readonly RegExp[]])[] = [
  [
    '权限判断',
    [
      /permission|\bisSuper\b|\bUseGuards\b|(?:Operation|Auth)Guard\b/i,
      /\bcan\(|\.can\b/,
      /\bcan(?:Access|Approve|Execute|Fund|Pay|Read|Refund|Settle|Transfer|Withdraw|Write)(?![a-z])/,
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
      /实名|身份(?:证|校验|验证)|验证码|动态码/,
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
      /提现|打款|收款|付款|退款|到账|入账|钱包/,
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
      /金额|余额|[¥￥]|\d\s*元/,
    ],
  ],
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
      path.endsWith('.css') ? WHOLE_FILE : '-U0',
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
      lines.push({ changed: !line.startsWith(' '), text: line.slice(1) });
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
    .map((text) => ({ changed: true, text }));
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

function signalsOf(path: string, lines: readonly Line[]): string[] {
  if (path.endsWith('.png')) return [];
  if (lines.some((l) => l.text.includes('\0') || l.text.includes('\uFFFD'))) {
    throw new Error('不是文本');
  }
  if (path.endsWith('.css')) {
    const sensitive = lines.some((line, i) => {
      if (!line.changed) return false;
      const names = codeOf(`${selectorOf(lines, i)} ${line.text}`).match(/[.#][A-Za-z_][\w-]*/g);
      return names !== null && hasStrictName(names.join(' '));
    });
    return sensitive ? ['敏感页面的样式'] : [];
  }
  const code = lines.filter((l) => l.changed).map((l) => codeOf(l.text));
  return SIGNALS.filter(([, signs]) => code.some((c) => signs.some((s) => s.test(c)))).map(
    ([label]) => label,
  );
}

/**
 * Why the content of these changed files is not plain, one entry per file; [] when nothing was
 * found. Every file must be a readable regular file; only application code (isPlainSource) is
 * searched for signs, a test may name what it likes.
 */
export function sensitiveDiff(range: DiffRange, files: readonly DiffFile[]): string[] {
  return files.flatMap(({ path, untracked }) => {
    let found: string[];
    try {
      const lines =
        untracked === true && range.head === null
          ? untrackedLines(range.repo, path)
          : trackedLines(range, path);
      found = isPlainSource(path) ? signalsOf(path, lines) : [];
    } catch (err) {
      found = [`无法核对：${err instanceof Error ? err.message : String(err)}`];
    }
    return found.length === 0 ? [] : [`${path}（${found.join('、')}）`];
  });
}

// Fixture: one git repository under .tmp/ with a plain page and two style sheets on its only commit;
// each case edits the work tree, and the commit cases commit on top.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { detectFrontendOnly } from '../ci/frontend-only.ts';
import { isLooksOnly, sensitiveDiff } from './delivery-diff.ts';
import {
  MAPPING,
  MAPPING_MONEY,
  MAPPING_NEXT,
  MAPPING_TEST,
  MAPPING_TEXT,
  ORDERS,
  ORDERS_MONEY,
  ORDERS_NEXT,
  ORDERS_TEXT,
} from './mixed.test-kit.ts';

const SCRATCH = join(
  resolve(import.meta.dirname, '../..'),
  '.tmp',
  `delivery-diff-${String(process.pid)}`,
);
const REPO = join(SCRATCH, 'repo');
const PAGE = 'apps/admin/src/pages/app-versions/Page.tsx';
const NEW = 'apps/admin/src/pages/app-versions/New.tsx';
const CSS = 'apps/h5/src/shared/styles/index.css';
const TEST = 'test/spec/frontend/admin-app-versions-create/create.test.ts';

function git(...args: string[]): string {
  const res = spawnSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-C', REPO, ...args],
    { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } },
  );
  if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

function put(path: string, text: string | Buffer): void {
  mkdirSync(dirname(join(REPO, path)), { recursive: true });
  writeFileSync(join(REPO, path), text);
}

let base = '';

beforeEach(() => {
  rmSync(REPO, { recursive: true, force: true });
  mkdirSync(REPO, { recursive: true });
  git('init', '-q', '-b', 'main');
  put(PAGE, "const title = '版本';\nconst ok = checkPermission('content.page');\n");
  put(CSS, '.h5-toast {\n  opacity: 0;\n}\n.h5-title,\n.h5-ledger-row {\n  color: red;\n}\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  base = git('rev-parse', 'HEAD');
});

afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

const work = (path: string, untracked = false): string[] =>
  sensitiveDiff({ repo: REPO, base, head: null }, [{ path, untracked }]);

/** The findings of a new page with this text. */
const added = (text: string): string => {
  put(NEW, `${text}\n`);
  return work(NEW, true).join();
};

it('an ordinary change shows nothing: theme tokens, roles, users, orders in comments', () => {
  for (const text of [
    'const { token } = theme.useToken();',
    'style={{ color: token.colorText, fontSize: token.fontSizeSM }}',
    "screen.getByRole('button', { name: '下一步' });",
    "const hint = '这些商店的用户点【去更新】后，可能仍装不到可用版本。';",
    "import './dashboard.css';",
    'const border = canvas.width; // the order of the amount columns',
    '// 提现订单的金额由服务端给出，checkPermission 在别处',
    '/** Payment amounts are not shown here. */',
    ' * withdraw and refund are other pages',
    '{/* 隐私授权不在这一页 */}',
    'const withdrawn = notice.withdrawn;',
    'const width = "100%";',
    'if (canRollback(row, page)) open();',
    "const tip = '按条件筛选，按次序排列';",
    'const feed = feedback.items;',
    '// 打开短信要先二次确认（按条计费），没有权限时不显示',
  ]) {
    expect(added(text), text).toBe('');
  }
});

it.each([
  ["const ok = checkPermission('version.edit');", '权限判断'],
  ["disabled={!access.can('content.page')}", '权限判断'],
  ["  'content.app_version',", '权限判断'],
  ['if (canWithdraw) submit();', '权限判断'],
  ['stepUp.ask({ run });', '身份校验'],
  ['verifyIdentity(user);', '身份校验'],
  ['setConsent(true);', '隐私与授权'],
  ["const label = '同意隐私政策';", '隐私与授权'],
  ['await createPayout(id);', '收款与提现'],
  ["const tip = '提现一般当天到账';", '收款与提现'],
  ['const share = commissionRate * 2;', '佣金与比例'],
  ['<MoneyText fen={row.total_fen} />', '金额'],
  ["const cap = '每单 5 元';", '金额'],
  ['order.attribution = next;', '订单归属'],
  ["const promise = '我们承诺不会泄露';", '合规承诺'],
  ["const tip = '无权限查看';", '权限判断'],
  ["const tip = '短信按条计费';", '计费与收费'],
  ["const tip = '这项服务不收费';", '计费与收费'],
  ['const body = { confirm_sms_billing: true };', '计费与收费'],
  ['const total = smsFee + 1;', '计费与收费'],
  ["const tip = '保存前需要二次确认';", '敏感确认'],
  // Code after or before a comment is still code.
  ["/* x */ checkPermission('a');", '权限判断'],
  ["checkPermission('a'); // 说明", '权限判断'],
  ["const glob = 'a/**'; canWithdraw();", '权限判断'],
])('%s is sensitive', (text, label) => {
  expect(added(text)).toContain(label);
});

it('removed and commented-out lines count; untouched sensitive lines do not', () => {
  const text = readFileSync(join(REPO, PAGE), 'utf8');
  put(PAGE, text.replace('版本', '版本管理'));
  expect(work(PAGE)).toEqual([]);
  put(PAGE, text.replace('const ok', '// const ok'));
  expect(work(PAGE).join()).toContain('权限判断');
  put(PAGE, "const title = '版本';\n");
  expect(work(PAGE).join()).toContain('权限判断');
  unlinkSync(join(REPO, PAGE));
  expect(work(PAGE).join()).toContain('权限判断');
});

/** Commits `text` as the page and returns what `edit` of it shows. */
function edited(text: string): (from: string, to: string) => string {
  put(PAGE, text);
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'page');
  base = git('rev-parse', 'HEAD');
  return (from, to) => {
    expect(text).toContain(from);
    put(PAGE, text.replace(from, to));
    return work(PAGE).join();
  };
}

it('a variable that keeps a permission is one wherever it is used; other lines beside it are not', () => {
  const edit = edited(
    [
      'export function Page({ access }: Props): ReactElement {',
      "  const allowed = access.can('content.page');",
      '  const closed: boolean =',
      '    busy ||',
      '    !allowed;',
      '  const mayPublish = useMemo(() => {',
      "    return access.can('content.publish');",
      '  }, [access]);',
      "  const [status, setStatus] = useState<Status>(allowed ? 'loading' : 'forbidden');",
      '  const reload = () => {',
      '    if (closed) return;',
      '    loadAll(1);',
      '  };',
      '  useEffect(() => {',
      '    if (allowed) loadAll();',
      '  }, [loadAll]);',
      "  if (status === 'forbidden') return <Forbidden />;",
      "  if (status === 'failed') return <Failed onRetry={reload} />;",
      '  return <Button disabled={closed} hidden={!mayPublish} title="发布" />;',
      '}',
      '',
    ].join('\n'),
  );
  for (const [from, to] of [
    ['if (allowed) loadAll();', 'loadAll();'],
    ['if (allowed) loadAll();', 'if (true) loadAll();'],
    ["access.can('content.page')", 'true'],
    ['    !allowed;', '    false;'],
    ['    if (closed) return;\n', ''],
    ['disabled={closed}', 'disabled={false}'],
    ['hidden={!mayPublish}', ''],
    ["  if (status === 'forbidden') return <Forbidden />;\n", ''],
  ] as const) {
    expect(edit(from, to), from).toContain('权限判断');
  }
  for (const [from, to] of [
    ['loadAll(1)', 'loadAll(2)'],
    ["status === 'failed'", "status !== 'ready'"],
    ['onRetry={reload}', 'onRetry={() => reload()}'],
    ['  }, [loadAll]);', '  }, [loadAll, page]);'],
    ['  const reload', '  // allowed 在上面\n  const reload'],
  ] as const) {
    expect(edit(from, to), from).toBe('');
  }
});

// The samples below are made up, so that no edit of the apps can fail these tests.
it('a page with an editor: its permission variable is found, its plain logic is not', () => {
  const edit = edited(
    [
      'export function SamplePage({ access }: Props): ReactElement {',
      "  const allowed = access.can('content.page');",
      "  const [status, setStatus] = useState<Status>(allowed ? 'loading' : 'forbidden');",
      '  const dirty = draft !== saved;',
      '  useEffect(() => {',
      '    if (allowed) loadAll();',
      '  }, [allowed, loadAll]);',
      '  const openHistory = () => {',
      '    if (!dirty) return;',
      "    setView('history');",
      '  };',
      '}',
      '',
    ].join('\n'),
  );
  expect(edit('if (allowed) loadAll();', 'loadAll();')).toContain('权限判断');
  expect(edit("(allowed ? 'loading' : 'forbidden')", "('loading')")).toContain('权限判断');
  expect(edit("setView('history');", "setView('editor');")).toBe('');
  expect(edit('if (!dirty) return;', 'if (!dirty || writing) return;')).toBe('');
});

it('dictionaries: a permission or billing sentence counts on either side, other wording does not', () => {
  const forbidden = "    forbidden: '无权限执行该操作，权限可能已被收回。',\n";
  const home = edited(
    [
      'export const homeTexts = {',
      "  title: '首页配置',",
      '  errors: {',
      `${forbidden}    rateLimited: '操作太频繁，请稍后再试。',`,
      '  },',
      '} as const;',
      '',
    ].join('\n'),
  );
  expect(home(forbidden, "    forbidden: '操作失败。',\n")).toContain('权限判断');
  expect(home(forbidden, '')).toContain('权限判断');
  expect(home("title: '首页配置'", "title: '首页配置（无权限）'")).toContain('权限判断');
  expect(home("title: '首页配置'", "title: '首页内容'")).toBe('');
  expect(home("rateLimited: '操作太频繁，请稍后再试。'", "rateLimited: '请稍后再试。'")).toBe('');

  const billing = "    billing: '打开后，每次通知都会给用户发短信，按条计费。',\n";
  const messages = edited(
    [
      'export const noticeTexts = {',
      "  reload: '刷新列表',",
      '  confirm: {',
      `${billing}  },`,
      '  errors: {',
      "    unconfirmed: '需要先确认按条计费，请重新操作',",
      '  },',
      '} as const;',
      '',
    ].join('\n'),
  );
  expect(messages(billing, "    billing: '打开后会发短信。',\n")).toContain('计费与收费');
  expect(messages(billing, '')).toContain('计费与收费');
  expect(messages('需要先确认按条计费，请重新操作', '请重新操作')).toContain('计费与收费');
  expect(messages("reload: '刷新列表'", "reload: '刷新列表（免费）'")).toContain('计费与收费');
  expect(messages("reload: '刷新列表'", "reload: '重新读取列表'")).toBe('');

  // A new-version dialog like the one of #1348 is plain wording.
  const versions = edited(
    [
      'export const versionTexts = {',
      '  create: {',
      "    title: '新增版本信息',",
      "    next: '下一步',",
      '  },',
      '} as const;',
      '',
    ].join('\n'),
  );
  expect(versions("title: '新增版本信息'", "title: '新增版本'")).toBe('');
  expect(versions("next: '下一步'", "next: '继续'")).toBe('');
});

it('props and names that decide a permission count; the same words elsewhere do not', () => {
  for (const text of [
    'if (busy || readOnly) return;',
    '{readOnly ? null : <Save />}',
    'if (!allowed) return null;',
    'if (allowed === false) return null;',
    '{canEdit ? <Edit /> : null}',
    'if (!hasAccess) return;',
  ]) {
    expect(added(text), text).toContain('权限判断');
  }
  for (const text of [
    '<Input readOnly value={code} />',
    'readOnly={props.switching}',
    'readonly readOnly?: boolean;',
    "const allowed = ['png', 'svg'];\nif (!allowed.includes(type)) fail();",
    'if (canPublish(version)) open();',
    "setLoad({ status: code === 10403 ? 'forbidden' : 'failed' });",
  ]) {
    expect(added(text), text).toBe('');
  }
});

const THEME = 'apps/admin/src/theme.ts';
const TEXTS = 'apps/admin/src/texts/messages.ts';

it('looks only: values of a theme or a dictionary change, no code', () => {
  const theme = [
    "import { theme as antd } from 'antd';",
    'export function create(root: Element) {',
    "  const dark = words(root).includes('dark');",
    '  return {',
    "    token: { ...vars({ colorPrimary: '--brand', colorLink: '--link' }) },",
    "    Card: { border: dark ? '#111' : 'transparent' },",
    "    Layout: { height: 56, padding: '0 24px' },",
    '  };',
    '}',
    '',
  ].join('\n');
  const texts = [
    'export const texts = {',
    "  title: '消息', // 标题",
    '  count: (n: number): string => `共 ${n} 条`,',
    "  line: (c: string, name?: string): string => `${c}${name === undefined ? '' : `（${name}）`}`,",
    "  help: 'https://example.invalid/help',",
    '} as const;',
    '',
  ].join('\n');
  put(THEME, theme);
  put(TEXTS, texts);
  git('add', '-A');
  git('commit', '-q', '-m', 'looks');
  base = git('rev-parse', 'HEAD');
  const looks = (path: string, text: string, from: string, to: string): boolean => {
    expect(text).toContain(from);
    put(
      path,
      text.replace(from, () => to),
    );
    return isLooksOnly({ repo: REPO, base, head: null }, [{ path }]);
  };

  for (const [from, to] of [
    ["'--brand'", "'--brand-strong'"],
    ["'#111'", "'#222'"],
    ['height: 56', 'height: 64'],
    ["'0 24px'", "'0 16px'"],
    ["{ height: 56, padding: '0 24px' }", '{ height: 48 , padding: "0" }'],
  ] as const) {
    expect(looks(THEME, theme, from, to), to).toBe(true);
  }
  for (const [from, to] of [
    ["'消息'", "'站内消息'"],
    ['// 标题', '// 页面标题'],
    ['共 ${n} 条', '一共 ${n} 条消息'],
    ['（${name}）', '(${name})'],
    ["  title: '消息',", "  title: '消息',\n  empty: '暂无消息',"],
  ] as const) {
    expect(looks(TEXTS, texts, from, to), to).toBe(true);
  }

  for (const [from, to] of [
    ["'#111'", "(fetch('/x'), '#111')"],
    ["'#111'", "'#111'.concat(send())"],
    ["'#111'", "'url(https://example.invalid/x.png)'"],
    ["import { theme as antd } from 'antd';", "import { theme as antd } from './other.ts';"],
    ['export function', "import './side-effect.ts';\nexport function"],
    ["includes('dark')", "includes('light')"],
    ['  return {', '  localStorage.clear();\n  return {'],
    ['height: 56', 'height: size()'],
    ['height: 56', 'get height() { return send(); }'],
  ] as const) {
    expect(looks(THEME, theme, from, to), to).toBe(false);
  }
  for (const [from, to] of [
    ['共 ${n} 条', '共 ${send(n)} 条'],
    ['（${name}）', '（${send(name)}）'],
    ['=> `共 ${n} 条`', '=> send(`共 ${n} 条`)'],
    ["'消息'", "'消息' + send()"],
    ["'https://example.invalid/help'", "'https://example.invalid/other'"],
    ['共 ${n} 条`', '共 ${n} 条'],
  ] as const) {
    expect(looks(TEXTS, texts, from, to), to).toBe(false);
  }
});

/** Commits `text` at `path`; says whether an edit of it is wording only. */
function wordingOf(path: string, text: string): (from: string, to: string) => boolean {
  put(path, text);
  git('add', '-A');
  git('commit', '-q', '-m', 'wording');
  base = git('rev-parse', 'HEAD');
  return (from, to) => {
    expect(text).toContain(from);
    put(
      path,
      text.replace(from, () => to),
    );
    return isLooksOnly({ repo: REPO, base, head: null }, [{ path }]);
  };
}

it('looks only: the list titles and the joined sentence of a dictionary', () => {
  // Only the paths are real, because the rules go by them.
  const list = wordingOf(
    'apps/admin/src/texts/platform-icons.ts',
    [
      'export const iconTexts = {',
      '  total: (n: number) => `共 ${n} 个标识`,',
      "  columns: ['标识', '当前生效', '预览（16 · 24 · 32px）', '来源登记', '最近变更', '操作'],",
      "  builtin: '内置图',",
      '} as const;',
      '',
    ].join('\n'),
  );
  expect(list("columns: ['标识', '当前生效'", "columns: ['平台标识', '现在生效'")).toBe(true);
  expect(list("'来源登记', '最近变更', '操作'],", "'来源', '最近变更', '操作',\n  ],")).toBe(true);
  // The page takes the titles by index: another number of them is code.
  expect(list("columns: ['标识', ", 'columns: [')).toBe(false);
  expect(list("columns: ['标识', ", "columns: ['标识', '备注', ")).toBe(false);
  expect(list("columns: ['标识'", "columns: ['icon'")).toBe(false);
  expect(list("columns: ['标识'", 'columns: [title()')).toBe(false);

  const joined = wordingOf(
    'apps/h5/src/texts/messages.ts',
    [
      'export const noticeTexts = {',
      "  all: '（所有类别）',",
      '  unreadCount: (count: number, partial: boolean): string =>',
      '    count > 0',
      "      ? (partial ? '已加载消息中' : '') + '有 ' + count + ' 条未读'",
      '      : partial',
      "        ? '已加载的消息均已读'",
      "        : '消息均已读',",
      '} as const;',
      '',
    ].join('\n'),
  );
  expect(joined("'有 ' + count + ' 条未读'", "'还有 ' + count + ' 条没读'")).toBe(true);
  for (const to of [
    "'有 ' + total + ' 条未读'",
    "'有 ' + send(count) + ' 条未读'",
    "'有 ' + count",
    "'https://example.invalid/有' + count + ' 条未读'",
  ]) {
    expect(joined("'有 ' + count + ' 条未读'", to), to).toBe(false);
  }
  expect(joined('count > 0', 'count > 1')).toBe(false);
});

it('looks only: keys, compared values, arguments and indexes in a dictionary stay code', () => {
  const edit = wordingOf(
    TEXTS,
    [
      'export const texts = {',
      "  keys: ['a.b', 'c.d'],",
      "  known: ['甲', '乙'].includes(name),",
      "  picked: names['丙'],",
      "  sent: send('丁'),",
      "  link: (n: number): string => 'x' + '//example.invalid/戊' + n,",
      "  same: (s: string): string => (s === '己' ? 'a' : 'b'),",
      "  whole: (s: string, n: number) => s === n + '庚',",
      "  call: (n: number): string => send(n + '辛'),",
      "  line: (n: number): string => n + '壬',",
      '} as const;',
      '',
    ].join('\n'),
  );
  for (const [from, to] of [
    ["'a.b'", "'a.c'"],
    ['甲', '甲甲'],
    ['丙', '丙丙'],
    ['丁', '丁丁'],
    ['戊', '戊戊'],
    ['己', '己己'],
    ['庚', '庚庚'],
    ['辛', '辛辛'],
  ] as const) {
    expect(edit(from, to), from).toBe(false);
  }
  expect(edit('壬', '壬壬')).toBe(true);
});

it('looks only: a style sheet that loads nothing; tests do not count; a new or unreadable file is code', () => {
  const looks = (path: string, untracked = false): boolean =>
    isLooksOnly({ repo: REPO, base, head: null }, [{ path, untracked }]);
  const css = readFileSync(join(REPO, CSS), 'utf8');
  put(CSS, css.replace('red', 'blue'));
  expect(looks(CSS)).toBe(true);
  put(CSS, css.replace('color: red', 'background: url(https://example.invalid/x)'));
  expect(looks(CSS)).toBe(false);
  put(TEST, 'send();\n');
  expect(looks(TEST, true)).toBe(true);
  put(THEME, "export const theme = { color: '#111' };\n");
  expect(looks(THEME, true)).toBe(false);
  expect(looks(TEXTS)).toBe(false);
});

it('a style sheet is judged by the selector of the changed line', () => {
  const text = readFileSync(join(REPO, CSS), 'utf8');
  put(CSS, text.replace('opacity: 0', 'opacity: 1; order: 2'));
  expect(work(CSS)).toEqual([]);
  put(CSS, text.replace('color: red', 'display: none'));
  expect(work(CSS).join()).toContain('敏感页面的样式');
  put(CSS, `${text}.login-form {\n}\n`);
  expect(work(CSS).join()).toContain('敏感页面的样式');
});

it('a test may name what it likes', () => {
  put(TEST, "it('checks', () => { checkPermission('a'); });\n");
  expect(work(TEST, true)).toEqual([]);
});

it('two commits are compared by their ids, whatever the attributes and the work tree say', () => {
  put('.gitattributes', '*.tsx -diff\n');
  put(PAGE, "const title = '版本';\n");
  git('add', '-A');
  git('commit', '-q', '-m', 'change');
  const head = git('rev-parse', 'HEAD');
  put(PAGE, 'export {};\n');
  const found = (from: string, to: string): string =>
    sensitiveDiff({ repo: REPO, base: from, head: to }, [{ path: PAGE }]).join();
  expect(found(base, head)).toContain('权限判断');
  // A branch name, an option, an unknown commit and an unchanged file cannot be judged.
  expect(found('main', head)).toContain('无法核对');
  expect(found('--output=x', head)).toContain('无法核对');
  expect(found('0'.repeat(40), head)).toContain('无法核对');
  expect(found(head, head)).toContain('无法核对');
});

it('links, executables, binary text and missing files cannot be judged', () => {
  const secret = join(SCRATCH, 'outside.ts');
  writeFileSync(secret, 'export {};\n');
  symlinkSync(secret, join(REPO, NEW));
  expect(work(NEW, true).join()).toContain('不是普通文件');
  unlinkSync(join(REPO, NEW));
  expect(work(NEW, true).join()).toContain('无法核对');
  put(NEW, 'export {};\0\n');
  expect(work(NEW, true).join()).toContain('不是文本');
  put(NEW, 'export {};\n');
  chmodSync(join(REPO, NEW), 0o755);
  expect(work(NEW, true).join()).toContain('不是普通文件');

  mkdirSync(join(SCRATCH, 'dir'), { recursive: true });
  writeFileSync(join(SCRATCH, 'dir/x.ts'), 'export {};\n');
  symlinkSync(join(SCRATCH, 'dir'), join(REPO, 'apps/admin/src/pages/app-versions/sub'));
  expect(work('apps/admin/src/pages/app-versions/sub/x.ts', true).join()).toContain('符号链接');

  chmodSync(join(REPO, PAGE), 0o755);
  expect(work(PAGE).join()).toContain('不是普通文件');
  unlinkSync(join(REPO, PAGE));
  symlinkSync(secret, join(REPO, PAGE));
  expect(work(PAGE).join()).toContain('不是普通文件');
});

const UNPROVEN = '不能确认只改了展示内容';

/** Commits `text` as the mixed file `path`; returns what an edit of it shows. */
function mixed(path: string, text: string): (from: string, to: string) => string {
  const edit = wordingOf(path, text);
  return (from, to) => {
    edit(from, to);
    return work(path).join();
  };
}

it('an order dictionary: another plain main title is wording, anything else is not proven', () => {
  const edit = mixed(ORDERS, ORDERS_TEXT);
  const title = "  title: '商品列表',\n";
  expect(edit("'商品列表'", "'最近商品'")).toBe('');
  expect(edit("'商品列表'", "'商品名称'")).toBe('');
  expect(isLooksOnly({ repo: REPO, base, head: null }, [{ path: ORDERS }])).toBe(true);
  for (const [from, to] of [
    ["'商品列表'", "'商品列表（已到账）'"],
    ["'商品列表'", "send('商品列表')"],
    ["'商品列表'", '1'],
    ['title:', 'heading:'],
    [title, ` ${title}`],
    [title, `${title}  more: '商品',\n`],
    [title, `  // note\n  title: '商品名称',\n`],
    [title, ''],
    ["'分佣'", "'商品'"],
    ["'佣金'", "'商品'"],
    ["'确认暂停'", "'商品'"],
    ['${n}', '${n + 1}'],
  ] as const) {
    expect(edit(from, to), to).toContain(UNPROVEN);
  }
  const amount = mixed(ORDERS, "export const texts = {\n  payAmount: '商品',\n};\n");
  expect(amount("'商品'", "'订单'")).toContain(UNPROVEN);
});

it('an order dictionary: the display place decides, and a sensitive word on either side is not proven', () => {
  const text = [
    'export const texts = {',
    "  title: '订单查询',",
    "  name: '订单',",
    '',
    "  columnSettings: '列设置',",
    '  columns: {',
    "    platform: '平台',",
    "    product: '商品',",
    '  },',
    '  sync: {',
    "    title: '同步',",
    "    product: '货品',",
    '  },',
    '};',
    'export const names: Names = {',
    "  title: '别名',",
    '};',
    '',
  ].join('\n');
  const edit = mixed(ORDERS, text);
  for (const [from, to] of [
    ['订单查询', '最近的订单'],
    ['订单查询', '按平台和下单日期查询最近的全部订单'],
    ['列设置', '调整表头'],
    ["'商品'", "'宝贝'"],
  ] as const) {
    expect(edit(from, to), to).toBe('');
  }
  // The same harmless wording anywhere else, or beside another change.
  for (const [from, to] of [
    ["'订单'", "'最近的订单'"],
    ["'平台'", "'来源'"],
    ["'同步'", "'最近的订单'"],
    ["'货品'", "'宝贝'"],
    ["'别名'", "'最近的订单'"],
    ["'订单查询',", "'最近的订单',\n  more: '商品',"],
  ] as const) {
    expect(edit(from, to), from).toContain(UNPROVEN);
  }
  const sensitive = ['分佣订单', '订单状态', '已完成订单', '归属订单', '用户订单', '隐私订单'];
  sensitive.push(
    '授权订单',
    '收款订单',
    '确认订单',
    '承诺订单',
    '转账订单',
    '返利订单',
    '五元订单',
  );
  for (const to of [
    ...sensitive,
    '订单金额',
    '订单费率',
    '订单5',
    '订单100%',
    '//订单',
    'orders',
    '',
  ]) {
    expect(edit('订单查询', to), to).toContain(UNPROVEN);
  }
  const back = mixed(ORDERS, text.replace('订单查询', '用户订单'));
  expect(back('用户订单', '最近的订单')).toContain(UNPROVEN);
});

it('a title that promises access without login or a full return is sensitive in both directions', () => {
  const title = "'商品列表'";
  const edit = mixed(ORDERS, ORDERS_TEXT);
  for (const to of ['避免登记重复的订单', '安全额度', '完全额外的订单', '往返还是单程']) {
    expect(edit(title, `'${to}'`), to).toBe('');
    expect(added(`const title = '${to}';`), to).toBe('');
  }
  for (const [to, label] of [
    ['无需登录即可查看订单', '身份校验'],
    ['免登查看订单', '身份校验'],
    ['全额返还订单', '收款与提现'],
    ['全额订单', '金额'],
  ] as const) {
    expect(added(`const title = '${to}';`), to).toContain(label);
    const there = mixed(ORDERS, ORDERS_TEXT);
    expect(there(title, `'${to}'`), to).toContain(UNPROVEN);
    const back = mixed(ORDERS, ORDERS_TEXT.replace(title, `'${to}'`));
    expect(back(`'${to}'`, title), to).toContain(UNPROVEN);
  }
});

it('a union mapping: a display target may read another field of its kind, nothing else', () => {
  const edit = mixed(MAPPING, MAPPING_TEXT);
  for (const [from, to] of [
    ["'image_url'", "'goods_thumbnail_url'"],
    ["'image_urls'", "'gallery_urls'"],
    ["'shop_name'", "'mall_title'"],
  ] as const) {
    expect(edit(from, to), to).toBe('');
    for (const other of ["'user_avatar'", "'goods_id'", "'sale_price'"]) {
      expect(edit(from, other), `${from} ${other}`).toContain(UNPROVEN);
    }
  }
  const image = "  main_image_url: field(row, 'image_url'),\n";
  const next = image.replace("'image_url'", "'thumb_url'");
  for (const [from, to] of [
    ["'sale_price'", "'image_url'"],
    ['* 2n', '* 3n'],
    ['main_image_url:', 'shop_logo:'],
    ['main_image_url: field(', 'main_image_url: other('],
    ['main_image_url: field(row', 'main_image_url: field(user'],
    [image, ''],
    [image, `${image}  price: field(row, 'image_url'),\n`],
    [image, `  // @ts-expect-error\n${next}`],
    [image, `  /* ${next}  */\n`],
    [image, next.replace(',\n', ', // x\n')],
    ['// sample\n', ''],
    ['// sample', '/// <reference path="x" />'],
  ] as const) {
    expect(edit(from, to), to).toContain(UNPROVEN);
  }
  // Beside a plain one, too, and between two commits.
  put(MAPPING, MAPPING_MONEY);
  git('commit', '-q', '-a', '-m', 'mixed');
  const head = git('rev-parse', 'HEAD');
  expect(sensitiveDiff({ repo: REPO, base, head }, [{ path: MAPPING }]).join()).toContain(UNPROVEN);
});

it('a line inside a template is not proven, though it looks like an entry', () => {
  const texts = mixed(ORDERS, "export const sent = `\n  title: '商品',\n`;\n");
  expect(texts("'商品'", "'订单'")).toContain(UNPROVEN);
  const mapping = mixed(MAPPING, `export const sent = \`\n${MAPPING_TEXT}\`;\n`);
  expect(mapping("'image_url'", "'thumb_url'")).toContain(UNPROVEN);
});

it('a mixed file that is new, removed, linked or executable is not proven', () => {
  for (const text of ['', 'export {};\n']) {
    put(MAPPING, text);
    expect(work(MAPPING, true).join()).toContain(UNPROVEN);
  }
  const edit = mixed(MAPPING, MAPPING_TEXT);
  expect(edit("'image_url'", "'thumb_url'")).toBe('');
  chmodSync(join(REPO, MAPPING), 0o755);
  expect(work(MAPPING).join()).toContain('不是普通文件');
  unlinkSync(join(REPO, MAPPING));
  expect(work(MAPPING).join()).toContain(UNPROVEN);
  symlinkSync('orders.ts', join(REPO, MAPPING));
  expect(work(MAPPING).join()).toContain('不是普通文件');
});

it('beside a mixed file only new unit tests are plain', () => {
  for (const path of [MAPPING_TEST, 'apps/admin/src/pages/orders/title.test.tsx']) {
    put(path, "it('reads', () => {});\n");
    expect(work(path, true), path).toEqual([]);
    git('add', '-A');
    git('commit', '-q', '-m', 'test');
    base = git('rev-parse', 'HEAD');
    put(path, "it('reads less', () => {});\n");
    expect(work(path).join(), path).toContain('改动了已有测试');
    unlinkSync(join(REPO, path));
    expect(work(path).join(), path).toContain('改动了已有测试');
  }
});

it('the front-end selection follows the same proof, and never takes an API mapping', () => {
  mixed(MAPPING, MAPPING_TEXT);
  mixed(ORDERS, ORDERS_TEXT);
  const light = (): boolean => {
    git('add', '-A');
    git('commit', '-q', '-m', 'change');
    const head = git('rev-parse', 'HEAD');
    const result = detectFrontendOnly({ repo: REPO, base, head });
    git('reset', '-q', '--hard', base);
    return result.frontendOnly;
  };
  put(ORDERS, ORDERS_NEXT);
  expect(light()).toBe(true);
  put(ORDERS, ORDERS_MONEY);
  expect(light()).toBe(false);
  put(MAPPING, MAPPING_NEXT);
  expect(light()).toBe(false);
});

it('an image is a plain file without text', () => {
  const image = 'apps/admin/src/pages/platform-icons/assets/new.png';
  put(image, Buffer.from([137, 80, 78, 71, 0, 255]));
  expect(work(image, true)).toEqual([]);
});

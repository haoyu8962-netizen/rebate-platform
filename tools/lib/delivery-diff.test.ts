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
import { isLooksOnly, sensitiveDiff } from './delivery-diff.ts';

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

it('the real home configuration page: its permission variable is found, its plain logic is not', () => {
  const page = 'apps/admin/src/pages/home-config/HomeConfigPage.tsx';
  const edit = edited(readFileSync(join(import.meta.dirname, '../..', page), 'utf8'));
  expect(edit('if (allowed) loadAll();', 'loadAll();')).toContain('权限判断');
  expect(edit("(allowed ? 'loading' : 'forbidden')", "('loading')")).toContain('权限判断');
  expect(edit("setView('history');", "setView('editor');")).toBe('');
  expect(edit('if (!dirty) return;', 'if (!dirty || writing) return;')).toBe('');
});

it('the real dictionaries: a permission or billing sentence counts on either side, other wording does not', () => {
  const real = (name: string): string =>
    readFileSync(join(import.meta.dirname, '../../apps/admin/src/texts', name), 'utf8');

  const home = edited(real('home-config.ts'));
  const forbidden = "    forbidden: '无权限执行该操作，权限可能已被收回。',\n";
  expect(home(forbidden, "    forbidden: '操作失败。',\n")).toContain('权限判断');
  expect(home(forbidden, '')).toContain('权限判断');
  expect(home("title: '首页配置'", "title: '首页配置（无权限）'")).toContain('权限判断');
  expect(home("title: '首页配置'", "title: '首页内容'")).toBe('');
  expect(home("rateLimited: '操作太频繁，请稍后再试。'", "rateLimited: '请稍后再试。'")).toBe('');

  const messages = edited(real('messages.ts'));
  const billing = "    billing: '打开后，每次通知都会给用户发短信，按条计费。',\n";
  expect(messages(billing, "    billing: '打开后会发短信。',\n")).toContain('计费与收费');
  expect(messages(billing, '')).toContain('计费与收费');
  expect(messages('需要先确认按条计费，请重新操作', '请重新操作')).toContain('计费与收费');
  expect(messages("reload: '刷新列表'", "reload: '刷新列表（免费）'")).toContain('计费与收费');
  expect(messages("reload: '刷新列表'", "reload: '重新读取列表'")).toBe('');

  // The page of #1348: its new-version dialog is plain wording.
  const versions = edited(real('app-versions.ts'));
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

it('looks only: the list titles and the joined sentence of the real dictionaries', () => {
  const real = (path: string): string =>
    readFileSync(join(import.meta.dirname, '../..', path), 'utf8');

  const icons = 'apps/admin/src/texts/platform-icons.ts';
  const list = wordingOf(icons, real(icons));
  expect(list("columns: ['标识', '当前生效'", "columns: ['平台标识', '现在生效'")).toBe(true);
  expect(list("'来源登记', '最近变更', '操作'],", "'来源', '最近变更', '操作',\n  ],")).toBe(true);
  // The page takes the titles by index: another number of them is code.
  expect(list("columns: ['标识', ", 'columns: [')).toBe(false);
  expect(list("columns: ['标识', ", "columns: ['标识', '备注', ")).toBe(false);
  expect(list("columns: ['标识'", "columns: ['icon'")).toBe(false);
  expect(list("columns: ['标识'", 'columns: [title()')).toBe(false);

  const messages = 'apps/h5/src/texts/messages.ts';
  const joined = wordingOf(messages, real(messages));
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

it('an image is a plain file without text', () => {
  const image = 'apps/admin/src/pages/platform-icons/assets/new.png';
  put(image, Buffer.from([137, 80, 78, 71, 0, 255]));
  expect(work(image, true)).toEqual([]);
});

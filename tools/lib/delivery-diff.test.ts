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
import { sensitiveDiff } from './delivery-diff.ts';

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

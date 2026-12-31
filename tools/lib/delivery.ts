// Delivery profile of a change (CT-06flow): how much process its paths need. Pure functions, no
// imports. Everything is an allow list: a path that is not known to be plain is `strict`.
//
//   presentation  wording, colours and spacing only: the style sheets of plain pages and components,
//                 the base style sheets, the admin theme, plain dictionaries; or plain documents
//                 alone (isPlainDocumentation), which beside anything else are strict
//   ordinary     plain admin / H5 pages and components, and the plain API modules
//   strict        everything else: money, attribution, identity, privacy, configuration, contracts,
//                 migrations, tools, frozen assets, unknown or malformed paths
//
// Paths only: whether a frozen test was modified or removed is for the caller to judge
// (tools/ci/evidence-check.ts), the changed lines are searched by delivery-diff.ts, and a dangerous
// behaviour neither of them sees is for the review.

export type DeliveryProfile = 'presentation' | 'ordinary' | 'strict';

/** What one path is; `test` and `task` only accompany a change and never decide its profile. */
type Kind = 'presentation' | 'ordinary' | 'document' | 'test' | 'task';

const ADMIN_PAGES = 'app-versions|dashboard|home-config|messages|platform-icons';
const ADMIN_COMPONENTS =
  'copy-text|data-table|date-range|detail-drawer|error-boundary|filter-bar|filter-card|help-tip|' +
  'id-text|list-state|loading|page-header|planned|product-cell|search|stat-cards|status-tabs|' +
  'status-tag|table-preset|visually-hidden';
const H5_PAGES = 'help|messages|notices';
const H5_COMPONENTS = 'base|icons|platform|retry';
const API_MODULES = 'feedback|health';

/** ASCII names without wildcards; a segment never starts with a dot (`..`, `.env`). */
const PLAIN_PATH = /^[A-Za-z0-9_@-][A-Za-z0-9._@-]*(?:\/[A-Za-z0-9_@-][A-Za-z0-9._@-]*)*$/;
const TASK_FILE =
  /^ops\/(?:tasks\/([A-Z][A-Z0-9]*-[0-9]+[a-z]*)\.yaml|evidence\/([A-Z][A-Z0-9]*-[0-9]+[a-z]*)\.json)$/;
const PRESENTATION = new RegExp(
  '^apps/(?:admin/src/(?:theme\\.ts|styles/admin\\.css|' +
    `(?:pages/(?:${ADMIN_PAGES})|components/(?:${ADMIN_COMPONENTS}))/.+\\.css|` +
    `texts/(?:${ADMIN_PAGES}|menu|search)\\.ts)|` +
    'h5/src/(?:shared/styles/index\\.css|' +
    `(?:entries/app/pages/(?:${H5_PAGES})|components/(?:${H5_COMPONENTS}))/.+\\.css|` +
    'texts/(?:messages|notices|relative-time)\\.ts))$',
);
const ORDINARY = new RegExp(
  `^apps/(?:admin/src/(?:pages/(?:${ADMIN_PAGES})|components/(?:${ADMIN_COMPONENTS}))/.+\\.(?:tsx?|svg|png)|` +
    `h5/src/(?:entries/app/pages/(?:${H5_PAGES})|components/(?:${H5_COMPONENTS}))/.+\\.(?:tsx?|svg|png)|` +
    'h5/src/texts/help\\.ts|' +
    `api/src/modules/(?:${API_MODULES})/.+\\.ts)$`,
);
const UNIT_TEST = /\.test\.tsx?$/;
/**
 * Files that hold both display and funds or orders. Their name makes them candidates only: every
 * caller also asks sensitiveDiff (delivery-diff.ts), which wants proof that nothing but the display
 * part changed. isStrictBusiness and the risk map still count them as what they are.
 */
const MIXED_TEXTS = 'apps/admin/src/texts/orders.ts';
const MIXED_MAPPING = /^apps\/api\/src\/modules\/union\/infra\/(?:jd|pdd|taobao)\/goods\.ts$/;
/** Unit tests beside them; only new ones are plain (sensitiveDiff). */
const MIXED_TEST = new RegExp(
  '^apps/(?:admin/src/(?:pages/orders/.+|texts/orders[\\w.-]*)\\.test\\.tsx?|' +
    'api/src/modules/union/infra/(?:jd|pdd|taobao)/goods[\\w.-]*\\.test\\.ts)$',
);
/** The theme tests are the only plain ones of admin-closeout-looks (it also tests funds pages). */
const FRONTEND_TEST = new RegExp(
  '^test/spec/frontend/(?:admin-closeout-looks/theme\\.test\\.ts|' +
    `(?:admin-(?:${ADMIN_PAGES}|${ADMIN_COMPONENTS}|dark)|h5-(?:${H5_PAGES}|${H5_COMPONENTS}|dark))` +
    '(?:-[a-z0-9-]+)?/.+\\.tsx?)$',
);
/**
 * A front-end rule test no Vitest project collects: test/vitest.config.ts takes *.test.ts only, the
 * browser project *.browser.test.{ts,tsx}. The unit tests of the apps may be *.test.tsx.
 */
const UNCOLLECTED_RULE_TEST = /^test\/spec\/frontend\/(?!.*\.browser\.test\.tsx$).*\.test\.tsx$/;
/**
 * A test beside the front-end sources no Vitest project collects: unitConfig (vitest.shared.ts)
 * excludes *.int.test.ts, and neither app has an integration project. *.int.test.tsx is not
 * excluded and runs as a unit test.
 */
const UNCOLLECTED_APP_TEST = /^apps\/(?:admin|h5)\/src\/.*\.int\.test\.ts$/;
/** Named *.spec.ts(x): every Vitest project takes *.test.* names only, and there is no other runner. */
const UNCOLLECTED_SPEC = /^(?:test\/spec\/frontend|apps\/(?:admin|h5)\/src)\/.*\.spec\.tsx?$/;
/** A Markdown file under docs/: letters of any language, no spaces, shell characters or wildcards. */
const DOCUMENT = /^docs\/(?:[\p{L}\p{N}_][\p{L}\p{N}._-]*\/)*[\p{L}\p{N}_][\p{L}\p{N}._-]*\.md$/u;
/** Untrusted material, handbooks of the running servers, and the rules agents follow. */
const SPECIAL_DOCUMENT = /^docs\/(?:research|runbooks)\/|\/(?:agents|claude)(?:\.[^/]*)?\.md$/i;
/** Subjects of a document that STRICT_NAME, made for code names, does not know. */
const STRICT_DOCUMENT =
  /deploy|production|security|资金|账务|金额|提现|打款|收款|付款|退款|佣金|返利|结算|归属|权限|隐私|授权|协议|合规|实名|注销|密钥|安全|生产|上线/i;
/** The Markdown files of one literal directory, with or without those below it. */
const DOCUMENT_GLOB = /^(docs\/(?:[^*?{[]+\/)?)(\*\*\/)?\*\.md$/;
/** Generated files and tool configurations are never plain, wherever they are. */
const SPECIAL_FILE = /\.(?:gen|config)\./i;

const MALFORMED = /^$|^\/|\\|\/\/|(?:^|\/)\.\.?(?:\/|$)/;
const CONTROL = /\p{Cc}/u;
const NON_ASCII = /[^ -~]/;
const WILDCARD = /[*?{[]/;
/** Tools, documents, ledgers and dot directories hold no business code, whatever they are named. */
const NOT_BUSINESS = /^(?:tools|docs|ops|\.[^/]+)\//i;
const STRICT_PLACE =
  /^(?:db|packages\/(?:db|domain|money)|apps\/api\/src\/modules\/(?:admin|platform))(?:\/|$)/i;

/** Matched at the start of a word of the dashed path (dashedWords). */
const STRICT_PREFIXES = [
  'acl',
  'admins',
  'amount',
  'analytics',
  'audit',
  'auth(?!ors?(?:[-/]|$))',
  'balance',
  'bank',
  'bill',
  'claim',
  'earning',
  'exports(?![a-z])',
  'fund',
  'growth',
  'invit',
  'jwt',
  'linking',
  'log-?(?:in|out)(?![a-z])',
  'member',
  'mobile',
  'money',
  'order',
  'otp',
  'paid',
  'pay(?!load)',
  'phone',
  'pid',
  'quote',
  'rbac',
  'recon(?!nect|fig|struct)',
  'reveal',
  'reward',
  'risk',
  'role',
  'session',
  'sign-?(?:ed|er|in|out|up)(?![a-z])',
  'transfer',
  'user',
  'wallet',
];
/** Matched anywhere in the dashed path. */
const STRICT_WORDS = [
  '(?:access|refresh)-?token',
  'access-?control',
  'adjustment',
  'agreement',
  'attribution',
  'black-?list',
  'cash-?back',
  'certificat',
  'cipher',
  'claw-?back',
  'commission',
  'compliance',
  'config-?cent(?:er|re)',
  'consent',
  'credential',
  'deletion',
  'encrypt',
  'identity',
  'kill-?switch',
  'kyc',
  'ledger',
  'migration',
  'oauth',
  'password',
  'pay-?out',
  'permission',
  'personal-?data',
  'privacy',
  'real-?name',
  'rebate',
  'refund',
  'secret',
  'settle',
  'step-?up',
  'totp',
  'union',
  'with-?draw',
  'write-?off',
];
const STRICT_NAME = new RegExp(
  `(?:^|[-/])(?:${STRICT_PREFIXES.join('|')})|${STRICT_WORDS.join('|')}`,
);

/** `pages/PayOrders/useStepUp.tsx` → `pages/pay-orders/use-step-up-tsx`. */
function dashedWords(path: string): string {
  return (
    path
      .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
      .toLowerCase()
      .replace(/[^a-z0-9/]+/g, '-')
      // A notice that was withdrawn is not a withdrawal.
      .replace(/(^|[-/])withdrawn(?=[-/]|$)/g, '$1')
  );
}

/** Whether a name (a path, the class names of a selector) names a dangerous business. */
export function hasStrictName(name: string): boolean {
  return STRICT_NAME.test(dashedWords(name));
}

/**
 * Whether a path belongs to a dangerous business: funds, orders and attribution, commission,
 * withdrawals, privacy, identity, sessions, sign-in, one-time codes, permissions, risk control.
 * By place and by name, whatever the case, the plural or the dashes. A malformed or non-ASCII path,
 * or a glob that is not a known plain subtree, counts as dangerous; tools and documents never do.
 */
export function isStrictBusiness(path: string): boolean {
  if (MALFORMED.test(path) || CONTROL.test(path)) return true;
  if (NOT_BUSINESS.test(path)) return false;
  if (NON_ASCII.test(path) || STRICT_PLACE.test(path) || hasStrictName(path)) return true;
  return WILDCARD.test(path) && scopeKind(path) === null;
}

/**
 * Whether a file is named like a front-end test, a rule test or one beside the sources, but would
 * never run (UNCOLLECTED_RULE_TEST, UNCOLLECTED_APP_TEST, UNCOLLECTED_SPEC).
 */
export function isUncollectedTest(path: string): boolean {
  return (
    UNCOLLECTED_RULE_TEST.test(path) ||
    UNCOLLECTED_APP_TEST.test(path) ||
    UNCOLLECTED_SPEC.test(path)
  );
}

/**
 * Whether a literal path is an ordinary explanatory document: Markdown under docs/, but not
 * docs/research, a server handbook, an agent rule file, or one named after a sensitive subject.
 * By name only: what the text says is for the self-check.
 */
export function isPlainDocumentation(path: string): boolean {
  return (
    DOCUMENT.test(path) &&
    !SPECIAL_DOCUMENT.test(path) &&
    !STRICT_DOCUMENT.test(path) &&
    !hasStrictName(path)
  );
}

/** The kind of a file that is plain only when its content proves it; null for any other path. */
function mixedKind(path: string): Kind | null {
  if (path === MIXED_TEXTS) return 'presentation';
  if (MIXED_MAPPING.test(path)) return 'ordinary';
  return MIXED_TEST.test(path) && !/\.int\.test\./.test(path) ? 'test' : null;
}

/** Whether a path is plain only with the proof of sensitiveDiff (MIXED_TEXTS, MIXED_MAPPING). */
export function isMixedPath(path: string): boolean {
  return mixedKind(path) !== null;
}

/** The kind of one literal path; null when it is not known to be plain. */
function kindOf(path: string): Kind | null {
  if (isPlainDocumentation(path)) return 'document';
  if (!PLAIN_PATH.test(path) || isUncollectedTest(path)) return null;
  if (TASK_FILE.test(path)) return 'task';
  const mixed = mixedKind(path);
  if (mixed !== null) return mixed;
  if (SPECIAL_FILE.test(path) || isStrictBusiness(path)) return null;
  if (PRESENTATION.test(path)) return 'presentation';
  if (FRONTEND_TEST.test(path)) return 'test';
  if (!ORDINARY.test(path)) return null;
  return UNIT_TEST.test(path) ? 'test' : 'ordinary';
}

/**
 * The kind of a ledger entry: a literal path, `<literal directory>/**` inside a plain subtree, or
 * the Markdown files of a plain directory of docs/ (DOCUMENT_GLOB; not of all docs/, which holds
 * docs/research).
 */
function scopeKind(entry: string): Kind | null {
  const documents = DOCUMENT_GLOB.exec(entry);
  if (documents !== null) {
    const dir = documents[1] ?? '';
    return dir === 'docs/' && documents[2] !== undefined ? null : kindOf(`${dir}x.md`);
  }
  return kindOf(entry.endsWith('/**') ? `${entry.slice(0, -3)}/x.ts` : entry);
}

/** The task a ledger or evidence file belongs to; undefined for any other path. */
function taskOf(path: string): string | undefined {
  const m = TASK_FILE.exec(path);
  return m?.[1] ?? m?.[2];
}

function decide(paths: readonly string[], kind: (path: string) => Kind | null): DeliveryProfile {
  const kinds = paths.map(kind);
  if (kinds.includes(null)) return 'strict';
  // The ledger and the evidence of one task only.
  const tasks = new Set(paths.map(taskOf).filter((id) => id !== undefined));
  if (tasks.size > 1) return 'strict';
  // Documents are plain only by themselves, with the files of their task.
  if (kinds.includes('document')) {
    return kinds.every((k) => k === 'document' || k === 'task') ? 'presentation' : 'strict';
  }
  if (kinds.includes('ordinary')) return 'ordinary';
  // Tests, a ledger or evidence alone change no feature: not lowered.
  return kinds.includes('presentation') ? 'presentation' : 'strict';
}

/** Whether a path is plain application code itself, not a test or a task file beside it. */
export function isPlainSource(path: string): boolean {
  const kind = kindOf(path);
  return kind === 'presentation' || kind === 'ordinary';
}

/** Whether a path may accompany a plain change of `task`: a plain test, its ledger or its evidence. */
export function isPlainCompanion(path: string, task: string): boolean {
  const kind = kindOf(path);
  return kind === 'test' || (kind === 'task' && taskOf(path) === task);
}

/** The profile of a change, from all its paths (both sides of a rename); globs are strict. */
export function deliveryProfile(paths: readonly string[]): DeliveryProfile {
  return decide(paths, kindOf);
}

/**
 * The profile a task ledger's `paths` announce. A plain subtree `<dir>/**` counts as its directory;
 * any other glob is strict. The change itself is still judged by deliveryProfile: a sensitive file
 * inside a plain subtree makes it strict.
 */
export function deliveryScope(paths: readonly string[]): DeliveryProfile {
  return decide(paths, scopeKind);
}

/** The fields of a task ledger (task-file.ts TaskFile) its delivery depends on. */
export type DeliveryLedger = {
  repo: string;
  type: string;
  tester: string;
  paths: readonly string[];
  test_paths: readonly string[];
  mechanical_paths: readonly string[];
  protected_paths: readonly string[];
  modify_existing: readonly unknown[];
  owner_approval: number | null;
};

/**
 * How much process a ledger asks for. `presentation` and `ordinary` only for an impl task of this
 * repository on plain paths with `tester: none`, which declares no protected path and no frozen
 * test: either model implements it and writes its tests in the same turn. A ledger that names a
 * rule-test author keeps that independent check, whatever its paths. The ledger only announces the
 * profile; the files and lines that actually changed can only raise it.
 */
export function taskDelivery(task: DeliveryLedger): DeliveryProfile {
  const plain =
    task.repo === 'rebate-platform' &&
    task.type === 'impl' &&
    task.tester === 'none' &&
    task.test_paths.length === 0 &&
    task.mechanical_paths.length === 0 &&
    task.protected_paths.length === 0 &&
    task.modify_existing.length === 0 &&
    task.owner_approval === null;
  return plain ? deliveryScope(task.paths) : 'strict';
}

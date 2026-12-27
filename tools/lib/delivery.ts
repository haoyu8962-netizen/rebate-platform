// Delivery profile of a change (CT-06flow): how much process its paths need. Pure functions, no
// imports. Everything is an allow list: a path that is not known to be plain is `strict`.
//
//   presentation  wording, colours and spacing only: the style sheets of plain pages and components,
//                 the base style sheets, the admin theme, plain dictionaries
//   ordinary      plain admin / H5 pages and components, and the plain API modules
//   strict        everything else: money, attribution, identity, privacy, configuration, contracts,
//                 migrations, tools, frozen assets, unknown or malformed paths
//
// Paths only: whether a frozen test was modified or removed is for the caller to judge
// (tools/ci/evidence-check.ts), the changed lines are searched by delivery-diff.ts, and a dangerous
// behaviour neither of them sees is for the review.

export type DeliveryProfile = 'presentation' | 'ordinary' | 'strict';

/** What one path is; `test` and `task` only accompany a change and never decide its profile. */
type Kind = 'presentation' | 'ordinary' | 'test' | 'task';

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
/** The theme tests are the only plain ones of admin-closeout-looks (it also tests funds pages). */
const FRONTEND_TEST = new RegExp(
  '^test/spec/frontend/(?:admin-closeout-looks/theme\\.test\\.ts|' +
    `(?:admin-(?:${ADMIN_PAGES}|${ADMIN_COMPONENTS}|dark)|h5-(?:${H5_PAGES}|${H5_COMPONENTS}|dark))` +
    '(?:-[a-z0-9-]+)?/.+\\.tsx?)$',
);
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

/** The kind of one literal path; null when it is not known to be plain. */
function kindOf(path: string): Kind | null {
  if (!PLAIN_PATH.test(path)) return null;
  if (TASK_FILE.test(path)) return 'task';
  if (SPECIAL_FILE.test(path) || isStrictBusiness(path)) return null;
  if (PRESENTATION.test(path)) return 'presentation';
  if (FRONTEND_TEST.test(path)) return 'test';
  if (!ORDINARY.test(path)) return null;
  return UNIT_TEST.test(path) ? 'test' : 'ordinary';
}

/** The kind of a ledger entry: a literal path, or `<literal directory>/**` inside a plain subtree. */
function scopeKind(entry: string): Kind | null {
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
